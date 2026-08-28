/**
 * apk-notif-client.js
 * ───────────────────
 * Injected into the css-app WebView (Android APK).
 * Polls /api/notifications/:app/apk every 30 seconds.
 * Fires AndroidNotification.show() for each pending notification.
 *
 * Works with:
 *   PostgreSQL, Oracle, MSSQL, MySQL  (all via the CSS notifications route)
 *
 * NO Firebase required — pure HTTP polling.
 *
 * How to use:
 *   1. Import in css-app/src/main.tsx:
 *        import './apk-notif-client'
 *   OR
 *   2. Add <script src="/apk-notif-client.js"></script> in index.html
 *
 * The script is a no-op in normal browsers — only activates when
 * AndroidNotification (the APK WebView JS bridge) is present.
 */

;(function () {
  'use strict'

  // ── Only run inside the APK WebView ─────────────────────────────────────────
  if (typeof window === 'undefined') return
  if (typeof window.AndroidNotification === 'undefined') return

  const POLL_MS    = 30_000        // poll every 30 seconds
  const MAX_NOTIFS = 5             // max shown per poll cycle

  // ── APK Secret ────────────────────────────────────────────────────────────────
  // Set this to the first 8 characters of JWT_SECRET in Server/.env
  // e.g. if JWT_SECRET=myverylongsecret → APK_SECRET = 'myverylo'
  var APK_SECRET = 'd3fss8Uv'   // ← EDIT THIS

  // Also supports passing via URL: /app/login?apk_secret=XXXXXXXX
  ;(function cacheSecret () {
    var fromUrl = new URLSearchParams(window.location.search).get('apk_secret')
               || new URLSearchParams(window.location.search).get('s')
    if (fromUrl && fromUrl.length > 0) {
      sessionStorage.setItem('_apk_secret', fromUrl)
    } else if (!sessionStorage.getItem('_apk_secret')) {
      sessionStorage.setItem('_apk_secret', APK_SECRET)
    }
  })()

  // ── Config ───────────────────────────────────────────────────────────────────
  function getConfig () {
    var css = window.__css || {}
    return {
      server:    window.location.origin,
      app:       css.app      || '',
      device:    css.username || '',
      appSecret: sessionStorage.getItem('_apk_secret') || APK_SECRET,
    }
  }

  // ── Token management ─────────────────────────────────────────────────────────
  let _token    = localStorage.getItem('_apk_notif_token')
  let _tokenApp = localStorage.getItem('_apk_notif_app')

  async function getToken (cfg) {
    // Re-use cached token if app matches
    if (_token && _tokenApp === cfg.app) return _token

    try {
      const url = `${cfg.server}/api/notifications/${encodeURIComponent(cfg.app)}/apk-token`
                + `?device=${encodeURIComponent(cfg.device)}`
                + `&secret=${encodeURIComponent(cfg.appSecret)}`
      const res  = await fetch(url)
      const data = await res.json()
      if (data.status && data.token) {
        _token    = data.token
        _tokenApp = cfg.app
        localStorage.setItem('_apk_notif_token', _token)
        localStorage.setItem('_apk_notif_app',   _tokenApp)
        console.log('[APK-notif] token obtained for device:', cfg.device)
        return _token
      }
    } catch (e) {
      console.warn('[APK-notif] token fetch failed:', e.message)
    }
    return null
  }

  // ── Poll for notifications ───────────────────────────────────────────────────
  async function poll () {
    const cfg = getConfig()
    if (!cfg.app || !cfg.device) return   // not logged in yet

    const token = await getToken(cfg)
    if (!token) return

    try {
      const url = `${cfg.server}/api/notifications/${encodeURIComponent(cfg.app)}/apk`
                + `?device=${encodeURIComponent(cfg.device)}`
                + `&token=${encodeURIComponent(token)}`
      const res  = await fetch(url)
      const data = await res.json()

      if (!data.status || !data.notifications?.length) return

      console.log(`[APK-notif] ${data.count} notification(s) received`)

      // Show each notification with a 2-second stagger
      data.notifications.slice(0, MAX_NOTIFS).forEach((n, i) => {
        setTimeout(() => {
          try {
            // AndroidNotification.show(title, message, delay_ms)
            window.AndroidNotification.show(
              n.title   || 'Notification',
              n.message || '',
              0
            )

            // If notification has a deep link — navigate after 3s
            if (n.url) {
              setTimeout(() => {
                window.location.href = n.url
              }, 3000)
            } else if (n.linktype === 'page' && n.linkvalue) {
              setTimeout(() => {
                window.location.hash = '#/' + n.linkvalue
              }, 3000)
            }

          } catch (e) {
            console.warn('[APK-notif] show() failed:', e.message)
          }
        }, i * 2000)
      })

    } catch (e) {
      // Token may have expired — clear and retry next poll
      if (e.message?.includes('401') || e.message?.includes('invalid')) {
        _token = null
        localStorage.removeItem('_apk_notif_token')
      }
      console.warn('[APK-notif] poll error:', e.message)
    }
  }

  // ── Start polling after login ─────────────────────────────────────────────────
  let _interval = null

  function startPolling () {
    if (_interval) return
    poll()   // immediate first poll
    _interval = setInterval(poll, POLL_MS)
    console.log('[APK-notif] polling started, interval=', POLL_MS, 'ms')
  }

  function stopPolling () {
    if (_interval) { clearInterval(_interval); _interval = null }
    console.log('[APK-notif] polling stopped')
  }

  // Listen for CSS login/logout events
  window.addEventListener('css:login',  startPolling)
  window.addEventListener('css:logout', stopPolling)

  // ── Key fix: poll when app comes to foreground (icon tap / app switch back) ──
  // When user taps the app icon, the WebView fires visibilitychange → visible.
  // This is the exact moment the badge was tapped — fire poll immediately.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      var cfg = getConfig()
      if (cfg.app && cfg.device) {
        console.log('[APK-notif] app foregrounded — polling now')
        poll()
      }
    }
  })

  // ── Start immediately on script load ─────────────────────────────────────────
  // Covers: page refresh, deep link navigation, app reopen.
  // Use a small delay so auth store hydration completes first (zustand persist).
  setTimeout(function () {
    var cfg = getConfig()
    if (cfg.app && cfg.device) {
      startPolling()
    } else {
      // Not logged in yet — wait for css:login event
      console.log('[APK-notif] waiting for login…')
    }
  }, 800)

  // Expose for manual control / debugging
  window.__apkNotif = { start: startPolling, stop: stopPolling, poll }

})()