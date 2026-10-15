/**
 * instanceManager.js  —  src/services/instanceManager.js
 * Manages per-application PostgreSQL connection pools.
 */

const { Pool } = require('pg');
const fs       = require('fs');
const path     = require('path');

// ── In-memory pool registry (appName → pg.Pool) ───────────────────────────────
const pgConnection = new Map();

// FIX 1: Was reading from  config/dbuser.json
//        application.js WRITES to  data/databases.json
//        Both must point to the same file.
// Lazy path — ensures process.env.APP_ROOT set by app.js is available
const getDbJsonPath = () => path.join(
  process.env.APP_ROOT || path.dirname(process.execPath) || process.cwd(),
  'data/databases.json'
);

// ─────────────────────────────────────────────────────────────────────────────
/**
 * Read connection config for a given app label from databases.json.
 * @param {string} appName
 * @returns {{ host, port, database, user, password }}
 */
function dbConfigSetup(appName) {
  try {
    // PKG: fs.readFileSync may fail on external files — use require() which
    // PKG handles better, or fall back to native fs via process binding
    let raw, JsonData
    raw = fs.readFileSync(getDbJsonPath(), 'utf8')
    JsonData = JSON.parse(raw)

    const idx = JsonData.display.findIndex(x => x.lable === appName);
    if (idx === -1) throw new Error(`App "${appName}" not found in databases.json`);

    const disp   = JsonData.display[idx];
    const constr = JsonData.database[idx];
    const cfg    = parseConnString(constr);
    cfg.dbtype   = (disp.dbtype || constr.dbtype || 'postgres').toLowerCase();
    return cfg;

  } catch (error) {
    throw new Error(`DB_CONFIG_ERROR: ${error.message}`);
  }
}

/**
 * Parse stored libpq-style connection string into a pg Pool config object.
 * e.g. "host=localhost port=5432 dbname=myapp_db" → { host, port, database, user, password }
 */
function parseConnString(constr) {
  const parts = {};
  (constr.connectString || '').split(' ').forEach(pair => {
    const [k, v] = pair.split('=');
    if (k && v) parts[k] = v;
  });
  return {
    host:     parts.host   || 'localhost',
    port:     parseInt(parts.port || '5432'),
    database: parts.dbname || constr.database || '',
    user:     constr.user,
    password: constr.password,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
/**
 * Creates and registers a pg.Pool for the given app.
 * Must be called AFTER createDBDefTable — role/schema must exist first.
 * @param {string} appName
 */
async function addInstance(appName) {
  if (pgConnection.has(appName)) return; // already registered

  const constr = dbConfigSetup(appName);

  // Non-PG apps (Oracle, MSSQL, MySQL) use their own adapter — no pg.Pool needed
  if (constr.dbtype && constr.dbtype !== 'postgres' && constr.dbtype !== 'pg') {
    console.log(`[instanceManager] Skipping pg.Pool for non-PG app: ${appName} (${constr.dbtype})`);
    pgConnection.set(appName, null); // mark as registered to avoid re-entry
    return;
  }

  const pool = new Pool({
    host:                    constr.host,
    port:                    constr.port,
    database:                constr.database,
    user:                    constr.user,
    password:                constr.password,
    options:                 `--search_path=${appName}`, // scope to app schema
    max:                     100,
    min:                     0,
    idleTimeoutMillis:       10000,
    connectionTimeoutMillis: 30000,
  });

  // Verify connection is live
  const client = await pool.connect();
  await client.query('SELECT 1');
  client.release();

  pool.on('error', (err) => {
    console.error(`[pg pool:${appName}] Unexpected error:`, err.message);
  });

  pgConnection.set(appName, pool);
  console.log(`[instanceManager] Pool registered for app: ${appName}`);
}

// ─────────────────────────────────────────────────────────────────────────────
/**
 * Returns the pg.Pool for an app. Throws if not yet registered.
 * @param {string} appName
 * @returns {Pool}
 */
function getInstance(appName) {
  if (!pgConnection.has(appName)) throw new Error(`No pool for "${appName}". Call addInstance() first.`);
  const pool = pgConnection.get(appName);
  if (!pool) throw new Error(`App "${appName}" uses a non-PostgreSQL database — use the multi-DB adapter instead.`);
  return pool;
}

/**
 * Run a query against an app's pool.
 * @param {string} appName
 * @param {string} sql
 * @param {Array}  params
 */
async function executeRaw(appName, sql, params = []) {
  const pool = getInstance(appName);
  const { rows } = await pool.query(sql, params);
  return rows;
}

/**
 * Gracefully close and remove a pool.
 * @param {string} appName
 */
async function removeInstance(appName) {
  const pool = pgConnection.get(appName);
  if (pool) {
    await pool.end();
    pgConnection.delete(appName);
    console.log(`[instanceManager] Pool closed for app: ${appName}`);
  }
}

module.exports = { addInstance, getInstance, executeRaw, removeInstance, dbConfigSetup };