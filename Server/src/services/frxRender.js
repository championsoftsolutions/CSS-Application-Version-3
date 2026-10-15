'use strict';
/**
 * frxRender.js — FastReport printing inside our own project (no ReportServer).
 *
 * Runs the bundled .NET command-line renderer (Server/tools/frx-render) once per
 * print:  FrxRender --report <file.frx> --out <tmp.pdf>   with JSON options on stdin.
 *
 * .env
 *   REPORT_FRX_DIR     folder with <app>/<form>/<name>.frx   (required)
 *   FRX_RENDERER       path to FrxRender(.exe)   default: <APP_ROOT>/tools/frx-render/publish/FrxRender.exe
 *   FRX_DB_OVERRIDE    on | off   (default on) — point the .frx connections of the app's DB type
 *                      (postgres / oracle / mssql) at this app's database
 *   FRX_TIMEOUT_MS     default 60000
 *   FRX_MAX_PARALLEL   default 2 (renders at the same time; the rest wait)
 *   FRX_DEBUG          on → log each query's parameters and row counts to the Node console
 *   FRX_OUTPUT         pdf (default) | html — html = real text; print / Save as PDF from the browser
 */
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const SAFE_SEG = /^[A-Za-z0-9_-]+$/;
const SAFE_NAME = /^[A-Za-z0-9_\- ]{1,100}$/;

function rendererPath() {
  if (process.env.FRX_RENDERER && process.env.FRX_RENDERER.trim()) return path.resolve(process.env.FRX_RENDERER.trim());
  const exe = process.platform === 'win32' ? 'FrxRender.exe' : 'FrxRender';
  return path.join(process.env.APP_ROOT || process.cwd(), 'tools', 'frx-render', 'publish', exe);
}

/** "Garment/fplan/Test.frx" or "Garment\\fplan\\Test" → absolute path inside REPORT_FRX_DIR (or throws). */
function resolveReportFile(app, report) {
  const root = process.env.REPORT_FRX_DIR && process.env.REPORT_FRX_DIR.trim();
  if (!root) throw Object.assign(new Error('REPORT_FRX_DIR is not configured on the server (.env).'), { status: 501, code: 'FRX_NOT_CONFIGURED' });
  const parts = String(report || '').replace(/\\/g, '/').replace(/\.frx$/i, '').split('/').filter(Boolean);
  if (parts.length !== 3) throw Object.assign(new Error('Invalid report path.'), { status: 400 });
  const [a, form, name] = parts;
  if (a !== app || !SAFE_SEG.test(form) || !SAFE_NAME.test(name)) throw Object.assign(new Error('Invalid report path.'), { status: 400 });
  const rootAbs = path.resolve(root);
  const full = path.resolve(rootAbs, a, form, `${name}.frx`);
  if (!full.startsWith(rootAbs + path.sep)) throw Object.assign(new Error('Invalid report path.'), { status: 400 });
  if (!fs.existsSync(full)) throw Object.assign(new Error(`Report not found: ${a}/${form}/${name}.frx`), { status: 404 });
  return full;
}

/**
 * Connection for the app's database type, in the format of the matching
 * FastReport connector (same credentials the Node pools use):
 *   postgres → Npgsql      oracle → ODP.NET Managed      mssql → SqlClient
 * Returns { kind, value } or null (unknown type → the .frx keeps its own connection).
 */
function appConnection(cfg) {
  if (!cfg) return null;
  const type = String(cfg.dbtype || 'postgres').toLowerCase();
  const q = (v) => (/[;=\s'"]/.test(String(v)) ? `'${String(v).replace(/'/g, "''")}'` : String(v));
  // resolveApp() defaults the port to 5432 when databases.json has none
  const port = (def) => (!cfg.port || (cfg.port === 5432 && def !== 5432) ? def : cfg.port);

  if (type === 'postgres' || type === 'pg') {
    const parts = [
      `Host=${q(cfg.host)}`, `Port=${port(5432)}`, `Database=${q(cfg.database)}`,
      `Username=${q(cfg.user)}`, `Password=${q(cfg.password ?? '')}`,
    ];
    if (cfg.schemaName) parts.push(`Search Path=${q(cfg.schemaName)},public`);
    return { kind: 'postgres', value: parts.join(';') };
  }
  if (type === 'oracle') {
    // dbname in databases.json is the service name (e.g. xe)
    return {
      kind: 'oracle',
      value: `User Id=${q(cfg.user)};Password=${q(cfg.password ?? '')};Data Source=${cfg.host}:${port(1521)}/${cfg.database}`,
    };
  }
  if (type === 'mssql') {
    return {
      kind: 'mssql',
      value: `Server=${cfg.host},${port(1433)};Database=${q(cfg.database)};User Id=${q(cfg.user)};Password=${q(cfg.password ?? '')};TrustServerCertificate=True`,
    };
  }
  return null;
}

// ── Per-report settings: <REPORT_FRX_DIR>/<app>/<form>/_settings.json ─────────
//   { "reports": { "<report name>": { "output": "pdf" | "html" } } }
// Missing / "default" → FRX_OUTPUT from .env (pdf if unset).
const SETTINGS_FILE = '_settings.json';
function readFormSettings(dir) {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(dir, SETTINGS_FILE), 'utf8'));
    return d && typeof d === 'object' && d.reports && typeof d.reports === 'object' ? d : { reports: {} };
  } catch { return { reports: {} }; }
}
function writeFormSettings(dir, data) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, SETTINGS_FILE);
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, f);
}
/** Look up one report's setting (case-insensitive name). */
function reportSetting(dir, name) {
  const reports = readFormSettings(dir).reports;
  const key = Object.keys(reports).find((k) => k.toLowerCase() === String(name).toLowerCase());
  return key ? reports[key] : {};
}
/** output: 'pdf' | 'html' | 'default' (removes the override). */
function setReportOutput(dir, name, output) {
  const data = readFormSettings(dir);
  for (const k of Object.keys(data.reports)) if (k.toLowerCase() === String(name).toLowerCase()) delete data.reports[k];
  if (output === 'pdf' || output === 'html') data.reports[name] = { ...(data.reports[name] || {}), output };
  writeFormSettings(dir, data);
}
function defaultOutput() {
  return String(process.env.FRX_OUTPUT || 'pdf').toLowerCase() === 'html' ? 'html' : 'pdf';
}

// ── Small concurrency gate ───────────────────────────────────────────────────
let running = 0;
const waiting = [];
async function withSlot(fn) {
  const max = Math.max(1, parseInt(process.env.FRX_MAX_PARALLEL || '2', 10));
  if (running >= max) await new Promise((r) => waiting.push(r));
  running++;
  try { return await fn(); }
  finally { running--; const next = waiting.shift(); if (next) next(); }
}

// Print bar + print CSS added to HTML output (the PDF viewer has its own toolbar; HTML has none)
const HTML_EXTRA_HEAD = `<style>
@page { margin: 0; }
@media screen { body { background:#e5e7eb; margin:0; padding-top:48px; } }
@media print  { .css-frx-bar { display:none !important; } body { background:#fff; padding:0 !important; }
  [class^="frpage"] { border:none !important; box-shadow:none !important; margin:0 !important; } }
.css-frx-bar { position:fixed; top:0; left:0; right:0; height:40px; z-index:2147483647; display:flex;
  align-items:center; justify-content:center; gap:10px; background:#1f2937; font:600 13px Arial,sans-serif; }
.css-frx-bar button { padding:6px 16px; border:none; border-radius:6px; cursor:pointer; font:inherit; }
</style>`;
const HTML_BAR = `<div class="css-frx-bar"><button id="css-frx-print" type="button" style="background:#2563eb;color:#fff">🖨 Print / Save as PDF</button>
<span style="color:#9ca3af;font-weight:400">In the print dialog set Margins: None and tick "Background graphics"</span></div>
<script>(function(){var b=document.getElementById('css-frx-print');if(b)b.addEventListener('click',function(){window.print()})})()</script>`;
// (no inline onclick — helmet's default CSP has script-src-attr 'none')
function decorateHtml(buf) {
  let html = buf.toString('utf8');
  html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${HTML_EXTRA_HEAD}</head>`) : HTML_EXTRA_HEAD + html;
  html = /<body[^>]*>/i.test(html) ? html.replace(/<body[^>]*>/i, (m) => `${m}${HTML_BAR}`) : HTML_BAR + html;
  return Buffer.from(html, 'utf8');
}

/**
 * Render → { buffer, contentType }.
 * @param {object} o  { app, report, recordid, screen, param (object|string), appCfg (resolveApp result) }
 */
// ══════════════════════════════════════════════════════════════════════════════
// Warm workers: FrxRender --serve stays running; one JSON line per print.
// Saves .NET start-up and keeps compiled report scripts cached → faster prints.
//   FRX_WARM             on (default) | off → one process per print
//   FRX_IDLE_MIN         stop idle workers after N minutes (default 10)
//   FRX_WORKER_MAX_JOBS  restart a worker after N prints (default 300, memory hygiene)
//   FRX_PREWARM          on → start one worker when the server starts
// ══════════════════════════════════════════════════════════════════════════════
const TAG = '@@FRX@@';
let warmUnsupported = false;           // old FrxRender.exe without --serve → one-shot
let jobSeq = 0;

class FrxWorker {
  constructor(exe) {
    this.exe = exe; this.jobs = 0; this.busy = false; this.dead = false;
    this.pending = null; this.lastUsed = Date.now(); this.buf = '';
    this.proc = spawn(exe, ['--serve'], { windowsHide: true, cwd: path.dirname(exe) });
    this.ready = new Promise((resolve, reject) => { this._readyOk = resolve; this._readyFail = reject; });
    const readyTimer = setTimeout(() => this._fail(new Error('FrxRender --serve did not start (old renderer build?)'), true), 30000);
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk;
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim(); this.buf = this.buf.slice(nl + 1);
        if (!line.startsWith(TAG)) continue;              // ignore stray output
        let msg; try { msg = JSON.parse(line.slice(TAG.length)); } catch { continue; }
        if (msg.ready) { clearTimeout(readyTimer); this._readyOk(); continue; }
        const job = this.pending;
        if (job && String(msg.id) === String(job.id)) { this.pending = null; clearTimeout(job.timer); job.resolve(msg); }
      }
    });
    this.proc.stderr.on('data', () => {});                // render logs come back in the reply
    this.proc.on('error', (e) => { clearTimeout(readyTimer); this._fail(e, true); });
    this.proc.on('exit', (code) => { clearTimeout(readyTimer); this._fail(new Error(`FastReport renderer exited (code ${code}).`), code === 2); });
    this.proc.stdin.on('error', () => {});
  }
  _fail(err, startupProblem) {
    if (this.dead) return;
    this.dead = true;
    try { this.proc.kill(); } catch (_) {}
    this._readyFail(Object.assign(err, { startup: startupProblem }));
    if (this.pending) { clearTimeout(this.pending.timer); this.pending.reject(err); this.pending = null; }
  }
  run(req, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = String(++jobSeq);
      const timer = setTimeout(() => {
        this.pending = null;
        this._fail(Object.assign(new Error(`Report timed out after ${timeoutMs / 1000}s.`), { status: 504 }));
        reject(Object.assign(new Error(`Report timed out after ${timeoutMs / 1000}s.`), { status: 504 }));
      }, timeoutMs);
      this.pending = { id, resolve, reject, timer };
      this.jobs++; this.lastUsed = Date.now();
      this.proc.stdin.write(JSON.stringify({ id, ...req }) + '\n');
    });
  }
  stop() { if (!this.dead) { try { this.proc.stdin.write('{"quit":true}\n'); } catch (_) {} setTimeout(() => this._fail(new Error('stopped')), 2000); } }
}

const pool = { workers: [], waiting: [] };
function poolSize() { return Math.max(1, parseInt(process.env.FRX_MAX_PARALLEL || '2', 10)); }

async function acquireWorker(exe) {
  for (;;) {
    pool.workers = pool.workers.filter((w) => !w.dead);
    const idle = pool.workers.find((w) => !w.busy);
    if (idle) { idle.busy = true; return idle; }
    if (pool.workers.length < poolSize()) {
      const w = new FrxWorker(exe); w.busy = true; pool.workers.push(w);
      return w;
    }
    await new Promise((r) => pool.waiting.push(r));
  }
}
function releaseWorker(w) {
  w.busy = false;
  const maxJobs = parseInt(process.env.FRX_WORKER_MAX_JOBS || '300', 10);
  if (w.jobs >= maxJobs) w.stop();
  const next = pool.waiting.shift(); if (next) next();
}
// Stop idle workers (frees ~100 MB each)
setInterval(() => {
  const idleMs = parseFloat(process.env.FRX_IDLE_MIN || '10') * 60000;
  for (const w of pool.workers) if (!w.busy && !w.dead && Date.now() - w.lastUsed > idleMs) w.stop();
}, 60000).unref();
process.once('exit', () => { for (const w of pool.workers) try { w.proc.kill(); } catch (_) {} });

async function runWarm(exe, req, timeoutMs) {
  const w = await acquireWorker(exe);
  try {
    await w.ready;
    const msg = await w.run(req, timeoutMs);
    return { ok: !!msg.ok, error: msg.error || '', log: msg.log || '' };
  } catch (e) {
    if (e.startup) warmUnsupported = true;       // fall back to one-shot from now on
    throw e;
  } finally { releaseWorker(w); }
}

function runOneShot(exe, req, timeoutMs) {
  return withSlot(() => new Promise((resolve, reject) => {
    const child = spawn(exe, ['--report', req.report, '--out', req.out, '--format', req.format], { windowsHide: true, cwd: path.dirname(exe) });
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); }, timeoutMs);
    child.stderr.on('data', (d) => { if (stderr.length < 20000) stderr += d.toString(); });
    child.on('error', (e) => { clearTimeout(timer); reject(Object.assign(new Error(`Could not start FastReport renderer: ${e.message}`), { status: 500 })); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (signal || code === null) return reject(Object.assign(new Error(`Report timed out after ${timeoutMs / 1000}s.`), { status: 504 }));
      resolve({ ok: code === 0, error: code === 0 ? '' : (stderr || `exit code ${code}`), log: code === 0 ? stderr : '' });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(req.options));
  }));
}

/** Start one warm worker now (optional, FRX_PREWARM=on). */
function prewarm() {
  try {
    const exe = rendererPath();
    if (!fs.existsSync(exe) || warmUnsupported || String(process.env.FRX_WARM ?? 'on').toLowerCase() === 'off') return;
    if (pool.workers.length === 0) pool.workers.push(new FrxWorker(exe));
  } catch (_) { /* ignore */ }
}
if (String(process.env.FRX_PREWARM || '').toLowerCase() === 'on') setTimeout(prewarm, 3000).unref();

async function renderFrx(o) {
  const exe = rendererPath();
  if (!fs.existsSync(exe)) {
    throw Object.assign(new Error(`FastReport renderer not found at ${exe}. Build Server/tools/frx-render (build.bat) or set FRX_RENDERER.`), { status: 501, code: 'FRX_RENDERER_MISSING' });
  }
  const reportFile = resolveReportFile(o.app, o.report);

  // Parameters: fixed ones always + every scalar header value of the form
  let paramObj = o.param;
  if (typeof paramObj === 'string') { try { paramObj = JSON.parse(paramObj); } catch { paramObj = null; } }
  const parameters = {
    recordid: o.recordid === undefined || o.recordid === null || o.recordid === '' ? null
      : (isNaN(Number(o.recordid)) ? String(o.recordid) : Number(o.recordid)),
    appname: o.app,
    screen:  o.screen || '',
    param:   typeof o.param === 'string' ? o.param : JSON.stringify(o.param ?? {}),
  };
  if (paramObj && typeof paramObj === 'object' && !Array.isArray(paramObj)) {
    for (const [k, v] of Object.entries(paramObj)) {
      if (k in parameters) continue;
      let val = v;
      if (val && typeof val === 'object' && !Array.isArray(val) && 'value' in val) val = val.value;  // Select option
      if (val === null || ['string', 'number', 'boolean'].includes(typeof val)) parameters[k] = val;
    }
  }
  const useDb = String(process.env.FRX_DB_OVERRIDE ?? 'on').toLowerCase() !== 'off';
  const debug = String(process.env.FRX_DEBUG || '').toLowerCase() === 'on';
  const options = { parameters, connection: useDb ? appConnection(o.appCfg) : null, debug };

  // Order: explicit request → this report's css-dev setting → FRX_OUTPUT (.env) → pdf
  const perReport = reportSetting(path.dirname(reportFile), path.basename(reportFile, '.frx')).output;
  const format = String(o.format || perReport || defaultOutput()).toLowerCase() === 'html' ? 'html' : 'pdf';
  const outFile = path.join(os.tmpdir(), `css-frx-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${format}`);
  const timeoutMs = parseInt(process.env.FRX_TIMEOUT_MS || '60000', 10);
  const req = { report: reportFile, out: outFile, format, options };

  const warm = !warmUnsupported && String(process.env.FRX_WARM ?? 'on').toLowerCase() !== 'off';
  let result;
  const cleanup = () => fs.unlink(outFile, () => {});
  try {
    if (warm) {
      try { result = await runWarm(exe, req, timeoutMs); }
      catch (e) {
        if (!e.startup) throw e;
        console.warn('[frxRender] warm mode unavailable, using one process per print:', e.message);
        result = await runOneShot(exe, req, timeoutMs);
      }
    } else {
      result = await runOneShot(exe, req, timeoutMs);
    }
  } catch (e) { cleanup(); throw e; }

  if (!result.ok) {
    cleanup();
    const first = String(result.error).split(/\r?\n/).find((l) => l.trim()) || 'unknown error';
    throw Object.assign(new Error(`Report failed: ${first.trim()}`), { status: 500, detail: result.error });
  }
  if (debug && result.log) console.log(`[frx-debug] ${path.basename(reportFile)}\n${result.log}`);

  const buf = await fs.promises.readFile(outFile).finally(cleanup);
  return format === 'html'
    ? { buffer: decorateHtml(buf), contentType: 'text/html; charset=utf-8' }
    : { buffer: buf, contentType: 'application/pdf' };
}

/**
 * Converted reports have data sources without columns. Let FastReport ask the
 * database and save them into the .frx (exact .NET types; DB password not saved).
 * Returns { ok, error, log }. The file is only replaced when the renderer succeeded
 * in writing it (even with per-query errors, which are returned in `error`).
 */
async function refreshSchema({ reportFile, appCfg }) {
  const exe = rendererPath();
  if (!fs.existsSync(exe)) return { ok: false, error: `FastReport renderer not found at ${exe}.`, log: '' };
  const tmp = path.join(os.tmpdir(), `css-frx-schema-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.frx`);
  const useDb = String(process.env.FRX_DB_OVERRIDE ?? 'on').toLowerCase() !== 'off';
  const req = { report: reportFile, out: tmp, format: 'schema', options: { parameters: {}, connection: useDb ? appConnection(appCfg) : null } };
  const timeoutMs = parseInt(process.env.FRX_TIMEOUT_MS || '60000', 10);
  const warm = !warmUnsupported && String(process.env.FRX_WARM ?? 'on').toLowerCase() !== 'off';
  let result;
  try {
    result = warm ? await runWarm(exe, req, timeoutMs).catch((e) => (e.startup ? runOneShot(exe, req, timeoutMs) : Promise.reject(e)))
                  : await runOneShot(exe, req, timeoutMs);
  } catch (e) { return { ok: false, error: e.message, log: '' }; }
  if (fs.existsSync(tmp)) {
    fs.copyFileSync(tmp, reportFile);
    fs.unlink(tmp, () => {});
  }
  return result;
}

/**
 * For the Designer: fill EMPTY connection strings in a .frx with a design-time
 * connection, so converted / blank reports open ready to use.
 *   FRX_DESIGN_CONNECTION = off                → leave the file as it is
 *   FRX_DESIGN_CONNECTION = app (default)      → this app's own DB user (databases.json)
 *   FRX_DESIGN_CONNECTION = <connection string> → that string for every app (e.g. a dev superuser)
 * Only connections of the app's DB type with an empty ConnectionString are touched;
 * print always uses the app connection anyway (FRX_DB_OVERRIDE).
 */
function withDesignConnection(xml, appCfg) {
  const mode = String(process.env.FRX_DESIGN_CONNECTION ?? 'app').trim();
  if (!mode || mode.toLowerCase() === 'off') return xml;
  const conn = appConnection(appCfg);
  if (!conn) return xml;
  const value = mode.toLowerCase() === 'app' ? conn.value : mode;
  const tag = conn.kind === 'oracle' ? 'OracleDataConnection' : conn.kind === 'mssql' ? 'MsSqlDataConnection' : 'PostgresDataConnection';
  const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // Empty attribute, or no attribute at all — FastReport's own Save() (e.g. after the
  // schema step of an .fr3 import) omits an empty ConnectionString completely.
  return String(xml).replace(new RegExp(`<${tag}\\b([^>]*?)(\\/?)>`, 'g'), (m, attrs, selfClose) => {
    if (/\sConnectionString="[^"]+"/.test(attrs)) return m;                 // already has one
    const rest = attrs.replace(/\sConnectionString=""/, '');
    return `<${tag}${rest} ConnectionString="${escAttr(value)}"${selfClose}>`;
  });
}

module.exports = { renderFrx, refreshSchema, withDesignConnection, resolveReportFile, appConnection, rendererPath, reportSetting, setReportOutput, defaultOutput, prewarm };