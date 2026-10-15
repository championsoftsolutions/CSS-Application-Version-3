import { useId } from 'react'
// Product branding shown on every login design — change the product name here only.
export const PRODUCT_NAME  = 'NexGen'
export const PRODUCT_MAKER = 'Champion Soft Solutions'
export const PRODUCT_TAGLINE = 'Enterprise Power, Made Simple'

/** true when an (HTML) text has visible content — e.g. the company description from app settings */
export const hasText = (html?: string | null) =>
  !!String(html ?? '').replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').trim()

/** The NexGen tagline as a small line (under "Welcome to NexGen"). */
export function TaglineLine({ color = '#0d5eaa' }: { color?: string }) {
  return (
    <div className="css-nexgen-tagline" style={{ fontSize: 12, fontStyle: 'italic', fontWeight: 500, color, opacity: .9, margin: '2px 0 0', letterSpacing: '.2px', lineHeight: 1.3 }}>
      {PRODUCT_TAGLINE}
    </div>
  )
}

/** The "g" of NexGen, drawn after the NexGen logo artwork: a thick ring as the upper bowl with a
 *  GOLD GLOBE (white continents) inside, a diagonal ear at the top right, and a bold S-shaped tail
 *  below. The strokes take the wordmark colour (theme blue on light cards, white on dark bars).
 *  Vector; shifted down by its descender with position/top (the wordmark is a flex row). */
function GlobeG({ color }: { color: string }) {
  const id = useId().replace(/:/g, '')
  return (
    <svg viewBox="0 0 72 140" aria-hidden="true"
      style={{ height: '1.4em', width: '.72em', position: 'relative', top: '.4em', margin: '0 .01em', overflow: 'visible', flexShrink: 0, color }}>
      <defs>
        <radialGradient id={`gold${id}`} cx="40%" cy="35%" r="75%">
          <stop offset="0" stopColor="#ffe27a" /><stop offset=".6" stopColor="#f2c12e" /><stop offset="1" stopColor="#d9a514" />
        </radialGradient>
        <clipPath id={`clip${id}`}><circle cx="34" cy="48" r="18.5" /></clipPath>
      </defs>
      {/* ear */}
      <path d="M50 31 L63 18" stroke="currentColor" strokeWidth="15" strokeLinecap="butt" />
      {/* S-shaped tail */}
      <path d="M16 68 C 20 83, 33 86, 45 87 C 59 88.5, 66 97, 65 110 C 64 124, 49 130, 34 130 C 21 130, 11 126, 5 118"
        fill="none" stroke="currentColor" strokeWidth="15.5" strokeLinecap="butt" />
      {/* ring = upper bowl */}
      <circle cx="34" cy="48" r="24" fill="none" stroke="currentColor" strokeWidth="11" />
      {/* the globe: gold oceans, white land */}
      <circle cx="34" cy="48" r="18.5" fill={`url(#gold${id})`} />
      <g clipPath={`url(#clip${id})`} fill="#fff" transform="translate(34 48) scale(1.27) translate(-34 -48)">
        <path d="M24 38 c2 -2 6 -2 7 0 c1 2 -1 3 0 5 c1 2 3 3 2 6 c-1 3 -3 4 -4 7 c-1 2 -2 1 -2 -1 c0 -2 -2 -4 -2 -6 c0 -2 -2 -4 -2 -7 c0 -2 0 -3 1 -4z" />
        <path d="M36 37 c2 -2 6 -2 7 0 c1 2 0 3 1 4 c2 1 3 3 2 5 c-1 3 -2 4 -3 7 c-1 2 -3 3 -3 1 c-1 -2 0 -3 -1 -5 c-1 -2 -2 -2 -2 -5 c0 -2 0 -5 -1 -7z" />
        <path d="M43 35 c2 0 5 1 5 3 c0 2 -2 2 -4 1 c-2 -1 -2 -3 -1 -4z" />
      </g>
      <circle cx="34" cy="48" r="18.5" fill="none" stroke="#e0b21d" strokeWidth=".9" />
    </svg>
  )
}

/** The NexGen wordmark — "Nex" + the golden-globe G + "en". Use it wherever the name is DISPLAYED. */
export function NexGenWord({ color = '#0d5eaa', size = 18 }: { color?: string; size?: number | string }) {
  return (
    <span aria-label={PRODUCT_NAME} role="img" style={{ fontWeight: 800, fontSize: size, letterSpacing: '.3px', color, fontFamily: 'Poppins, Outfit, system-ui, sans-serif', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'baseline' }}>
      <span aria-hidden="true">Nex</span>
      <GlobeG color={color} />
      <span aria-hidden="true">en</span>
    </span>
  )
}

/** NexGen product mark: CSS logo · NexGen · "by Champion Soft Solutions". */
export function ProductMark({ accent = '#0d5eaa', onDark = false, size = 'md' }: { accent?: string; onDark?: boolean; size?: 'sm' | 'md' }) {
  const big = size === 'md'
  return (
    <div className="css-nexgen-mark" style={{ display: 'flex', alignItems: 'center', gap: big ? 11 : 8, minWidth: 0 }}>
      <img src="/app/css-logo.png" alt="" width={big ? 36 : 26} height={big ? 36 : 26}
        style={{ objectFit: 'contain', borderRadius: 6, background: onDark ? 'rgba(255,255,255,.92)' : 'transparent', padding: onDark ? 2 : 0, flexShrink: 0 }} />
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 7, flexWrap: 'wrap', minWidth: 0, lineHeight: 1.15 }}>
        <NexGenWord color={onDark ? '#fff' : accent} size={big ? 26 : 18} />
        <span style={{ fontSize: big ? 12.5 : 10.5, color: onDark ? 'rgba(255,255,255,.8)' : '#6b7280', whiteSpace: 'nowrap' }}>by {PRODUCT_MAKER}</span>
      </div>
    </div>
  )
}