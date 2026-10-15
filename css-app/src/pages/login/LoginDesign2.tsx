/** Login design 2 — centred card, woven-fabric brand panel (app setting "loginDesign": 2, default). */
import { useEffect, useState } from 'react'
import { cssUrl, type LoginView } from './types'
import { NexGenWord, PRODUCT_MAKER, PRODUCT_TAGLINE, TaglineLine, hasText } from './brand'

const tint = (hex: string, opacity: number) => hex + Math.round(opacity * 255).toString(16).padStart(2, '0')

export default function LoginDesign2({ v }: { v: LoginView }) {
  const { primary, companyTitle, companyDesc, logoPath, messages, licenseValid, licenseMsg, apps, appsLoading, appFromUrl,
    selectedApp, setSelectedApp, username, setUsername, password, setPassword, showPass, setShowPass, focused, setFocused,
    loading, captchaStep, captchaCode, captchaInput, setCaptchaInput, captchaSeconds, genCaptcha, handleCaptchaVerify, handleSubmit } = v

  // ── Login-page accent: the app theme, or one picked from the palette (kept on this computer) ──
  const PALETTE = [primary, '#0f766e', '#7c3aed', '#be123c', '#b45309', '#334155']
    .filter((c, i, a) => a.findIndex(x => x.toLowerCase() === c.toLowerCase()) === i).slice(0, 6)
  const [accent, setAccent] = useState<string>(() => {
    try { return localStorage.getItem('css-login-accent') || '' } catch { return '' }
  })
  const ac = /^#[0-9a-f]{6}$/i.test(accent) ? accent : primary
  const pickAccent = (c: string) => {
    setAccent(c)
    try { c.toLowerCase() === primary.toLowerCase() ? localStorage.removeItem('css-login-accent') : localStorage.setItem('css-login-accent', c) } catch { /* private mode */ }
    // remember that a colour was chosen here — applied to the app's theme after sign-in
    try { sessionStorage.setItem('css-login-accent-picked', c) } catch { /* private mode */ }
  }

  // Messages rotate inside the brand panel (one at a time)
  const [msgIdx, setMsgIdx] = useState(0)
  useEffect(() => {
    if (messages.length < 2) return
    const id = setInterval(() => setMsgIdx(i => (i + 1) % messages.length), 5000)
    return () => clearInterval(id)
  }, [messages.length])

  const year = new Date().getFullYear()
  const busy = loading || appsLoading

  const field = (name: string): React.CSSProperties => ({
    width: '100%', height: 44, boxSizing: 'border-box',
    padding: '0 40px 0 40px',
    border: `1.5px solid ${focused === name ? ac : '#d9dee6'}`,
    borderRadius: 10, fontSize: 14, color: '#16202c', background: '#fff',
    fontFamily: 'Outfit, Poppins, sans-serif', outline: 'none', appearance: 'none',
    boxShadow: focused === name ? `0 0 0 4px ${tint(ac, 0.14)}` : 'none',
    transition: 'border-color .15s, box-shadow .15s',
  })
  const label: React.CSSProperties = { display: 'block', fontSize: 13, fontWeight: 600, color: '#3a4656', margin: '0 0 6px' }
  const icon: React.CSSProperties = { position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', color: '#8a95a5', pointerEvents: 'none', display: 'flex' }
  const Svg = ({ d, children }: { d?: string; children?: React.ReactNode }) => (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{d ? <path d={d} /> : children}</svg>
  )

  return (
    <div className={`css-login${v.backgroundPath ? ' has-bg' : ''}`} style={{ ['--ac' as any]: ac, ['--bg' as any]: cssUrl(v.backgroundPath) || 'none' }}>
      <div className="css-login-card">

        {/* ── Brand panel: woven-fabric texture in the theme colour ── */}
        <aside className="css-login-brand">
          <div className="css-login-weave" aria-hidden="true" />
          <div className="css-login-brand-top">
            <span className={`css-login-lic ${licenseValid ? 'ok' : 'bad'}`}>{licenseValid ? 'Licensed' : 'Licence invalid'}</span>
          </div>

          <div className="css-login-brand-mid">
            {/* the application's own logo (app settings); the CSS logo sits beside "Sign in" */}
            <div className="css-login-logo css-login-logo-app">
              <img src={logoPath || '/app/css-logo.png'} alt=""
                onError={e => { const img = e.currentTarget; if (!img.src.endsWith('/app/css-logo.png')) img.src = '/app/css-logo.png' }} />
            </div>
            <h1>{companyTitle}</h1>
            {hasText(companyDesc)
              ? <div className="css-login-desc" dangerouslySetInnerHTML={{ __html: companyDesc }} />
              : <p className="css-login-desc">{PRODUCT_TAGLINE}</p>}
          </div>

          <p className="css-login-msg" key={msgIdx}>{messages[msgIdx % messages.length]}</p>
        </aside>

        {/* ── Form ── */}
        <main className="css-login-form">
          <header>
            {/* CSS logo · "Welcome to NexGen" (NexGen in the brand wordmark) on one line */}
            <div className="css-login-head">
              <img className="css-login-csslogo" src="/app/css-logo.png" alt="Champion Soft Solutions" width={44} height={44} />
              <div style={{ minWidth: 0 }}>
                <h2 style={captchaStep ? undefined : { fontSize: 'clamp(17px, 2vw, 22px)', whiteSpace: 'nowrap', display: 'flex', alignItems: 'baseline', gap: '.28em' }}>
                  {captchaStep ? 'One more step' : (<>Welcome to <NexGenWord color={ac} size="1.15em" /></>)}
                </h2>
                {/* tagline — only when the company has its own description (otherwise it shows in its place) */}
                {!captchaStep && hasText(companyDesc) && <TaglineLine color={ac} />}
                <p>{captchaStep ? 'Type the characters shown below'
                  : selectedApp ? `Sign in to ${selectedApp}` : 'Choose your application and sign in'}</p>
              </div>
            </div>
          </header>

          {licenseValid ? (
            <form onSubmit={e => { e.preventDefault(); captchaStep ? handleCaptchaVerify() : handleSubmit() }} noValidate>
              {captchaStep ? (
                <div className="css-login-row">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                    <label style={label}>Captcha</label>
                    <span style={{ fontSize: 12, fontWeight: 700, color: captchaSeconds <= 10 ? '#c62828' : ac }}>
                      {`0:${String(captchaSeconds).padStart(2, '0')}`}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                    <div className="css-login-captcha">
                      {captchaCode.split('').map((c, i) => (
                        <span key={i} style={{ transform: `rotate(${(i % 2 ? 1 : -1) * (6 + i * 2)}deg)` }}>{c}</span>
                      ))}
                    </div>
                    <button type="button" className="css-login-iconbtn" onClick={genCaptcha} title="New captcha" aria-label="New captcha">
                      <Svg><path d="M23 4v6h-6M1 20v-6h6" /><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" /></Svg>
                    </button>
                  </div>
                  <div style={{ position: 'relative' }}>
                    <span style={icon}><Svg><rect x="3" y="11" width="18" height="10" rx="2" /><path d="M7 11V7a5 5 0 0110 0v4" /></Svg></span>
                    <input type="text" value={captchaInput} onChange={e => setCaptchaInput(e.target.value)}
                      onFocus={() => setFocused('captcha')} onBlur={() => setFocused(null)}
                      placeholder="Characters above" autoComplete="off" autoFocus style={field('captcha')} />
                  </div>
                </div>
              ) : (
                <>
                  <div className="css-login-row">
                    <label style={label} htmlFor="css-app">Application</label>
                    <div style={{ position: 'relative' }}>
                      <span style={icon}><Svg><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></Svg></span>
                      <select id="css-app" value={selectedApp} onChange={e => setSelectedApp(e.target.value)}
                        onFocus={() => setFocused('app')} onBlur={() => setFocused(null)}
                        disabled={appsLoading || !!(appFromUrl && selectedApp)} required
                        style={{ ...field('app'), cursor: 'pointer' }}>
                        <option value="">{appsLoading ? 'Loading applications…' : 'Select application'}</option>
                        {apps.map(a => <option key={a.lable} value={a.lable}>{a.lable}</option>)}
                      </select>
                      <span style={{ ...icon, left: 'auto', right: 14 }}><Svg d="M6 9l6 6 6-6" /></span>
                    </div>
                  </div>

                  <div className="css-login-row">
                    <label style={label} htmlFor="css-user">Username</label>
                    <div style={{ position: 'relative' }}>
                      <span style={icon}><Svg><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></Svg></span>
                      <input id="css-user" type="text" value={username} onChange={e => setUsername(e.target.value)}
                        onFocus={() => setFocused('user')} onBlur={() => setFocused(null)}
                        autoComplete="username" autoFocus required style={field('user')} />
                    </div>
                  </div>

                  <div className="css-login-row">
                    <label style={label} htmlFor="css-pass">Password</label>
                    <div style={{ position: 'relative' }}>
                      <span style={icon}><Svg><rect x="3" y="11" width="18" height="10" rx="2" /><path d="M7 11V7a5 5 0 0110 0v4" /></Svg></span>
                      <input id="css-pass" type={showPass ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)}
                        onFocus={() => setFocused('pass')} onBlur={() => setFocused(null)}
                        autoComplete="current-password" required style={field('pass')} />
                      <button type="button" className="css-login-eye" onClick={() => setShowPass(v => !v)}
                        aria-label={showPass ? 'Hide password' : 'Show password'} title={showPass ? 'Hide password' : 'Show password'}>
                        {showPass
                          ? <Svg><path d="M17.94 17.94A10 10 0 0112 20C5 20 1 12 1 12a18.45 18.45 0 015.06-5.94" /><path d="M9.9 4.24A9 9 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19" /><line x1="1" y1="1" x2="23" y2="23" /></Svg>
                          : <Svg><path d="M1 12S5 4 12 4s11 8 11 8-4 8-11 8S1 12 1 12z" /><circle cx="12" cy="12" r="3" /></Svg>}
                      </button>
                    </div>
                  </div>
                </>
              )}

              <button type="submit" className="css-login-submit" disabled={busy || !licenseValid}>
                {loading ? <><span className="css-login-spin" /> Signing in…</> : captchaStep ? 'Verify' : 'Sign in'}
              </button>
            </form>
          ) : (
            <div className="css-login-licerr" role="alert">
              <b>This installation is not licensed.</b>
              <span>{licenseMsg || 'Licence validation failed.'} Contact your administrator.</span>
            </div>
          )}

          <div className="css-login-palette" role="radiogroup" aria-label="Colour">
            {PALETTE.map(c => (
              <button key={c} type="button" role="radio" aria-checked={ac.toLowerCase() === c.toLowerCase()} title={c.toLowerCase() === primary.toLowerCase() ? 'Application colour' : c}
                onClick={() => pickAccent(c)} style={{ background: c }} className={ac.toLowerCase() === c.toLowerCase() ? 'on' : ''} />
            ))}
          </div>
        </main>
      </div>

      <footer className="css-login-foot">© {year} {PRODUCT_MAKER} · <NexGenWord color="currentColor" size="1.15em" /></footer>

      <style>{`
        .css-login{min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;
          padding:24px 16px;box-sizing:border-box;font-family:Outfit,Poppins,sans-serif;color:#16202c;
          background:
            radial-gradient(1200px 600px at 15% 10%, color-mix(in srgb, var(--ac) 16%, transparent), transparent 70%),
            radial-gradient(900px 500px at 90% 95%, color-mix(in srgb, var(--ac) 12%, transparent), transparent 70%),
            #f3f5f8;}
        /* background image (app_setting.json "backgroundPath"): the photo under a veil of the theme colour */
        .css-login.has-bg{background:
            linear-gradient(135deg, color-mix(in srgb, var(--ac) 55%, rgba(6,12,26,.55)), color-mix(in srgb, var(--ac) 35%, rgba(6,12,26,.65))),
            var(--bg) center / cover no-repeat, #1e293b}
        .css-login.has-bg .css-login-foot{color:rgba(255,255,255,.85);text-shadow:0 1px 2px rgba(0,0,0,.35)}
        .css-login.has-bg .css-login-card{box-shadow:0 30px 80px -20px rgba(0,0,0,.55)}
        .css-login-card{width:min(980px,100%);min-height:540px;display:grid;grid-template-columns:1.05fr 1fr;background:#fff;
          border-radius:20px;overflow:hidden;box-shadow:0 30px 70px -30px color-mix(in srgb, var(--ac) 55%, #0000),0 2px 6px rgba(15,23,42,.06)}

        /* brand panel + woven texture: warp (vertical) and weft (horizontal) threads */
        .css-login-brand{position:relative;display:flex;flex-direction:column;justify-content:space-between;padding:28px 34px;color:#fff;
          background:linear-gradient(160deg, color-mix(in srgb, var(--ac) 88%, #fff), color-mix(in srgb, var(--ac) 80%, #000));overflow:hidden}
        .css-login-weave{position:absolute;inset:0;opacity:.22;pointer-events:none;
          background:
            repeating-linear-gradient(90deg, rgba(255,255,255,.55) 0 2px, transparent 2px 9px),
            repeating-linear-gradient(0deg, rgba(0,0,0,.35) 0 2px, transparent 2px 9px);
          -webkit-mask-image:linear-gradient(200deg,#000 10%,transparent 75%);mask-image:linear-gradient(200deg,#000 10%,transparent 75%)}
        .css-login-brand-top{position:relative;display:flex;align-items:center;justify-content:flex-end}
        .css-login-logo{width:68px;height:68px;border-radius:16px;background:#fff;display:flex;align-items:center;justify-content:center;
          box-shadow:0 8px 20px rgba(0,0,0,.2);margin:0 auto 20px}
        .css-login-logo img{object-fit:contain;border-radius:6px}
        .css-login-logo-app{width:auto;min-width:68px;max-width:200px;height:68px;padding:6px 10px;box-sizing:border-box}
        .css-login-logo-app img{height:100%;width:auto;max-width:180px}
        .css-login-head{display:flex;align-items:center;gap:14px;margin-bottom:26px}
        .css-login-head p{margin:4px 0 0 !important}
        .css-login-csslogo{width:44px;height:44px;flex-shrink:0;object-fit:contain;border-radius:12px;padding:4px;box-sizing:border-box;
          background:#fff;border:1px solid #e6e9ef;box-shadow:0 4px 12px rgba(15,23,42,.08)}
        .css-login-lic{font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.35)}
        .css-login-lic::before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:6px;vertical-align:1px;background:#4ade80}
        .css-login-lic.bad::before{background:#f87171}
        .css-login-brand-mid{position:relative;display:flex;flex-direction:column;align-items:center;text-align:center;container-type:inline-size}
        /* one line: the size follows the panel width (≈ 14 characters of width per line) */
        .css-login-brand h1{margin:0;white-space:nowrap;font-size:min(32px, 6.4cqi);line-height:1.15;font-weight:700;letter-spacing:.01em}
        .css-login-desc{margin:14px auto 0;font-size:15px;line-height:1.55;opacity:.9;max-width:36ch}
        .css-login-desc *{color:inherit !important}
        .css-login-msg{position:relative;margin:0;font-size:13px;opacity:.85;min-height:1.4em;text-align:center;animation:cssMsg .5s ease}
        @keyframes cssMsg{from{opacity:0;transform:translateY(4px)}to{opacity:.85;transform:none}}

        /* form */
        .css-login-form{padding:40px 44px 26px;display:flex;flex-direction:column}
        .css-login-form header h2{margin:0;font-size:28px;font-weight:700;letter-spacing:-.01em}
        .css-login-form header p{margin:6px 0 26px;font-size:14px;color:#6b7686}
        .css-login-form header h2{line-height:1.1}
        .css-login-row{margin-bottom:16px}
        .css-login-eye{position:absolute;right:8px;top:50%;transform:translateY(-50%);width:30px;height:30px;border:none;background:none;border-radius:8px;
          color:#8a95a5;cursor:pointer;display:flex;align-items:center;justify-content:center}
        .css-login-eye:hover{background:#f1f3f6;color:#3a4656}
        .css-login-submit{margin-top:8px;height:46px;width:100%;border:none;border-radius:10px;background:var(--ac);color:#fff;font:600 15px Outfit,Poppins,sans-serif;
          cursor:pointer;display:flex;align-items:center;justify-content:center;gap:10px;transition:filter .15s, transform .05s;
          box-shadow:0 10px 22px -10px var(--ac)}
        .css-login-submit:hover:not(:disabled){filter:brightness(.93)}
        .css-login-submit:active:not(:disabled){transform:translateY(1px)}
        .css-login-submit:disabled{opacity:.6;cursor:not-allowed}
        .css-login-submit:focus-visible,.css-login-eye:focus-visible,.css-login-palette button:focus-visible,.css-login-iconbtn:focus-visible{outline:3px solid color-mix(in srgb, var(--ac) 45%, #fff);outline-offset:2px}
        .css-login-spin{width:14px;height:14px;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;border-radius:50%;animation:csspin .65s linear infinite}
        @keyframes csspin{to{transform:rotate(360deg)}}
        .css-login-captcha{flex:1;height:44px;border-radius:10px;display:flex;align-items:center;justify-content:center;gap:6px;user-select:none;
          border:1.5px solid color-mix(in srgb, var(--ac) 35%, #fff);
          background:repeating-linear-gradient(45deg, color-mix(in srgb, var(--ac) 9%, #fff) 0 6px, #fff 6px 12px)}
        .css-login-captcha span{font-size:21px;font-weight:800;color:var(--ac);letter-spacing:1px}
        .css-login-iconbtn{width:44px;height:44px;flex-shrink:0;border-radius:10px;border:1.5px solid #d9dee6;background:#fff;color:#3a4656;cursor:pointer;display:flex;align-items:center;justify-content:center}
        .css-login-licerr{border-radius:12px;background:#fef2f2;border:1px solid #fecaca;color:#7f1d1d;padding:14px 16px;font-size:14px;line-height:1.5;display:flex;flex-direction:column;gap:4px}
        .css-login-palette{margin-top:auto;padding-top:22px;display:flex;justify-content:center;gap:10px}
        .css-login-palette button{width:20px;height:20px;border-radius:50%;border:none;cursor:pointer;box-shadow:0 0 0 2px #fff, 0 0 0 3px #e3e7ee;transition:transform .12s}
        .css-login-palette button.on{box-shadow:0 0 0 2px #fff, 0 0 0 4px currentColor;color:#16202c;transform:scale(1.08)}
        .css-login-foot{font-size:12px;color:#7b8594}
        .css-login input:-webkit-autofill{-webkit-box-shadow:0 0 0 100px #fff inset;-webkit-text-fill-color:#16202c}
        select option{background:#fff;color:#16202c}

        /* phones / narrow: the brand panel becomes a strip above the form */
        @media (max-width:760px){
          .css-login{justify-content:flex-start;padding:12px}
          .css-login-card{grid-template-columns:1fr;min-height:0}
          .css-login-brand{padding:18px 20px;gap:12px}
          .css-login-brand h1{font-size:min(22px, 6.4cqi)}
          .css-login-logo{width:48px;height:48px;border-radius:12px;margin-bottom:10px}
          .css-login-logo img{width:36px;height:36px}
          .css-login-logo-app{width:auto;height:48px;min-width:48px;max-width:170px;padding:4px 8px}
          .css-login-logo-app img{width:auto;height:100%;max-width:150px}
          .css-login-desc,.css-login-msg{display:none}
          .css-login-form{padding:24px 20px 20px}
        }
        @media (prefers-reduced-motion:reduce){.css-login-msg{animation:none}.css-login-spin{animation-duration:1.5s}}
      `}</style>
    </div>
  )
}