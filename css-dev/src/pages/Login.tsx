import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { getApps, loginApp, redeemDevHandoff } from '../api'
import { useAuthStore } from '../store/auth'
import CSSLogo from '../components/CSSLogo'
import { NexGenWord, PRODUCT_MAKER, PRODUCT_TAGLINE } from '../components/NexGenBrand'
import MfaStep, { type MfaChallenge } from './MfaStep'

interface App { lable: string; schema: string; status: string }
interface LicenceError { message: string; clientName?: string }

export default function Login() {
  const [apps, setApps]                 = useState<App[]>([])
  const [selectedApp, setSelectedApp]   = useState('')
  const [username, setUsername]         = useState('')
  const [password, setPassword]         = useState('')
  const [loading, setLoading]           = useState(false)
  const [appsLoading, setAppsLoading]   = useState(true)
  const [showPass, setShowPass]         = useState(false)
  const [focused, setFocused]           = useState<string | null>(null)
  const [licenceError, setLicenceError] = useState<LicenceError | null>(null)
  const [clientName, setClientName]         = useState<string | null>(null)
  const setAuth  = useAuthStore(s => s.setAuth)
  const [mfa, setMfa] = useState<MfaChallenge | null>(null)
  const navigate = useNavigate()

  // Opened from css-app "Developer Mode": ?handoff=<one-time code>&app=<app> → signed in directly
  const handoffDone = useRef(false)
  const [handoffBusy, setHandoffBusy] = useState(() => new URLSearchParams(window.location.search).has('handoff'))
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const code = q.get('handoff'), hApp = q.get('app')
    if (!code || !hApp || handoffDone.current) return
    handoffDone.current = true
    window.history.replaceState(null, '', window.location.pathname)   // the code is single-use; drop it from the address bar
    redeemDevHandoff(hApp, code)
      .then(({ data }) => {
        setAuth(data.token, data.user, data.app || hApp)
        toast.success(`Welcome, ${data.user?.username ?? ''}!`)
        navigate('/home')
      })
      .catch((e: any) => { toast.error(e?.response?.data?.message || 'Developer Mode link has expired — sign in normally.'); setHandoffBusy(false) })
  }, [])  // eslint-disable-line react-hooks/exhaustive-deps
  const canvasRef = useRef<HTMLCanvasElement>(null)

  // Load apps — detect licence failure
  useEffect(() => {
    getApps()
      .then(({ data }) => {
        if (data.status === false) {
          setLicenceError({
            message:    data.message   || 'Licence validation failed',
            clientName: data.licData?.clientName,
          })
          return
        }
        const appList = data.apps || []
        setApps(appList)
        setClientName(appList[0]?.licData?.clientName || null)
        if (appList.length === 1) setSelectedApp(appList[0].lable)
      })
      .catch(() => toast.error('Could not load applications'))
      .finally(() => setAppsLoading(false))
  }, [])

  // Animated particle canvas
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const resize = () => {
      canvas.width  = canvas.offsetWidth
      canvas.height = canvas.offsetHeight
    }
    resize()
    window.addEventListener('resize', resize)

    const particles = Array.from({ length: 40 }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      vx: (Math.random() - .5) * .4,
      vy: (Math.random() - .5) * .4,
      r: Math.random() * 1.5 + .5,
      alpha: Math.random() * .4 + .1,
      color: Math.random() > .5 ? '#0747bd' : '#ca0c45',
    }))

    let animId: number
    const draw = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      particles.forEach(p => {
        p.x += p.vx; p.y += p.vy
        if (p.x < 0) p.x = canvas.width
        if (p.x > canvas.width) p.x = 0
        if (p.y < 0) p.y = canvas.height
        if (p.y > canvas.height) p.y = 0

        particles.forEach(q => {
          const dx = p.x - q.x, dy = p.y - q.y
          const dist = Math.sqrt(dx * dx + dy * dy)
          if (dist < 100) {
            ctx.beginPath()
            ctx.moveTo(p.x, p.y)
            ctx.lineTo(q.x, q.y)
            ctx.strokeStyle = `rgba(7,71,189,${.08 * (1 - dist / 100)})`
            ctx.lineWidth = .5
            ctx.stroke()
          }
        })

        ctx.beginPath()
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
        ctx.fillStyle = p.color + Math.round(p.alpha * 255).toString(16).padStart(2, '0')
        ctx.fill()
      })
      animId = requestAnimationFrame(draw)
    }
    draw()

    return () => {
      window.removeEventListener('resize', resize)
      cancelAnimationFrame(animId)
    }
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (licenceError) return
    if (!selectedApp) { toast.error('Please select an application'); return }
    if (!username)    { toast.error('Username is required'); return }
    if (!password)    { toast.error('Password is required'); return }

    setLoading(true)
    try {
      const { data } = await loginApp(selectedApp, username, password)
      // Password OK → server asks for the second factor (no token yet)
      if (data?.mfaRequired) {
        setMfa({ app: selectedApp, username: data.user?.username ?? username, stage: data.mfaStage, mfaToken: data.mfaToken })
        setPassword('')
        return
      }
      setAuth(data.token, data.user, selectedApp)
      toast.success(`Welcome, ${data.user.username}!`)
      navigate('/home')
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Invalid credentials')
    } finally {
      setLoading(false)
    }
  }

  const lockedStyle: React.CSSProperties = {
    background: 'rgba(202,12,69,.04)',
    border: '1.5px solid rgba(202,12,69,.2)',
    boxShadow: 'none',
    color: 'var(--text3)',
    borderRadius: 10, padding: '13px 16px',
    width: '100%', outline: 'none',
    fontFamily: 'var(--font)', fontSize: 14,
    cursor: 'not-allowed', opacity: 0.55,
  }

  const inputStyle = (name: string): React.CSSProperties => ({
    background: focused === name ? 'var(--bg4)' : 'var(--bg3)',
    border: `1.5px solid ${focused === name ? 'var(--blue)' : 'var(--border)'}`,
    boxShadow: focused === name ? '0 0 0 3px var(--blue-dim)' : 'none',
    color: 'var(--text)', borderRadius: 10, padding: '13px 16px',
    width: '100%', outline: 'none', fontFamily: 'var(--font)',
    fontSize: 14, transition: 'all .2s',
  })

  const LockedBadge = () => (
    <span style={{
      fontSize: 9, fontWeight: 600, color: '#ca0c45',
      fontFamily: 'var(--mono)', padding: '1px 6px',
      borderRadius: 3, letterSpacing: '0.05em',
      background: 'rgba(202,12,69,.12)',
      border: '1px solid rgba(202,12,69,.25)',
    }}>LOCKED</span>
  )

  if (handoffBusy) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--font, system-ui)', color: 'var(--text2, #4b5563)', fontSize: 14 }}>
        Signing in from css-app…
      </div>
    )
  }

  // Light theme for the login page only: the app's CSS variables are the dark theme, so the login page
  // sets its own values here (MfaStep inside inherits them too)
  const lightTheme = {
    '--text': '#0f172a', '--text2': '#475569', '--text3': '#64748b',
    '--bg2': '#ffffff', '--bg3': '#f8fafc', '--bg4': '#ffffff',
    '--border': '#d9dfeb', '--blue-dim': 'rgba(7,71,189,.12)',
    colorScheme: 'light',
  } as React.CSSProperties

  return (
    <div style={{ ...lightTheme, display: 'flex', minHeight: '100vh', background: 'var(--bglogin)', color: 'var(--text)' }}>

      {/* ── Left brand panel ───────────────────────────────────────────── */}
      <div className="login-brand" style={{
        flex: 1, position: 'relative', overflow: 'hidden',
        background: 'linear-gradient(160deg, #f7f9fd 0%, #e6ecf8 100%)',
        display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center',
        borderRight: '1px solid var(--border)',
      }}>
        <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
        <div style={{
          position: 'absolute', inset: 0,
          background: 'radial-gradient(ellipse at 30% 50%, rgba(7,71,189,.08) 0%, transparent 70%)',
          pointerEvents: 'none',
        }} />
        <div style={{
          position: 'absolute', inset: 0,
          background: 'radial-gradient(ellipse at 70% 60%, rgba(202,12,69,.06) 0%, transparent 60%)',
          pointerEvents: 'none',
        }} />

        <div style={{ position: 'relative', textAlign: 'center', padding: '40px' }}>
          <div style={{
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            marginBottom: 32, animation: 'float 5s ease-in-out infinite',
          }}>
            <CSSLogo size={100} />
          </div>

          {/* NexGen wordmark (same artwork as css-app) */}
          <div style={{ marginBottom: 22 }}>
            <NexGenWord color="#0d5eaa" size={46} />
          </div>
          <div style={{ fontSize: 14, color: 'var(--text2)', marginBottom: 4 }}>
            by <span style={{ fontWeight: 700, color: 'var(--text)' }}>{PRODUCT_MAKER}</span>
          </div>
          <div style={{ fontSize: 13, fontStyle: 'italic', color: '#0d5eaa', opacity: .85, marginBottom: 40 }}>
            {PRODUCT_TAGLINE}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}>
            {[
              { icon: '⬡', label: 'Multi-Application', color: '#0747bd' },
              { icon: '◈', label: 'Role-Based Access',  color: '#ca0c45' },
              { icon: '◇', label: 'Real-time Data',     color: '#0747bd' },
            ].map((f, i) => (
              <div key={i} style={{
                display: 'flex', alignItems: 'center', gap: 10,
                padding: '8px 18px', borderRadius: 100,
                background: 'var(--bg2)', border: '1px solid var(--border)',
                boxShadow: '0 1px 2px rgba(15,23,42,.06)',
                fontSize: 12, color: 'var(--text2)',
                animation: `fadeUp .5s ease ${i * .1 + .3}s both`,
              }}>
                <span style={{ color: f.color, fontSize: 14 }}>{f.icon}</span>
                {f.label}
              </div>
            ))}
          </div>
        </div>

        <div style={{
          position: 'absolute', bottom: 24,
          fontFamily: 'var(--mono)', fontSize: 10,
          color: 'var(--text3)', letterSpacing: '0.1em',
        }}>
          CSS WEB Dev  v3.1
        </div>
      </div>

      {/* ── Right login panel ──────────────────────────────────────────── */}
      <div className="login-panel" style={{
        width: 460, maxWidth: '100%', display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center',
        padding: '40px 48px', background: '#ffffff',
        boxShadow: '-1px 0 0 var(--border), -12px 0 32px rgba(15,23,42,.04)',
      }}>
        <div style={{ width: '100%', animation: 'fadeUp .5s ease .1s both' }}>

          {/* Header */}
          <div style={{ marginBottom: 28 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 }}>
              <CSSLogo size={28} />
              <span style={{
                fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--text3)',
                letterSpacing: '0.12em', textTransform: 'uppercase',
              }}>
                CSS Developer Studio
              </span>
            </div>
            <h1 style={{ fontWeight: 800, fontSize: 28, letterSpacing: '-0.5px', color: 'var(--text)' }}>
              Sign in
            </h1>
            <p style={{ color: 'var(--text2)', marginTop: 6, fontSize: 13 }}>
              Select your application and enter your credentials
            </p>
          </div>

          {/* ── Licensed-to banner ───────────────────────────────────────── */}
          {clientName && !licenceError && (
            <div style={{
              marginBottom: 20, borderRadius: 8, overflow: 'hidden',
              border: '1px solid rgba(22,163,74,.3)',
              animation: 'fadeUp .3s ease both',
            }}>
              <div style={{ height: 2, background: 'linear-gradient(90deg, #16a34a, #22c55e)' }} />
              <div style={{
                padding: '10px 14px',
                background: 'rgba(22,163,74,.06)',
                display: 'flex', alignItems: 'center', gap: 10,
              }}>
                <div style={{
                  width: 22, height: 22, borderRadius: 5, flexShrink: 0,
                  background: 'rgba(22,163,74,.15)', border: '1px solid rgba(22,163,74,.3)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 11, color: '#16a34a',
                }}>✓</div>
                <div style={{ fontSize: 12, color: 'var(--text2)', lineHeight: 1.5 }}>
                  <span style={{ color: 'var(--text3)' }}>This product is licensed to </span>
                  <br/>
                  <span style={{ fontWeight: 700, color: '#16a34a' }}>{clientName}</span>
                </div>
              </div>
            </div>
          )}

          {/* ── Licence error banner ──────────────────────────────────── */}
          {licenceError && (
            <div style={{
              marginBottom: 24, borderRadius: 10, overflow: 'hidden',
              border: '1px solid rgba(202,12,69,.3)',
              animation: 'fadeUp .3s ease both',
            }}>
              {/* top accent strip */}
              <div style={{ height: 3, background: 'linear-gradient(90deg, #ca0c45, #e8305a)' }} />

              <div style={{ padding: '14px 16px', background: 'rgba(202,12,69,.06)' }}>

                {/* Title row */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                  <div style={{
                    width: 28, height: 28, borderRadius: 7, flexShrink: 0,
                    background: 'rgba(202,12,69,.15)', border: '1px solid rgba(202,12,69,.3)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 13, color: '#ca0c45', fontWeight: 700,
                  }}>✕</div>
                  <span style={{ fontWeight: 700, fontSize: 13, color: '#ca0c45' }}>
                    Licence Validation Failed
                  </span>
                </div>

                {/* Error message */}
                <div style={{
                  fontSize: 12, color: 'var(--text2)', fontFamily: 'var(--mono)',
                  lineHeight: 1.6, padding: '8px 10px', borderRadius: 6,
                  background: 'rgba(202,12,69,.04)', border: '1px solid rgba(202,12,69,.15)',
                  wordBreak: 'break-word',
                }}>
                  {licenceError.message}
                </div>

                {/* Client name */}
                {licenceError.clientName && (
                  <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--mono)' }}>
                    Client: <span style={{ color: 'var(--text2)' }}>{licenceError.clientName}</span>
                  </div>
                )}

                {/* Contact hint */}
                <div style={{ marginTop: 8, fontSize: 11, color: 'rgba(202,12,69,.7)' }}>
                  Contact Champion Soft Solutions to resolve this issue.
                </div>
              </div>
            </div>
          )}

          {mfa ? (
            <MfaStep
              challenge={mfa}
              onCancel={() => setMfa(null)}
              onSuccess={(data) => {
                setAuth(data.token, data.user, data.app || mfa.app)
                setMfa(null)
                toast.success(`Welcome, ${data.user?.username ?? mfa.username}!`)
                navigate('/home')
              }}
            />
          ) : (
          <form onSubmit={handleSubmit}>

            {/* Application Select */}
            <div style={{ marginBottom: 20 }}>
              <label style={{
                display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text3)',
                marginBottom: 8, letterSpacing: '0.08em', textTransform: 'uppercase',
              }}>Application</label>
              <div style={{ position: 'relative' }}>
                <select
                  value={selectedApp}
                  onChange={e => setSelectedApp(e.target.value)}
                  onFocus={() => setFocused('app')}
                  onBlur={() => setFocused(null)}
                  style={{
                    ...inputStyle('app'), paddingRight: 42, cursor: 'pointer',
                    opacity: (appsLoading || !!licenceError) ? .5 : 1,
                  }}
                  disabled={appsLoading || !!licenceError}
                  required
                >
                  <option value="">
                    {appsLoading ? 'Loading applications...' : licenceError ? '— Licence required —' : '— Select Application —'}
                  </option>
                  {apps.map(app => (
                    <option key={app.lable} value={app.lable}>{app.lable}</option>
                  ))}
                </select>
                <div style={{
                  position: 'absolute', right: 14, top: '50%', transform: 'translateY(-50%)',
                  pointerEvents: 'none', color: 'var(--text3)', fontSize: 10,
                }}>▼</div>
                {selectedApp && !licenceError && (
                  <div style={{
                    position: 'absolute', right: 36, top: '50%', transform: 'translateY(-50%)',
                    width: 7, height: 7, borderRadius: '50%',
                    background: 'var(--success)', boxShadow: '0 0 6px var(--success)',
                    pointerEvents: 'none',
                  }} />
                )}
              </div>
            </div>

            {/* Username */}
            <div style={{ marginBottom: 20 }}>
              <label style={{
                display: 'flex', alignItems: 'center', gap: 7,
                fontSize: 11, fontWeight: 600, color: 'var(--text3)',
                marginBottom: 8, letterSpacing: '0.08em', textTransform: 'uppercase',
              }}>
                Username
                {licenceError && <LockedBadge />}
              </label>
              <div style={{ position: 'relative' }}>
                <input
                  type="text"
                  value={username}
                  onChange={e => !licenceError && setUsername(e.target.value)}
                  onFocus={() => !licenceError && setFocused('user')}
                  onBlur={() => setFocused(null)}
                  placeholder={licenceError ? 'Licence required' : 'Enter your username'}
                  autoComplete="username"
                  readOnly={!!licenceError}
                  required={!licenceError}
                  style={licenceError ? { ...lockedStyle, paddingLeft: 44 } : { ...inputStyle('user'), paddingLeft: 44 }}
                />
                <span style={{
                  position: 'absolute', left: 15, top: '50%', transform: 'translateY(-50%)',
                  fontSize: 16, transition: 'color .2s',
                  color: licenceError ? 'rgba(202,12,69,.35)' : focused === 'user' ? 'var(--blue)' : 'var(--text3)',
                }}>◈</span>
              </div>
            </div>

            {/* Password */}
            <div style={{ marginBottom: 28 }}>
              <label style={{
                display: 'flex', alignItems: 'center', gap: 7,
                fontSize: 11, fontWeight: 600, color: 'var(--text3)',
                marginBottom: 8, letterSpacing: '0.08em', textTransform: 'uppercase',
              }}>
                Password
                {licenceError && <LockedBadge />}
              </label>
              <div style={{ position: 'relative' }}>
                <input
                  type={showPass ? 'text' : 'password'}
                  value={password}
                  onChange={e => !licenceError && setPassword(e.target.value)}
                  onFocus={() => !licenceError && setFocused('pass')}
                  onBlur={() => setFocused(null)}
                  placeholder={licenceError ? 'Licence required' : '••••••••'}
                  autoComplete="current-password"
                  readOnly={!!licenceError}
                  required={!licenceError}
                  style={licenceError
                    ? { ...lockedStyle, paddingLeft: 44, paddingRight: 46 }
                    : { ...inputStyle('pass'), paddingLeft: 44, paddingRight: 46 }
                  }
                />
                <span style={{
                  position: 'absolute', left: 15, top: '50%', transform: 'translateY(-50%)',
                  fontSize: 16, transition: 'color .2s',
                  color: licenceError ? 'rgba(202,12,69,.35)' : focused === 'pass' ? 'var(--blue)' : 'var(--text3)',
                }}>◇</span>
                {!licenceError && (
                  <button
                    type="button"
                    onClick={() => setShowPass(s => !s)}
                    style={{
                      position: 'absolute', right: 14, top: '50%', transform: 'translateY(-50%)',
                      background: 'none', border: 'none', cursor: 'pointer',
                      color: 'var(--text3)', fontSize: 12, padding: 4,
                    }}
                  >
                    {showPass ? '🙈' : '👁'}
                  </button>
                )}
              </div>
            </div>

            {/* Submit */}
            <button
              type="submit"
              disabled={loading || appsLoading || !!licenceError}
              style={{
                width: '100%', padding: '14px', borderRadius: 10, border: 'none',
                background: licenceError
                  ? 'rgba(202,12,69,.12)'
                  : loading ? 'var(--bg4)' : 'linear-gradient(135deg, var(--blue), #1a6fe8)',
                color: licenceError ? 'rgba(202,12,69,.45)' : '#fff',
                fontFamily: 'var(--font)', fontWeight: 700, fontSize: 15,
                cursor: (loading || !!licenceError) ? 'not-allowed' : 'pointer',
                letterSpacing: '0.02em', transition: 'all .2s',
                boxShadow: (loading || licenceError) ? 'none' : '0 4px 24px rgba(7,71,189,.4)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
                animation: (!loading && !licenceError) ? 'pulse-blue 3s ease-in-out infinite' : 'none',
              }}
              onMouseEnter={e => { if (!loading && !licenceError) e.currentTarget.style.transform = 'translateY(-1px)' }}
              onMouseLeave={e => { e.currentTarget.style.transform = 'translateY(0)' }}
            >
              {licenceError ? (
                <>✕  Licence Required</>
              ) : loading ? (
                <>
                  <span style={{
                    display: 'inline-block', width: 16, height: 16,
                    border: '2px solid rgba(255,255,255,.3)',
                    borderTopColor: '#fff', borderRadius: '50%',
                    animation: 'spin .7s linear infinite',
                  }} />
                  Signing in...
                </>
              ) : (
                <>
                <CSSLogo size={18} />
                Sign In</>
              )}
            </button>

          </form>
          )}

          {/* Footer */}
          <div style={{
            marginTop: 32, paddingTop: 24, borderTop: '1px solid var(--border)', textAlign: 'center',
          }}>
            <div style={{ fontSize: 12, color: 'var(--text2)', display: 'flex', alignItems: 'baseline', justifyContent: 'center', gap: 4, flexWrap: 'wrap' }}>
              © {new Date().getFullYear()} {PRODUCT_MAKER} · <NexGenWord color="currentColor" size="1.15em" />
            </div>
            <div style={{ fontSize: 10, color: 'var(--text3)', fontFamily: 'var(--mono)', letterSpacing: '0.06em', marginTop: 10 }}>
              DEVELOPER STUDIO v3.1
            </div>
            <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 4 }}>
              Contact admin if you cannot access your account
            </div>
          </div>
        </div>
      </div>

      <style>{`
        @keyframes spin { to { transform: rotate(360deg); } }
        @keyframes float {
          0%, 100% { transform: translateY(0px); }
          50%       { transform: translateY(-8px); }
        }
        select option { background: #ffffff; color: #0f172a; }
        input::placeholder { color: #94a3b8; }
        @media (max-width: 860px) {
          .login-brand { display: none !important; }
          .login-panel { width: 100% !important; padding: 32px 24px !important; }
        }
        @keyframes fadeUp {
          from { opacity: 0; transform: translateY(16px); }
          to   { opacity: 1; transform: translateY(0); }
        }
      `}</style>
    </div>
  )
}