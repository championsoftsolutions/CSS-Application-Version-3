import { useState, useEffect, useRef } from 'react'
import { useParams, useLocation } from 'react-router-dom'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuthStore } from '../store/auth'
import { appService } from '../services/AppService'
import type { LoginView } from './login/types'
import LoginDesign1 from './login/LoginDesign1'
import LoginDesign2 from './login/LoginDesign2'
import LoginDesign3 from './login/LoginDesign3'
import LoginDesign4 from './login/LoginDesign4'
import LoginDesign5 from './login/LoginDesign5'
import MfaStep, { type MfaChallenge } from './login/MfaStep'
import { PRODUCT_NAME } from './login/brand'

interface App { lable: string; label?: string; schema: string; status?: string }

export default function Login() {
  const params   = useParams<{ app?: string }>()
  const location = useLocation()
  // Read app from URL: /POS or ?app=POS
  const appFromUrl = (() => {
    const p = params.app || new URLSearchParams(location.search).get('app') || ''
    return p.trim()
  })()

  const [apps, setApps]               = useState<App[]>([])
  const [selectedApp, setSelectedApp] = useState(appFromUrl)
  // Switch Application (user menu) arrives with ?user=<name>: username filled in, cursor in the password box
  const userFromUrl = (new URLSearchParams(location.search).get('user') || '').trim()
  const [username, setUsername]       = useState(userFromUrl)
  // Switch Application (signed in from the user-menu popup): finish here without showing the form
  const [switching, setSwitching] = useState<string>(() => {
    try {
      const s = JSON.parse(sessionStorage.getItem('css-app-switch') || 'null')
      return s?.app && String(s.app).toLowerCase() === appFromUrl.toLowerCase() && s?.data?.token ? String(s.app) : ''
    } catch { return '' }
  })
  const [password, setPassword]       = useState('')
  const [loading, setLoading]         = useState(false)
  const [appsLoading, setAppsLoading] = useState(true)
  const [showPass, setShowPass]       = useState(false)
  const [focused, setFocused]         = useState<string | null>(null)
  const [licenseValid, setLicenseValid] = useState(false)
  const [licenseMsg, setLicenseMsg]     = useState('')
  const [profile, setProfile]           = useState(appService.profile)

  // ── Captcha (shown after credentials validate when user.captcha === 'T') ──
  const [captchaStep, setCaptchaStep]   = useState(false)
  // 2FA ('2FA for css-app' in css-admin → Users): authenticator step after the password
  const [mfa, setMfa] = useState<MfaChallenge | null>(null)
  // browser tab: "NexGen — Sign in"
  useEffect(() => { const prev = document.title; document.title = `${PRODUCT_NAME} — Sign in`; return () => { document.title = prev } }, [])
  useEffect(() => {
    if (!userFromUrl) return
    const t = setTimeout(() => { (document.querySelector('input[type="password"]') as HTMLInputElement | null)?.focus() }, 400)
    return () => clearTimeout(t)
  }, [])  // eslint-disable-line react-hooks/exhaustive-deps
  const [captchaCode, setCaptchaCode]   = useState('')
  const [captchaInput, setCaptchaInput] = useState('')
  const [captchaSeconds, setCaptchaSeconds] = useState(60)
  const pendingAuthRef = useRef<{ token: string; user: any; app: string } | null>(null)

  const genCaptcha = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'  // no 0/O/1/I to avoid confusion
    let s = ''
    for (let i = 0; i < 5; i++) s += chars[Math.floor(Math.random() * chars.length)]
    setCaptchaCode(s)
    setCaptchaInput('')
    setCaptchaSeconds(60)   // restart the 60s entry window
  }

  const handleCaptchaVerify = () => {
    if (captchaSeconds <= 0) {
      toast.error('Captcha expired'); genCaptcha(); return
    }
    if (captchaInput.trim().toUpperCase() !== captchaCode) {
      toast.error('Captcha does not match')
      genCaptcha()
      return
    }
    const pa = pendingAuthRef.current
    if (!pa) { setCaptchaStep(false); return }
    setAuth(pa.token, pa.user, pa.app)
    toast.success(`Welcome, ${pa.user.username}!`)
navigate('/home')
  }

  const primary   = profile?.theme?.light?.primary   || '#0d5eaa'

  const setAuth  = useAuthStore(s => s.setAuth)
  const navigate = useNavigate()

  // ── Load settings + apps on mount ────────────────────────────────────────
  useEffect(() => {
    appService.getSettings(appFromUrl || undefined).then(() => {
      // Switch Application: the password (+2FA) was checked in the popup — complete the sign-in
      // with the normal rules (time window, captcha, default page) and no visible form
      if (switching) {
        let hand: any = null
        try { hand = JSON.parse(sessionStorage.getItem('css-app-switch') || 'null') } catch { /* ignore */ }
        try { sessionStorage.removeItem('css-app-switch') } catch { /* ignore */ }   // single use
        if (hand?.data?.token) {
          appService.completeLogin(switching, hand.data).then(ok => {
            if (ok === true) { afterLogin(); setTimeout(() => setSwitching(''), 100) }   // captcha / time-window message → form shows
            else { toast.error(typeof ok === 'string' ? ok : 'Sign-in failed'); setSwitching('') }
          })
        } else setSwitching('')
      }
      const p = { ...appService.profile }
      setProfile(p)
      setLicenseValid(p.licence)
      setLicenseMsg(p.licenceMSG || '')
      // Apply form font/fontSize settings as CSS variables
      const formSettings = (p as any).form ?? (p as any).theme?.form
      if (formSettings) {
        if (formSettings.font) document.documentElement.style.setProperty('--css-form-font', formSettings.font)
        if (formSettings.fontSize) document.documentElement.style.setProperty('--css-form-fontsize', formSettings.fontSize)
        if (formSettings.color) document.documentElement.style.setProperty('--css-form-color', formSettings.color)
        if (formSettings.background) document.documentElement.style.setProperty('--css-form-bg', formSettings.background)
        // Text size → separate CSS variable (applied to labels)
        if (formSettings.textSize) {
          const sizeMap: Record<string, string> = { Small: '11px', Normal: '12px', Large: '14px' }
          const sz = sizeMap[formSettings.textSize]
          if (sz) document.documentElement.style.setProperty('--css-form-label-fontsize', sz)
        }
        // Text weight
        if (formSettings.fontWeight) {
          const weightMap: Record<string, string> = { Regular: '400', Bolder: '600', Boldest: '700' }
          const fw = weightMap[formSettings.fontWeight] ?? formSettings.fontWeight
          document.documentElement.style.setProperty('--css-form-fontweight', fw)
        }
      }
    })

    appService.getAppList()
      .then(({ apps: list, licError: err }) => {
        if (err) { setLicenseValid(false); setLicenseMsg(err); return }
        setApps(list)
        if (list.length === 1) setSelectedApp(list[0].lable)
        // Pre-select app from URL if it matches a known app
        if (appFromUrl) {
          const match = list.find((a: App) => a.lable.toLowerCase() === appFromUrl.toLowerCase())
          if (match) setSelectedApp(match.lable)
        }
      })
      .catch(() => toast.error('Could not load applications'))
      .finally(() => setAppsLoading(false))
  }, [])


  // ── Captcha 60s countdown ─────────────────────────────────────────────────
  useEffect(() => {
    if (!captchaStep) return
    const id = setInterval(() => setCaptchaSeconds(s => Math.max(0, s - 1)), 1000)
    return () => clearInterval(id)
  }, [captchaStep])

  // On expiry, abandon the captcha and return to the login (credentials) page
  useEffect(() => {
    if (captchaStep && captchaSeconds === 0) {
      toast.error('Captcha expired — please login again')
      pendingAuthRef.current = null
      setCaptchaStep(false)
      setCaptchaInput('')
      setPassword('')
    }
  }, [captchaSeconds, captchaStep])

  // ── Submit ────────────────────────────────────────────────────────────────
  /** After a verified login (password, or password + authenticator code): time window,
   *  captcha, then into the app. */
  const afterLogin = () => {
    // A colour picked on the login page becomes this application's theme (same key the
    // user-menu palette uses); the app's own default colour clears any saved theme.
    try {
      const picked = sessionStorage.getItem('css-login-accent-picked')
      if (picked && selectedApp) {
        const key = `css_theme_${selectedApp}`
        if (picked.toLowerCase() === String(primary).toLowerCase()) localStorage.removeItem(key)
        else localStorage.setItem(key, picked)
        sessionStorage.removeItem('css-login-accent-picked')
      }
    } catch { /* private mode */ }
    // ── Login time-window enforcement ─────────────────────────────────────
    const others: any = (appService.appProperties as any)?.others
    const vars: any = (appService.variables as any) ?? {}
    const toMin = (t: string) => {
      const [h, m] = String(t).split(':').map(Number)
      return (h || 0) * 60 + (m || 0)
    }
    const nowD = new Date()
    const cur  = nowD.getHours() * 60 + nowD.getMinutes()
    // start <= end → normal window; start > end → overnight window
    const inWindow = (s?: string, e?: string) => {
      const start = s ? toMin(s) : 0
      const end   = e ? toMin(e) : 24 * 60
      return start <= end ? (cur >= start && cur <= end) : (cur >= start || cur <= end)
    }
    const denyLogin = (s?: string, e?: string) => {
      appService.logout()
      toast.error(`Login is allowed only between ${s || '00:00'} and ${e || '23:59'}`)
      setLoading(false)
    }

    // Login Control — fixed window from Security settings.
    // Users with skiplogincontrol = 'T' bypass the time-window restriction.
    const skipLoginControl = String(vars.skiplogincontrol ?? '').trim().toUpperCase() === 'T'
    if (!skipLoginControl && others?.loginControl && (others.loginStartTime || others.loginEndTime)) {
      if (!inWindow(others.loginStartTime, others.loginEndTime)) {
        denyLogin(others.loginStartTime, others.loginEndTime)
        return
      }
    }

    const token = sessionStorage.getItem('css-app-token')!
    const user  = { username: appService.currentUser, ...appService.variables }
    const needCaptcha = String((appService.variables as any)?.captcha ?? '').trim().toUpperCase() === 'T'
    if (needCaptcha) {
      // Credentials are valid — require a captcha before entering the app.
      pendingAuthRef.current = { token, user, app: selectedApp }
      genCaptcha()
      setCaptchaStep(true)
      setLoading(false)
      return
    }
    setAuth(token, user, selectedApp)
    toast.success(`Welcome, ${appService.currentUser}!`)
    // Default page — navigate to specific form/report/cview/dashboard if set
    const dp = String((appService.variables as any)?.defaultpage ?? '').trim()
    if (dp) {
      const [type, ...rest] = dp.split(':')
      const name = rest.join(':').trim()
      const typeMap: Record<string, string> = { form: 'form', report: 'report', cview: 'cview', dashboard: 'dashboard' }
      if (name && typeMap[type?.toLowerCase()]) {
        navigate('/home', { state: { defaultPage: { type: type.toLowerCase(), name } } })
      } else {
        navigate('/home')
      }
    } else {
      navigate('/home')
    }
  }

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!licenseValid) return
    if (!selectedApp) { toast.error('Please select an application'); return }
    if (!username)    { toast.error('Username is required'); return }
    if (!password)    { toast.error('Password is required'); return }

    setLoading(true)
    try {
      const result = await appService.login(selectedApp, username, password)
      if (result === true) {
        afterLogin()
      } else if (result && typeof result === 'object' && 'mfa' in result) {
        // password OK — the authenticator code step comes next
        setMfa(result.mfa as MfaChallenge)
      } else {
        toast.error(typeof result === 'string' ? result : 'Login failed')
      }
    } catch (err: any) {
      toast.error(err.message || 'Login failed')
    } finally {
      setLoading(false)
    }
  }

  // Derived profile values
  const companyTitle = profile.companytitle      || 'CHAMPION SOFT SOLUTIONS'
  const companyDesc  = profile.companydescription || ''
  const logoPath     = profile.logoPath           || ''
  // Login page background: "loginBackgroundPath"; files that don't have it yet keep using
  // "backgroundPath" (which is the after-login layout background). "" = no image on the login page.
  const backgroundPath = (profile as any).loginBackgroundPath !== undefined
    ? String((profile as any).loginBackgroundPath || '')
    : String((profile as any).backgroundPath || '')
  const messages     = (profile.messages?.length   ? profile.messages : ['Welcome To CSS Application'])
    .map((m: string) => m.replace(/\{appname\}/gi, selectedApp || appFromUrl || ''))

  // ── Shared input style ────────────────────────────────────────────────────
  // ── Which look: app setting "loginDesign" (1–5); ?design=N previews one without changing it ──
  const DESIGNS = [1, 2, 3, 4, 5]
  const designFromUrl = Number(new URLSearchParams(location.search).get('design'))
  const designSetting = Number((profile as any)?.loginDesign)
  const design = DESIGNS.includes(designFromUrl) ? designFromUrl : DESIGNS.includes(designSetting) ? designSetting : 2

  const v: LoginView = {
    primary, secondary: profile?.theme?.light?.secondary || primary,
    companyTitle, companyDesc, logoPath, backgroundPath, messages, licenseValid, licenseMsg,
    apps, appsLoading, appFromUrl, selectedApp, setSelectedApp, username, setUsername, password, setPassword,
    showPass, setShowPass, focused, setFocused, loading,
    captchaStep, captchaCode, captchaInput, setCaptchaInput, captchaSeconds, genCaptcha, handleCaptchaVerify, handleSubmit,
  }

  // ── 2FA step (authenticator code) — overlay above any login design ─────────
  const mfaOverlay = mfa ? (
    <div role="dialog" aria-modal="true" aria-label="Two-factor authentication"
      style={{ position: 'fixed', inset: 0, zIndex: 5000, background: 'rgba(15,23,42,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <style>{'.css-mfa-card, .css-mfa-card *{box-sizing:border-box}'}</style>
      <div className="css-mfa-card" style={{
        width: 'min(420px, 100%)', maxHeight: '92vh', overflowY: 'auto', background: '#fff', borderRadius: 14, padding: '22px 22px 18px',
        boxShadow: '0 24px 60px rgba(0,0,0,.35)', color: '#111827',
        // theme variables MfaStep uses (shared with css-dev)
        ['--bg3' as any]: '#f3f4f6', ['--blue' as any]: primary, ['--border' as any]: '#e5e7eb',
        ['--font' as any]: 'inherit', ['--mono' as any]: "'JetBrains Mono', Consolas, monospace",
        ['--text' as any]: '#111827', ['--text2' as any]: '#4b5563', ['--text3' as any]: '#9ca3af',
      }}>
        <MfaStep
          challenge={mfa}
          onCancel={() => { setMfa(null); setLoading(false) }}
          onSuccess={async (data) => {
            setLoading(true)
            const ok = await appService.completeLogin(mfa.app, data)
            setMfa(null)
            if (ok === true) afterLogin()
            else { toast.error(typeof ok === 'string' ? ok : 'Login failed'); setLoading(false) }
          }}
        />
      </div>
    </div>
  ) : null
  if (switching) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'system-ui, sans-serif', color: '#4b5563', fontSize: 14 }}>
        Signing in to {switching}…
      </div>
    )
  }
  switch (design) {
    case 1:  return <>{<LoginDesign1 v={v} />}{mfaOverlay}</>
    case 3:  return <>{<LoginDesign3 v={v} />}{mfaOverlay}</>
    case 4:  return <>{<LoginDesign4 v={v} />}{mfaOverlay}</>
    case 5:  return <>{<LoginDesign5 v={v} />}{mfaOverlay}</>
    default: return <>{<LoginDesign2 v={v} />}{mfaOverlay}</>
  }
}