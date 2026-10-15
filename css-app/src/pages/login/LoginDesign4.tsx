/**
 * Login design 4 — "corporate split" (app setting "loginDesign": 4).
 * Two-panel layout: a brand panel in the theme colour (logo, company name, description, rotating message)
 * and a clean white sign-in panel. Only the visual design changed — all props, state and handlers are the same.
 */
import { useEffect, useState } from 'react'
import { cssUrl, type LoginView } from './types'
import { NexGenWord, PRODUCT_MAKER, PRODUCT_TAGLINE, TaglineLine, hasText } from './brand'

export default function LoginDesign4({ v }: { v: LoginView }) {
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
    <div className={`l4-field${focused === id ? ' on' : ''}`}>
      <label htmlFor={`l4-${id}`}>{label}</label>
      <div className="l4-box"><span className="l4-ico">{icon}</span>{children}</div>
    </div>
  )

  return (
    <div className="l4" style={{ ['--ac' as any]: ac }}>
      <div className="l4-shell">

        {/* ───────── brand panel ───────── */}
        <aside className={`l4-brand${v.backgroundPath ? ' has-bg' : ''}`} style={{ ['--bg' as any]: cssUrl(v.backgroundPath) || 'none' }}>
          <div className="l4-brand-grid" aria-hidden="true" />
          <div className="l4-brand-in">
            {/* the application's own logo (app_setting.json → logoPath); the Champion Soft logo sits beside "Sign in" */}
            <div className="l4-logo">
              <img src={logoPath || '/app/css-logo.png'} alt=""
                onError={e => { const img = e.currentTarget; if (!img.src.endsWith('/app/css-logo.png')) img.src = '/app/css-logo.png' }} />
            </div>

            <div className="l4-head">
              <h1>{companyTitle}</h1>
              {hasText(companyDesc)
                ? <div className="l4-desc" dangerouslySetInnerHTML={{ __html: companyDesc }} />
                : <p className="l4-desc">{PRODUCT_TAGLINE}</p>}
            </div>

            <div className="l4-brand-foot">
              <span className="l4-msg" key={msgIdx}>{messages[msgIdx % messages.length]}</span>
              <span className="l4-copy">© {new Date().getFullYear()} {PRODUCT_MAKER} · <NexGenWord color="currentColor" size="1.15em" /></span>
            </div>
          </div>
        </aside>

        {/* ───────── sign-in panel ───────── */}
        <main className="l4-panel">
          <div className="l4-card">
            {/* CSS logo · "Welcome to NexGen" (NexGen in the brand wordmark) — as in design 2 */}
            <div className="l4-title">
              <img className="l4-csslogo" src="/app/css-logo.png" alt="Champion Soft Solutions" width={44} height={44} />
              <div style={{ minWidth: 0 }}>
                <h2 style={captchaStep ? undefined : { fontSize: 'clamp(19px, 2.2vw, 25px)', whiteSpace: 'nowrap', display: 'flex', alignItems: 'baseline', gap: '.28em' }}>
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
                    <div className="l4-captcha-top">
                      <span>Type the characters shown</span>
                      <b style={{ color: captchaSeconds <= 10 ? '#c62828' : undefined }}>{`0:${String(captchaSeconds).padStart(2, '0')}`}</b>
                    </div>
                    <div className="l4-captcha-row">
                      <div className="l4-captcha">
                        {captchaCode.split('').map((c, i) => <span key={i} style={{ transform: `rotate(${(i % 2 ? 1 : -1) * (6 + i * 2)}deg)` }}>{c}</span>)}
                      </div>
                      <button type="button" className="l4-iconbtn" onClick={genCaptcha} title="New captcha" aria-label="New captcha">
                        <Svg><path d="M23 4v6h-6M1 20v-6h6" /><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" /></Svg>
                      </button>
                    </div>
                    {field('captcha', 'Captcha', <Svg><rect x="3" y="11" width="18" height="10" rx="2" /><path d="M7 11V7a5 5 0 0110 0v4" /></Svg>, <>
                      <input id="l4-captcha" type="text" value={captchaInput} onChange={e => setCaptchaInput(e.target.value)}
                        onFocus={() => setFocused('captcha')} onBlur={() => setFocused(null)} autoComplete="off" autoFocus />
                    </>)}
                  </>
                ) : (
                  <>
                    {field('app', 'Application', <Svg><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></Svg>, <>
                      <select id="l4-app" value={selectedApp} onChange={e => setSelectedApp(e.target.value)}
                        onFocus={() => setFocused('app')} onBlur={() => setFocused(null)}
                        disabled={appsLoading || !!(appFromUrl && selectedApp)} required>
                        <option value="">{appsLoading ? 'Loading applications…' : 'Select application'}</option>
                        {apps.map(a => <option key={a.lable} value={a.lable}>{a.lable}</option>)}
                      </select>
                      <span className="l4-caret" aria-hidden="true"><Svg><path d="M6 9l6 6 6-6" /></Svg></span>
                    </>)}
                    {field('user', 'Username', <Svg><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></Svg>, <>
                      <input id="l4-user" type="text" value={username} onChange={e => setUsername(e.target.value)}
                        onFocus={() => setFocused('user')} onBlur={() => setFocused(null)} autoComplete="username" autoFocus required />
                    </>)}
                    {field('pass', 'Password', <Svg><rect x="3" y="11" width="18" height="10" rx="2" /><path d="M7 11V7a5 5 0 0110 0v4" /></Svg>, <>
                      <input id="l4-pass" type={showPass ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)}
                        onFocus={() => setFocused('pass')} onBlur={() => setFocused(null)} autoComplete="current-password" required />
                      <button type="button" className="l4-eye" onClick={() => setShowPass(x => !x)}
                        aria-label={showPass ? 'Hide password' : 'Show password'} title={showPass ? 'Hide password' : 'Show password'}>
                        {showPass
                          ? <Svg><path d="M17.94 17.94A10 10 0 0112 20C5 20 1 12 1 12a18.45 18.45 0 015.06-5.94" /><path d="M9.9 4.24A9 9 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19" /><line x1="1" y1="1" x2="23" y2="23" /></Svg>
                          : <Svg><path d="M1 12S5 4 12 4s11 8 11 8-4 8-11 8S1 12 1 12z" /><circle cx="12" cy="12" r="3" /></Svg>}
                      </button>
                    </>)}
                  </>
                )}
                <button type="submit" className="l4-submit" disabled={busy || !licenseValid}>
                  {loading ? <><span className="l4-spin" /> Signing in…</> : captchaStep ? 'Verify' : selectedApp ? `Sign in to ${selectedApp}` : 'Sign in'}
                </button>
              </form>
            ) : (
              <div className="l4-licerr" role="alert">
                <b>This installation is not licensed.</b>
                <span>{licenseMsg || 'Licence validation failed.'} Contact your administrator.</span>
              </div>
            )}

            <div className="l4-foot">
              <span className={`l4-lic ${licenseValid ? 'ok' : 'bad'}`}>{licenseValid ? 'Licensed' : 'Licence invalid'}</span>
            </div>

            <div className="l4-palette" role="radiogroup" aria-label="Colour">
              {PALETTE.map(c => (
                <button key={c} type="button" role="radio" aria-checked={ac.toLowerCase() === c.toLowerCase()}
                  title={c.toLowerCase() === primary.toLowerCase() ? 'Application colour' : c}
                  onClick={() => pickAccent(c)} style={{ background: c }} className={ac.toLowerCase() === c.toLowerCase() ? 'on' : ''} />
              ))}
            </div>
          </div>
        </main>
      </div>

      <style>{`
        .l4{min-height:100dvh;display:flex;box-sizing:border-box;font-family:Outfit,Poppins,'Segoe UI',sans-serif;color:#141b2b;background:#f4f6f9}
        .l4 *{box-sizing:border-box}
        .l4-shell{flex:1;display:grid;grid-template-columns:minmax(360px,5fr) 6fr;min-height:100dvh}

        /* brand panel */
        .l4-brand{position:relative;overflow:hidden;color:#fff;
          background:linear-gradient(160deg, color-mix(in srgb, var(--ac) 88%, #fff) 0%, var(--ac) 38%, color-mix(in srgb, var(--ac) 62%, #050a18) 100%)}
        /* background image (app_setting.json "backgroundPath") shows through the theme-coloured panel */
        .l4-brand.has-bg{background:
            linear-gradient(160deg, color-mix(in srgb, var(--ac) 78%, transparent) 0%, color-mix(in srgb, var(--ac) 70%, transparent) 40%, color-mix(in srgb, var(--ac) 62%, rgba(5,10,24,.92)) 100%),
            var(--bg) center / cover no-repeat, var(--ac)}
        .l4-brand.has-bg h1,.l4-brand.has-bg .l4-desc{text-shadow:0 2px 12px rgba(0,0,0,.28)}
        .l4-brand-grid{position:absolute;inset:0;pointer-events:none;opacity:.5;
          background:
            radial-gradient(700px 500px at 105% -10%, rgba(255,255,255,.18), transparent 65%),
            radial-gradient(600px 500px at -10% 110%, rgba(0,0,0,.28), transparent 65%),
            repeating-linear-gradient(0deg, rgba(255,255,255,.05) 0 1px, transparent 1px 48px),
            repeating-linear-gradient(90deg, rgba(255,255,255,.05) 0 1px, transparent 1px 48px)}
        .l4-brand-in{position:relative;height:100%;display:flex;flex-direction:column;justify-content:space-between;gap:40px;padding:48px 56px}
        .l4-logo{align-self:flex-start;background:#fff;border-radius:12px;padding:10px 16px;display:flex;align-items:center;
          box-shadow:0 10px 24px -8px rgba(0,0,0,.35)}
        .l4-logo img{display:block;height:44px;width:auto;max-width:180px;object-fit:contain}
        .l4-head{container-type:inline-size}
        /* one line each: the size follows the panel width */
        .l4-head h1{margin:0;white-space:nowrap;font-size:min(40px, 5.4cqi);line-height:1.15;font-weight:700;letter-spacing:.01em}
        .l4-desc{margin:14px 0 0;white-space:nowrap;font-size:min(16px, 3.5cqi);line-height:1.55;color:rgba(255,255,255,.85);text-align:left;font-weight:500}
        /* the description is HTML from app settings (may carry its own centring, bold, margins):
           make it follow this panel — left-aligned under the title, one clean subtitle */
        .l4-desc *{color:inherit !important;font-family:inherit !important;font-size:inherit !important;white-space:inherit;
          text-align:inherit !important;font-weight:inherit !important;letter-spacing:normal !important;margin:0 !important;padding:0 !important}
        .l4-brand-foot{display:flex;flex-direction:column;gap:10px;font-size:13px;color:rgba(255,255,255,.78)}
        .l4-msg{display:block;padding-left:14px;border-left:3px solid rgba(255,255,255,.55);line-height:1.5;max-width:46ch;animation:l4msg .5s ease}
        @keyframes l4msg{from{opacity:0}to{opacity:1}}
        .l4-copy{font-size:12px;color:rgba(255,255,255,.6)}

        /* sign-in panel */
        .l4-panel{display:flex;align-items:center;justify-content:center;padding:40px 24px;background:#fff}
        .l4-card{width:min(400px,100%)}
        .l4-title{display:flex;align-items:center;gap:14px;margin-bottom:28px}
        .l4-csslogo{width:44px;height:44px;flex-shrink:0;object-fit:contain;border-radius:10px;padding:4px;background:#fff;border:1px solid #e6eaf0;box-shadow:0 2px 8px rgba(16,24,40,.08)}
        .l4-title h2{margin:0;font-size:28px;font-weight:700;letter-spacing:-.01em;color:#141b2b}
        .l4-title p{margin:6px 0 0;font-size:14.5px;line-height:1.5;color:#5f6b7e}

        .l4-field{margin-bottom:18px}
        .l4-field label{display:block;font-size:13px;font-weight:600;color:#33405a;margin:0 0 7px}
        .l4-box{position:relative;display:flex;align-items:center;height:48px;border-radius:8px;background:#fff;
          border:1px solid #cfd6e1;transition:border-color .15s, box-shadow .15s}
        .l4-box:hover{border-color:#aeb8c8}
        .l4-field.on .l4-box{border-color:var(--ac);box-shadow:0 0 0 3px color-mix(in srgb, var(--ac) 18%, transparent)}
        .l4-ico{position:absolute;left:14px;display:flex;color:#8792a5;pointer-events:none;transition:color .15s}
        .l4-field.on .l4-ico{color:var(--ac)}
        .l4-box input,.l4-box select{flex:1;height:100%;border:none;outline:none;background:transparent;padding:0 44px;font:15px Outfit,Poppins,'Segoe UI',sans-serif;
          color:#141b2b;appearance:none;min-width:0;border-radius:8px}
        .l4-box select{cursor:pointer}
        .l4-box select:disabled{cursor:not-allowed;color:#7a8497}
        .l4-caret{position:absolute;right:13px;display:flex;color:#8792a5;pointer-events:none}
        .l4-eye{position:absolute;right:7px;width:32px;height:32px;border:none;background:none;border-radius:6px;color:#8792a5;cursor:pointer;display:flex;align-items:center;justify-content:center}
        .l4-eye:hover{background:#eef1f6;color:#141b2b}

        .l4-submit{margin-top:8px;width:100%;height:50px;border:none;border-radius:8px;background:var(--ac);color:#fff;
          font:600 15.5px Outfit,Poppins,'Segoe UI',sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:10px;
          box-shadow:0 1px 2px rgba(16,24,40,.12), 0 8px 18px -10px var(--ac);transition:filter .15s, transform .05s}
        .l4-submit:hover:not(:disabled){filter:brightness(.92)}
        .l4-submit:active:not(:disabled){transform:translateY(1px)}
        .l4-submit:disabled{opacity:.6;cursor:not-allowed}
        .l4-submit:focus-visible,.l4-eye:focus-visible,.l4-iconbtn:focus-visible{outline:3px solid color-mix(in srgb, var(--ac) 45%, #fff);outline-offset:2px}
        .l4-spin{width:14px;height:14px;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;border-radius:50%;animation:l4spin .65s linear infinite}
        @keyframes l4spin{to{transform:rotate(360deg)}}

        .l4-captcha-top{display:flex;justify-content:space-between;font-size:13px;color:#33405a;margin-bottom:8px}
        .l4-captcha-row{display:flex;gap:8px;margin-bottom:18px}
        .l4-captcha{flex:1;height:48px;border-radius:8px;display:flex;align-items:center;justify-content:center;gap:6px;user-select:none;
          border:1px solid #cfd6e1;background:repeating-linear-gradient(135deg,#f7f9fc 0 6px, color-mix(in srgb, var(--ac) 8%, #f7f9fc) 6px 12px)}
        .l4-captcha span{font-size:21px;font-weight:800;color:var(--ac)}
        .l4-iconbtn{width:48px;height:48px;flex-shrink:0;border-radius:8px;border:1px solid #cfd6e1;background:#fff;color:#33405a;cursor:pointer;display:flex;align-items:center;justify-content:center}
        .l4-iconbtn:hover{background:#eef1f6}

        .l4-licerr{border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#7f1d1d;padding:14px 16px;font-size:14px;line-height:1.5;display:flex;flex-direction:column;gap:4px}
        .l4-foot{display:flex;align-items:center;justify-content:center;margin-top:28px;padding-top:18px;border-top:1px solid #e6eaf0;font-size:12.5px;color:#6b7689}
        .l4-lic{font-weight:600}
        .l4-lic::before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:7px;vertical-align:1px;background:#22c55e}
        .l4-lic.bad::before{background:#ef4444}
        .l4-palette{display:flex;justify-content:center;gap:10px;margin-top:18px}
        .l4-palette button{width:20px;height:20px;border-radius:50%;border:none;cursor:pointer;box-shadow:0 0 0 2px #fff, 0 0 0 3px #dfe4ec;transition:transform .12s}
        .l4-palette button.on{box-shadow:0 0 0 2px #fff, 0 0 0 4px #141b2b;transform:scale(1.08)}
        .l4-palette button:focus-visible{outline:3px solid color-mix(in srgb, var(--ac) 45%, #fff);outline-offset:3px}
        .l4 input:-webkit-autofill{-webkit-box-shadow:0 0 0 100px #fff inset;-webkit-text-fill-color:#141b2b}
        select option{background:#fff;color:#141b2b}

        /* tablet / mobile: brand panel becomes a compact header band */
        @media (max-width:900px){
          .l4-shell{grid-template-columns:minmax(0,1fr);grid-template-rows:auto 1fr}   /* minmax(0,…): let the column shrink on phones */
          .l4-brand,.l4-panel{min-width:0}
          .l4-brand-in{gap:18px;padding:28px 24px}
          .l4-head h1{font-size:min(24px, 5.4cqi)}
          .l4-desc{margin-top:8px;font-size:min(14px, 3.5cqi)}
          .l4-brand-foot{display:none}
          .l4-panel{align-items:flex-start;padding:32px 20px 40px}
        }
        @media (prefers-reduced-motion:reduce){.l4-msg{animation:none}.l4-spin{animation-duration:1.6s}}
      `}</style>
    </div>
  )
}