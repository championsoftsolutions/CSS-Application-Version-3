/**
 * services/plugins/host.js
 *
 * Server plugin host for CSS V3 with an install/activation model.
 *
 *   • DISCOVERY (metadata only, NO code execution):
 *       Each plugin folder Server/plugins/<name>/ ships a `plugin.json` manifest
 *       { id, name, title, description, type }. The host reads manifests to LIST
 *       available plugins WITHOUT requiring/instantiating their code.
 *
 *   • INSTALL STATE (persisted):
 *       data/plugins.json → { "installed": ["<id>", ...] }. Only ids listed here
 *       are loaded. A plugin that is not installed is never require()'d, never
 *       instantiated, never started, and cannot be executed.
 *
 *   • LIFECYCLE:
 *       loadPlugins() discovers manifests, then activates only installed plugins
 *       (require → new (if class) → install() → start()). install(id)/uninstall(id)
 *       persist the flag and load/unload the plugin at runtime (uninstall also
 *       drops it from require.cache so a later re-install re-evaluates the code).
 *
 * Plugin contract: { id, name, title, description, type,
 *                     install?(), start?(), stop?(), uninstall?(),
 *                     execute(action, param, ctx) => Promise<ActionResult> }
 */
const fs   = require('fs');
const path = require('path');

const IS_PKG = !!process['pkg'];
const PLUGINS_DIR = process.env.PLUGINS_DIR   || path.resolve((process.env.APP_ROOT || process.cwd()), 'plugins');
// In pkg EXE mode, plugins are embedded in the snapshot at __dirname/plugins
const SNAPSHOT_PLUGINS_DIR = IS_PKG ? path.join(__dirname, 'plugins') : null;
const STATE_FILE  = process.env.PLUGINS_STATE || path.resolve((process.env.APP_ROOT || process.cwd()), 'data', 'plugins.json');

const manifests = new Map();   // id → { id, name, title, description, type, dir }
const active    = new Map();   // id → live plugin instance (installed + loaded)
let injection   = {};

// ── persisted install state ───────────────────────────────────────────────────
function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE).toString()).installed || []; }
  catch { return []; }
}
function writeState(ids) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify({ installed: [...new Set(ids)] }, null, 2));
}

// ── discovery: read manifests only (never loads plugin code) ──────────────────
function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p).toString()); } catch { return null; }
}
function discover() {
  manifests.clear();

  // Determine which directories to scan:
  // - EXE mode: scan embedded snapshot dir (SNAPSHOT_PLUGINS_DIR)
  // - JS mode: scan external PLUGINS_DIR on disk
  const dirsToScan = [];
  // In EXE mode: scan embedded snapshot first, then also external disk dir
  // so plugins copied to v3host/plugins/ on disk override the embedded snapshot.
  if (IS_PKG && SNAPSHOT_PLUGINS_DIR && fs.existsSync(SNAPSHOT_PLUGINS_DIR)) {
    dirsToScan.push(SNAPSHOT_PLUGINS_DIR);
  }
  // Always scan external disk dir too (works in both EXE and JS mode)
  if (fs.existsSync(PLUGINS_DIR)) {
    if (!dirsToScan.includes(PLUGINS_DIR)) dirsToScan.push(PLUGINS_DIR);
  }
  if (dirsToScan.length === 0) {
    if (!IS_PKG) console.log(`[plugins] no plugins dir at ${PLUGINS_DIR}`);
    return;
  }

  for (const scanDir of dirsToScan) {
  for (const entry of fs.readdirSync(scanDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(scanDir, entry.name);
    const man = readJsonSafe(path.join(dir, 'plugin.json'));        // primary metadata source
    const pkg = readJsonSafe(path.join(dir, 'package.json')) || {}; // fallback source
    const pm  = (pkg && typeof pkg.plugin === 'object' && pkg.plugin) ? pkg.plugin : {}; // package.json "plugin" block
    if (!man && !Object.keys(pm).length)
      console.warn(`[plugins] "${entry.name}": no plugin.json nor package.json "plugin" block — limited metadata`);
    const meta = {
      id:          (man && man.id)          || pm.id          || entry.name,
      name:        (man && man.name)        || pm.name        || pkg.name        || entry.name,
      title:       (man && man.title)       || pm.title       || undefined,
      description: (man && man.description) || pm.description  || pkg.description || undefined,
      type:        (man && man.type)        || pm.type        || undefined,
      actions:     (man && man.actions)     || pm.actions     || [],
      dir,
    };
    manifests.set(meta.id, meta);
  }
  } // end dirsToScan loop
}

// ── load / unload a single plugin (only for installed ones) ───────────────────
function loadOne(id) {
  const meta = manifests.get(id);
  if (!meta) throw new Error(`Unknown plugin: ${id}`);
  let mod = require(meta.dir);
  mod = (mod && mod.default) ? mod.default : mod;
  const plugin = (typeof mod === 'function') ? new mod(injection) : mod;
  if (!plugin || typeof plugin.execute !== 'function') throw new Error(`Invalid plugin: ${id}`);
  plugin._injection = injection;
  try { plugin.install && plugin.install(); } catch (e) { console.error(`[plugins] ${id} install`, e.message); }
  try { plugin.start   && plugin.start();   } catch (e) { console.error(`[plugins] ${id} start`,   e.message); }
  active.set(id, plugin);
  return plugin;
}
function unloadOne(id) {
  const p = active.get(id);
  if (p) { try { p.stop && p.stop(); } catch (e) { console.error(`[plugins] ${id} stop`, e.message); } }
  active.delete(id);
  // evict from require cache so a future install re-evaluates the module
  try {
    const meta = manifests.get(id);
    if (meta) { const resolved = require.resolve(meta.dir); delete require.cache[resolved]; }
  } catch { /* ignore */ }
}

// ── startup: discover all, activate only installed ────────────────────────────
function loadPlugins(inj = {}) {
  injection = inj;
  discover();
  active.clear();
  const installed = readState();
  for (const id of installed) {
    if (!manifests.has(id)) { if (!IS_PKG) console.warn(`[plugins] installed but folder missing: ${id}`); continue; }
    try {
      loadOne(id);
      // If plugin has attachWSS and we have an httpServer, attach it
      const p = active.get(id);
      if (p?.attachWSS && inj.httpServer) {
        try { p.attachWSS(inj.httpServer); } catch (e) { console.error(`[plugins] ${id} attachWSS`, e.message); }
      }
      console.log(`[plugins] activated ${id}`);
    }
    catch (e) { console.error(`[plugins] activate failed ${id}:`, e.message); }
  }
  console.log(`[plugins] discovered ${manifests.size}, active ${active.size}`);
  return active;
}

// ── public API ────────────────────────────────────────────────────────────────
function list() {
  const installed = new Set(readState());
  return [...manifests.values()].map(m => ({
    id: m.id, name: m.name, title: m.title, description: m.description, type: m.type,
    actions: m.actions || [],
    installed: installed.has(m.id),
    status: active.has(m.id) ? 'Running' : (installed.has(m.id) ? 'Installed' : 'Not Installed'),
  }));
}

function install(id) {
  if (!manifests.has(id)) return { status: false, message: `Unknown plugin: ${id}` };
  const ids = readState();
  if (!ids.includes(id)) { ids.push(id); writeState(ids); }
  if (!active.has(id)) {
    try { loadOne(id); }
    catch (e) { return { status: false, message: `Install failed: ${e.message}` }; }
  }
  return { status: true, message: 'Installed', data: list().filter(p => p.id === id) };
}

function uninstall(id) {
  const ids = readState().filter(x => x !== id);
  writeState(ids);
  unloadOne(id);
  return { status: true, message: 'Uninstalled', data: list().filter(p => p.id === id) };
}

async function execute(id, action, param, ctx) {
  const plugin = active.get(id);
  if (!plugin) {
    const known = manifests.has(id);
    return { status: false, data: [],
      message: known ? `Plugin "${id}" is not installed/active` : `Plugin not found: ${id}` };
  }
  return plugin.execute(action, param, ctx);
}

function stopAll() {
  for (const id of [...active.keys()]) {
    const p = active.get(id);
    try { p.stop && p.stop(); } catch (e) { console.error(`[plugins] ${id} stop`, e.message); }
  }
}

module.exports = { loadPlugins, discover, list, install, uninstall, execute, stopAll, PLUGINS_DIR, STATE_FILE };