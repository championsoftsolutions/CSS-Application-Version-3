/**
 * db/index.js — Database Adapter Factory
 * =========================================
 * Single entry point for all DB access.
 *
 * Usage (replaces direct `pg` Pool usage in routes):
 *
 *   const { getAdapter, appQuery, getClient } = require('../services/db');
 *
 *   // Simple query
 *   const { rows } = await appQuery('POSTEST', 'SELECT * FROM custma WHERE custmaid = $1', [id]);
 *
 *   // Transaction
 *   const client = await getClient('POSTEST');
 *   try {
 *     await client.query('BEGIN');
 *     await client.query('INSERT INTO ...', [...]);
 *     await client.query('COMMIT');
 *   } catch (e) {
 *     await client.query('ROLLBACK');
 *   } finally {
 *     client.release();
 *   }
 *
 *   // Adapter-specific SQL generation
 *   const adapter = getAdapter('POSTEST');
 *   const sql = adapter.createTableSQL('custma', fields, { isGrid: false });
 */

'use strict';

const fs   = require('fs');
const path = require('path');

// DB_JSON resolved lazily so APP_ROOT is set by the time it's read
const getDbJsonPath = () => path.join(
  process.env.APP_ROOT || path.dirname(process.execPath) || process.cwd(),
  'data/databases.json'
);

// Adapter class registry
const ADAPTERS = {
  postgres: () => require('./postgres'),
  pg:       () => require('./postgres'),   // alias
  oracle:   () => require('./oracle'),
  mssql:    () => require('./mssql'),
  sqlserver:() => require('./mssql'),      // alias
  mysql:    () => require('./mysql'),
  mariadb:  () => require('./mysql'),      // alias
};

// Pool/adapter cache: lable → adapter instance
const _adapters = new Map();

// ── Config resolver ───────────────────────────────────────────────────────────

function resolveConfig(lable) {
  if (!fs.existsSync(getDbJsonPath()))
    throw new Error('databases.json not found');

  const { display, database } = JSON.parse(fs.readFileSync(getDbJsonPath(), 'utf8'));
  const idx = display.findIndex(d => d.lable === lable);
  if (idx === -1)
    throw new Error(`App "${lable}" not found in databases.json`);

  const disp = display[idx];
  const conn = database[idx];

  // Parse connectString: "host=localhost port=5432 dbname=postgres"
  const parts = {};
  (conn.connectString || '').split(' ').forEach(pair => {
    const [k, v] = pair.split('=');
    if (k && v) parts[k] = v;
  });

  // dbtype priority: display[].dbtype → display[].service → 'postgres'
  const dbtype = (disp.dbtype || disp.service || 'postgres').toLowerCase();

  return {
    lable,
    dbtype,
    schemaName:   disp.user,
    host:         parts.host     || disp.server || 'localhost',
    port:         parseInt(parts.port || (dbtype === 'mssql' ? '1433' : dbtype === 'oracle' ? '1521' : '5432'), 10),
    database:     parts.dbname   || disp.service || 'postgres',
    user:         conn.user,
    password:     conn.password,
    // Oracle: connectString from databases.json e.g. "192.168.0.10:1521/ORCL"
    // Normalised in OracleAdapter.createPool (adds // prefix, resolves localhost)
    connectString: conn.connectString,
    superuser:    conn.superuser ?? null,
  };
}

// ── Factory ───────────────────────────────────────────────────────────────────

// Pool options read once
function _poolOpts() {
  return {
    max:                     parseInt(process.env.APP_POOL_MAX               || '25',    10),
    idleTimeoutMillis:       parseInt(process.env.APP_POOL_IDLE_TIMEOUT_MS   || '30000', 10),
    connectionTimeoutMillis: parseInt(process.env.APP_POOL_CONNECT_TIMEOUT_MS || '10000', 10),
    statementTimeout:        parseInt(process.env.DB_STATEMENT_TIMEOUT_MS    || '30000', 10),
  };
}

function getAdapter(lable) {
  if (_adapters.has(lable)) return _adapters.get(lable);

  const cfg         = resolveConfig(lable);
  const factory     = ADAPTERS[cfg.dbtype];
  if (!factory) {
    throw new Error(
      `Unknown dbtype "${cfg.dbtype}" for app "${lable}". ` +
      `Supported: ${Object.keys(ADAPTERS).join(', ')}`
    );
  }
  const AdapterClass = factory();
  const adapter      = new AdapterClass(cfg);
  // Store pool opts on adapter so lazy init can use them
  adapter._poolOpts  = _poolOpts();

  // For PostgreSQL: createPool() is synchronous (returns pool directly) — call now
  // For Oracle/MSSQL/MySQL: createPool() is async — lazy init happens on first query()
  const dbtype = (cfg.dbtype || 'postgres').toLowerCase();
  if (dbtype === 'postgres' || dbtype === 'pg') {
    adapter.createPool(adapter._poolOpts);
  }
  // Non-PG adapters: pool created lazily in their query()/getClient() methods

  _adapters.set(lable, adapter);
  return adapter;
}

// ── Drain all pools (call on SIGTERM) ─────────────────────────────────────────

async function closeAllPools() {
  for (const [lable, adapter] of _adapters) {
    try   { await adapter.closePool(); }
    catch (e) { console.error(`[db:${lable}] close error`, e.message); }
  }
  _adapters.clear();
}

// ── Convenience wrappers (drop-in replacements for old appQuery / getClient) ──

/**
 * Execute a query against an app's database.
 * Identical call signature to the old appQuery(lable, sql, params).
 */
async function appQuery(lable, sql, params = []) {
  return getAdapter(lable).query(sql, params);
}

/**
 * Checkout a transaction-capable client.
 * Caller must call client.release() in a finally block.
 */
async function getClient(lable) {
  return getAdapter(lable).getClient();
}

/**
 * Build parameterised SQL (named :param → positional).
 * Delegates to the adapter so IN clauses etc. are DB-native.
 */
function buildParamSQL(lable, sql, params, paramTypes) {
  return getAdapter(lable).buildParamSQL(sql, params, paramTypes);
}

/**
 * safeAddColumn — DB-agnostic ALTER TABLE ADD COLUMN IF NOT EXISTS.
 * PostgreSQL/MySQL support IF NOT EXISTS natively.
 * Oracle/MSSQL must check column existence first.
 *
 * @param {string} lable      — app label
 * @param {string} tableName  — table name
 * @param {string} colName    — column name
 * @param {string} colDef     — PG-style type e.g. 'VARCHAR(1) DEFAULT \'F\''
 */
async function safeAddColumn(lable, tableName, colName, colDef) {
  const adapter = getAdapter(lable);
  const db      = (adapter.cfg.dbtype || 'postgres').toLowerCase();

  if (db === 'postgres' || db === 'pg' || db === 'mysql') {
    // Native IF NOT EXISTS support
    const tbl = db === 'mysql' ? `\`${tableName}\`` : `"${tableName}"`;
    const col = db === 'mysql' ? `\`${colName}\`` : `"${colName}"`;
    return appQuery(lable,
      `ALTER TABLE ${tbl} ADD COLUMN IF NOT EXISTS ${col} ${colDef}`
    ).catch(() => {});
  }

  // Oracle / MSSQL: check if column exists, then add
  const cols = await adapter.getColumns(tableName).catch(() => []);
  // Oracle returns COLUMN_NAME uppercase; normalise defensively
  const exists = cols.some(c => {
    const name = c.column_name ?? c.COLUMN_NAME ?? c.Column_Name ?? '';
    return name.toLowerCase() === colName.toLowerCase();
  });
  if (exists) return; // already present

  if (db === 'oracle') {
    // Convert PG type def to Oracle-compatible
    const oraColDef = colDef
      .replace(/VARCHAR\((\d+)\)/gi, 'VARCHAR2($1)')
      .replace(/BOOLEAN/gi,          "VARCHAR2(1)")
      .replace(/DEFAULT 'F'/gi,      "DEFAULT 'F'")
      .replace(/DEFAULT 'T'/gi,      "DEFAULT 'T'")
      .replace(/DEFAULT CURRENT_DATE/gi, 'DEFAULT SYSDATE')
      .replace(/TEXT/gi,             'CLOB');
    return appQuery(lable,
      `ALTER TABLE ${tableName.toUpperCase()} ADD ${colName.toUpperCase()} ${oraColDef}`
    ).catch(() => {});
  }

  if (db === 'mssql') {
    // Convert PG type def to MSSQL-compatible
    const mssqlColDef = colDef
      .replace(/VARCHAR\((\d+)\)/gi, 'NVARCHAR($1)')
      .replace(/BOOLEAN/gi,          'BIT')
      .replace(/DEFAULT 'F'/gi,      "DEFAULT '0'")
      .replace(/DEFAULT 'T'/gi,      "DEFAULT '1'")
      .replace(/DEFAULT CURRENT_DATE/gi, 'DEFAULT GETDATE()')
      .replace(/TEXT/gi,             'NVARCHAR(MAX)');
    return appQuery(lable,
      `ALTER TABLE [${tableName}] ADD [${colName}] ${mssqlColDef}`
    ).catch(() => {});
  }
}

module.exports = {
  getAdapter,
  appQuery,
  getClient,
  buildParamSQL,
  safeAddColumn,
  closeAllPools,
  resolveConfig,
  // Expose for backwards compat (app.js imports getPool from appUsers.js)
  getPool: (lable) => getAdapter(lable)._pool,
};