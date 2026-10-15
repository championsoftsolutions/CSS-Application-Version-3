import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Idle-session auto logout for css-dev.
 *
 * - Activity = mouse / key / wheel / touch / scroll (capture phase, so Monaco
 *   editor keystrokes count too). Throttled to one write every 5 s.
 * - Last activity is kept in localStorage, so every open css-dev tab shares one
 *   idle clock: working in tab A keeps tab B alive; logout in one tab logs out all.
 * - Survives reload / browser close: reopening after the limit logs out at once.
 * - Shows a countdown warning for the last `warnMs` before logout.
 */
export const IDLE_ACTIVITY_KEY = 'css-dev-last-activity'

const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const
const WRITE_THROTTLE_MS = 5_000
const CHECK_INTERVAL_MS = 1_000

export function markActivityNow() {
  try { localStorage.setItem(IDLE_ACTIVITY_KEY, String(Date.now())) } catch { /* private mode */ }
}
export function clearActivity() {
  try { localStorage.removeItem(IDLE_ACTIVITY_KEY) } catch { /* ignore */ }
}
function readLastActivity(): number | null {
  try {
    const v = Number(localStorage.getItem(IDLE_ACTIVITY_KEY))
    return Number.isFinite(v) && v > 0 ? v : null
  } catch { return null }
}

export function useIdleLogout(opts: {
  enabled: boolean
  timeoutMs?: number
  warnMs?: number
  onTimeout: () => void
}) {
  const { enabled, timeoutMs = 30 * 60_000, warnMs = 60_000, onTimeout } = opts
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null)
  const lastWriteRef   = useRef(0)
  const firedRef       = useRef(false)
  const onTimeoutRef   = useRef(onTimeout)
  onTimeoutRef.current = onTimeout

  const touch = useCallback(() => {
    const now = Date.now()
    if (now - lastWriteRef.current < WRITE_THROTTLE_MS) return
    lastWriteRef.current = now
    markActivityNow()
  }, [])

  /** "Stay signed in" button — force-write even inside the throttle window. */
  const stayActive = useCallback(() => {
    lastWriteRef.current = Date.now()
    markActivityNow()
    setSecondsLeft(null)
  }, [])

  useEffect(() => {
    if (!enabled) { setSecondsLeft(null); return }
    firedRef.current = false

    // First mount: no stored time yet (fresh login) → start the clock now.
    if (readLastActivity() === null) markActivityNow()

    const fire = () => {
      if (firedRef.current) return
      firedRef.current = true
      setSecondsLeft(null)
      onTimeoutRef.current()
    }
    const check = () => {
      const last = readLastActivity()
      // Key removed while this tab is still logged in → another tab logged out.
      if (last === null) { fire(); return }
      const idle = Date.now() - last
      if (idle >= timeoutMs) { fire(); return }
      const left = timeoutMs - idle
      setSecondsLeft(left <= warnMs ? Math.ceil(left / 1000) : null)
    }

    check()   // immediate: catches "reopened after 30 min"
    const timer = window.setInterval(check, CHECK_INTERVAL_MS)
    for (const ev of ACTIVITY_EVENTS) window.addEventListener(ev, touch, { capture: true, passive: true })
    // Tab comes back to front → check at once (timers are throttled in background tabs)
    const onVis = () => { if (document.visibilityState === 'visible') check() }
    document.addEventListener('visibilitychange', onVis)
    // Other tab changed the idle clock → re-check now (updates / hides the warning)
    const onStorage = (e: StorageEvent) => { if (e.key === IDLE_ACTIVITY_KEY) check() }
    window.addEventListener('storage', onStorage)

    return () => {
      window.clearInterval(timer)
      for (const ev of ACTIVITY_EVENTS) window.removeEventListener(ev, touch, { capture: true } as any)
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('storage', onStorage)
    }
  }, [enabled, timeoutMs, warnMs, touch])

  return { secondsLeft, stayActive }
}