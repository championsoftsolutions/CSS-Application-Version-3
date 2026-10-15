// ─────────────────────────────────────────────────────────────────────────────
// htmlPdf — print HTML → a REAL PDF (selectable / searchable text, vector lines),
// rendered by a headless Chrome / Edge exactly like the browser's Print → Save as PDF:
// @page size + margins, @page margin boxes (Printed by / Page x of y), page breaks,
// print CSS, watermark.
//
// Browser: puppeteer-core drives a Chrome / Edge that is already installed — no 170MB download.
//   1. env CHROME_PATH (full path to chrome.exe / msedge.exe / chromium)
//   2. the usual Windows / Linux / macOS install paths of Chrome, Edge, Chromium
//   3. the `puppeteer` package's own Chrome, when that package is installed
// One browser is kept open and reused (a new tab per PDF); it is relaunched if it dies.
// ─────────────────────────────────────────────────────────────────────────────
const fs = require('fs');
const path = require('path');

const CANDIDATES = [
  process.env.CHROME_PATH,
  // Windows
  process.env['PROGRAMFILES'] && path.join(process.env['PROGRAMFILES'], 'Google/Chrome/Application/chrome.exe'),
  process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google/Chrome/Application/chrome.exe'),
  process.env['LOCALAPPDATA'] && path.join(process.env['LOCALAPPDATA'], 'Google/Chrome/Application/chrome.exe'),
  process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft/Edge/Application/msedge.exe'),
  process.env['PROGRAMFILES'] && path.join(process.env['PROGRAMFILES'], 'Microsoft/Edge/Application/msedge.exe'),
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  // Linux
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge', '/snap/bin/chromium', '/opt/pw-browsers/chromium',
  // macOS
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
].filter(Boolean);

function findBrowser() {
  for (const p of CANDIDATES) { try { if (fs.existsSync(p) && fs.statSync(p).isFile()) return p; } catch { /* next */ } }
  return null;
}

// Where puppeteer-core can live:
//   • Server/node_modules (npm start / node dist/app.min.js)
//   • next to css-server.exe — the pkg EXE has no node_modules inside it, so the build script installs it into
//     <host>\pdf-deps\node_modules (or <host>\node_modules)
// puppeteer-core 24.x is CommonJS (Node 18+, works in the node18 EXE); 25.x is ES-module only (Node 22.12+).
function moduleDirs(name) {
  const exeDir = path.dirname(process.execPath);
  const bases = [process.env.PDF_DEPS_DIR, path.join(exeDir, 'pdf-deps'), exeDir, path.join(process.cwd(), 'pdf-deps'), process.cwd(), __dirname, path.join(__dirname, '..'), path.join(__dirname, '..', '..')].filter(Boolean);
  const out = [];
  for (const b of bases) {
    const d = path.join(b, 'node_modules', name);
    if (!out.includes(d) && fs.existsSync(path.join(d, 'package.json'))) out.push(d);
  }
  return out;
}
async function loadModule(name) {
  const errs = [];
  // 1. plain require (dev, or a CommonJS puppeteer-core 24.x in Server/node_modules)
  try { const m = require(name); return m.default && typeof m.default.launch === 'function' ? m.default : m; } catch (e) { errs.push(e.message.split('\n')[0]); }
  // 2. an installed copy on disk (next to the EXE …): its CommonJS entry, else its ES module entry
  for (const dir of moduleDirs(name)) {
    let pj = {}; try { pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { /* ignore */ }
    const exp = pj.exports && pj.exports['.'];
    const cjs = (exp && typeof exp === 'object' && (exp.require || exp.default)) || pj.main;
    if (cjs && !(pj.type === 'module' && !(exp && exp.require))) {
      try { const m = require(path.join(dir, cjs)); return m.default && typeof m.default.launch === 'function' ? m.default : m; }
      catch (e) { errs.push(dir + ': ' + e.message.split('\n')[0]); }
    }
    const esm = (exp && typeof exp === 'object' && exp.import) || (pj.type === 'module' ? pj.main : null);
    if (esm) {
      try { const { pathToFileURL } = require('url'); const m = await import(pathToFileURL(path.join(dir, esm)).href); return m.default && typeof m.default.launch === 'function' ? m.default : m; }
      catch (e) { errs.push(dir + ' (esm): ' + e.message.split('\n')[0]); }
    }
  }
  // 3. ES module by name (puppeteer-core 25.x on Node 22.12+)
  try { const m = await import(name); return m.default && typeof m.default.launch === 'function' ? m.default : m; } catch (e) { errs.push(e.message.split('\n')[0]); }
  const e = new Error(`${name} not found — run "npm install --omit=dev" in the server folder (its package.json lists ${name}@24), then restart (${errs.join(' | ')})`);
  e.code = 'NO_PUPPETEER'; throw e;
}

let browserP = null;     // Promise<Browser>
let busy = 0;            // tabs in use (kept small)
const MAX_TABS = Number(process.env.PDF_MAX_TABS || 4);

async function launch() {
  let puppeteer, executablePath = findBrowser();
  if (executablePath) {
    puppeteer = await loadModule('puppeteer-core');
  } else {
    try { puppeteer = await loadModule('puppeteer'); } catch { /* not installed */ }
    if (!puppeteer) {
      const e = new Error('No Chrome / Edge found for PDF. Install Google Chrome or Microsoft Edge on the server, or set CHROME_PATH in .env.');
      e.code = 'NO_BROWSER'; throw e;
    }
  }
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: executablePath || undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
  });
  browser.on('disconnected', () => { browserP = null; });
  return browser;
}
function getBrowser() {
  if (!browserP) browserP = launch().catch(e => { browserP = null; throw e; });
  return browserP;
}

/** Is a browser available for PDF? (cheap — no launch) */
function pdfAvailable() {
  const lib = moduleDirs('puppeteer-core').length > 0 || moduleDirs('puppeteer').length > 0 || (() => { try { require.resolve('puppeteer-core'); return true; } catch { return false; } })();
  return lib && (!!findBrowser() || moduleDirs('puppeteer').length > 0);
}

/**
 * html: a full HTML document (the Visual-design print HTML). Relative URLs resolve against baseUrl.
 * Returns a Buffer with the PDF.
 */
async function htmlToPdfBuffer(html, { baseUrl = '', timeoutMs = 60000 } = {}) {
  while (busy >= MAX_TABS) await new Promise(r => setTimeout(r, 100));
  busy++;
  let page;
  try {
    const browser = await getBrowser();
    page = await browser.newPage();
    page.setDefaultTimeout(timeoutMs);
    // the print HTML needs no scripts (only the preview's Print button uses one) — keep them off on the server
    await page.setJavaScriptEnabled(false);
    // only web / inline resources: no file://, chrome://, etc.
    await page.setRequestInterception(true);
    page.on('request', req => {
      const u = req.url();
      if (/^(https?:|data:|blob:|about:)/i.test(u)) req.continue().catch(() => {});
      else req.abort('accessdenied').catch(() => {});
    });
    // print look (@media print), same as the browser's Print
    await page.emulateMediaType('print');
    let doc = String(html || '');
    if (baseUrl && !/<base\s/i.test(doc)) doc = doc.replace(/<head([^>]*)>/i, `<head$1><base href="${baseUrl.replace(/"/g, '&quot;')}">`);
    await page.setContent(doc, { waitUntil: ['load', 'networkidle0'], timeout: timeoutMs });
    try { await page.evaluate(() => document.fonts && document.fonts.ready); } catch { /* ignore */ }
    const pdf = await page.pdf({
      preferCSSPageSize: true,     // @page size / margins of the design
      format: 'A4',                // only when the HTML has no @page size
      printBackground: true,       // fills, header colours, watermark
      displayHeaderFooter: false,  // the design's own @page margin boxes are used
      timeout: timeoutMs,
    });
    return Buffer.from(pdf);
  } finally {
    busy--;
    if (page) page.close().catch(() => {});
  }
}

async function closeBrowser() {
  const p = browserP; browserP = null;
  if (p) { try { (await p).close(); } catch { /* ignore */ } }
}
process.once('exit', () => { closeBrowser(); });

module.exports = { htmlToPdfBuffer, pdfAvailable, closeBrowser };