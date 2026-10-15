/**
 * Login design 5 — "centered card" (app setting "loginDesign": 5).
 * No side panel and no banner: a single card floats in the middle of a softly lit,
 * theme-coloured background, with the app logo and company name above it.
 * Same props, state and handlers as designs 2 and 3.
 */
import { useEffect, useState } from 'react'
import { cssUrl, type LoginView } from './types'
import { NexGenWord, PRODUCT_MAKER, PRODUCT_TAGLINE, TaglineLine, hasText } from './brand'

export default function LoginDesign5({ v }: { v: LoginView }) {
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

  const [msgIdx, setMsgIdx] = useState(0)
  useEffect(() => {
    if (messages.length < 2) return
    const id = setInterval(() => setMsgIdx(i => (i + 1) % messages.length), 6000)
    return () => clearInterval(id)
  }, [messages.length])

  const busy = loading || appsLoading
  const Svg = ({ children }: { children: React.ReactNode }) => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
  )
  // a plain function (not a component) so inputs keep their focus while typing
  const field = (id: string, label: string, icon: React.ReactNode, children: React.ReactNode) => (
    <div className={`l5-field${focused === id ? ' on' : ''}`}>
      <label htmlFor={`l5-${id}`}>{label}</label>
      <div className="l5-box"><span className="l5-ico">{icon}</span>{children}</div>
    </div>
  )

  return (
    <div className="l5" style={{ ['--ac' as any]: ac }}>
      <div className={`l5-bg${v.backgroundPath ? ' has-bg' : ''}`} aria-hidden="true" style={{ ['--bg' as any]: cssUrl(v.backgroundPath) || 'none' }} />

      <div className="l5-wrap">
        {/* app logo + company name sit above the card, not inside a panel */}
        <div className="l5-brand">
          <div className="l5-logo">
            <img src={logoPath || '/app/css-logo.png'} alt=""
              onError={e => { const img = e.currentTarget; if (!img.src.endsWith('/app/css-logo.png')) img.src = '/app/css-logo.png' }} />
          </div>
          <h1>{companyTitle}</h1>
          {hasText(companyDesc)
            ? <div className="l5-desc" dangerouslySetInnerHTML={{ __html: companyDesc }} />
            : <p className="l5-desc">{PRODUCT_TAGLINE}</p>}
        </div>

        <div className="l5-card">
          {/* CSS logo · "Welcome to NexGen" (NexGen in the brand wordmark) — as in design 2 */}
          <div className="l5-title">
            <img className="l5-csslogo" src="/app/css-logo.png" alt="Champion Soft Solutions" width={40} height={40} />
            <div style={{ minWidth: 0 }}>
              <h2 style={captchaStep ? undefined : { fontSize: 'clamp(18px, 2vw, 22px)', whiteSpace: 'nowrap', display: 'flex', alignItems: 'baseline', gap: '.28em' }}>
                {captchaStep ? 'Verify it’s you' : (<>Welcome to <NexGenWord color={primary} size="1.15em" /></>)}
              </h2>
                {/* tagline — only when the company has its own description (otherwise it shows in its place) */}
                {!captchaStep && hasText(companyDesc) && <TaglineLine color={primary} />}
              <p>{captchaStep ? 'Enter the characters shown below to continue.'
                : selectedApp ? `Sign in to ${selectedApp}` : 'Choose your application and sign in'}</p>
            </div>
          </div>

          {licenseValid ? (
            <form onSubmit={e => { e.preventDefault(); captchaStep ? handleCaptchaVerify() : handleSubmit() }} noValidate>
              {captchaStep ? (
                <>
                  <div className="l5-captcha-top">
                    <span>Type the characters shown</span>
                    <b style={{ color: captchaSeconds <= 10 ? '#c62828' : undefined }}>{`0:${String(captchaSeconds).padStart(2, '0')}`}</b>
                  </div>
                  <div className="l5-captcha-row">
                    <div className="l5-captcha">
                      {captchaCode.split('').map((c, i) => <span key={i} style={{ transform: `rotate(${(i % 2 ? 1 : -1) * (6 + i * 2)}deg)` }}>{c}</span>)}
                    </div>
                    <button type="button" className="l5-iconbtn" onClick={genCaptcha} title="New captcha" aria-label="New captcha">
                      <Svg><path d="M23 4v6h-6M1 20v-6h6" /><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" /></Svg>
                    </button>
                  </div>
                  {field('captcha', 'Captcha', <Svg><rect x="3" y="11" width="18" height="10" rx="2" /><path d="M7 11V7a5 5 0 0110 0v4" /></Svg>, <>
                    <input id="l5-captcha" type="text" value={captchaInput} onChange={e => setCaptchaInput(e.target.value)}
                      onFocus={() => setFocused('captcha')} onBlur={() => setFocused(null)} autoComplete="off" autoFocus />
                  </>)}
                </>
              ) : (
                <>
                  {field('app', 'Application', <Svg><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></Svg>, <>
                    <select id="l5-app" value={selectedApp} onChange={e => setSelectedApp(e.target.value)}
                      onFocus={() => setFocused('app')} onBlur={() => setFocused(null)}
                      disabled={appsLoading || !!(appFromUrl && selectedApp)} required>
                      <option value="">{appsLoading ? 'Loading applications…' : 'Select application'}</option>
                      {apps.map(a => <option key={a.lable} value={a.lable}>{a.lable}</option>)}
                    </select>
                    <span className="l5-caret" aria-hidden="true"><Svg><path d="M6 9l6 6 6-6" /></Svg></span>
                  </>)}
                  {field('user', 'Username', <Svg><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></Svg>, <>
                    <input id="l5-user" type="text" value={username} onChange={e => setUsername(e.target.value)}
                      onFocus={() => setFocused('user')} onBlur={() => setFocused(null)} autoComplete="username" autoFocus required />
                  </>)}
                  {field('pass', 'Password', <Svg><rect x="3" y="11" width="18" height="10" rx="2" /><path d="M7 11V7a5 5 0 0110 0v4" /></Svg>, <>
                    <input id="l5-pass" type={showPass ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)}
                      onFocus={() => setFocused('pass')} onBlur={() => setFocused(null)} autoComplete="current-password" required />
                    <button type="button" className="l5-eye" onClick={() => setShowPass(x => !x)}
                      aria-label={showPass ? 'Hide password' : 'Show password'} title={showPass ? 'Hide password' : 'Show password'}>
                      {showPass
                        ? <Svg><path d="M17.94 17.94A10 10 0 0112 20C5 20 1 12 1 12a18.45 18.45 0 015.06-5.94" /><path d="M9.9 4.24A9 9 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19" /><line x1="1" y1="1" x2="23" y2="23" /></Svg>
                        : <Svg><path d="M1 12S5 4 12 4s11 8 11 8-4 8-11 8S1 12 1 12z" /><circle cx="12" cy="12" r="3" /></Svg>}
                    </button>
                  </>)}
                </>
              )}
              <button type="submit" className="l5-submit" disabled={busy || !licenseValid}>
                {loading ? <><span className="l5-spin" /> Signing in…</> : captchaStep ? 'Verify' : selectedApp ? `Sign in to ${selectedApp}` : 'Sign in'}
              </button>
            </form>
          ) : (
            <div className="l5-licerr" role="alert">
              <b>This installation is not licensed.</b>
              <span>{licenseMsg || 'Licence validation failed.'} Contact your administrator.</span>
            </div>
          )}

          <div className="l5-foot">
            <span className={`l5-lic ${licenseValid ? 'ok' : 'bad'}`}>{licenseValid ? 'Licensed' : 'Licence invalid'}</span>
          </div>
        </div>

        <div className="l5-palette" role="radiogroup" aria-label="Colour">
          {PALETTE.map(c => (
            <button key={c} type="button" role="radio" aria-checked={ac.toLowerCase() === c.toLowerCase()}
              title={c.toLowerCase() === primary.toLowerCase() ? 'Application colour' : c}
              onClick={() => pickAccent(c)} style={{ background: c }} className={ac.toLowerCase() === c.toLowerCase() ? 'on' : ''} />
          ))}
        </div>

        <p className="l5-msg" key={msgIdx}>{messages[msgIdx % messages.length]}</p>
        <p className="l5-copy">© {new Date().getFullYear()} {PRODUCT_MAKER} · <NexGenWord color="currentColor" size="1.15em" /></p>
      </div>

      <style>{`
        .l5{position:relative;min-height:100dvh;display:flex;align-items:center;justify-content:center;box-sizing:border-box;
          padding:40px 16px;font-family:Outfit,Poppins,'Segoe UI',sans-serif;color:#141b2b;overflow:hidden;background:#eef1f6}
        .l5 *{box-sizing:border-box}
        /* background image (app_setting.json "backgroundPath"): the photo under a light, theme-tinted veil */
        .l5-bg.has-bg{background:
            radial-gradient(900px 620px at 50% -10%, color-mix(in srgb, var(--ac) 26%, transparent), transparent 70%),
            linear-gradient(rgba(238,241,246,.70), rgba(238,241,246,.80)),
            var(--bg) center / cover no-repeat, #eef1f6 !important}
        /* soft, theme-coloured glow — no panel, no banner, just light */
        .l5-bg{position:absolute;inset:0;pointer-events:none;
          background:
            radial-gradient(900px 620px at 50% -10%, color-mix(in srgb, var(--ac) 30%, transparent), transparent 70%),
            radial-gradient(700px 500px at 100% 100%, color-mix(in srgb, var(--ac) 16%, transparent), transparent 70%),
            radial-gradient(700px 500px at 0% 100%, color-mix(in srgb, var(--ac) 12%, transparent), transparent 70%),
            #eef1f6}

        .l5-wrap{position:relative;width:min(420px,100%);display:flex;flex-direction:column;align-items:center;text-align:center}

        .l5-brand{display:flex;flex-direction:column;align-items:center;margin-bottom:28px;container-type:inline-size}
        .l5-logo{background:#fff;border-radius:14px;padding:10px 16px;margin-bottom:16px;display:flex;align-items:center;
          box-shadow:0 12px 26px -10px rgba(16,24,40,.35)}
        .l5-logo img{display:block;height:42px;width:auto;max-width:180px;object-fit:contain}
        .l5-brand h1{margin:0;white-space:nowrap;font-size:min(30px, 8.2cqi);line-height:1.15;font-weight:700;letter-spacing:.01em;color:#141b2b}
        .l5-desc{margin:8px 0 0;white-space:nowrap;font-size:min(14.5px, 4.4cqi);line-height:1.5;color:#5f6b7e;text-align:center}
        .l5-desc *{color:inherit !important;font-family:inherit !important;font-size:inherit !important;white-space:inherit;
          text-align:inherit !important;font-weight:inherit !important;letter-spacing:normal !important;margin:0 !important;padding:0 !important}

        .l5-card{position:relative;width:100%;background:#fff;border-radius:16px;padding:30px 30px 18px;
          border:1px solid #e3e8f0;box-shadow:0 26px 54px -26px rgba(16,24,40,.4), 0 2px 6px rgba(16,24,40,.06)}
        .l5-title{display:flex;align-items:center;gap:12px;margin-bottom:22px;text-align:left}
        .l5-csslogo{width:36px;height:36px;flex-shrink:0;object-fit:contain;border-radius:9px;padding:3px;background:#fff;border:1px solid #e6eaf0}
        .l5-title h2{margin:0;font-size:22px;line-height:1.1;font-weight:700;letter-spacing:-.01em}
        .l5-title p{margin:4px 0 0;font-size:13px;line-height:1.4;color:#5f6b7e}

        .l5-field{margin-bottom:14px;text-align:left}
        .l5-field label{display:block;font-size:12.5px;font-weight:600;color:#33405a;margin:0 0 6px}
        .l5-box{position:relative;display:flex;align-items:center;height:46px;border-radius:8px;background:#fff;border:1px solid #cfd6e1;transition:border-color .15s, box-shadow .15s}
        .l5-box:hover{border-color:#aeb8c8}
        .l5-field.on .l5-box{border-color:var(--ac);box-shadow:0 0 0 3px color-mix(in srgb, var(--ac) 18%, transparent)}
        .l5-ico{position:absolute;left:13px;display:flex;color:#8792a5;pointer-events:none;transition:color .15s}
        .l5-field.on .l5-ico{color:var(--ac)}
        .l5-box input,.l5-box select{flex:1;height:100%;border:none;outline:none;background:transparent;padding:0 42px;font:14.5px Outfit,Poppins,'Segoe UI',sans-serif;
          color:#141b2b;appearance:none;min-width:0;border-radius:8px}
        .l5-box select{cursor:pointer}
        .l5-box select:disabled{cursor:not-allowed;color:#7a8497}
        .l5-caret{position:absolute;right:12px;display:flex;color:#8792a5;pointer-events:none}
        .l5-eye{position:absolute;right:6px;width:30px;height:30px;border:none;background:none;border-radius:6px;color:#8792a5;cursor:pointer;display:flex;align-items:center;justify-content:center}
        .l5-eye:hover{background:#eef1f6;color:#141b2b}

        .l5-submit{margin-top:6px;width:100%;height:48px;border:none;border-radius:8px;background:var(--ac);color:#fff;
          font:600 15px Outfit,Poppins,'Segoe UI',sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:10px;
          box-shadow:0 1px 2px rgba(16,24,40,.12), 0 8px 18px -10px var(--ac);transition:filter .15s, transform .05s}
        .l5-submit:hover:not(:disabled){filter:brightness(.92)}
        .l5-submit:active:not(:disabled){transform:translateY(1px)}
        .l5-submit:disabled{opacity:.6;cursor:not-allowed}
        .l5-submit:focus-visible,.l5-eye:focus-visible,.l5-iconbtn:focus-visible,.l5-palette button:focus-visible{outline:3px solid color-mix(in srgb, var(--ac) 45%, #fff);outline-offset:2px}
        .l5-spin{width:14px;height:14px;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;border-radius:50%;animation:l5spin .65s linear infinite}
        @keyframes l5spin{to{transform:rotate(360deg)}}

        .l5-captcha-top{display:flex;justify-content:space-between;font-size:12.5px;color:#33405a;margin-bottom:8px}
        .l5-captcha-row{display:flex;gap:8px;margin-bottom:14px}
        .l5-captcha{flex:1;height:46px;border-radius:8px;display:flex;align-items:center;justify-content:center;gap:6px;user-select:none;
          border:1px solid #cfd6e1;background:repeating-linear-gradient(135deg,#f7f9fc 0 6px, color-mix(in srgb, var(--ac) 8%, #f7f9fc) 6px 12px)}
        .l5-captcha span{font-size:20px;font-weight:800;color:var(--ac)}
        .l5-iconbtn{width:46px;height:46px;flex-shrink:0;border-radius:8px;border:1px solid #cfd6e1;background:#fff;color:#33405a;cursor:pointer;display:flex;align-items:center;justify-content:center}
        .l5-iconbtn:hover{background:#eef1f6}

        .l5-licerr{border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#7f1d1d;padding:13px 15px;font-size:13.5px;line-height:1.5;display:flex;flex-direction:column;gap:4px;text-align:left}
        .l5-foot{display:flex;align-items:center;justify-content:center;margin-top:20px;padding-top:14px;border-top:1px solid #e6eaf0;font-size:12px;color:#6b7689}
        .l5-lic{font-weight:600}
        .l5-lic::before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:7px;vertical-align:1px;background:#22c55e}
        .l5-lic.bad::before{background:#ef4444}

        .l5-palette{display:flex;justify-content:center;gap:10px;margin-top:22px}
        .l5-palette button{width:18px;height:18px;border-radius:50%;border:none;cursor:pointer;box-shadow:0 0 0 2px #eef1f6, 0 0 0 3px #cfd6e1;transition:transform .12s}
        .l5-palette button.on{box-shadow:0 0 0 2px #eef1f6, 0 0 0 4px #141b2b;transform:scale(1.1)}

        .l5-msg{margin:16px 0 0;font-size:12.5px;color:#5f6b7e;min-height:1.4em;animation:l5msg .5s ease}
        @keyframes l5msg{from{opacity:0}to{opacity:1}}
        .l5-copy{margin:8px 0 0;font-size:11.5px;color:#8b93a1}
        .l5 input:-webkit-autofill{-webkit-box-shadow:0 0 0 100px #fff inset;-webkit-text-fill-color:#141b2b}
        select option{background:#fff;color:#141b2b}

        @media (max-width:480px){
          .l5{padding:28px 14px}
          .l5-logo{padding:8px 14px;margin-bottom:12px}
          .l5-logo img{height:36px}
          .l5-brand h1{font-size:min(24px, 8.2cqi)}
          .l5-card{padding:24px 20px 14px}
        }
        @media (prefers-reduced-motion:reduce){.l5-msg{animation:none}.l5-spin{animation-duration:1.6s}}
      `}</style>
    </div>
  )
}