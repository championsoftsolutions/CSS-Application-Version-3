import { useState, useEffect, useRef } from 'react'
import { useParams, useLocation } from 'react-router-dom'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuthStore } from '../store/auth'
import { appService } from '../services/AppService'

interface App { lable: string; label?: string; schema: string; status?: string }

// ── Utility: generate a tint of a hex colour at opacity 0–1 ─────────────────
function tint(hex: string, opacity: number): string {
  return hex + Math.round(opacity * 255).toString(16).padStart(2, '0')
}

// ── Utility: lighten hex toward white by pct (0–1) ──────────────────────────
function lighten(hex: string, pct: number): string {
  const n = parseInt(hex.replace('#', ''), 16)
  const r = Math.round(((n >> 16) & 0xff) + (255 - ((n >> 16) & 0xff)) * pct)
  const g = Math.round(((n >>  8) & 0xff) + (255 - ((n >>  8) & 0xff)) * pct)
  const b = Math.round(( n        & 0xff) + (255 - ( n        & 0xff)) * pct)
  return `rgb(${r},${g},${b})`
}

// Matches Oracle getShadesOfColor(primary,25)[24] — very light tint of primary
function bgLight(primary: string): string { return lighten(primary, 0.90) }
// getShadesOfColor(primary,25)[23] — footer background
function bgFooter(primary: string): string { return lighten(primary, 0.88) }
// getShadesOfColor(primary,25)[19] — card background
function bgCard(primary: string): string { return lighten(primary, 0.72) }
// getShadesOfColor(primary,100)[25] — label colour
function labelColor(primary: string): string { return lighten(primary, 0.0) }

// ── Clip-path wave (exact from original Oracle LoginPage) ────────────────────
const WAVE_CLIP = `polygon(100% 0%, 0% 0% , 0% 85%, 1% 84.95%, 2% 84.8%, 3% 84.6%,
4% 84.3%, 5% 83.9%, 6% 83.45%, 7% 82.9%, 8% 82.25%, 9% 81.55%, 10% 80.8%,
11% 79.95%, 12% 79.05%, 13% 78.1%, 14% 77.1%, 15% 76.05%, 16% 75%, 17% 73.9%,
18% 72.8%, 19% 71.65%, 20% 70.5%, 21% 69.35%, 22% 68.2%, 23% 67.05%, 24% 65.9%,
25% 64.8%, 26% 63.75%, 27% 62.75%, 28% 61.75%, 29% 60.8%, 30% 59.9%, 31% 59.1%,
32% 58.35%, 33% 57.65%, 34% 57.05%, 35% 56.5%, 36% 56.05%, 37% 55.65%, 38% 55.35%,
39% 55.15%, 40% 55.05%, 41% 55%, 42% 55.05%, 43% 55.2%, 44% 55.45%, 45% 55.75%,
46% 56.15%, 47% 56.65%, 48% 57.2%, 49% 57.85%, 50% 58.55%, 51% 59.35%, 52% 60.2%,
53% 61.1%, 54% 62.05%, 55% 63.05%, 56% 64.1%, 57% 65.15%, 58% 66.3%, 59% 67.4%,
60% 68.55%, 61% 69.7%, 62% 70.85%, 63% 72%, 64% 73.15%, 65% 74.25%, 66% 75.35%,
67% 76.4%, 68% 77.45%, 69% 78.4%, 70% 79.35%, 71% 80.2%, 72% 81.05%, 73% 81.8%,
74% 82.45%, 75% 83.05%, 76% 83.6%, 77% 84.05%, 78% 84.4%, 79% 84.7%, 80% 84.85%,
81% 85%, 82% 85%, 83% 84.9%, 84% 84.75%, 85% 84.5%, 86% 84.2%, 87% 83.75%,
88% 83.25%, 89% 82.7%, 90% 82.05%, 91% 81.3%, 92% 80.5%, 93% 79.65%, 94% 78.75%,
95% 77.8%, 96% 76.8%, 97% 75.75%, 98% 74.65%, 99% 73.55%, 100% 72.4%)`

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
  const [username, setUsername]       = useState('')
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
  const secondary = profile?.theme?.light?.secondary || '#006F8E'

  const setAuth  = useAuthStore(s => s.setAuth)
  const navigate = useNavigate()
  const marqueeRef    = useRef<HTMLDivElement>(null)
  const marqueeWrapRef = useRef<HTMLDivElement>(null)

  // ── Load settings + apps on mount ────────────────────────────────────────
  useEffect(() => {
    appService.getSettings(appFromUrl || undefined).then(() => {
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

  // ── Marquee animation ─────────────────────────────────────────────────────
  useEffect(() => {
    const el  = marqueeRef.current
    const wrap = marqueeWrapRef.current
    if (!el || !wrap) return
    let pos = 0
    let id: number
    const tick = () => {
      pos -= 0.55
      if (pos < -(el.scrollWidth / 2)) pos = 0
      el.style.transform = `translateX(${pos}px)`
      id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [profile.messages])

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
  const messages     = (profile.messages?.length   ? profile.messages : ['Welcome To CSS Application'])
    .map((m: string) => m.replace(/\{appname\}/gi, selectedApp || appFromUrl || ''))

  // ── Shared input style ────────────────────────────────────────────────────
  const inputSty = (name: string): React.CSSProperties => ({
    width: '100%',
    padding: '6px 10px',
    border: `1px solid ${focused === name ? primary : '#d0d8e0'}`,
    borderRadius: 4,
    fontSize: 13,
    fontFamily: 'Poppins, Outfit, sans-serif',
    color: '#1a2a3a',
    background: '#fff',
    outline: 'none',
    boxShadow: focused === name ? `0 0 0 2px ${tint(primary, 0.18)}` : 'none',
    transition: 'border-color .15s, box-shadow .15s',
    boxSizing: 'border-box' as const,
    appearance: 'none' as const,
  })

  const labelSty: React.CSSProperties = {
    display: 'block',
    fontSize: 13,
    fontWeight: 500,
    color: labelColor(primary),
    fontFamily: 'Poppins, Outfit, sans-serif',
    letterSpacing: '0.08rem',
    marginBottom: 4,
  }

  return (
    <div style={{
      height: '100dvh',
      display: 'flex',
      flexDirection: 'column',
      fontFamily: 'Poppins, Outfit, sans-serif',
      background: bgLight(primary),
      overflow: 'hidden',
    }}>

      {/* ── Header bar ─────────────────────────────────────────────────────── */}
      <div style={{
        position: 'relative',
        padding: '10px 16px',
        clipPath: WAVE_CLIP,
        background: primary,
        display: 'flex',
        alignItems: 'flex-start',
        gap: 14,
        flexShrink: 0,
        minHeight: '15%',
        maxHeight: 120,
      }}>

        {/* Licence badge — moved below title on mobile */}
        <div style={{
          position: 'absolute',
          top: 10,
          right: 12,
          background: licenseValid ? '#2e7d32' : '#d32f2f',
          color: '#fff',
          padding: '3px 10px',
          borderRadius: 6,
          fontSize: 11,
          fontWeight: 700,
          letterSpacing: '0.5px',
          boxShadow: '0 2px 6px rgba(0,0,0,.22)',
          zIndex: 10,
          whiteSpace: 'nowrap',
        }}>
          {licenseValid ? 'LICENSED' : 'INVALID'}
        </div>

        {/* CSS Logo */}
        <div style={{
          borderRadius: 10,
          background: '#fff',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 4,
          flexShrink: 0,
          marginTop: 4,
        }}>
          <img src="/app/css-logo.png" alt="CSS Logo" width={40} height={40} style={{ objectFit: 'contain', borderRadius: 6 }} />
        </div>

        {/* Title */}
        <div style={{ display: 'flex', alignItems: 'center', height: '60%', overflow: 'hidden', paddingRight: 90 }}>
          <span style={{
            color: '#fff',
            fontWeight: 700,
            fontSize: 'clamp(11px, 3vw, 20px)',
            fontFamily: 'Poppins, Outfit, sans-serif',
            letterSpacing: '1px',
            overflow: 'hidden',
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical' as const,
          }}>
            CHAMPION SOFT SOLUTIONS
          </span>
        </div>
      </div>

      {/* ── Main content ───────────────────────────────────────────────────── */}
      <div style={{
        flex: 1,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        overflow: 'hidden',
        padding: '16px 24px',
        gap: 24,
      }}>

        {/* ── Left: brand area — hidden on mobile ── */}
        <div style={{
          flex: '14 1 0',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'flex-start',
          alignItems: 'center',
          padding: '24px 32px 0',
          gap: 12,
          overflow: 'hidden',
          minWidth: 0,
        }}
          className="css-login-brand"
        >
          {logoPath && (
            <img
              src={logoPath}
              alt={companyTitle}
              style={{ height: 120, maxWidth: 280, objectFit: 'contain' }}
              onError={e => (e.currentTarget.style.display = 'none')}
            />
          )}
          {licenseValid && (
            <p style={{
              color: '#2e7d32', fontWeight: 700, fontSize: 13,
              fontFamily: 'Poppins, sans-serif', letterSpacing: '2px', margin: 0,
            }}>
              This product is licensed
            </p>
          )}
          <h1 style={{
            color: primary, fontFamily: 'Poppins, Outfit, sans-serif',
            fontWeight: 800, fontSize: 'clamp(18px, 2vw, 28px)',
            letterSpacing: '3px', textAlign: 'center', margin: '4px 0 0',
          }}>
            {companyTitle}
          </h1>
          {companyDesc && (
            <div
              style={{ textAlign: 'center', maxWidth: 540 }}
              dangerouslySetInnerHTML={{ __html: companyDesc }}
            />
          )}
        </div>

        {/* ── Right: login card ── */}
        <div
          className="css-login-card-wrap"
          style={{
          flex: '10 1 0',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          minWidth: 0,
          marginTop: 50,
        }}>
          <div style={{
            position: 'relative',
            width: '100%',
            maxWidth: 320,
            height: 'min(420px, 72dvh)',
            background: bgCard(primary),
            boxShadow: '1px 1px 12px 3px rgba(0,0,0,0.24)',
            overflow: 'hidden',
          }}>

            {/* White arc top */}
            <div style={{
              background: '#fff',
              height: '14%',
              borderBottomLeftRadius: '100% 100%',
              borderBottomRightRadius: '100% 100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              position: 'relative',
              zIndex: 2,
            }}>
              <h2 style={{
                margin: 0, paddingTop: 10, color: primary,
                fontFamily: 'RobotoCondensed, Outfit, sans-serif',
                fontSize: '1.6rem', fontWeight: 700, letterSpacing: '0.2em',
              }}>
                LOGIN
              </h2>
            </div>

            {/* Form body */}
            <div style={{
              position: 'absolute', top: '10%', left: 0,
              width: '100%', height: '80%',
              padding: '8% 10%', zIndex: 1, overflowY: 'auto',
            }}>
              {licenseValid ? (
                <form onSubmit={e => { e.preventDefault(); captchaStep ? handleCaptchaVerify() : handleSubmit() }} noValidate>

                  {captchaStep ? (
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <label style={labelSty}>Captcha</label>
                        <span style={{
                          fontSize: 12, fontWeight: 700,
                          fontFamily: 'Poppins, Outfit, sans-serif',
                          color: captchaSeconds <= 10 ? '#d32f2f' : primary,
                        }}>
                          {`0:${String(captchaSeconds).padStart(2, '0')}`}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                        <div style={{
                          flex: 1, height: 40, borderRadius: 4,
                          background: `repeating-linear-gradient(45deg, ${tint(primary,0.10)}, ${tint(primary,0.10)} 6px, #fff 6px, #fff 12px)`,
                          border: `1px solid ${tint(primary,0.4)}`,
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          gap: 4, userSelect: 'none', overflow: 'hidden',
                        }}>
                          {captchaCode.split('').map((c, i) => (
                            <span key={i} style={{
                              fontFamily: 'Poppins, Outfit, sans-serif',
                              fontSize: 20, fontWeight: 800, color: primary,
                              transform: `rotate(${(i % 2 ? 1 : -1) * (6 + i * 2)}deg)`,
                              textShadow: '1px 1px 0 rgba(0,0,0,0.12)',
                              letterSpacing: '1px',
                            }}>{c}</span>
                          ))}
                        </div>
                        <button type="button" onClick={genCaptcha} title="Refresh captcha"
                          style={{
                            width: 36, height: 40, flexShrink: 0, borderRadius: 4,
                            border: `1px solid ${tint(primary,0.4)}`, background: '#fff',
                            color: primary, cursor: 'pointer', display: 'flex',
                            alignItems: 'center', justifyContent: 'center',
                          }}>
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
                            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M23 4v6h-6M1 20v-6h6" />
                            <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" />
                          </svg>
                        </button>
                      </div>
                      <input
                        type="text"
                        value={captchaInput}
                        onChange={e => setCaptchaInput(e.target.value)}
                        onFocus={() => setFocused('captcha')}
                        onBlur={() => setFocused(null)}
                        onKeyDown={e => e.key === 'Enter' && handleCaptchaVerify()}
                        placeholder="Enter the characters above"
                        autoComplete="off"
                        autoFocus
                        style={inputSty('captcha')}
                      />
                    </div>
                  ) : (
                  <>
                  {/* Application — hidden when pre-set from URL */}
                  <div style={{ marginBottom: 10 }}>
                    <label style={labelSty}>Application</label>
                    <div style={{ position: 'relative' }}>
                      <select
                        value={selectedApp}
                        onChange={e => setSelectedApp(e.target.value)}
                        onFocus={() => setFocused('app')}
                        onBlur={() => setFocused(null)}
                        disabled={appsLoading || !!(appFromUrl && selectedApp)}
                        required
                        style={{ ...inputSty('app'), paddingRight: 28, cursor: 'pointer' }}
                      >
                        <option value="">{appsLoading ? 'Loading…' : ''}</option>
                        {apps.map(a => (
                          <option key={a.lable} value={a.lable}>{a.lable}</option>
                        ))}
                      </select>
                      <span style={{
                        position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)',
                        pointerEvents: 'none', color: '#8aaabb', fontSize: 10,
                      }}>▼</span>
                    </div>
                  </div>

                  {/* Username */}
                  <div style={{ marginBottom: 10 }}>
                    <label style={labelSty}>Username</label>
                    <input
                      type="text"
                      value={username}
                      onChange={e => setUsername(e.target.value)}
                      onFocus={() => setFocused('user')}
                      onBlur={() => setFocused(null)}
                      autoComplete="username"
                      required
                      style={inputSty('user')}
                    />
                  </div>

                  {/* Password */}
                  <div style={{ marginBottom: 10 }}>
                    <label style={labelSty}>Password</label>
                    <div style={{ position: 'relative' }}>
                      <input
                        type={showPass ? 'text' : 'password'}
                        value={password}
                        onChange={e => setPassword(e.target.value)}
                        onFocus={() => setFocused('pass')}
                        onBlur={() => setFocused(null)}
                        onKeyDown={e => e.key === 'Enter' && handleSubmit()}
                        autoComplete="current-password"
                        required
                        style={{ ...inputSty('pass'), paddingRight: 32 }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass(s => !s)}
                        style={{
                          position: 'absolute', right: 7, top: '50%', transform: 'translateY(-50%)',
                          background: 'none', border: 'none', cursor: 'pointer',
                          color: '#8aaabb', fontSize: 13, padding: 2,
                          display: 'flex', alignItems: 'center',
                        }}
                      >
                        {showPass ? (
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                            <path d="M17.94 17.94A10 10 0 0112 20C5 20 1 12 1 12a18.45 18.45 0 015.06-5.94"/>
                            <path d="M9.9 4.24A9 9 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19"/>
                            <line x1="1" y1="1" x2="23" y2="23"/>
                          </svg>
                        ) : (
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                            <path d="M1 12S5 4 12 4s11 8 11 8-4 8-11 8S1 12 1 12z"/>
                            <circle cx="12" cy="12" r="3"/>
                          </svg>
                        )}
                      </button>
                    </div>
                  </div>
                  </>
                  )}

                </form>
              ) : (
                <div style={{
                  height: '100%', display: 'flex', alignItems: 'center',
                  justifyContent: 'center', textAlign: 'center',
                  color: '#1a2a3a', fontFamily: 'Poppins, sans-serif',
                  fontSize: 13, padding: '0 8px',
                }}>
                  {licenseMsg || 'Licence validation failed. Contact your administrator.'}
                </div>
              )}
            </div>

            {/* White arc bottom + Login button */}
            <div style={{
              position: 'absolute', bottom: 0, left: 1, width: '100%', height: '26%',
              background: '#fff', borderTopLeftRadius: '100% 100%',
              zIndex: 2, display: 'flex', alignItems: 'flex-end',
              justifyContent: 'flex-end', padding: 16,
            }}>
              <button
                type="button"
                onClick={captchaStep ? handleCaptchaVerify : handleSubmit}
                disabled={loading || appsLoading || !licenseValid}
                style={{
                  background: licenseValid ? primary : '#bbb',
                  color: '#fff', border: 'none', borderRadius: 4,
                  padding: '8px 28px', fontSize: 14, fontWeight: 600,
                  fontFamily: 'Poppins, Outfit, sans-serif',
                  cursor: (loading || !licenseValid) ? 'not-allowed' : 'pointer',
                  minWidth: 100,
                  boxShadow: licenseValid ? `0 2px 8px ${tint(primary, 0.5)}` : 'none',
                  transition: 'background .15s',
                  display: 'flex', alignItems: 'center', gap: 8,
                  opacity: (loading || !licenseValid) ? 0.7 : 1,
                }}
                onMouseEnter={e => {
                  if (licenseValid && !loading)
                    (e.currentTarget as HTMLElement).style.background = secondary
                }}
                onMouseLeave={e => {
                  if (licenseValid && !loading)
                    (e.currentTarget as HTMLElement).style.background = primary
                }}
              >
                {loading ? (
                  <>
                    <span style={{
                      display: 'inline-block', width: 12, height: 12,
                      border: '2px solid rgba(255,255,255,.3)',
                      borderTopColor: '#fff', borderRadius: '50%',
                      animation: 'csspin .65s linear infinite',
                    }} />
                    Logging in...
                  </>
                ) : captchaStep ? 'Verify' : 'Login'}
              </button>
            </div>

          </div>
        </div>
      </div>

      {/* ── Footer ─────────────────────────────────────────────────────────── */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        background: bgFooter(primary),
        overflow: 'hidden',
        padding: '0 12px',
        flexShrink: 0,
        height: 36,
        gap: 8,
      }}>
        <div ref={marqueeWrapRef} style={{
          overflow: 'hidden', position: 'relative', flex: 1, minWidth: 0,
          maskImage: 'linear-gradient(to right, transparent, black 10%, black 90%, transparent)',
          WebkitMaskImage: 'linear-gradient(to right, transparent, black 10%, black 90%, transparent)',
        }}>
          <div ref={marqueeRef} style={{ display: 'inline-flex', gap: 80, whiteSpace: 'nowrap' }}>
            {[...messages, ...messages].map((msg, i) => (
              <span key={i} style={{
                color: primary, fontWeight: 500, fontSize: 12,
                fontFamily: 'Poppins, Outfit, sans-serif',
                letterSpacing: '0.15em',
              }}>
                {msg}
              </span>
            ))}
          </div>
        </div>
        <div style={{ flexShrink: 0 }}>
          <span style={{
            color: lighten(primary, 0.05),
            fontFamily: 'Poppins, Outfit, sans-serif',
            whiteSpace: 'nowrap',
            fontSize: 'clamp(9px, 1.5vw, 12px)',
          }}>
            © 2024 Champion Soft Solutions
          </span>
        </div>
      </div>

      <style>{`
        @keyframes csspin { to { transform: rotate(360deg); } }
        select option { background: #fff; color: #1a2a3a; }
        input:-webkit-autofill {
          -webkit-box-shadow: 0 0 0 100px #fff inset;
          -webkit-text-fill-color: #1a2a3a;
        }
        /* Hide brand panel on mobile — only show login card */
        @media (max-width: 600px) {
          .css-login-brand { display: none !important; }
          .css-login-card-wrap { padding: 8px !important; }
        }
      `}</style>
    </div>
  )}