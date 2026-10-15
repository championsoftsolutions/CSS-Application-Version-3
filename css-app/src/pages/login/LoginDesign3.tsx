/**
 * Login design 3 — "sewn label" (app setting "loginDesign": 3).
 * Denim twill background in the theme colour; the sign-in card is made like a garment label:
 * a stitched line inside its edge in a thread colour, the logo on a hanging tag.
 */
import { useEffect, useState } from 'react'
import type { LoginView } from './types'
import { NexGenWord, PRODUCT_MAKER, PRODUCT_TAGLINE, TaglineLine, hasText } from './brand'

const THREAD = '#e9b949'   // classic denim thread

export default function LoginDesign3({ v }: { v: LoginView }) {
  const { primary, companyTitle, companyDesc, logoPath, messages, licenseValid, licenseMsg, apps, appsLoading, appFromUrl,
    selectedApp, setSelectedApp, username, setUsername, password, setPassword, showPass, setShowPass, focused, setFocused,
    loading, captchaStep, captchaCode, captchaInput, setCaptchaInput, captchaSeconds, genCaptcha, handleCaptchaVerify, handleSubmit } = v

  const [msgIdx, setMsgIdx] = useState(0)
  useEffect(() => {
    if (messages.length < 2) return
    const id = setInterval(() => setMsgIdx(i => (i + 1) % messages.length), 6000)
    return () => clearInterval(id)
  }, [messages.length])

  const busy = loading || appsLoading
  const Svg = ({ children }: { children: React.ReactNode }) => (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
  )
  // a plain function (not a component) so inputs keep their focus while typing
  const field = (id: string, label: string, icon: React.ReactNode, children: React.ReactNode) => (
    <div className={`l3-field${focused === id ? ' on' : ''}`}>
      <label htmlFor={`l3-${id}`}>{label}</label>
      <div className="l3-box"><span className="l3-ico">{icon}</span>{children}</div>
    </div>
  )

  return (
    <div className="l3" style={{ ['--ac' as any]: primary, ['--thread' as any]: THREAD }}>
      <div className="l3-twill" aria-hidden="true" />

      <div className="l3-wrap">
        {/* the label tag with the logo, "hanging" above the card */}
        <div className="l3-tag">
          <span className="l3-hole" aria-hidden="true" />
          <img src={logoPath || '/app/css-logo.png'} alt=""
            onError={e => { const img = e.currentTarget; if (!img.src.endsWith('/app/css-logo.png')) img.src = '/app/css-logo.png' }} />
        </div>

        <div className="l3-card">
          <div className="l3-stitch" aria-hidden="true" />
          {/* CSS logo · "Welcome to NexGen" (NexGen in the brand wordmark) — as in design 2 */}
          <div className="l3-welcome">
            <img className="l3-welcome-logo" src="/app/css-logo.png" alt="Champion Soft Solutions" width={42} height={42} />
            <div style={{ minWidth: 0, textAlign: 'left' }}>
              <h2 className="l3-welcome-title">
                {captchaStep ? 'One more step' : (<>Welcome to <NexGenWord color={primary} size="1.15em" /></>)}
              </h2>
                {/* tagline — only when the company has its own description (otherwise it shows in its place) */}
                {!captchaStep && hasText(companyDesc) && <TaglineLine color={primary} />}
              <p className="l3-welcome-sub">{captchaStep ? 'Type the characters shown below'
                : selectedApp ? `Sign in to ${selectedApp}` : 'Choose your application and sign in'}</p>
            </div>
          </div>

          <div className="l3-head">
            {/* the customer's company — the CSS logo is in the welcome line above */}
            <div className="l3-titlerow">
              <h1>{companyTitle}</h1>
            </div>
            {hasText(companyDesc)
              ? <div className="l3-desc" dangerouslySetInnerHTML={{ __html: companyDesc }} />
              : <p className="l3-desc">{PRODUCT_TAGLINE}</p>}
          </div>

          <div className="l3-seam" aria-hidden="true" />

          {licenseValid ? (
            <form onSubmit={e => { e.preventDefault(); captchaStep ? handleCaptchaVerify() : handleSubmit() }} noValidate>
              {captchaStep ? (
                <>
                  <div className="l3-captcha-top">
                    <span>Type the characters shown</span>
                    <b style={{ color: captchaSeconds <= 10 ? '#c62828' : undefined }}>{`0:${String(captchaSeconds).padStart(2, '0')}`}</b>
                  </div>
                  <div className="l3-captcha-row">
                    <div className="l3-captcha">
                      {captchaCode.split('').map((c, i) => <span key={i} style={{ transform: `rotate(${(i % 2 ? 1 : -1) * (6 + i * 2)}deg)` }}>{c}</span>)}
                    </div>
                    <button type="button" className="l3-iconbtn" onClick={genCaptcha} title="New captcha" aria-label="New captcha">
                      <Svg><path d="M23 4v6h-6M1 20v-6h6" /><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" /></Svg>
                    </button>
                  </div>
                  {field('captcha', 'Captcha', <Svg><rect x="3" y="11" width="18" height="10" rx="2" /><path d="M7 11V7a5 5 0 0110 0v4" /></Svg>, <>
                    <input id="l3-captcha" type="text" value={captchaInput} onChange={e => setCaptchaInput(e.target.value)}
                      onFocus={() => setFocused('captcha')} onBlur={() => setFocused(null)} autoComplete="off" autoFocus />
                  </>)}
                </>
              ) : (
                <>
                  {field('app', 'Application', <Svg><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></Svg>, <>
                    <select id="l3-app" value={selectedApp} onChange={e => setSelectedApp(e.target.value)}
                      onFocus={() => setFocused('app')} onBlur={() => setFocused(null)}
                      disabled={appsLoading || !!(appFromUrl && selectedApp)} required>
                      <option value="">{appsLoading ? 'Loading applications…' : 'Select application'}</option>
                      {apps.map(a => <option key={a.lable} value={a.lable}>{a.lable}</option>)}
                    </select>
                    <span className="l3-caret" aria-hidden="true"><Svg><path d="M6 9l6 6 6-6" /></Svg></span>
                  </>)}
                  {field('user', 'Username', <Svg><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></Svg>, <>
                    <input id="l3-user" type="text" value={username} onChange={e => setUsername(e.target.value)}
                      onFocus={() => setFocused('user')} onBlur={() => setFocused(null)} autoComplete="username" autoFocus required />
                  </>)}
                  {field('pass', 'Password', <Svg><rect x="3" y="11" width="18" height="10" rx="2" /><path d="M7 11V7a5 5 0 0110 0v4" /></Svg>, <>
                    <input id="l3-pass" type={showPass ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)}
                      onFocus={() => setFocused('pass')} onBlur={() => setFocused(null)} autoComplete="current-password" required />
                    <button type="button" className="l3-eye" onClick={() => setShowPass(x => !x)}
                      aria-label={showPass ? 'Hide password' : 'Show password'} title={showPass ? 'Hide password' : 'Show password'}>
                      {showPass
                        ? <Svg><path d="M17.94 17.94A10 10 0 0112 20C5 20 1 12 1 12a18.45 18.45 0 015.06-5.94" /><path d="M9.9 4.24A9 9 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19" /><line x1="1" y1="1" x2="23" y2="23" /></Svg>
                        : <Svg><path d="M1 12S5 4 12 4s11 8 11 8-4 8-11 8S1 12 1 12z" /><circle cx="12" cy="12" r="3" /></Svg>}
                    </button>
                  </>)}
                </>
              )}
              <button type="submit" className="l3-submit" disabled={busy || !licenseValid}>
                <span className="l3-submit-stitch" aria-hidden="true" />
                {loading ? <><span className="l3-spin" /> Signing in…</> : captchaStep ? 'Verify' : selectedApp ? `Sign in to ${selectedApp}` : 'Sign in'}
              </button>
            </form>
          ) : (
            <div className="l3-licerr" role="alert">
              <b>This installation is not licensed.</b>
              <span>{licenseMsg || 'Licence validation failed.'} Contact your administrator.</span>
            </div>
          )}

          <div className="l3-foot">
            <span className={`l3-lic ${licenseValid ? 'ok' : 'bad'}`}>{licenseValid ? 'Licensed' : 'Licence invalid'}</span>
            <span className="l3-msg" key={msgIdx}>{messages[msgIdx % messages.length]}</span>
          </div>
        </div>

        <p className="l3-copy">© {new Date().getFullYear()} {PRODUCT_MAKER} · <NexGenWord color="currentColor" size="1.15em" /></p>
      </div>

      <style>{`
        .l3{position:relative;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:56px 16px 24px;box-sizing:border-box;
          font-family:Outfit,Poppins,sans-serif;color:#1d2533;overflow:hidden;
          background:color-mix(in srgb, var(--ac) 72%, #0a1020)}
        /* denim twill: fine diagonal weave lines + a soft light pool */
        .l3-twill{position:absolute;inset:0;pointer-events:none;
          background:
            radial-gradient(900px 600px at 50% 35%, rgba(255,255,255,.14), transparent 70%),
            repeating-linear-gradient(135deg, rgba(255,255,255,.07) 0 1px, transparent 1px 4px),
            repeating-linear-gradient(135deg, rgba(0,0,0,.18) 0 2px, transparent 2px 7px)}
        .l3-wrap{position:relative;width:min(440px,100%);display:flex;flex-direction:column;align-items:center}

        /* the hanging label tag */
        .l3-tag{position:relative;z-index:2;margin-bottom:-34px;background:#fff;border-radius:12px 12px 14px 14px;padding:22px 16px 12px;
          min-width:92px;height:96px;box-sizing:border-box;display:flex;align-items:flex-end;justify-content:center;
          box-shadow:0 12px 26px rgba(0,0,0,.28)}
        .l3-tag img{max-height:58px;max-width:160px;object-fit:contain}
        .l3-hole{position:absolute;top:8px;left:50%;width:10px;height:10px;margin-left:-5px;border-radius:50%;
          background:color-mix(in srgb, var(--ac) 72%, #0a1020);box-shadow:inset 0 1px 2px rgba(0,0,0,.45)}

        /* the card, with a stitched line just inside its edge */
        .l3-card{position:relative;width:100%;background:#fbfaf7;border-radius:18px;padding:52px 34px 20px;box-sizing:border-box;
          box-shadow:0 30px 60px -20px rgba(0,0,0,.55)}
        .l3-stitch{position:absolute;inset:9px;border:2px dashed var(--thread);border-radius:12px;pointer-events:none;opacity:.9}
        .l3-welcome{display:flex;align-items:center;justify-content:center;gap:12px;margin:0 0 16px}
        .l3-welcome-logo{width:42px;height:42px;flex-shrink:0;object-fit:contain;border-radius:10px;padding:3px;box-sizing:border-box;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.12)}
        .l3-welcome-title{margin:0;font-size:clamp(17px,2vw,21px);font-weight:700;color:#1d2533;white-space:nowrap;display:flex;align-items:baseline;gap:.28em;line-height:1.15}
        .l3-welcome-sub{margin:3px 0 0;font-size:13px;color:#6b7686}
        .l3-head{position:relative;text-align:center}
        .l3-titlerow{display:flex;align-items:center;justify-content:center;gap:10px}
        .l3-csslogo{width:30px;height:30px;flex-shrink:0;object-fit:contain;border-radius:8px;padding:2px;box-sizing:border-box;
          background:#fff;border:1px solid #e6e1d6;box-shadow:0 2px 6px rgba(29,37,51,.08)}
        .l3-head h1{margin:0;font-size:22px;font-weight:700;letter-spacing:.02em;white-space:nowrap;color:#1d2533}
        .l3-desc{margin:8px auto 0;font-size:13.5px;line-height:1.5;color:#5b6576;max-width:34ch}
        .l3-desc *{color:inherit !important;font-family:inherit !important;font-size:inherit !important}
        .l3-seam{position:relative;height:0;border-top:2px dashed color-mix(in srgb, var(--thread) 70%, #fff);margin:20px -6px 22px}

        .l3-field{margin-bottom:14px}
        .l3-field label{display:block;font-size:12.5px;font-weight:600;color:#4a5465;margin:0 0 6px}
        .l3-box{position:relative;display:flex;align-items:center;height:46px;border-radius:10px;background:#fff;
          border:1.5px solid #dcd8cf;transition:border-color .15s, box-shadow .15s}
        .l3-field.on .l3-box{border-color:var(--ac);box-shadow:0 0 0 4px color-mix(in srgb, var(--ac) 16%, transparent)}
        .l3-ico{position:absolute;left:13px;display:flex;color:#8b93a1;pointer-events:none}
        .l3-box input,.l3-box select{flex:1;height:100%;border:none;outline:none;background:transparent;padding:0 42px;font:15px Outfit,Poppins,sans-serif;
          color:#1d2533;appearance:none;min-width:0;border-radius:10px}
        .l3-box select{cursor:pointer}
        .l3-caret{position:absolute;right:13px;display:flex;color:#8b93a1;pointer-events:none}
        .l3-eye{position:absolute;right:8px;width:30px;height:30px;border:none;background:none;border-radius:8px;color:#8b93a1;cursor:pointer;display:flex;align-items:center;justify-content:center}
        .l3-eye:hover{background:#f1efe9;color:#1d2533}

        .l3-submit{position:relative;margin-top:10px;width:100%;height:50px;border:none;border-radius:12px;background:var(--ac);color:#fff;
          font:600 15.5px Outfit,Poppins,sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:10px;
          box-shadow:0 10px 22px -10px var(--ac);transition:filter .15s, transform .05s}
        .l3-submit-stitch{position:absolute;inset:4px;border:1.5px dashed rgba(255,255,255,.55);border-radius:9px;pointer-events:none}
        .l3-submit:hover:not(:disabled){filter:brightness(.93)}
        .l3-submit:active:not(:disabled){transform:translateY(1px)}
        .l3-submit:disabled{opacity:.6;cursor:not-allowed}
        .l3-submit:focus-visible,.l3-eye:focus-visible,.l3-iconbtn:focus-visible{outline:3px solid var(--thread);outline-offset:2px}
        .l3-spin{width:14px;height:14px;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;border-radius:50%;animation:l3spin .65s linear infinite}
        @keyframes l3spin{to{transform:rotate(360deg)}}

        .l3-captcha-top{display:flex;justify-content:space-between;font-size:13px;color:#4a5465;margin-bottom:8px}
        .l3-captcha-row{display:flex;gap:8px;margin-bottom:14px}
        .l3-captcha{flex:1;height:46px;border-radius:10px;display:flex;align-items:center;justify-content:center;gap:6px;user-select:none;
          border:1.5px dashed var(--thread);background:repeating-linear-gradient(135deg,#fff 0 6px, color-mix(in srgb, var(--ac) 7%, #fff) 6px 12px)}
        .l3-captcha span{font-size:21px;font-weight:800;color:var(--ac)}
        .l3-iconbtn{width:46px;height:46px;flex-shrink:0;border-radius:10px;border:1.5px solid #dcd8cf;background:#fff;color:#4a5465;cursor:pointer;display:flex;align-items:center;justify-content:center}

        .l3-licerr{border-radius:12px;background:#fef2f2;border:1px solid #fecaca;color:#7f1d1d;padding:14px 16px;font-size:14px;line-height:1.5;display:flex;flex-direction:column;gap:4px}
        .l3-foot{position:relative;display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:18px;font-size:12px;color:#6b7383}
        .l3-lic{flex-shrink:0;font-weight:600}
        .l3-lic::before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:6px;vertical-align:1px;background:#22c55e}
        .l3-lic.bad::before{background:#ef4444}
        .l3-msg{text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;animation:l3msg .5s ease}
        @keyframes l3msg{from{opacity:0}to{opacity:1}}
        .l3-copy{position:relative;margin:16px 0 0;font-size:12px;color:rgba(255,255,255,.75)}
        .l3 input:-webkit-autofill{-webkit-box-shadow:0 0 0 100px #fff inset;-webkit-text-fill-color:#1d2533}
        select option{background:#fff;color:#1d2533}

        @media (max-width:480px){
          .l3{padding-top:44px}
          .l3-card{padding:48px 20px 16px}
          .l3-head h1{font-size:min(20px, 5.4vw)}
          .l3-csslogo{width:24px;height:24px}
        }
        @media (prefers-reduced-motion:reduce){.l3-msg{animation:none}}
      `}</style>
    </div>
  )
}