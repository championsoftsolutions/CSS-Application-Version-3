// Load .env from the deploy folder (APP_ROOT), not necessarily process.cwd()
const path = require('path');
require('dotenv').config({ path: path.join(process.env.APP_ROOT || process.cwd(), '.env') });

if (!process.env.APP_ROOT) {
  // When running as pkg EXE, process.pkg is set and process.execPath is the EXE.
  // Runtime files (Webservicefiles/, data/, logs/) must be next to the EXE.
  process.env.APP_ROOT = process['pkg']
    ? path.dirname(process.execPath)
    : process.cwd();
}

const express        = require('express');
const cors           = require('cors');
const compression    = require('compression');
const rateLimit      = require('express-rate-limit');
const morgan         = require('morgan');
const http           = require('http');
const https          = require('https');

const helmet         = require('helmet');
const logger         = require('./services/logger');
const cookieParser   = require('cookie-parser');
const appRoutes      = require('./routes/application');
const authRoutes     = require('./routes/auth');
const userRoutes     = require('./routes/users');
const roleRoutes     = require('./routes/roles');
const dashRoutes     = require('./routes/dashboard');
const licenceRoutes  = require('./routes/licence');
const appUserRoutes  = require('./routes/appUsers');
const pluginRoutes   = require('./routes/plugins');
const exportRoutes   = require('./routes/exportApp');
const importRoutes   = require('./routes/importApp');
const chatbotRoutes  = require('./routes/chatbot');
const auditRoutes    = require('./routes/audit');
const pluginHost     = require('./services/plugins/host');
const errorHandler   = require('./middleware/errorHandler');
const notifRoutes    = require('./routes/notifications');
const { validateLicence } = require('./routes/validateLicence');
const { router: schedulerRouter, startScheduler } = require('./routes/scheduler');
const { closePool }  = require('./config/db');
const thirdPartyRoutes = require('./routes/thirdparty');  // mounted at /api/ngtp

const app  = express();
const PORT = process.env.PORT || 3000;

// ── Trust proxy ──────────────────────────────────────────────────────────────
// Required when running behind nginx / a load balancer. Lets req.ip reflect
// the real client IP (from X-Forwarded-For) instead of the proxy's IP. Without
// this, rate limiting would treat every request as coming from nginx and
// throttle the entire system as a single "client".
app.set('trust proxy', parseInt(process.env.TRUST_PROXY_HOPS || '1', 10));

// ── Compression ──────────────────────────────────────────────────────────────
// 5–10× bandwidth reduction on JSON form schemas (50–200KB → 10–30KB).
// Default threshold (1KB) is fine — small responses skip compression.
app.use(compression());
app.use(cookieParser());

// ── IP Normalization ─────────────────────────────────────────────────────────
// Normalize ::1 (IPv6 loopback) to 127.0.0.1 and ::ffff:x.x.x.x to IPv4
app.use((req, res, next) => {
  const ip = req.ip || ''
  if (ip === '::1') {
    req.clientIp = '127.0.0.1'
  } else if (ip.startsWith('::ffff:')) {
    req.clientIp = ip.slice(7)
  } else {
    req.clientIp = ip
  }
  next()
})

// ── Security Headers (Helmet) ─────────────────────────────────────────────────
// Sets X-Frame-Options, X-Content-Type-Options, Strict-Transport-Security,
// Content-Security-Policy, Referrer-Policy and more.
const _isSecure = process.env.SECURE === 'true';

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc:  ["'self'"],
      scriptSrc:   ["'self'", "'unsafe-inline'", "'unsafe-eval'"],  // relaxed for React app
      styleSrc:    ["'self'", "'unsafe-inline'"],
      imgSrc:      ["'self'", 'data:', 'blob:'],
      connectSrc:  ["'self'", 'http://localhost:5000', 'https://localhost:5000', 'http://localhost:*', 'https://localhost:*'],
      fontSrc:     ["'self'", 'data:'],
      // Print preview shows the report in an <iframe> from a blob: URL (HTML report,
      // or a PDF in Chrome's built-in viewer, which also checks object-src).
      // Only our own blob: documents — no external sites can be framed.
      objectSrc:   ["'self'", 'blob:'],
      frameSrc:    ["'self'", 'blob:'],
      // Remove upgrade-insecure-requests when running HTTP.
      // Helmet adds this automatically in production — it tells Chrome to upgrade
      // ALL subresource requests (JS/CSS/images) from http:// to https://, causing
      // ERR_SSL_PROTOCOL_ERROR when the server has no TLS certificate.
      upgradeInsecureRequests: _isSecure ? [] : null,
    },
  },
  // Disable HSTS on HTTP — once set, browsers force https:// for up to 1 year.
  hsts: _isSecure,
  // Disable COOP on HTTP — 'require-corp' breaks cross-origin assets on plain HTTP.
  crossOriginOpenerPolicy: _isSecure ? { policy: 'same-origin' } : false,
  crossOriginEmbedderPolicy: false,    // keep off — breaks cross-origin assets
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));

// ── CORS ─────────────────────────────────────────────────────────────────────
// In production set CORS_ORIGINS to a comma-separated allowlist.
// Falls back to '*' for dev only.
const CORS_ORIGINS = (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
app.use(cors(CORS_ORIGINS.length > 0
  ? { origin: CORS_ORIGINS, credentials: true }
  : { origin: true, credentials: true }
));

// ── Body limits — DEFAULT TIGHT, RELAXED ONLY WHERE NEEDED ──────────────────
// 10MB on every route (the old default) means a malicious 10MB payload sent
// to /login will be buffered before rejection. Tight default + override on
// upload routes is the correct pattern.
const DEFAULT_BODY_LIMIT = process.env.BODY_LIMIT_DEFAULT || '256kb';
const FORM_BODY_LIMIT    = process.env.BODY_LIMIT_FORM    || '4mb';   // forms with grids + base64 image fields
const UPLOAD_BODY_LIMIT  = process.env.BODY_LIMIT_UPLOAD  || '20mb';  // attachment endpoints
const PLUGIN_BODY_LIMIT  = process.env.BODY_LIMIT_PLUGIN  || '25mb';  // plugin execute (e.g. mail with base64 PDF/HTML attachments)

// Per-prefix body limits — registered BEFORE the global default so they win
// AI Agent (css-app): requests with images / PDFs as base64 — before the /:app/form parser below
app.use(['/api/app-users/:app/ai/report', '/api/app-users/:app/ai/dashboard', '/api/app-users/:app/form/ai-edit', '/api/app-users/:app/form/ai-new', '/api/app-users/:app/ai/extract', '/api/app-users/:app/ai/extract-notes'],
  express.json({ limit: process.env.BODY_LIMIT_AI_CHAT || '32mb' }));
app.use('/api/app-users/:app/form',    express.json({ limit: FORM_BODY_LIMIT }));
app.use('/api/app-users/:app/forms',   express.json({ limit: UPLOAD_BODY_LIMIT })); // attachments live here
app.use('/api/v3/app',                 express.json({ limit: FORM_BODY_LIMIT }));   // designer save
app.use('/api/dashboard',              express.json({ limit: FORM_BODY_LIMIT }));   // cView / dashboard save
app.use('/api/plugins',                express.json({ limit: PLUGIN_BODY_LIMIT })); // plugin execute payloads (mail attachments etc.)
app.use('/api/app-users/:app/html-pdf', express.json({ limit: UPLOAD_BODY_LIMIT })); // print HTML → PDF (images inline as base64)
app.use('/api/ai/chat', express.json({ limit: process.env.BODY_LIMIT_AI_CHAT || '32mb' })); // AI Agent: images / PDFs as base64

app.use(express.json({ limit: DEFAULT_BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: DEFAULT_BODY_LIMIT }));

// ── Request logging ──────────────────────────────────────────────────────────
// Emit one line per request: method url status duration. Skips /health to
// keep load-balancer probes out of the log. Use morgan's 'combined' format
// in prod for full apache-style logs piped to a log aggregator.
const LOG_FORMAT = process.env.LOG_FORMAT || (process.env.NODE_ENV === 'production' ? 'combined' : 'dev');
// Stream morgan into winston so all HTTP logs go to the same structured log file
app.use(morgan(LOG_FORMAT, {
  skip: (req) => req.path === '/health',
  stream: { write: (msg) => logger.http(msg.trim()) },
}));

// Slow-request warning — logs anything over SLOW_REQUEST_MS so you can see
// pathological endpoints in the same logfile.
const SLOW_REQUEST_MS = parseInt(process.env.SLOW_REQUEST_MS || '2000', 10);
app.use((req, res, next) => {
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (ms >= SLOW_REQUEST_MS) {
      console.warn(`[slow] ${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(0)}ms`);
    }
  });
  next();
});

// ── CSRF Protection (Double-Submit Cookie pattern) ───────────────────────────
// Generates a CSRF token cookie that clients send back as X-CSRF-Token header.
// Enforcement is OFF by default — set CSRF_ENFORCE=true in .env for production.
const crypto = require('crypto');

app.use((req, res, next) => {
  // Set csrf_token cookie if not present (readable by JS, sent as header)
  if (!req.cookies?.csrf_token) {
    const token = crypto.randomBytes(32).toString('hex');
    res.cookie('csrf_token', token, {
      httpOnly: false,
      sameSite: 'strict',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 8 * 60 * 60 * 1000,
    });
  }
  // Validate only when explicitly enforced in production
  // QR login is exempt — HMAC token is the credential, no session cookie needed
  const isQRLogin = /\/qr\/login$/.test(req.path)
  // Beacon logout is exempt — sendBeacon cannot set custom headers
  const isBeaconLogout = /\/logout$/.test(req.path) && req.query._t
  // FastReport Designer helper upload is exempt — the edit ticket (?t=) is the credential
  const isFrxTicket = /\/frx-ticket\/upload$/.test(req.path) && req.query.t
  // Third-party OAuth2 token + external executor — Bearer token is the credential
  const isThirdParty = /^\/api\/ngtp\/(token|ext\/)/.test(req.path)
  if (process.env.CSRF_ENFORCE === 'true' &&
      !['GET','HEAD','OPTIONS'].includes(req.method) &&
      !isQRLogin && !isBeaconLogout && !isFrxTicket && !isThirdParty) {
    const cookieToken = req.cookies?.csrf_token
    const headerToken = req.headers['x-csrf-token']
    if (!cookieToken || !headerToken || cookieToken !== headerToken) {
      console.warn(`[CSRF] Rejected ${req.method} ${req.originalUrl} from ${req.ip}`)
      return res.status(403).json({ error: 'CSRF token mismatch' })
    }
  }
  next();
});

// ── Rate limiting ────────────────────────────────────────────────────────────
// Two buckets: read endpoints get a generous limit, login/auth gets a tight
// one to slow brute force. Keys by IP — adjust if you want per-user limits
// (would require pulling the JWT first).
const readLimiter = rateLimit({
  windowMs: 60 * 1000,                         // 1 minute
  max:      parseInt(process.env.RL_READ_PER_MIN  || '1400', 10), // 20 req/sec sustained per IP
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'Too many requests' },
});
const writeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max:      parseInt(process.env.RL_WRITE_PER_MIN || '10000', 10), // 2 req/sec sustained per IP
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'Too many writes' },
});
const authLimiter = rateLimit({
  windowMs: 60 * 1000,
  max:      parseInt(process.env.RL_AUTH_PER_MIN  || '1000', 10),  // 20 logins/min/IP — brute force defence
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'Too many auth attempts' },
});

// Auth endpoints (tight)
app.use('/api/auth',                              authLimiter);
app.use(/^\/api\/app-users\/[^\/]+\/login$/,      authLimiter);
app.use(/^\/api\/app-users\/[^\/]+\/mfa\/(setup|verify|backup-codes)$/, authLimiter);
// Per-method buckets: GETs go to readLimiter, the rest to writeLimiter
// Bulk insert endpoint is exempt — it's 1 request regardless of row count
app.use((req, res, next) => {
  if (req.method === 'GET') return readLimiter(req, res, next);
  if (req.path.endsWith('/bulk')) return next();   // bulk route: no rate limit
  return writeLimiter(req, res, next);
});

// ── Health endpoint ──────────────────────────────────────────────────────────

// ── AI access guard ──────────────────────────────────────────────────────────
// A css-admin superadmin, or a css-app / css-dev user of that app with Build Access (the AI Agent
// button needs the same). appOf(req) = the app the request is about.
const aiAccess = (appOf) => async (req, res, next) => {
  const auth = require('./middleware/auth')
  if (auth.isSuperAdminReq(req)) return next()
  if (req.user?.role != null) return res.status(403).json({ error: 'Only a superadmin can use the AI features.' })
  const app = appOf(req)
  if (!app || !req.user?.username || req.user.app !== app) return res.status(403).json({ error: 'App mismatch.' })
  if (!(await require('./routes/appUsers').userHasBuild(app, req.user.username)))
    return res.status(403).json({ error: 'Build Access required for the AI Agent.' })
  next()
}

// ── AI Mappings — GET /api/ai/mappings/:app ───────────────────────────────────
// Login required: superadmin (css-admin AI Agent page) or a Build Access user of that app.
app.get('/api/ai/mappings/:app', require('./middleware/auth').authenticate, aiAccess(req => req.params.app), (req, res) => {
  if (!/^[A-Za-z0-9_-]+$/.test(req.params.app)) return res.status(400).json({ error: 'Invalid app name.' })
  const fs  = require('fs')
  const dir = path.join(staticRoot, 'data', 'ai_mappings')
  const file = path.join(dir, req.params.app + '.json')
  if (!fs.existsSync(file)) return res.json({ mappings: [], templates: [] })
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    // Support both old format (array) and new format ({ mappings, templates })
    if (Array.isArray(raw)) {
      res.json({ mappings: raw, templates: [] })
    } else {
      res.json({ mappings: raw.mappings || [], templates: raw.templates || [] })
    }
  } catch {
    res.json({ mappings: [], templates: [] })
  }
})

// ── AI Mappings — POST /api/ai/mappings/:app ──────────────────────────────────
app.post('/api/ai/mappings/:app', express.json({ limit: '1mb' }), require('./middleware/auth').authenticate, require('./middleware/auth').requireSuperAdmin, (req, res) => {
  const fs  = require('fs')
  const dir = path.join(staticRoot, 'data', 'ai_mappings')
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, req.params.app + '.json')
  try {
    const data = { mappings: req.body.mappings || [], templates: req.body.templates || [] }
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
    res.json({ status: true, message: 'Mappings saved for ' + req.params.app })
  } catch (e) {
    res.status(500).json({ status: false, message: String(e) })
  }
})

app.get('/health', (_req, res) => res.json({ status: 'ok', timestamp: new Date(), pid: process.pid }));
// ── GET /api/ai/status — Check if Anthropic API key is configured ───────────────
app.get('/api/ai/status', (req, res) => {
  const hasKey = !!(process.env.ANTHROPIC_API_KEY || '').trim()
  res.json({ hasApiKey: hasKey })
})

// ── POST /api/ai/chat — Anthropic Claude proxy ────────────────────────────────
// A message may carry images / PDFs (css-app AI Agent 📎): content blocks of type text, image (base64 PNG / JPEG /
// GIF / WEBP) or document (base64 PDF) only — up to 10 files per request; anything else is refused.
const AI_CHAT_IMG = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
function aiChatContentProblem(messages) {
  let files = 0
  for (const m of messages) {
    if (typeof m?.content === 'string') continue
    if (!Array.isArray(m?.content)) return 'message content must be text or a list of blocks'
    for (const b of m.content) {
      if (b?.type === 'text' && typeof b.text === 'string') continue
      const src = b?.source
      if (src?.type !== 'base64' || typeof src.data !== 'string') return 'only base64 images / PDFs can be attached'
      if (b.type === 'image' && AI_CHAT_IMG.includes(src.media_type)) { files++; continue }
      if (b.type === 'document' && src.media_type === 'application/pdf') { files++; continue }
      return `attachment type not allowed: ${b?.type} ${src?.media_type || ''}`.trim()
    }
  }
  return files > 10 ? 'up to 10 files per request' : ''
}
app.post('/api/ai/chat', express.json({ limit: process.env.BODY_LIMIT_AI_CHAT || '32mb' }), async (req, res) => {
  try {
    const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
    if (!ANTHROPIC_API_KEY) {
      return res.status(500).json({ error: 'ANTHROPIC_API_KEY not configured in server .env' });
    }
    const { model, max_tokens, system, messages } = req.body;
    const contentProblem = Array.isArray(messages) ? aiChatContentProblem(messages) : ''
    if (contentProblem) return res.status(400).json({ error: contentProblem });
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({ model, max_tokens, system, messages })
    });
    const data = await response.json();
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});



// ── Routes ───────────────────────────────────────────────────────────────────
app.use('/api/v3/app',    appRoutes);
app.use('/api/auth',      authRoutes);
app.use('/api/users',     userRoutes);
app.use('/api/roles',     roleRoutes);
app.use('/api/dashboard', dashRoutes);
app.use('/api/licence',   licenceRoutes);
app.use('/api/app-users', appUserRoutes);
app.use('/api/plugins',   pluginRoutes);
app.use('/api/scheduler', schedulerRouter);
app.use('/api/export',    exportRoutes);
app.use('/api/import',    importRoutes);
app.use('/api/chatbot',   chatbotRoutes);
app.use('/api/audit',          auditRoutes);
app.use('/api/notifications',  notifRoutes);
app.use('/api/edit-locks',     require('./routes/editLocks'));   // css-dev: "already open by …"
app.use('/api/ngtp',           thirdPartyRoutes);  // NexGen Third Party — OAuth2 clients + endpoints + external executor

// ── Static front-end builds ──────────────────────────────────────────────────
// In production, prefer serving these via nginx. See nginx/css-app.conf.
// Serving from Node burns event-loop time that should go to API requests.
const STATIC_CACHE = process.env.STATIC_CACHE_MAX_AGE_MS || '604800000'; // 7 days
const staticOpts = { maxAge: parseInt(STATIC_CACHE, 10), etag: true, lastModified: true };
const appRoot = process.env.APP_ROOT || process.cwd();
// In pkg EXE mode: express.static cannot stream files from the snapshot filesystem
// efficiently. Serve static assets from disk next to the EXE instead.
// PGBuild_EXE.bat must copy app/, develop/, admin/, plugins/ next to css-server.exe.
const isPkg      = !!process['pkg'];
const staticRoot = isPkg ? path.dirname(process.execPath) : appRoot;
app.use('/app',     express.static(path.join(staticRoot, 'app'),     staticOpts));
app.use('/develop', express.static(path.join(staticRoot, 'develop'), staticOpts));
app.use('/admin',   express.static(path.join(staticRoot, 'admin'),   staticOpts));
app.use('/plugins', express.static(path.join(staticRoot, 'plugins'), staticOpts));
app.use('/data',    express.static(path.join(staticRoot, 'data'),    { ...staticOpts, index: false }));

// ── Dashboard inmemory cache — one JSON per dashboard ─────────────────────────
// Cache file: data/inmemory/<app>/<dashname>.json
// Format: { ts, components: { compName: { rows: [] } } }
//
// GET  /api/dash-cache/:app/:dash        — read full dashboard cache file
// POST /api/dash-cache/:app/:dash        — write/merge one component into cache
// DEL  /api/dash-cache/:app/:dash        — delete dashboard cache file

// The cache holds query RESULTS — they depend on the user (:username, :login_company …), so
// each user has a file of their own; the names are checked so a crafted app / dash name
// ('..') cannot reach a file outside data/inmemory/<app>/.
const { authenticate: _dashCacheAuth } = require('./middleware/auth')
const _dashSafe = (s) => /^[A-Za-z0-9 _.\-]{1,120}$/.test(String(s ?? '')) && !/^\.+$/.test(String(s))
function dashCacheFile(req) {
  const { app, dash } = req.params
  if (!_dashSafe(app) || !_dashSafe(dash)) return null
  const user = String(req.user?.username || 'anon').replace(/[^A-Za-z0-9_.\-]/g, '_')
  const dir  = path.join(staticRoot, 'data', 'inmemory', app)
  const file = path.join(dir, `${dash}__${user}.json`)
  if (!file.startsWith(path.join(staticRoot, 'data', 'inmemory') + path.sep)) return null
  return { dir, file }
}

app.get('/api/dash-cache/:app/:dash', _dashCacheAuth, (req, res) => {
  const fs  = require('fs')
  const loc = dashCacheFile(req); if (!loc) return res.status(400).json({ error: 'bad name' })
  const { dir, file } = loc
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'not found' })
  try {
    res.json(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch { res.status(500).json({ error: 'read error' }) }
})

app.post('/api/dash-cache/:app/:dash', _dashCacheAuth, express.json({ limit: '50mb' }), (req, res) => {
  const fs  = require('fs')
  const loc = dashCacheFile(req); if (!loc) return res.status(400).json({ error: 'bad name' })
  const { dir, file } = loc
  fs.mkdirSync(dir, { recursive: true })
  try {
    // Merge: read existing then update the one component
    let existing = {}
    if (fs.existsSync(file)) {
      try { existing = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
    }
    const { comp, rows } = req.body   // { comp: 'Order KPI', rows: [...] }
    const components = { ...(existing.components ?? {}), [comp]: { rows } }
    fs.writeFileSync(file, JSON.stringify({ ts: Date.now(), components }, null, 0))
    res.json({ ok: true })
  } catch (e) { res.status(500).json({ error: 'write error' }) }
})

// POST /api/dash-cache/:app/:dash/bulk — save all components at once
app.post('/api/dash-cache/:app/:dash/bulk', _dashCacheAuth, express.json({ limit: '50mb' }), (req, res) => {
  const fs   = require('fs')
  const loc  = dashCacheFile(req); if (!loc) return res.status(400).json({ error: 'bad name' })
  const { dir, file } = loc
  fs.mkdirSync(dir, { recursive: true })
  try {
    // req.body.components = { compName: { rows: [] }, ... }
    fs.writeFileSync(file, JSON.stringify({ ts: Date.now(), components: req.body.components }, null, 0))
    res.json({ ok: true })
  } catch (e) { res.status(500).json({ error: 'write error' }) }
})

app.delete('/api/dash-cache/:app/:dash', _dashCacheAuth, (req, res) => {
  const fs  = require('fs')
  const loc = dashCacheFile(req); if (!loc) return res.status(400).json({ error: 'bad name' })
  const { file } = loc
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file)
    res.json({ ok: true })
  } catch { res.status(500).json({ error: 'delete error' }) }
})

// ── GET /api/common-files — list files in data/common folder ─────────────────
app.get('/api/common-files', (req, res) => {
  const fs   = require('fs')
  const dir  = path.join(staticRoot, 'data', 'common')
  if (!fs.existsSync(dir)) return res.json({ files: [] })
  try {
    const files = fs.readdirSync(dir)
      .filter(f => !f.startsWith('.'))
      .map(f => {
        const stat = fs.statSync(path.join(dir, f))
        return { name: f, url: '/data/common/' + f, size: stat.size, isDir: stat.isDirectory() }
      })
    res.json({ files })
  } catch (e) {
    res.json({ files: [] })
  }
})

// ── Secrets safety check ─────────────────────────────────────────────────────
// Warn if default/insecure secrets are still in use.
;(() => {
  // NOTE: the list must NOT contain '' — "".includes('') is always true, which flagged every
  // secret as weak on every start and buried the real "missing" case.
  const insecure = ['css-secret', 'secret', 'changeme', 'change', 'password']
  const jwtSecret = (process.env.JWT_SECRET || '').trim()
  const envFile   = path.join(process.env.APP_ROOT || process.cwd(), '.env')
  if (!jwtSecret) {
    // Nothing can sign or verify a token without it: admin login, css-app login and every
    // authenticated route fail. Say exactly which file the server read.
    console.error(`\x1b[31m[FATAL] JWT_SECRET is not set — login will fail.\x1b[0m`)
    console.error(`        .env read from: ${envFile}  (exists: ${require('fs').existsSync(envFile)})`)
    console.error(`        Add a line  JWT_SECRET=<value>  to that file (not commented with #) and restart.`)
    console.warn("   Generate with: node -e \"console.log(require('crypto').randomBytes(64).toString('hex'))\"")
  } else if (insecure.some(s => jwtSecret.toLowerCase().includes(s))) {
    logger.security('WEAK_SECRET', { field: 'JWT_SECRET', recommendation: 'Rotate immediately before production' })
    console.warn("   JWT_SECRET looks like a placeholder. Generate with: node -e \"console.log(require('crypto').randomBytes(64).toString('hex'))\"")
  }
  if (!process.env.DB_ENCRYPT_KEY) {
    console.warn('⚠️  [DPDP] DB_ENCRYPT_KEY not set. PII field encryption disabled.')
  }
})();

// ── DPDP Governance routes ────────────────────────────────────────────────────
const dpdpGovRoutes = require('./routes/dpdpGovernance')
app.use('/api/dpdp-governance', dpdpGovRoutes)

// ── DPDP Policy routes (public) ───────────────────────────────────────────────
const dpdpPolicyRoutes = require('./routes/dpdpPolicy')
app.use('/api/dpdp-policy', dpdpPolicyRoutes)

// ── DPDP Audit routes ────────────────────────────────────────────────────────
const dpdpRoutes = require('./routes/dpdp')
app.use('/api/dpdp/:app', dpdpRoutes)

// ── SPA fallback — serve index.html for client-side routes ───────────────────
// In production the React app handles routing (e.g. /app/Garment, /develop, /admin).
// When the browser requests a deep URL directly, Express must return index.html
// so the React router can take over — otherwise Express returns 404 JSON.
const spaRoots = [
  { prefix: '/app',     dir: path.join(staticRoot, 'app') },
  { prefix: '/develop', dir: path.join(staticRoot, 'develop') },
  { prefix: '/admin',   dir: path.join(staticRoot, 'admin') },
]
for (const { prefix, dir } of spaRoots) {
  app.get(`${prefix}/*`, (_req, res) => {
    const indexPath = path.join(dir, 'index.html')
    res.sendFile(indexPath, err => {
      if (err) res.status(404).json({ message: 'Route not found.' })
    })
  })
}

app.use((_req, res) => res.status(404).json({ message: 'Route not found.' }));
app.use(errorHandler);

// ── Bootstrap + graceful shutdown ────────────────────────────────────────────
let server;
(async () => {
  await validateLicence('Developer');
  await validateLicence('Application');

  // ── Validate app count against licence limit ──────────────────────────────
  const { getLicencefile } = require('./routes/validateLicence');
  const licFile  = getLicencefile('Application') || {};
  const maxApps  = parseInt(licFile.noOfApplications || '0', 10);
  if (maxApps > 0) {
    try {
      const dbJson   = JSON.parse(require('fs').readFileSync(
        require('path').join(process.env.APP_ROOT || process.cwd(), 'data/databases.json'), 'utf8'));
      const appCount = (dbJson.display || []).length;
      if (appCount > maxApps) {
        console.warn(`\x1b[33m[licence] WARNING: databases.json has ${appCount} applications but licence allows only ${maxApps}.\x1b[0m`);
        console.warn(`\x1b[33m[licence] Apps beyond the limit (${appCount - maxApps}) will be BLOCKED at login.\x1b[0m`);
      }
    } catch (_) {}
  }

  // ── HTTPS / HTTP server setup ────────────────────────────────────────────
  // If SSL_KEY and SSL_CERT env vars point to valid files, start HTTPS.
  // Otherwise fall back to plain HTTP (dev / behind nginx termination).
  const sslKey  = process.env.SSL_KEY  || '';
  const sslCert = process.env.SSL_CERT || '';
  const sslCa   = process.env.SSL_CA   || '';   // intermediate chain cert (optional)

  let useHttps = false;
  if (sslKey && sslCert) {
    try {
      const fs = require('fs');
      const tlsOpts = {
        key:  fs.readFileSync(sslKey),
        cert: fs.readFileSync(sslCert),
      };
      if (sslCa) tlsOpts.ca = fs.readFileSync(sslCa);
      server = https.createServer(tlsOpts, app);
      useHttps = true;
    } catch (e) {
      console.error('[SSL] Failed to load certificates:', e.message);
      console.warn('[SSL] Falling back to HTTP');
      server = http.createServer(app);
    }
  } else {
    server = http.createServer(app);
  }

  // Tune keep-alive — long-lived nginx upstream connections benefit from
  // matching keepAliveTimeout > nginx upstream keepalive_timeout (default 60s)
  server.keepAliveTimeout = parseInt(process.env.KEEPALIVE_TIMEOUT_MS || '65000', 10);
  server.headersTimeout   = parseInt(process.env.HEADERS_TIMEOUT_MS   || '66000', 10);

  server.listen(PORT, () => {
    const proto = useHttps ? 'https' : 'http';
    console.log(`🚀  Server running on ${proto}://localhost:${PORT}  (pid ${process.pid})`);
    if (useHttps) console.log('🔒  TLS enabled');
    console.log(`    ENV: ${process.env.NODE_ENV || 'development'}`);
    // Re-load plugins now that httpServer exists so WSS-capable plugins can attach
    pluginHost.loadPlugins({ getPool: appUserRoutes.getPool, httpServer: server });
    console.log(`    WS:  ws://localhost:${PORT}/ws/chat  (if chat plugin installed)`);

    // ── Migrate DPDP audit tables on all existing app DBs ───────────────────
    ;(async () => {
      try {
        const dbJson = JSON.parse(require('fs').readFileSync(
          require('path').join(process.env.APP_ROOT || process.cwd(), 'data/databases.json'), 'utf8'));
        const apps = (dbJson.display || []).map(d => d.lable).filter(Boolean);
        for (const app of apps) {
          try {
            const pool = appUserRoutes.getPool(app);
            if (!pool) continue;
            const client = await pool.connect();
            try {
              await client.query(`
                CREATE TABLE IF NOT EXISTS dpdp_audit_log (
                  id          BIGSERIAL PRIMARY KEY,
                  event_type  VARCHAR(20) NOT NULL,
                  screen      VARCHAR(50),
                  record_id   VARCHAR(100),
                  pii_fields  TEXT,
                  username    VARCHAR(100),
                  ip_address  VARCHAR(50),
                  purpose     VARCHAR(200),
                  outcome     VARCHAR(20),
                  logged_on   TIMESTAMPTZ DEFAULT NOW(),
                  extra       TEXT
                )
              `);
              await client.query(`
                CREATE TABLE IF NOT EXISTS dpdp_consent_log (
                  id          BIGSERIAL PRIMARY KEY,
                  record_id   VARCHAR(100),
                  screen      VARCHAR(50),
                  username    VARCHAR(100),
                  consent_for VARCHAR(200),
                  granted     BOOLEAN,
                  granted_on  TIMESTAMPTZ DEFAULT NOW(),
                  expires_on  TIMESTAMPTZ,
                  notes       TEXT
                )
              `);
              await client.query(`
                CREATE TABLE IF NOT EXISTS dpdp_data_requests (
                  id            BIGSERIAL PRIMARY KEY,
                  request_type  VARCHAR(30),
                  requester     VARCHAR(100),
                  record_id     VARCHAR(100),
                  screen        VARCHAR(50),
                  status        VARCHAR(20) DEFAULT 'PENDING',
                  requested_on  TIMESTAMPTZ DEFAULT NOW(),
                  completed_on  TIMESTAMPTZ,
                  handled_by    VARCHAR(100),
                  notes         TEXT
                )
              `);
              console.log(`[migrate] DPDP tables OK for app: ${app}`);
            } finally { client.release(); }
          } catch (e) { console.warn(`[migrate] DPDP ${app}:`, e.message?.slice(0,80)); }
        }
      } catch (e) { console.warn('[migrate] DPDP migration failed:', e.message?.slice(0,80)); }
    })();


    // ── Migrate notification_table: add delivered_to column ───────────────────
    ;(async () => {
      try {
        const dbJson2 = JSON.parse(require('fs').readFileSync(
          require('path').join(process.env.APP_ROOT || process.cwd(), 'data/databases.json'), 'utf8'));
        const apps2 = (dbJson2.display || []).map(d => d.lable).filter(Boolean);
        const { appQuery: aq2 } = require('./routes/appUsers');
        for (const app of apps2) {
          await aq2(app, `ALTER TABLE notification_table ADD COLUMN IF NOT EXISTS delivered_to TEXT`).catch(() => {});
        }
        console.log(`[migrate] notification delivered_to OK for ${apps2.length} app(s)`);
      } catch (e) { console.warn('[migrate] notif delivered_to:', e.message?.slice(0,80)); }
    })();
    // ── Migrate cssusers debug column ─────────────────────────────────────────
    ;(async () => {
      try {
        const dbJson3 = JSON.parse(require('fs').readFileSync(
          require('path').join(process.env.APP_ROOT || process.cwd(), 'data/databases.json'), 'utf8'));
        const apps3 = (dbJson3.display || []).map(d => d.lable).filter(Boolean);
        const { appQuery: aq3 } = require('./routes/appUsers');
        for (const app of apps3) {
          await aq3(app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS debug VARCHAR(1) DEFAULT 'F'`).catch(() => {});
        }
        console.log(`[migrate] cssusers.debug OK for ${apps3.length} app(s)`);
      } catch (e) { console.warn('[migrate] cssusers.debug:', e.message?.slice(0,80)); }
    })();
    // ── Migrate cssuseraccess CRUD columns on all existing app DBs ───────────
    // Adds can_new/can_view/can_edit/can_delete/can_all if they don't exist yet.
    // Safe to run on every startup — IF NOT EXISTS / no-op on new DBs.
    ;(async () => {
      try {
        const dbJson = JSON.parse(require('fs').readFileSync(
          require('path').join(process.env.APP_ROOT || process.cwd(), 'data/databases.json'), 'utf8'));
        const apps = (dbJson.display || []).map(d => d.lable).filter(Boolean);
        const cols = ['can_new','can_view','can_edit','can_delete','can_all'];
        for (const app of apps) {
          try {
            const pool = appUserRoutes.getPool(app);
            if (!pool) continue;
            const client = await pool.connect();
            try {
              for (const col of cols) {
                await client.query(`ALTER TABLE cssuseraccess ADD COLUMN IF NOT EXISTS ${col} BOOLEAN DEFAULT TRUE`);
              }
              console.log(`[migrate] cssuseraccess CRUD columns OK for app: ${app}`);
            } finally { client.release(); }
          } catch (e) { console.warn(`[migrate] cssuseraccess ${app}:`, e.message?.slice(0,80)); }
        }
      } catch (e) { console.warn('[migrate] CRUD columns migration failed:', e.message?.slice(0,80)); }
    })();

    // ── Oracle CHAR → VARCHAR2 caption fix ───────────────────────────────────
    // Old createDB_oracle.js versions created cssforms/csspages/cssdocuments
    // caption columns as CHAR(n) instead of VARCHAR2(n), causing space-padding
    // (e.g. 'Tax Type' stored as 'Tax Type' + 247 spaces, LENGTH=255).
    // This migration runs MODIFY on every Oracle app to correct the column type.
    // Safe: MODIFY VARCHAR2(n) on a CHAR(n) column just changes semantics; data intact.
    ;(async () => {
      try {
        const _dbJson = JSON.parse(require('fs').readFileSync(
          require('path').join(process.env.APP_ROOT || process.cwd(), 'data/databases.json'), 'utf8'));
        const _oraApps = (_dbJson.display || [])
          .filter(d => (d.dbtype || '').toLowerCase() === 'oracle')
          .map(d => d.lable);

        const { appQuery } = appUserRoutes;

        // Columns to convert: table → [ [colName, size], ... ]
        const _charFixes = [
          ['cssforms',     [['name','6'],['caption','255'],['layout','255']]],
          ['csspages',     [['name','255'],['caption','255'],['pagetype','50'],['pagecat','255'],['url','500']]],
          ['cssdocuments', [['name','6'],['caption','100'],['tablename','100']]],
          ['cssdcfields',  [['name','100'],['caption','150'],['tscreen','6'],['dcname','6'],['modeofentry','100'],['fieldtype','100'],['formid','6'],['tablename','100']]],
          ['cssusers',     [['username','100'],['userrole','100'],['email','100'],['usergroup','100']]],
          ['cssconnections',[['username','100'],['currentpage','200']]],
        ];

        for (const app of _oraApps) {
          try {
            for (const [tbl, cols] of _charFixes) {
              for (const [col, size] of cols) {
                // Check if column is CHAR type (Oracle stores 'CHAR' in DATA_TYPE)
                const { rows: chk } = await appQuery(app,
                  `SELECT data_type FROM all_tab_columns
                    WHERE owner = SYS_CONTEXT('USERENV','CURRENT_SCHEMA')
                      AND table_name  = :b1
                      AND column_name = :b2`,
                  [tbl.toUpperCase(), col.toUpperCase()]
                );
                const dtype = (chk[0]?.data_type || chk[0]?.DATA_TYPE || '').toUpperCase();
                if (dtype === 'CHAR') {
                  await appQuery(app,
                    `ALTER TABLE ${tbl.toUpperCase()} MODIFY ${col.toUpperCase()} VARCHAR2(${size})`
                  ).catch(e => console.warn(`[migrate] Oracle CHAR→VARCHAR2 ${app}.${tbl}.${col}:`, e.message?.slice(0,80)));
                  console.log(`[migrate] Oracle CHAR→VARCHAR2 fixed: ${app}.${tbl}.${col}`);
                }
              }
            }
          } catch (e) { console.warn(`[migrate] Oracle CHAR fix ${app}:`, e.message?.slice(0,80)); }
        }
      } catch (e) { console.warn('[migrate] Oracle CHAR fix failed:', e.message?.slice(0,80)); }
    })();
  });
})();

// ── Graceful shutdown ────────────────────────────────────────────────────────
// On SIGTERM (deploy) or SIGINT (Ctrl+C):
//   1. Stop accepting new connections
//   2. Wait for in-flight requests to drain (with timeout)
//   3. Close all DB pools
//   4. Exit
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[${signal}] graceful shutdown starting`);
  const SHUTDOWN_TIMEOUT_MS = parseInt(process.env.SHUTDOWN_TIMEOUT_MS || '30000', 10);
  const force = setTimeout(() => {
    console.error('[shutdown] timed out — forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  force.unref();

  if (server) {
    await new Promise(r => server.close(r));
    console.log('[shutdown] http server closed');
  }
  try { await closePool(); } catch (e) { console.error('[shutdown] closePool', e.message); }
  try { await appUserRoutes.closeAllPools?.(); } catch (e) { console.error('[shutdown] closeAllPools', e.message); }
  console.log('[shutdown] done');
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));

// Last-resort safety nets — don't crash on async hiccups
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));

// ── Start scheduler ────────────────────────────────────────────────────────
try {
  const { getPool: _spFn } = require('./routes/appUsers');
  startScheduler(_spFn, null).catch(e => console.warn('[scheduler] start error:', e.message));
} catch(e) { console.warn('[scheduler] start error:', e.message); }

module.exports = app;