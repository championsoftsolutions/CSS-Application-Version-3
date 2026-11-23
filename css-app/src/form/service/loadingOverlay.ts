/**
 * loadingOverlay — a full-screen "please wait" layer for form actions.
 *
 *  • Action option  : css-dev → Action → "Show loading" (+ message) — shown while
 *                     that action runs.
 *  • Script helpers : showLoading('Loading rates…') / hideLoading()
 *                     await withLoading('Saving…', async () => { … })
 *                     setLoadingText('Row 10 of 73')   setLoadingProgress(10, 73)
 *
 * Reference-counted: nested / back-to-back callers share one overlay. Showing waits
 * 150 ms (quick actions never flash it) and hiding waits 250 ms, so an action that
 * fires once per row (OnRowAdd during a Fill) keeps a single overlay up instead of
 * blinking. A safety timeout removes it if a script forgets hideLoading().
 */

const SHOW_DELAY_MS = 150
const HIDE_DELAY_MS = 250
const SAFETY_MS     = 120_000

let count = 0
let text = 'Please wait…'
let progress: { done: number; total: number } | null = null
let el: HTMLDivElement | null = null
let showTimer: ReturnType<typeof setTimeout> | null = null
let hideTimer: ReturnType<typeof setTimeout> | null = null
let safetyTimer: ReturnType<typeof setTimeout> | null = null

function primary(): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--css-primary').trim()
    if (v) return v
  } catch { /* ignore */ }
  return (window as any).__cssAppPrimary || '#0d5eaa'
}

function ensureStyle() {
  if (document.getElementById('css-loading-overlay-style')) return
  const st = document.createElement('style')
  st.id = 'css-loading-overlay-style'
  st.textContent = '@keyframes cssLoadSpin { to { transform: rotate(360deg) } }'
  document.head.appendChild(st)
}

function render() {
  if (!el) return
  const msg = el.querySelector('[data-msg]') as HTMLElement | null
  if (msg) msg.textContent = text
  const bar = el.querySelector('[data-bar]') as HTMLElement | null
  const track = el.querySelector('[data-track]') as HTMLElement | null
  const cnt = el.querySelector('[data-count]') as HTMLElement | null
  if (bar && track && cnt) {
    if (progress && progress.total > 0) {
      const pct = Math.max(0, Math.min(100, Math.round((progress.done / progress.total) * 100)))
      track.style.display = 'block'; cnt.style.display = 'block'
      bar.style.width = pct + '%'
      cnt.textContent = `${progress.done} / ${progress.total}`
    } else {
      track.style.display = 'none'; cnt.style.display = 'none'
    }
  }
}

function mount() {
  if (el || typeof document === 'undefined') return
  ensureStyle()
  const p = primary()
  el = document.createElement('div')
  el.setAttribute('data-css-loading', '1')
  el.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(15,23,42,.28);display:flex;align-items:center;justify-content:center;font-family:Outfit,sans-serif;cursor:progress'
  el.innerHTML = `
    <div style="background:#fff;border-radius:12px;padding:20px 26px;min-width:240px;max-width:420px;box-shadow:0 10px 40px rgba(0,0,0,.22);display:flex;flex-direction:column;gap:10px;align-items:center">
      <div style="width:34px;height:34px;border-radius:50%;border:3px solid #e5e7eb;border-top-color:${p};animation:cssLoadSpin .8s linear infinite"></div>
      <div data-msg style="font-size:14px;font-weight:600;color:#1f2937;text-align:center"></div>
      <div data-track style="display:none;width:100%;height:6px;background:#e5e7eb;border-radius:99px;overflow:hidden">
        <div data-bar style="height:100%;width:0%;background:${p};transition:width .2s ease"></div>
      </div>
      <div data-count style="display:none;font-size:11px;color:#6b7280"></div>
    </div>`
  // swallow clicks/keys so the user cannot edit while the action runs
  el.addEventListener('mousedown', e => e.stopPropagation(), true)
  el.addEventListener('click', e => e.stopPropagation(), true)
  document.body.appendChild(el)
  render()
}

function unmount() {
  if (el) { el.remove(); el = null }
  progress = null
}

export function showLoading(message?: string): void {
  if (message) text = String(message)
  count++
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null }
  if (el) { render() }
  else if (!showTimer) {
    showTimer = setTimeout(() => { showTimer = null; if (count > 0) mount() }, SHOW_DELAY_MS)
  }
  if (safetyTimer) clearTimeout(safetyTimer)
  safetyTimer = setTimeout(() => { count = 0; if (showTimer) { clearTimeout(showTimer); showTimer = null } unmount() }, SAFETY_MS)
}

export function hideLoading(): void {
  if (count > 0) count--
  if (count > 0) return
  if (showTimer) { clearTimeout(showTimer); showTimer = null }   // never shown — nothing to hide
  if (hideTimer) clearTimeout(hideTimer)
  hideTimer = setTimeout(() => {
    hideTimer = null
    if (count === 0) {
      unmount()
      text = 'Please wait…'
      if (safetyTimer) { clearTimeout(safetyTimer); safetyTimer = null }
    }
  }, HIDE_DELAY_MS)
}

export async function withLoading<T>(message: string | undefined, fn: () => Promise<T> | T): Promise<T> {
  showLoading(message)
  try { return await fn() }
  finally { hideLoading() }
}

export function setLoadingText(message: string): void {
  text = String(message ?? '')
  render()
}

export function setLoadingProgress(done: number, total: number, message?: string): void {
  progress = { done: Number(done) || 0, total: Number(total) || 0 }
  if (message) text = String(message)
  render()
}
