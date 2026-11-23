/**
 * licence.js  —  src/routes/licence.js
 * Check if licence.json exists and save it.
 */

const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const CryptoJS = require('crypto-js')
const { authenticate } = require('../middleware/auth');
// Runtime files live in APP_ROOT (the folder next to the built EXE — set in app.js), NOT in
// process.cwd(): a built server started as a service / shortcut / from another folder has a
// different cwd. validateLicence.js and application.js already read APP_ROOT, so this must too —
// otherwise /check says "no licence" while the server itself has validated one.
const APP_ROOT     = process.env.APP_ROOT || process.cwd();
const LICENCE_PATH = path.join(APP_ROOT, 'data/licence.json');
const ENV_PATH     = path.join(APP_ROOT, '.env');   // app.js loads .env from APP_ROOT too
const getLocalIP = require("../services/getLocalIP");
const db = require('../config/db');
const { validateLicence } = require('./validateLicence');
// licence state is computed at startup; refresh it right after the file changes
const refreshLicenceState = async () => { await validateLicence('Developer'); await validateLicence('Application'); };


// ── GET /api/licence/check ────────────────────────────────────────────────────
// Called after login — returns exists: true/false
router.get('/check', authenticate, (_req, res) => {
    const exists = fs.existsSync(LICENCE_PATH);
    res.json({ exists });
});

// ── GET /api/licence ──────────────────────────────────────────────────────────
// Returns current licence data (keys hidden for display)
router.get('/', authenticate, (req, res) => {
    if (!fs.existsSync(LICENCE_PATH)) {
        return res.status(404).json({ message: 'Licence not found.' });
    }
    try {
        const data = JSON.parse(fs.readFileSync(LICENCE_PATH, 'utf8'));
        // Mask licKey for display security
        const masked = data.map((entry) => ({
            ...entry,
            licKey: entry.licKey
                ? entry.licKey.substring(0, 12) + '••••••••••••••••••••••••••••••••'
                : '',
        }));
        res.json({ licence: masked });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// ── POST /api/licence ─────────────────────────────────────────────────────────
// Save licence.json with the 2 entries (Developer + Application)
router.post('/', authenticate, async (req, res) => {
    try {
        const { developer, application } = req.body;

        // Validate required fields
        const required = ['name', 'GenKey', 'licKey'];
        for (const field of required) {
            if (!developer?.[field]) {
                return res.status(400).json({ message: `Developer ${field} is required.` });
            }
            if (!application?.[field]) {
                return res.status(400).json({ message: `Application ${field} is required.` });
            }
        }

        const licence = [
            { name: developer.name, GenKey: developer.GenKey, licKey: developer.licKey },
            { name: application.name, GenKey: application.GenKey, licKey: application.licKey },
        ];


        // const secretKey = process.env.LICENCE_SECRET + licence_data.GenKey;
        const baseKey = process.env.JWT_SECRET || process.env.LICENCE_SECRET || "cSs24Gee04Sar2016nagu";

        const secretKeyApp = baseKey;
        const secretKeydev = baseKey;

        let decryptedapp, decrypteddev;
        try {
            decryptedapp = CryptoJS.AES.decrypt(application.licKey, secretKeyApp).toString(CryptoJS.enc.Utf8);
            if (!decryptedapp) throw new Error('empty');
        } catch {
            throw new Error('Application licence key is invalid. Ensure the licence was generated for this server JWT_SECRET');
        }
        try {
            decrypteddev = CryptoJS.AES.decrypt(developer.licKey, secretKeydev).toString(CryptoJS.enc.Utf8);
            if (!decrypteddev) throw new Error('empty');
        } catch {
            throw new Error('Developer licence key is invalid. Ensure the licence was generated for this server JWT_SECRET');
        }

        let licence_App, licence_Dev;
        try {
            licence_App = JSON.parse(decryptedapp);
        } catch {
            throw new Error('Application licence key decrypted but contains invalid JSON');
        }
        try {
            licence_Dev = JSON.parse(decrypteddev);
        } catch {
            throw new Error('Developer licence key decrypted but contains invalid JSON');
        }
        console.log(licence_App,licence_Dev)


        const myIP = getLocalIP()

        if (licence_Dev?.appServerIP !== myIP) {
            throw new Error(`Developer licence not valid for this server`);

        }

        if (licence_App?.appServerIP !== myIP) {
            throw new Error(`Application licence not valid for this server`);

        }

        const today = new Date();
        const expAppDate = new Date(licence_App.expDate);
        const expDevDate = new Date(licence_Dev.expDate);

        today.setHours(0, 0, 0, 0);
        expAppDate.setHours(0, 0, 0, 0);
        expDevDate.setHours(0, 0, 0, 0);

        if (today > expAppDate) {
            throw new Error(`Application licence expired`);
        }
        if (today > expDevDate) {
            throw new Error(`Developer licence expired`);
        }
        const result = await db.query(`SELECT system_identifier FROM pg_control_system()`);
        const dbid = result?.rows?.[0]?.system_identifier || result?.[0]?.system_identifier;



        if (String(licence_App.dbid) !== String(dbid)) {
            throw new Error(`Application licence not valid for this database`);
        }

        if (String(licence_Dev.dbid) !== String(dbid)) {
            throw new Error(`Developer licence not valid for this database`);
        }




        fs.mkdirSync(path.dirname(LICENCE_PATH), { recursive: true });
        fs.writeFileSync(LICENCE_PATH, JSON.stringify(licence, null, 4));

        await refreshLicenceState().catch(e => console.error('[licence] refresh failed:', e.message));
        res.json({ success: true, message: 'Licence saved successfully.' });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// ── DELETE /api/licence ───────────────────────────────────────────────────────
router.delete('/', authenticate, async (_req, res) => {
    if (fs.existsSync(LICENCE_PATH)) {
        fs.unlinkSync(LICENCE_PATH);
    }
    await refreshLicenceState().catch(() => {});
    res.json({ success: true });
});


// ── GET /api/licence/env-secret ───────────────────────────────────────────────
// Returns current JWT_SECRET from .env (masked after first 8 chars)
router.get('/env-secret', authenticate, (_req, res) => {
  try {
    const envPath = ENV_PATH
    const raw = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : ''
    const jwtMatch = raw.match(/^JWT_SECRET\s*=\s*(.+)$/m)
    const licMatch = raw.match(/^LICENCE_SECRET\s*=\s*(.+)$/m)
    res.json({
      jwtSecret:     jwtMatch ? jwtMatch[1].trim()     : (process.env.JWT_SECRET      || ''),
      licenceSecret: licMatch ? licMatch[1].trim()     : (process.env.LICENCE_SECRET  || ''),
    })
  } catch (e) {
    res.status(500).json({ message: e.message })
  }
})

// ── POST /api/licence/env-secret ──────────────────────────────────────────────
// Writes JWT_SECRET to .env file
router.post('/env-secret', authenticate, (req, res) => {
  try {
    const { jwtSecret, licenceSecret } = req.body
    const envPath = ENV_PATH
    let raw = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : ''
    const setEnvKey = (src, key, val) => {
      if (!val?.trim()) return src
      const line = `${key}=${val.trim()}`
      if (new RegExp(`^${key}\\s*=`, 'm').test(src))
        return src.replace(new RegExp(`^${key}\\s*=.*$`, 'm'), line)
      return src.trimEnd() + '\n' + line + '\n'
    }
    if (jwtSecret?.trim()) {
      raw = setEnvKey(raw, 'JWT_SECRET', jwtSecret)
      process.env.JWT_SECRET = jwtSecret.trim()
    }
    if (licenceSecret?.trim()) {
      raw = setEnvKey(raw, 'LICENCE_SECRET', licenceSecret)
      process.env.LICENCE_SECRET = licenceSecret.trim()
    }
    fs.writeFileSync(envPath, raw, 'utf8')
    res.json({ success: true, message: '.env updated. Restart server for full effect.' })
  } catch (e) {
    res.status(500).json({ message: e.message })
  }
})

// ── .env key editor ───────────────────────────────────────────────────────────
// Lets the admin view / set server .env keys from the Licence Activation page
// (needed when the licence is missing and the server cannot be edited by hand).
// Only whitelisted keys can be read or written.
const G_SEC='Security & Secrets', G_DB='Database', G_SRV='Server', G_ORG='Organisation',
      G_LIM='Limits & Performance', G_REP='Reports', G_INT='Integrations', G_LOG='Logging';
const ENV_KEYS = [
  { key:'JWT_SECRET', group:G_SEC, secret:true, required:true, label:'JWT Secret',
    desc:'Signs login tokens AND decrypts licence keys. Must match the secret the licence was generated for.',
    warning:'Changing it logs everyone out and invalidates the existing licence.' },
  { key:'EXPORT_SECRET', group:G_SEC, secret:true, label:'Export Secret',
    desc:'Encrypts App Export files. Export and Import servers must use the same value.',
    builtin:'CSS-V3-Export-Default-Secret-Key!', warning:'Old export files cannot be imported after a change.' },
  { key:'DB_ENCRYPT_KEY', group:G_SEC, secret:true, label:'DB Encrypt Key (64 hex)',
    desc:'AES-256 key for PII column encryption. 64 hex characters. Empty = PII encryption disabled.',
    pattern:/^[0-9a-fA-F]{64}$/, patternMsg:'must be exactly 64 hex characters (0-9, a-f)', gen:'hex32',
    warning:'Changing it makes already-encrypted PII data unreadable.' },
  { key:'MFA_ENC_KEY', group:G_SEC, secret:true, label:'MFA Encrypt Key',
    desc:'Encrypts MFA secrets. Empty = JWT_SECRET is used.', warning:'Existing MFA enrolments stop working after a change.' },
  { key:'QR_SECRET', group:G_SEC, secret:true, label:'QR Secret',
    desc:'HMAC key for QR codes.', builtin:'CSS-QR-HMAC-Secret-2026-ChangeMe!', warning:'Existing QR codes become invalid.' },
  { key:'TP_JWT_SECRET', group:G_SEC, secret:true, label:'Third-party API Secret',
    desc:'Signs ngtp third-party tokens. Empty = JWT_SECRET + "_tp".', warning:'Issued third-party tokens stop working.' },
  { key:'DB_HOST', group:G_DB, label:'DB Host', required:true, default:'localhost' },
  { key:'DB_PORT', group:G_DB, label:'DB Port', required:true, default:'5432', num:[1,65535] },
  { key:'DB_NAME', group:G_DB, label:'DB Name', required:true },
  { key:'DB_USER', group:G_DB, label:'DB User', required:true },
  { key:'DB_PASSWORD', group:G_DB, label:'DB Password', secret:true, required:true },
  { key:'PORT', group:G_SRV, label:'Server Port', default:'3000', num:[1,65535] },
  { key:'NODE_ENV', group:G_SRV, label:'Node Env', default:'production', enum:['development','production','test'] },
  { key:'CORS_ORIGINS', group:G_SRV, label:'CORS Origins', default:'', desc:'Comma separated allowed origins.' },
  { key:'TRUST_PROXY_HOPS', group:G_SRV, label:'Trust Proxy Hops', default:'1', num:[0,10] },
  { key:'SSL_KEY', group:G_SRV, label:'SSL Key file', default:'' },
  { key:'SSL_CERT', group:G_SRV, label:'SSL Cert file', default:'' },
  { key:'SSL_CA', group:G_SRV, label:'SSL CA file', default:'' },
  { key:'JWT_EXPIRES_IN', group:G_SRV, label:'Login Token Expiry', default:'7d', pattern:/^\d+[smhd]?$/, patternMsg:'e.g. 12h, 7d' },
  { key:'CSRF_ENFORCE', group:G_SRV, label:'CSRF Enforce', default:'false', enum:['true','false'] },
  { key:'ORG_NAME', group:G_ORG, label:'Organisation Name', default:'CSS Enterprise' },
  { key:'DPO_EMAIL', group:G_ORG, label:'DPO Email', default:'dpo@csssoft.in' },
  { key:'MFA_ISSUER', group:G_ORG, label:'MFA Issuer', default:'CSS Dev' },
  { key:'CSS_DEV_URL', group:G_ORG, label:'css-dev URL', default:'' },
  { key:'CSS_DEV_MFA', group:G_ORG, label:'css-dev MFA', default:'on', enum:['on','off'] },
  { key:'DB_POOL_MAX', group:G_LIM, label:'DB Pool Max', default:'25', num:[1,500] },
  { key:'APP_POOL_MAX', group:G_LIM, label:'App DB Pool Max', default:'25', num:[1,500] },
  { key:'DB_STATEMENT_TIMEOUT_MS', group:G_LIM, label:'DB Statement Timeout (ms)', default:'30000', num:[0,3600000] },
  { key:'BODY_LIMIT_DEFAULT', group:G_LIM, label:'Body Limit (default)', default:'256kb', pattern:/^\d+(kb|mb)$/i, patternMsg:'e.g. 256kb, 4mb' },
  { key:'BODY_LIMIT_FORM', group:G_LIM, label:'Body Limit (form)', default:'4mb', pattern:/^\d+(kb|mb)$/i, patternMsg:'e.g. 4mb' },
  { key:'BODY_LIMIT_UPLOAD', group:G_LIM, label:'Body Limit (upload)', default:'20mb', pattern:/^\d+(kb|mb)$/i, patternMsg:'e.g. 20mb' },
  { key:'RL_AUTH_PER_MIN', group:G_LIM, label:'Rate limit: auth / min', default:'1000', num:[1,1e7] },
  { key:'RL_READ_PER_MIN', group:G_LIM, label:'Rate limit: read / min', default:'1400', num:[1,1e7] },
  { key:'RL_WRITE_PER_MIN', group:G_LIM, label:'Rate limit: write / min', default:'10000', num:[1,1e7] },
  { key:'SLOW_REQUEST_MS', group:G_LIM, label:'Slow request log (ms)', default:'2000', num:[0,1e7] },
  { key:'SHUTDOWN_TIMEOUT_MS', group:G_LIM, label:'Shutdown timeout (ms)', default:'30000', num:[0,1e7] },
  { key:'CLUSTER_WORKERS', group:G_LIM, label:'Cluster workers (0 = auto)', default:'0', num:[0,256] },
  { key:'REPORT_ENGINE', group:G_REP, label:'Report Engine', default:'local' },
  { key:'REPORT_SERVER', group:G_REP, label:'Report Server URL', default:'http://127.0.0.1:5000' },
  { key:'REPORT_FRX_DIR', group:G_REP, label:'FRX Folder', default:'' },
  { key:'FRX_OUTPUT', group:G_REP, label:'FRX Output', default:'pdf' },
  { key:'FRX_TIMEOUT_MS', group:G_REP, label:'FRX Timeout (ms)', default:'60000', num:[0,1e7] },
  { key:'FRX_MAX_PARALLEL', group:G_REP, label:'FRX Max Parallel', default:'2', num:[1,64] },
  { key:'FRX_TICKET_TTL', group:G_REP, label:'FRX Ticket TTL', default:'4h', pattern:/^\d+[smhd]?$/, patternMsg:'e.g. 4h' },
  { key:'FRX_WARM', group:G_REP, label:'FRX Warm start', default:'on', enum:['on','off'] },
  { key:'CHROME_PATH', group:G_REP, label:'Chrome path', default:'' },
  { key:'PDF_MAX_TABS', group:G_REP, label:'PDF Max Tabs', default:'4', num:[1,64] },
  { key:'ANTHROPIC_API_KEY', group:G_INT, label:'Anthropic API Key', secret:true, default:'' },
  { key:'LOG_LEVEL', group:G_LOG, label:'Log Level', default:'info', enum:['error','warn','info','debug'] },
  { key:'LOG_FORMAT', group:G_LOG, label:'Log Format', default:'' },
  { key:'LOG_DIR', group:G_LOG, label:'Log Folder', default:'' },
];
const ENV_MAP = Object.fromEntries(ENV_KEYS.map(k => [k.key, k]));

// Bootstrap: while no licence exists any logged-in admin may set keys (otherwise nobody could
// fix a wrong JWT_SECRET). Once licensed, only superadmin.
const envGuard = (req, res, next) => {
  if (!fs.existsSync(LICENCE_PATH) || req.user?.role === 'superadmin') return next();
  res.status(403).json({ message: 'Only a superadmin can change server .env keys once a licence is active.' });
};

const parseEnvFile = (raw) => {
  const out = {};
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (/^".*"$/.test(v) || /^'.*'$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
};
// dotenv does NOT unescape backslashes, so they are never doubled.
// Format: REPORT_FRX_DIR is always single-quoted; other values are written plain (spaces are fine
// unquoted in dotenv) and quoted only when they contain # or quote characters.
const QUOTED_KEYS = new Set(['REPORT_FRX_DIR']);
const fmtEnvValue = (v, key) => {
  const needs = QUOTED_KEYS.has(key) || /[#"'`]/.test(v);
  if (!needs) return v;
  if (!v.includes("'")) return `'${v}'`;
  if (!v.includes('"')) return `"${v}"`;
  if (!v.includes('`')) return `\`${v}\``;
  throw new Error('Value cannot contain all of \' " and `.');
};

// Put a new key inside its "# <Group>" block (creating the block + caption when missing).
const insertInGroup = (lines, group, line) => {
  const esc = group.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const h = lines.findIndex(l => new RegExp('^\\s*#\\s*' + esc + '\\s*$', 'i').test(l));
  if (h >= 0) {
    let j = h + 1;
    while (j < lines.length && lines[j].trim() !== '' && !lines[j].trim().startsWith('#')) j++;
    lines.splice(j, 0, line);
  } else {
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    lines.push('', '# ' + group, line);
  }
};

// GET /api/licence/env
router.get('/env', authenticate, envGuard, (_req, res) => {
  try {
    const file = fs.existsSync(ENV_PATH) ? parseEnvFile(fs.readFileSync(ENV_PATH, 'utf8')) : {};
    const keys = ENV_KEYS.map(k => {
      const cur = file[k.key] !== undefined ? file[k.key] : '';
      const set = cur !== '';
      return {
        key:k.key, group:k.group, label:k.label, desc:k.desc || '', secret:!!k.secret, required:!!k.required,
        default: k.default !== undefined ? k.default : '', builtin: k.builtin || '', enum:k.enum || null,
        warning:k.warning || '', canGenerate: !!k.secret, gen:k.gen || 'b64',
        set, length: cur.length,
        value: k.secret ? '' : cur,                     // secrets never leave the server
        weak: k.key === 'JWT_SECRET' && set && (cur.length < 32 || /^(change|css-secret|secret|password)/i.test(cur)),
        pendingRestart: (process.env[k.key] || '') !== cur,
      };
    });
    res.json({ keys, envFile: path.basename(ENV_PATH), licenceExists: fs.existsSync(LICENCE_PATH) });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

// GET /api/licence/env/reveal/:key — current value of one secret (same guard as the editor)
router.get('/env/reveal/:key', authenticate, envGuard, (req, res) => {
  const k = ENV_MAP[req.params.key];
  if (!k) return res.status(404).json({ message: 'Unknown key.' });
  const file = fs.existsSync(ENV_PATH) ? parseEnvFile(fs.readFileSync(ENV_PATH, 'utf8')) : {};
  res.set('Cache-Control', 'no-store').json({ value: file[k.key] || '' });
});

// POST /api/licence/env   body: { values: { KEY: "value" } }   ("" removes the line → default applies)
router.post('/env', authenticate, envGuard, (req, res) => {
  try {
    const values = req.body?.values;
    if (!values || typeof values !== 'object' || Array.isArray(values))
      return res.status(400).json({ message: 'values object required.' });
    const errors = {};
    const clean = {};
    const file = fs.existsSync(ENV_PATH) ? parseEnvFile(fs.readFileSync(ENV_PATH, 'utf8')) : {};
    for (const [key, raw] of Object.entries(values)) {
      const k = ENV_MAP[key];
      if (!k) { errors[key] = 'Unknown key.'; continue; }
      if (typeof raw !== 'string') { errors[key] = 'Must be text.'; continue; }
      const v = raw.trim();
      if (/[\r\n\0]/.test(v)) { errors[key] = 'Line breaks are not allowed.'; continue; }
      if (v === '') {
        if (k.required && !(file[key] || '').trim()) { errors[key] = 'Required.'; continue; }
        if (k.required) { errors[key] = 'Required — cannot be cleared.'; continue; }
        clean[key] = ''; continue;
      }
      if (k.enum && !k.enum.includes(v)) { errors[key] = 'Must be one of: ' + k.enum.join(', '); continue; }
      if (k.num) {
        const n = Number(v);
        if (!/^\d+$/.test(v) || n < k.num[0] || n > k.num[1]) { errors[key] = `Must be a whole number ${k.num[0]}–${k.num[1]}.`; continue; }
      }
      if (k.pattern && !k.pattern.test(v)) { errors[key] = k.patternMsg || 'Invalid format.'; continue; }
      clean[key] = v;
    }
    if (Object.keys(errors).length) return res.status(400).json({ message: 'Some values are invalid.', errors });
    if (!Object.keys(clean).length) return res.json({ success: true, changed: [], message: 'Nothing to change.' });

    let lines = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/) : [];
    for (const [key, v] of Object.entries(clean)) {
      const re = new RegExp('^\\s*' + key + '\\s*=');
      const idx = lines.findIndex(l => re.test(l));
      if (v === '') { if (idx >= 0) lines.splice(idx, 1); delete process.env[key]; continue; }
      const line = `${key}=${fmtEnvValue(v, key)}`;
      if (idx >= 0) lines[idx] = line; else insertInGroup(lines, ENV_MAP[key].group, line);
      process.env[key] = v;
    }
    let out = lines.join('\n');
    if (!out.endsWith('\n')) out += '\n';
    fs.mkdirSync(path.dirname(ENV_PATH), { recursive: true });
    if (fs.existsSync(ENV_PATH)) fs.copyFileSync(ENV_PATH, ENV_PATH + '.bak');
    fs.writeFileSync(ENV_PATH, out, 'utf8');
    res.json({ success: true, changed: Object.keys(clean), restartRequired: true,
      message: '.env saved. Restart the server (all PM2 workers) for every change to take effect.' });
  } catch (e) { res.status(500).json({ message: e.message }); }
});

module.exports = router;