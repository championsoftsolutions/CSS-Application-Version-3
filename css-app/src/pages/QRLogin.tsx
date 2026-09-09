// ── QRLogin.tsx ──────────────────────────────────────────────────────────────
// Route: /app/qr/:app/:uname/:password
// Purpose: QR code scan → auto-login → Home (no login page shown)
// URL example: http://192.168.0.160:5175/app/qr/Garment/visitor/admin123

import { useEffect, useRef } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuthStore } from '../store/auth'
import { appService } from '../services/AppService'

export default function QRLogin() {
  const { app, uname, password } = useParams<{ app: string; uname: string; password: string }>()
  const navigate  = useNavigate()
  const setAuth   = useAuthStore(s => s.setAuth)
  const didLogin  = useRef(false)

  useEffect(() => {
    if (didLogin.current) return
    didLogin.current = true

    if (!app || !uname || !password) {
      toast.error('Invalid QR link')
      navigate('/login', { replace: true })
      return
    }

    ;(async () => {
      try {
        // Load app settings first (CSS variables, theme, form fonts, licence)
        await appService.getSettings(app)

        // QR login — bare fetch (no auth header needed, HMAC token is the credential)
        const res  = await fetch(`/api/app-users/${app}/qr/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: uname, token: password }),
        })
        const data = await res.json()

        if (data?.token) {
          // Mirror exact appService.login() variable setup
          appService.appName     = app
          appService.currentUser = data.user.username
          appService.isLogged    = true
          appService.loginTime   = new Date()
          appService.variables   = {
            ...(data.variables ?? {}),
            username:         data.user.username,
            userrole:         data.user.userrole,
            usergroup:        data.user.usergroup,
            appname:          app,
            permissions:      data.user.permissions ?? '*',
            groupKind:        data.user.groupKind   ?? 'admin',
            captcha:          data.user.captcha,
            sms:              data.user.sms,
            application:      data.user.application,
            loginsession:     data.user.loginsession,
            skiplogincontrol: data.user.skiplogincontrol,
            pwdchgdt:         data.user.pwdchgdt,
            chat:             data.user.chat,
            chatbot:          data.user.chatbot,
            build:            data.user.build,
            debug:            data.user.debug,
          }
          sessionStorage.setItem('css-app-token',  data.token)
          sessionStorage.setItem('css-app-appname', app)
          localStorage.setItem('appName',           app)

          // Load application variables (appProperties) — same as normal login
          await appService.loadApplication()

          const token = data.token
          const user  = { username: appService.currentUser, ...appService.variables, _isQRLogin: true }
          setAuth(token, user, app, true)  // QR login — hide chat/notifications/chatbot
          // Default page navigation
          const dp = String((appService.variables as any)?.defaultpage ?? data.user?.defaultpage ?? '').trim()
          if (dp) {
            const [type, ...rest] = dp.split(':')
            const name = rest.join(':').trim()
            const typeMap: Record<string, string> = { form: 'form', report: 'report', cview: 'cview', dashboard: 'dashboard' }
            if (name && typeMap[type?.toLowerCase()]) {
              navigate('/home', { replace: true, state: { defaultPage: { type: type.toLowerCase(), name } } })
            } else {
              navigate('/home', { replace: true })
            }
          } else {
            navigate('/home', { replace: true })
          }
        } else {
          toast.error('QR Login failed')
          navigate('/login', { replace: true })
        }
      } catch (err: any) {
        toast.error(err.message || 'QR Login failed')
        navigate('/login', { replace: true })
      }
    })()
  }, [])

  // Brief loading screen while auto-login runs
  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      height: '100vh', flexDirection: 'column', gap: 16,
      background: '#f8fafc', fontFamily: 'inherit',
    }}>
      <div style={{
        width: 40, height: 40, borderRadius: '50%',
        border: '4px solid #e2e8f0', borderTopColor: '#0d5eaa',
        animation: 'spin 0.8s linear infinite',
      }} />
      <span style={{ fontSize: 14, color: '#64748b' }}>Signing in…</span>
      <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  )
}