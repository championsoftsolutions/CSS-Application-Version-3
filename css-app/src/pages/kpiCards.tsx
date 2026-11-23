// ── KPI Cards — one SQL, several cards ───────────────────────────────────────
// Shared by the Dashboard widget (type 'kpis') and the Pages "Plain" container
// component (type 'kpi'), so both read the same SQL shapes and look the same.
//
//   row mode    : every record is a card (a title column and a value column)
//   column mode : the columns of the first record are the cards (column name = title)
//   auto        : one record with more than two columns → column mode, else row mode

export interface KpiCardsConfig {
  kpisMode?: 'auto' | 'row' | 'column'
  kpisPerRow?: number          // fixed cards per row (0 / empty = fit to the width)
  kpisMinWidth?: number        // smallest card width when fitting automatically (default 150)
  kpisGap?: number             // gap between cards (default 10)
  kpisLabelCol?: string        // row mode: card title column
  kpisValueCol?: string        // row mode: value column
  kpisSubCol?: string          // row mode: sub label column
  kpisDeltaCol?: string        // row mode: % delta column
  kpisColorCol?: string        // row mode: colour column
  kpisSkipCols?: string        // column mode: columns to leave out, comma separated
  kpisMultiColor?: boolean     // a different colour per card
  kpisBorderPos?: 'left' | 'right' | 'top' | 'bottom' | 'all' | 'none'
  kpisBorderColor?: string
  kpisBorderWidth?: number
  kpisTitlePos?: 'top' | 'bottom' | 'inside'   // inside = panel layout only
  kpisTitleAlign?: 'left' | 'center' | 'right'
  kpisTitleCase?: 'upper' | 'none' | 'lower' | 'capitalize'
  kpisTitleSpacing?: number
  kpisTitleItalic?: boolean
  kpisTitleBg?: string
  kpisLoading?: 'spinner' | 'skeleton' | 'none'   // shown while the card SQL runs (default spinner)
  kpisLoadingText?: string
  kpisLayout?: 'card' | 'panel'  // panel = header over a coloured body of lines (label · value · % badge)
  kpisLines?: { label?: string; valueCol?: string; pctCol?: string; decimals?: number }[]
  kpisHeaderArrow?: boolean
  kpisBadgeBg?: string
  kpisSubFormat?: boolean      // format a numeric sub label with the number format
  kpisDeltaInvert?: boolean    // delta: a rise is bad (red), a fall is good (green)
  kpisAction?: string          // Pages: script run when a card is clicked (`card` = the clicked card's record)
  kpisRules?: KpiRule[]        // condition based Card background / Value colour (first match wins)
  // look — the same names the dashboard KPI widget uses
  cardBg?: string; valueColor?: string; titleColor?: string; subLabelColor?: string
  prefix?: string; suffix?: string; prefixColor?: string; suffixColor?: string
  titleFontSize?: number; valueFontSize?: number; subLabelFontSize?: number
  titleBold?: boolean; accentBorder?: boolean; accentColor?: string; color?: string
  hideDelta?: boolean; hideSubLabel?: boolean
  // number formatting
  format?: 'number' | 'lakh' | 'lakhs' | 'decimal' | 'full' | 'auto' | 'thousands' | 'crores' | 'accounting'
  decimals?: number; commaSeparate?: boolean
}

export interface KpiRule { col?: string; op?: string; val?: string; val2?: string; bg?: string; color?: string; titleColor?: string; borderColor?: string; borderPos?: string; more?: { col?: string; op?: string; val?: string; val2?: string }[]; join?: string }

function kpiCondOk(card: { value: any; title?: string; row?: any }, r: { col?: string; op?: string; val?: string; val2?: string }): boolean {
  const num = (x: any) => { const s = String(x ?? '').replace(/,/g, '').trim(); return s !== '' && isFinite(Number(s)) ? Number(s) : NaN }
  const c = String(r.col ?? '').trim()
  let actual: any = card.value
  if (c) {
    if (c.toLowerCase() === 'title') actual = card.title
    else { const k = Object.keys(card.row ?? {}).find(k => k.toLowerCase() === c.toLowerCase()); actual = k ? card.row[k] : undefined }
  }
  const op = r.op || '>='
  const a = num(actual), b = num(r.val), b2 = num(r.val2)
  const sa = String(actual ?? '').trim().toLowerCase(), sb = String(r.val ?? '').trim().toLowerCase()
  const bothNum = !isNaN(a) && !isNaN(b)
  switch (op) {
    case '>':  return bothNum && a >  b
    case '>=': return bothNum && a >= b
    case '<':  return bothNum && a <  b
    case '<=': return bothNum && a <= b
    case '=':  return bothNum ? a === b : sa === sb
    case '!=': return bothNum ? a !== b : sa !== sb
    case 'between': return !isNaN(a) && !isNaN(b) && !isNaN(b2) && a >= Math.min(b, b2) && a <= Math.max(b, b2)
    case 'contains': return sb !== '' && sa.includes(sb)
  }
  return false
}

/** First rule that matches the card wins. A rule holds one condition (col/op/val) plus optional `more`
 *  conditions, joined by rule.join: 'and' (default, all must match) or 'or' (any one). */
export function kpiRuleFor(card: { value: any; title?: string; row?: any }, rules?: KpiRule[]): KpiRule | undefined {
  if (!Array.isArray(rules)) return undefined
  for (const r of rules) {
    if (!r || (!r.bg && !r.color && !r.titleColor && !r.borderColor && !r.borderPos)) continue
    const conds = [r, ...(Array.isArray(r.more) ? r.more : [])]
    const ok = r.join === 'or' ? conds.some(c => kpiCondOk(card, c)) : conds.every(c => kpiCondOk(card, c))
    if (ok) return r
  }
  return undefined
}

export function kpiTitleCss(config: any, d: { size: number; weight: number; spacing: string; align: string; color: string }): Record<string, any> {
  const tc = config?.kpisTitleCase
  return {
    fontSize: config?.titleFontSize ?? d.size,
    fontWeight: config?.titleBold === true ? Math.max(d.weight, 700) : (config?.titleBold === false ? 500 : d.weight),
    fontStyle: config?.kpisTitleItalic ? 'italic' : 'normal',
    textTransform: tc === 'none' ? 'none' : tc === 'lower' ? 'lowercase' : tc === 'capitalize' ? 'capitalize' : 'uppercase',
    letterSpacing: config?.kpisTitleSpacing !== undefined && config?.kpisTitleSpacing !== '' && config?.kpisTitleSpacing !== null ? `${Number(config.kpisTitleSpacing)}px` : d.spacing,
    textAlign: config?.kpisTitleAlign || d.align,
    color: d.color,
  }
}

export function kpiBorderStyle(config: any, accent: string, rule?: { borderColor?: string; borderPos?: string }): Record<string, string> {
  const pos: string = rule?.borderPos || config?.kpisBorderPos || (config?.accentBorder === false ? 'none' : 'left')
  if (pos === 'none') return {}
  const w = Number(config?.kpisBorderWidth) || 3
  const v = `${w}px solid ${rule?.borderColor || config?.kpisBorderColor || accent}`
  if (pos === 'all') return { border: v }
  const side = { left: 'borderLeft', right: 'borderRight', top: 'borderTop', bottom: 'borderBottom' }[pos] || 'borderLeft'
  return { [side]: v }
}

export const KPIS_PALETTE = ['#0747bd','#1D9E75','#D85A30','#D4537E','#7F77DD','#BA7517','#639922','#E24B4A']

/** Indian-style number formatting, same rules as the dashboard KPI widget. */
export function kpiFmtNum(v: any, cfg: KpiCardsConfig): string {
  const n = parseFloat(String(v ?? 0)) || 0
  const dec = cfg?.decimals ?? (cfg?.format === 'decimal' ? 1 : 0)
  const comma = cfg?.commaSeparate !== false
  const fmt = (x: number, d: number) => comma
    ? x.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })
    : x.toFixed(d)
  // Math.abs on the threshold so a negative amount is shortened the same way as a positive one
  if (cfg?.format === 'lakh' || cfg?.format === 'lakhs') { const l = n / 100000;   return Math.abs(l)  >= 1 ? fmt(l,  Math.max(dec, 2)) + 'L'  : fmt(n, dec) }
  if (cfg?.format === 'crores')    { const cr = n / 10000000; return Math.abs(cr) >= 1 ? fmt(cr, Math.max(dec, 2)) + 'Cr' : fmt(n, dec) }
  if (cfg?.format === 'thousands') { const k = n / 1000;      return Math.abs(k)  >= 1 ? fmt(k,  Math.max(dec, 1)) + 'K'  : fmt(n, dec) }
  if (cfg?.format === 'auto') {
    if (Math.abs(n) >= 10000000) return fmt(n / 10000000, 2) + 'Cr'
    if (Math.abs(n) >= 100000)   return fmt(n / 100000, 2) + 'L'
    if (Math.abs(n) >= 1000)     return fmt(n / 1000, 1) + 'K'
    return fmt(n, dec)
  }
  if (cfg?.format === 'accounting') { const d = cfg?.decimals ?? 2; const t = fmt(Math.abs(n), d); return n < 0 ? '(' + t + ')' : t }
  if (cfg?.format === 'full')    return fmt(n, dec)
  if (cfg?.format === 'decimal') return fmt(n, Math.max(dec, 1))
  // plain number: whole numbers unless Decimals was set
  return dec > 0 ? fmt(n, dec) : fmt(Math.round(n), 0)
}

export interface KpiCard { title: string; value: any; sub?: any; delta?: any; color?: string; row: any }

/** SQL rows → the cards to draw. `data` is { rows, keys } or a plain array of rows. */
export function buildKpiCards(data: any, config: KpiCardsConfig | any): KpiCard[] {
  const rows: any[] = Array.isArray(data) ? data : (Array.isArray(data?.rows) ? data.rows : [])
  if (!rows.length) return []
  const keys: string[] = (data?.keys?.length ? data.keys : Object.keys(rows[0] ?? {})) as string[]
  if (!keys.length) return []
  const col = (name?: string) => name ? keys.find(k => k.toLowerCase() === String(name).trim().toLowerCase()) : undefined
  const mode = config?.kpisMode && config.kpisMode !== 'auto'
    ? config.kpisMode
    : (rows.length === 1 && keys.length > 2 ? 'column' : 'row')
  const pretty = (k: string) => k.replace(/[_.]+/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase())
  if (mode === 'column') {
    const r = rows[0]
    const skip = String(config?.kpisSkipCols ?? '').split(',').map((x: string) => x.trim().toLowerCase()).filter(Boolean)
    return keys.filter(k => !skip.includes(k.toLowerCase()))
      .map(k => ({ title: pretty(k), value: r[k], row: { ...r, label: pretty(k), value: r[k] } }))
  }
  const labelCol = col(config?.kpisLabelCol) ?? keys[0]
  const valueCol = col(config?.kpisValueCol)
    ?? keys.find(k => ['value','val','amount','qty','total','cnt','count'].includes(k.toLowerCase()))
    ?? keys[1] ?? keys[0]
  const subCol   = col(config?.kpisSubCol)
  const deltaCol = col(config?.kpisDeltaCol) ?? keys.find(k => ['delta','change'].includes(k.toLowerCase()))
  const colorCol = col(config?.kpisColorCol) ?? keys.find(k => ['color','colour'].includes(k.toLowerCase()))
  return rows.map(r => ({
    title: String(r[labelCol] ?? ''),
    value: r[valueCol],
    sub:   subCol   ? r[subCol]   : undefined,
    delta: deltaCol ? r[deltaCol] : undefined,
    color: colorCol ? (String(r[colorCol] ?? '') || undefined) : undefined,
    row: r,
  }))
}

/** The cards themselves — a responsive grid; `onRowClick` gets the card's source record. */
export function KpiCardsBody({ config, data, onRowClick }: { config: KpiCardsConfig | any; data: any; onRowClick?: (row: any) => void }) {
  const cards = buildKpiCards(data, config)
  if (!cards.length) {
    // Rows came back but nothing was drawn — almost always "Skip columns" holding every
    // column in Column mode. Say so instead of a bare "No data".
    const rowCount = Array.isArray(data) ? data.length : (Array.isArray(data?.rows) ? data.rows.length : 0)
    const msg = rowCount
      ? (String(config?.kpisSkipCols ?? '').trim()
          ? 'No cards — every column is listed in "Skip columns"'
          : 'No cards — check the Card mode and the column names')
      : 'No data'
    return <div style={{ fontSize: 12, color: rowCount ? '#b45309' : '#9ca3af', padding: 8 }}>{msg}</div>
  }
  const perRow = Number(config?.kpisPerRow) || 0
  const minW   = Number(config?.kpisMinWidth) || 150
  const gap    = Number(config?.kpisGap) || 10
  return (
    <div style={{ display: 'grid', gap,
      gridTemplateColumns: perRow > 0 ? `repeat(${perRow}, minmax(0, 1fr))` : `repeat(auto-fit, minmax(${minW}px, 1fr))` }}>
      {cards.map((c, i) => {
        const accent = c.color
          || (config?.kpisMultiColor ? KPIS_PALETTE[i % KPIS_PALETTE.length] : (config?.accentColor || config?.color || '#0747bd'))
        const v = c.value
        const rule = kpiRuleFor(c, config?.kpisRules)
        if (config?.kpisLayout === 'panel') {
          // Panel card: a header (title) over a coloured body of lines — label · value · % badge
          const lines: any[] = Array.isArray(config?.kpisLines) ? config.kpisLines : []
          const get = (r: any, n?: string) => { if (!n) return undefined; const k = Object.keys(r ?? {}).find(k => k.toLowerCase() === String(n).trim().toLowerCase()); return k ? r[k] : undefined }
          const bodyBg = rule?.bg || accent
          const bodyFg = rule?.color || config?.valueColor || '#ffffff'
          const headFg = rule?.titleColor || config?.titleColor || accent
          const tpos = config?.kpisTitlePos || 'top'
          const inside = tpos === 'inside'
          const titleEl = (
            <div key="t" title={c.title} style={{ ...kpiTitleCss(config, { size: 13, weight: 800, spacing: '.08em', align: 'center', color: inside ? bodyFg : headFg }),
              padding: inside ? '0 0 2px' : '7px 8px', background: inside ? undefined : (config?.kpisTitleBg || undefined), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {c.title}{config?.kpisHeaderArrow ? <span style={{ fontSize: '0.75em', marginLeft: 6 }}>▶</span> : null}
            </div>
          )
          const edge = rule?.borderColor || config?.kpisBorderColor || '#e5e7eb'
          return (
            <div key={i}
              onClick={onRowClick ? () => onRowClick({ ...c.row, item: c.title, label: c.title, value: v, val: v }) : undefined}
              style={{ background: config?.cardBg || '#fff', border: `1px solid ${edge}`, borderRadius: 8, overflow: 'hidden', minWidth: 0,
                display: 'flex', flexDirection: 'column', cursor: onRowClick ? 'pointer' : 'default' }}>
              {tpos === 'top' && titleEl}
              <div style={{ background: bodyBg, color: bodyFg, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                {inside && titleEl}
                {!lines.length && <div style={{ fontSize: 11, opacity: .85 }}>Add lines in the card settings</div>}
                {lines.map((ln: any, li: number) => {
                  const lv = get(c.row, ln.valueCol)
                  const pv = get(c.row, ln.pctCol)
                  const lNum = lv !== null && lv !== undefined && lv !== '' && /^-?[\d.,]+$/.test(String(lv).trim())
                  const hasPct = pv !== null && pv !== undefined && pv !== '' && isFinite(parseFloat(String(pv)))
                  return (
                    <div key={li} style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '2px 8px', minWidth: 0 }}>
                      <span style={{ fontSize: config?.subLabelFontSize ?? 10, fontWeight: 700, letterSpacing: '.04em', textTransform: 'uppercase', flex: '1 0 auto',
                        whiteSpace: 'nowrap' }}>{ln.label}</span>
                      <span style={{ fontSize: config?.valueFontSize ?? 15, fontWeight: 800, whiteSpace: 'nowrap' }}>
                        {lv === null || lv === undefined || lv === '' ? '--' : (lNum ? kpiFmtNum(lv, { ...config, decimals: ln.decimals ?? config?.decimals ?? 0 }) : String(lv))}
                      </span>
                      {hasPct && <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 7px', borderRadius: 10, background: config?.kpisBadgeBg || '#16a34a', color: '#fff', whiteSpace: 'nowrap' }}>
                        {parseFloat(String(pv)).toFixed(1)}%
                      </span>}
                    </div>
                  )
                })}
              </div>
              {tpos === 'bottom' && titleEl}
            </div>
          )
        }
        const isNum = v !== null && v !== undefined && v !== '' && /^-?[\d.,]+$/.test(String(v).trim())
        const hasDelta = !config?.hideDelta && c.delta !== null && c.delta !== undefined && c.delta !== ''
        const up = parseFloat(String(c.delta)) >= 0                       // arrow direction
        const good = config?.kpisDeltaInvert ? !up : up                   // colour: green = good
        const subIsNum = c.sub !== null && c.sub !== undefined && /^-?[\d.,]+$/.test(String(c.sub).trim())
        const subTxt = config?.kpisSubFormat && subIsNum ? kpiFmtNum(c.sub, config) : String(c.sub ?? '')
        const hasSub = !config?.hideSubLabel && c.sub !== null && c.sub !== undefined && String(c.sub) !== ''
        return (
          <div key={i}
            onClick={onRowClick ? () => onRowClick({ ...c.row, item: c.title, label: c.title, value: v, val: v }) : undefined}
            style={{ background: rule?.bg || config?.cardBg || '#fff', border: '1px solid #e8ecf5', borderRadius: 10,
              padding: '10px 12px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4,
              ...kpiBorderStyle(config, accent, rule),
              cursor: onRowClick ? 'pointer' : 'default' }}>
            <div title={c.title} style={{ ...kpiTitleCss(config, { size: 11, weight: 600, spacing: '.03em', align: 'left', color: rule?.titleColor || config?.titleColor || '#6b7280' }),
              order: config?.kpisTitlePos === 'bottom' ? 3 : 0, background: config?.kpisTitleBg || undefined,
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.title}</div>
            <div style={{ order: 1, fontSize: config?.valueFontSize ?? 22, fontWeight: 800, lineHeight: 1.15,
              color: rule?.color || config?.valueColor || '#0d1a3a', wordBreak: 'break-word' }}>
              {config?.prefix ? <span style={{ color: config?.prefixColor || undefined }}>{config.prefix}</span> : null}
              {v === null || v === undefined || v === '' ? '--' : (isNum ? kpiFmtNum(v, config) : String(v))}
              {config?.suffix ? <span style={{ color: config?.suffixColor || undefined }}>{config.suffix}</span> : null}
            </div>
            {(hasDelta || hasSub) && (
              <div style={{ order: 2, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                {hasDelta && (
                  <span style={{ fontSize: 10, fontWeight: 600, padding: '1px 6px', borderRadius: 10,
                    background: good ? '#dcfce7' : '#fee2e2', color: good ? '#16a34a' : '#dc2626' }}>
                    {up ? '▲' : '▼'} {Math.abs(parseFloat(String(c.delta))).toFixed(1)}%
                  </span>
                )}
                {hasSub && <span style={{ fontSize: config?.subLabelFontSize ?? 10, color: config?.subLabelColor || ((rule?.bg || config?.cardBg) ? (rule?.titleColor || config?.titleColor || '#6b7280') : '#9ca3af'), opacity: 0.9,
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{subTxt}</span>}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** A small spinner + text. Used for "Loading …" states on pages and cards. */
export function LoadingSpinner({ text, size = 18, pad = 14 }: { text?: string; size?: number; pad?: number }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: pad, color: '#6b7280', fontSize: 13 }}>
      <style>{'@keyframes css-spin{to{transform:rotate(360deg)}} @keyframes css-pulse{0%,100%{opacity:.55}50%{opacity:1}}'}</style>
      <span style={{ width: size, height: size, border: '2.5px solid #dbe3f5', borderTopColor: '#0747bd', borderRadius: '50%', display: 'inline-block', animation: 'css-spin .8s linear infinite' }} />
      {text ? <span>{text}</span> : null}
    </div>
  )
}

/** What the KPI cards show while their SQL is running: spinner (default), pulsing skeleton cards, or nothing. */
export function KpiLoading({ config }: { config: KpiCardsConfig | any }) {
  const mode = config?.kpisLoading || 'spinner'
  if (mode === 'none') return null
  if (mode === 'skeleton') {
    const perRow = Number(config?.kpisPerRow) || 0
    const minW = Number(config?.kpisMinWidth) || 150
    const gap = Number(config?.kpisGap) || 10
    const n = perRow > 0 ? perRow : 4
    return (
      <div style={{ display: 'grid', gap, gridTemplateColumns: perRow > 0 ? `repeat(${perRow}, minmax(0, 1fr))` : `repeat(auto-fit, minmax(${minW}px, 1fr))` }}>
        <style>{'@keyframes css-pulse{0%,100%{opacity:.55}50%{opacity:1}}'}</style>
        {Array.from({ length: n }).map((_, i) => (
          <div key={i} style={{ height: config?.kpisLayout === 'panel' ? 96 : 72, borderRadius: 10, background: '#eef1f8', border: '1px solid #e8ecf5', animation: 'css-pulse 1.2s ease-in-out infinite', animationDelay: `${i * 0.12}s` }} />
        ))}
      </div>
    )
  }
  return <LoadingSpinner text={config?.kpisLoadingText ?? 'Loading…'} />
}