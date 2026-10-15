import { useEffect, useRef } from 'react'

/**
 * OS / browser notification for the idle-logout warning.
 *
 * The in-page dialog is invisible when the user is in another tab or app, so
 * when the warning starts and this page is hidden / unfocused, a system
 * notification is shown. Clicking it focuses the tab and keeps the session.
 *
 * Needs a secure context: https:// or http://localhost. On plain http:// with a
 * LAN IP the Notification API is unavailable and this silently does nothing.
 */
const ASKED_KEY = 'css-dev-notif-asked'
const TAG       = 'css-dev-idle'   // same tag across tabs → one notification, not one per tab

const supported = () =>
  typeof window !== 'undefined' && 'Notification' in window && window.isSecureContext

/** Ask once, on the first click after login (Firefox/Safari require a user gesture). */
export function useAskNotificationPermission(enabled: boolean) {
  useEffect(() => {
    if (!enabled || !supported() || Notification.permission !== 'default') return
    try { if (localStorage.getItem(ASKED_KEY)) return } catch { /* ignore */ }
    const ask = () => {
      window.removeEventListener('pointerdown', ask, true)
      try { localStorage.setItem(ASKED_KEY, '1') } catch { /* ignore */ }
      Notification.requestPermission().catch(() => { /* denied / dismissed */ })
    }
    window.addEventListener('pointerdown', ask, true)
    return () => window.removeEventListener('pointerdown', ask, true)
  }, [enabled])
}

export function useIdleNotification(opts: {
  secondsLeft: number | null
  onStay: () => void
  appLabel?: string
}) {
  const { secondsLeft, onStay, appLabel = 'CSS Dev' } = opts
  const notifRef  = useRef<Notification | null>(null)
  const onStayRef = useRef(onStay)
  onStayRef.current = onStay
  const warning = secondsLeft !== null

  useEffect(() => {
    if (!warning) {
      // Activity resumed or logged out → remove the notification
      notifRef.current?.close()
      notifRef.current = null
      return
    }
    if (notifRef.current || !supported() || Notification.permission !== 'granted') return
    // Page visible and focused → the in-page dialog is enough
    if (document.visibilityState === 'visible' && document.hasFocus()) return
    try {
      const n = new Notification(`${appLabel} — session expiring`, {
        body: `No activity detected. You will be logged out in about ${secondsLeft} seconds. Click to stay signed in.`,
        tag: TAG,
        requireInteraction: true,   // stays until clicked/closed (Chrome, Edge)
      })
      n.onclick = () => {
        window.focus()
        onStayRef.current()
        n.close()
      }
      notifRef.current = n
    } catch { /* some mobile browsers only allow notifications via service worker */ }
    // secondsLeft intentionally not a dependency: show once per warning, not every second
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warning, appLabel])

  useEffect(() => () => { notifRef.current?.close() }, [])
}

/** One-off "you were logged out" notice, only if the user is away from the page. */
export function notifySessionExpired(appLabel = 'CSS Dev') {
  if (!supported() || Notification.permission !== 'granted') return
  if (document.visibilityState === 'visible' && document.hasFocus()) return
  try {
    const n = new Notification(`${appLabel} — logged out`, {
      body: 'Your session expired due to inactivity. Please sign in again.',
      tag: TAG,
    })
    n.onclick = () => { window.focus(); n.close() }
  } catch { /* ignore */ }
}