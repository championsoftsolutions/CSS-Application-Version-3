/**
 * appUsers.js  —  src/routes/appUsers.js
 * CRUD for cssusers inside a specific application schema.
 *
 * Route access levels:
 *   PUBLIC      — /apps, /:app/login
 *   ANY JWT     — /:app/forms (GET/POST), /:app/reports (GET)
 *   ADMIN ONLY  — /:app (GET/POST), /:app/:username (PUT/DELETE)
 */

const express = require('express');
const logger  = require('../services/logger');
const router  = express.Router();
const bcrypt  = require('bcryptjs');
const jwt     = require('jsonwebtoken');
const crypto  = require('crypto');
const { Pool } = require('pg');
const { authenticate } = require('../middleware/auth');
const schemaCache = require('../services/schemaCache');
const { CSS_SQL, resolveDbType } = require('../services/db_router');
const fs   = require('fs');
const path = require('path');
const multer = require('multer');

// ── Multer: dynamic storage per request (appname / formname / recid) ──────────
const attachStorage = multer.diskStorage({
  destination(req, file, cb) {
    const { app, name, recid } = req.params;
    const dir = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'upload', name, String(recid));
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename(req, file, cb) {
    // Preserve original filename; sanitise path separators
    cb(null, file.originalname.replace(/[\/]/g, '_'));
  },
});
const attachUpload = multer({ storage: attachStorage });

const DB_JSON = path.join((process.env.APP_ROOT || process.cwd()), 'data/databases.json');

// ── Resolve lable → schema + connection config ────────────────────────────────
function resolveApp(lable) {
  if (!fs.existsSync(DB_JSON)) throw new Error('databases.json not found');
  const { display, database } = JSON.parse(fs.readFileSync(DB_JSON, 'utf8'));
  const idx = display.findIndex(d => d.lable === lable);
  if (idx === -1) throw new Error(`App "${lable}" not found in databases.json`);
  const schema = display[idx].user;
  const conn   = database[idx];
  const parts  = {};
  (conn.connectString || '').split(' ').forEach(pair => {
    const [k, v] = pair.split('=');
    if (k && v) parts[k] = v;
  });
  const dbtype = (display[idx].dbtype || conn.dbtype || 'postgres').toLowerCase();
  return {
    schemaName: schema,
    host:     parts.host   || 'localhost',
    port:     parseInt(parts.port || '5432'),
    database: parts.dbname || 'postgres',
    user:     conn.user,
    password: conn.password,
    superuser: conn.superuser ?? null,   // optional { user, password } for cross-schema DDL
    dbtype,
  };
}

// ── Pool cache ────────────────────────────────────────────────────────────────
// One connection pool per app schema, lazily created. Pool size is env-driven
// so the same code runs in dev (small pools) and prod (large, behind PgBouncer).
//
// IMPORTANT: at scale, each Node worker process creates its own pool per app.
// With 8 workers × N apps × DB_POOL_MAX connections, you can exhaust Postgres
// quickly without PgBouncer. See LOAD_TESTING.md for sizing math.
const APP_POOL_MAX = parseInt(process.env.APP_POOL_MAX || process.env.DB_POOL_MAX || '25', 10);
const APP_POOL_IDLE_TIMEOUT_MS = parseInt(process.env.APP_POOL_IDLE_TIMEOUT_MS || '30000', 10);
const APP_POOL_CONNECT_TIMEOUT_MS = parseInt(process.env.APP_POOL_CONNECT_TIMEOUT_MS || '10000', 10);
const APP_STATEMENT_TIMEOUT_MS = parseInt(process.env.DB_STATEMENT_TIMEOUT_MS || '30000', 10);

const pools = new Map();
function getPool(lable) {
  if (pools.has(lable)) return pools.get(lable);
  const cfg = resolveApp(lable);
  // Non-PG apps (Oracle, MSSQL, MySQL) use the multi-DB adapter — no pg.Pool needed
  if (cfg.dbtype && cfg.dbtype !== 'postgres' && cfg.dbtype !== 'pg') {
    return null; // callers must check for null and use appQuery/getClient instead
  }
  const pool = new Pool({
    host: cfg.host, port: cfg.port, database: cfg.database, user: cfg.user, password: cfg.password,
    max:                     APP_POOL_MAX,
    idleTimeoutMillis:       APP_POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: APP_POOL_CONNECT_TIMEOUT_MS,
    statement_timeout:       APP_STATEMENT_TIMEOUT_MS,
  });
  // Errors must NOT crash the worker. Pool self-heals on next checkout.
  pool.on('error', err => console.error(`[pool:${lable}]`, err.message));
  pools.set(lable, pool);
  return pool;
}

/** Drain all per-app pools — called by the cluster bootstrap on SIGTERM. */
async function closeAllPools() {
  for (const [lable, p] of pools) {
    try { await p.end(); }
    catch (e) { console.error(`[pool:${lable}] close error`, e.message); }
  }
  pools.clear();
}

// ── Query helper with explicit search_path ────────────────────────────────────
// Coerce JS numbers that exceed PostgreSQL INTEGER range to strings.
// node-postgres infers OID 23 (integer) for JS numbers — bigint PKs like
// 10000000000050 overflow. Sending as string lets PG infer bigint/numeric.
const PG_INT_MAX = 2147483647;
function pgSafe(v) {
  if (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) > PG_INT_MAX) return String(v);
  return v;
}

// ── buildParamSQL — convert :named params to $N positional placeholders ───────
// Handles two cases:
//   1. IN (:param)  — rewrites to = ANY(string_to_array($N, ','))
//      so a comma-joined multi-select value like 'A,B,C' expands correctly.
//   2. All other :param occurrences → $N::type (with explicit cast so PostgreSQL
//      can resolve overloaded functions — plain $N = 'unknown' type is ambiguous).
// ── resolveParamVal ──────────────────────────────────────────────────────────
// Resolve a param value from effParams using name conventions:
//   :_fieldname  → .value  (FK numeric id, e.g. ordmasid)
//   :fieldname   → .label  (display text, e.g. docid)
// If the stored value is a plain primitive (not an option object), return as-is.
// This allows SQL like:
//   where b.ordmasid = :_iono   (FK id match)
//   and b.docid     = :iono     (label/text match)
function resolveParamVal(name, params) {
  // Determine if this is a _prefix (value) or plain (label) request
  const isValueReq = name.startsWith('_') && !name.startsWith('__')
  const baseName   = isValueReq ? name.slice(1) : name

  // Look up by base name (case-insensitive)
  const raw = params[baseName] !== undefined ? params[baseName]
            : params[baseName.toUpperCase()] !== undefined ? params[baseName.toUpperCase()]
            : params[baseName.toLowerCase()] !== undefined ? params[baseName.toLowerCase()]
            : undefined

  if (raw === null || raw === undefined) return null

  // If it's an option object {value, label, ...columns}, extract the right side.
  // Also try to find a column matching the param name (e.g. :company → companyname column).
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && ('value' in raw || 'label' in raw)) {
    if (isValueReq) return raw.value ?? raw.label ?? null  // :_iono → FK id

    // For plain params: prefer a column that matches the param name
    const lk = baseName.toLowerCase()
    const keys = Object.keys(raw)
    // Exact match: :company → raw.company
    const exactKey = keys.find(k => k.toLowerCase() === lk)
    if (exactKey) return raw[exactKey]
    // Name column: :company → raw.companyname
    const nameKey = keys.find(k => k.toLowerCase() === lk + 'name' || k.toLowerCase().startsWith(lk) && k.toLowerCase().endsWith('name'))
    if (nameKey) return raw[nameKey]
    // Default: label (display text)
    return raw.label ?? raw.value ?? null
  }

  // Plain primitive — return as-is regardless of prefix
  return raw
}

function buildParamSQL(sql, params, paramTypes = {}) {
  const paramValues = [];
  const paramMap    = {};
  const paramCasts  = {};
  let idx = 1;

  // Infer PostgreSQL cast — fieldType from schema takes priority over value inference
  function inferCast(name, value, overrideTypes) {
    // Use fieldType hint from schema if provided
    const fieldType = (overrideTypes ?? paramTypes)[name]
    if (fieldType) {
      const ft = String(fieldType).toLowerCase()
      if (ft === 'date')                                            return '::date'
      if (ft === 'datetime')                                        return '::timestamp'
      if (ft === 'numeric')                                         return '::numeric'
      if (ft === 'binary' || ft === 'boolean')                     return '::boolean'
      if (ft === 'character' || ft === 'char' || ft === 'varchar') return '::varchar'
    }
    // No fieldType hint — fall back to value-based inference
    // Check param name for boolean hints (e.g. comp_led_flag, comp_bank_flag, flag fields)
    if (value === null || value === undefined) {
      const lp2 = name.toLowerCase()
      if (lp2.endsWith('_flag') || lp2.endsWith('flag') || lp2 === 'tds' || lp2.endsWith('_yn'))
        return '::boolean'
      return '::varchar'
    }
    if (typeof value === 'string') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(value) || /^\d{2}\/\d{2}\/\d{4}$/.test(value))
        return '::date'
      return '::varchar'
    }
    if (typeof value === 'number') return '::numeric'
    if (typeof value === 'boolean') return '::boolean'
    const lp = name.toLowerCase()
    if (lp.includes('date') || lp.endsWith('_dt')) return '::date'
    return '::varchar'
  }

  // Step 1: rewrite  IN (:param)  →  = ANY(string_to_array($N, ','))
  // Matches: IN ( :name ) with optional whitespace, case-insensitive
  let processed = sql.trim().replace(/;+$/, '').replace(
    /\bIN\s*\(\s*:([a-zA-Z_][a-zA-Z0-9_]*)\s*\)/gi,
    (_, name) => {
      if (!(name in paramMap)) {
        paramMap[name] = idx++;
        const raw = params[name] !== undefined ? params[name] : null;
        // Always pass as a single comma-separated string
        paramValues.push(raw !== null ? String(raw) : null);
        paramCasts[name] = ''   // ANY(string_to_array(...)) — no extra cast needed
      }
      return `= ANY(string_to_array($${paramMap[name]}, ','))`;
    }
  );

  // Step 2: remaining :param → $N::cast
  // Supports :_field (value/FK) and :field (label/text) conventions
  processed = processed.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
    if (!(name in paramMap)) {
      paramMap[name] = idx++;
      let resolved = resolveParamVal(name, params)
      // Coerce null to false for boolean-pattern params so :comp_led_flag = false works
      if (resolved === null || resolved === undefined) {
        const lp0 = name.toLowerCase()
        if (lp0.endsWith('_flag') || lp0.endsWith('flag') || lp0 === 'tds' || lp0.endsWith('_yn')) {
          resolved = false
        }
      }
      const raw = pgSafe(resolved)
      paramValues.push(raw);
      // Use base name (strip leading _) for type inference
      const baseName = name.startsWith('_') ? name.slice(1) : name
      const baseType = paramTypes[baseName] ?? paramTypes[name]
      const baseVal  = params[baseName] ?? params[name]
      paramCasts[name] = inferCast(baseName, baseType ? undefined : (baseVal ?? resolved), baseType ? { [baseName]: baseType } : paramTypes)
    }
    return `$${paramMap[name]}${paramCasts[name] ?? '::varchar'}`;
  });

  return { sql: processed, values: paramValues };
}

// ── Oracle SQL rewriter — translate PG-specific syntax to Oracle ──────────────
// Called by appQuery when dbtype=oracle to fix common PG-isms
function rewriteSqlForOracle(sql) {
  let s = sql.trim();

  // ── Helper: convert PG column type to Oracle type ───────────────────────────
  function pgTypeToOracle(t) {
    return t
      .replace(/CHARACTER VARYING\((\d+)\)/gi, 'VARCHAR2($1)')
      .replace(/VARCHAR\((\d+)\)/gi, 'VARCHAR2($1)')
      .replace(/\bTEXT\b/gi, 'CLOB')
      .replace(/\bBOOLEAN\b/gi, "VARCHAR2(1)")
      .replace(/\bINTEGER\b/gi, 'NUMBER(10)')
      .replace(/\bBIGINT\b/gi, 'NUMBER(19)')
      .replace(/\bSERIAL\b/gi, 'NUMBER(10)')
      .replace(/\bTIMESTAMPTZ\b/gi, 'TIMESTAMP')
      .replace(/\bTIMESTAMP WITH TIME ZONE\b/gi, 'TIMESTAMP')
      .replace(/\bNUMERIC\b/gi, 'NUMBER')
      .replace(/\bDOUBLE PRECISION\b/gi, 'NUMBER')
      .replace(/DEFAULT 'true'/gi, "DEFAULT 'T'")
      .replace(/DEFAULT 'false'/gi, "DEFAULT 'F'")
      .replace(/DEFAULT TRUE/gi, "DEFAULT 'T'")
      .replace(/DEFAULT FALSE/gi, "DEFAULT 'F'")
      .trim();
  }

  // 1. ALTER TABLE x ADD COLUMN IF NOT EXISTS col TYPE
  //    → Oracle: EXECUTE IMMEDIATE inside BEGIN/EXCEPTION block
  //    (Oracle PL/SQL cannot run DDL directly — must use EXECUTE IMMEDIATE)
  const addColMatch = s.match(/^ALTER TABLE\s+["']?(\w+)["']?\s+ADD COLUMN IF NOT EXISTS\s+["']?(\w+)["']?\s+(.+)$/i);
  if (addColMatch) {
    const [, tbl, col, rest] = addColMatch;
    const oraType = pgTypeToOracle(rest);
    const oraTypeSafe = oraType.replace(/'/g, "''"); return `BEGIN\n  EXECUTE IMMEDIATE 'ALTER TABLE ${tbl.toUpperCase()} ADD ${col.toUpperCase()} ${oraTypeSafe}';\nEXCEPTION WHEN OTHERS THEN\n  IF SQLCODE = -01430 THEN NULL;\n  ELSE RAISE;\n  END IF;\nEND;`;
  }

  // 2. SET search_path → skip (Oracle uses current schema automatically)
  // Return empty string — the getClient wrapper checks for this and skips execution.
  if (/^SET search_path/i.test(s)) return '';

  // 3. COUNT(*)::int → CAST(COUNT(*) AS INTEGER)
  s = s.replace(/COUNT\s*\(\s*\*\s*\)\s*::\s*int/gi, 'CAST(COUNT(*) AS INTEGER)');

  // 4. Drop PG-specific type casts
  s = s.replace(/::\s*int(\b|\d)/gi, '$1');
  s = s.replace(/::\s*text\[\]/gi, '');
  s = s.replace(/::\s*text\b/gi, '');
  s = s.replace(/::\s*numeric\b/gi, '');
  s = s.replace(/::\s*boolean\b/gi, '');
  s = s.replace(/::\s*varchar(\([^)]+\))?/gi, '');

  // 5. ILIKE → UPPER(col) LIKE UPPER(val)
  s = s.replace(/(\S+)\s+ILIKE\s+(\S+)/gi, 'UPPER($1) LIKE UPPER($2)');

  // 6. NOW() → SYSDATE
  s = s.replace(/\bNOW\s*\(\s*\)/gi, 'SYSDATE');

  // 7. pagedata TEXT in inline DDL
  s = s.replace(/\bpagedata\s+TEXT\b/gi, 'pagedata CLOB');

  // 8. Boolean literals: = true/false → = 'T'/'F'
  s = s.replace(/=\s*true\b/gi,  "= 'T'");
  s = s.replace(/=\s*false\b/gi, "= 'F'");
  s = s.replace(/\bIS TRUE\b/gi,  "= 'T'");
  s = s.replace(/\bIS FALSE\b/gi, "= 'F'");

  // 8b. != → <> (Oracle prefers standard SQL inequality)
  s = s.replace(/!=/g, '<>');

  // 8c. DATE(col) → TRUNC(col)  — Oracle has no DATE() function
  s = s.replace(/\bDATE\s*\(([^)]+)\)/gi, 'TRUNC($1)');

  // 8d. CURRENT_DATE → TRUNC(SYSDATE) in Oracle for date-only comparison
  s = s.replace(/\bCURRENT_DATE\b/gi, 'TRUNC(SYSDATE)');

  // 8e. CURRENT_TIMESTAMP → SYSTIMESTAMP
  s = s.replace(/\bCURRENT_TIMESTAMP\b/gi, 'SYSTIMESTAMP');

  // 9. LIMIT/OFFSET rewrites for Oracle
  // LIMIT M OFFSET N → OFFSET N ROWS FETCH FIRST M ROWS ONLY
  s = s.replace(/\bLIMIT\s+(\d+)\s+OFFSET\s+(\d+)/gi, 'OFFSET $2 ROWS FETCH FIRST $1 ROWS ONLY');
  // OFFSET N LIMIT M → OFFSET N ROWS FETCH FIRST M ROWS ONLY
  s = s.replace(/\bOFFSET\s+(\d+)\s+LIMIT\s+(\d+)/gi, 'OFFSET $1 ROWS FETCH FIRST $2 ROWS ONLY');
  // Replace ALL LIMIT N → FETCH FIRST N ROWS ONLY
  // Oracle 12c+ supports FETCH FIRST inside subqueries — simpler and correct
  s = s.replace(/\bLIMIT\s+(\d+)/gi, 'FETCH FIRST $1 ROWS ONLY');
  // Fallback: LIMIT :paramname that wasn't pre-expanded → FETCH FIRST 1000 ROWS ONLY
  s = s.replace(/\bLIMIT\s+:\w+/gi, 'FETCH FIRST 1000 ROWS ONLY');

  // STRING_AGG(col, sep) → LISTAGG(col, sep) WITHIN GROUP (ORDER BY 1)
  s = s.replace(/\bSTRING_AGG\s*\(([^,]+),\s*('[^']*'|"[^"]*")\)/gi,
    (_, col, sep) => `LISTAGG(${col.trim()}, ${sep}) WITHIN GROUP (ORDER BY 1)`);

  // ARRAY_AGG → LISTAGG
  s = s.replace(/\bARRAY_AGG\s*\(([^)]+)\)/gi,
    (_, col) => `LISTAGG(${col.trim()}, ',') WITHIN GROUP (ORDER BY 1)`);

  // GROUP_CONCAT → LISTAGG
  s = s.replace(/\bGROUP_CONCAT\s*\(([^)]+)\)/gi,
    (_, col) => `LISTAGG(${col.trim()}, ',') WITHIN GROUP (ORDER BY 1)`);

  // RETURNING clause — Oracle doesn't support inline RETURNING in INSERT/UPDATE
  // Strip it so the query runs (caller won't get the returned id, but won't error)
  s = s.replace(/\bRETURNING\s+[\w,"\s]+$/i, '');
  s = s.replace(/\bRETURNING\s+\*$/i, '');

  // Date string literals: '1970-01-01' → DATE '1970-01-01' for Oracle date comparison
  s = s.replace(/'(\d{4}-\d{2}-\d{2})'/g, "DATE '$1'");

  // != in WHERE → <> (already done above but catch any missed)
  s = s.replace(/([\w"]+)\s*!=\s*\$/g, '$1 <> \$');

  // = ANY($N::text[]) → IN with subquery split
  // Oracle: use a workaround — pass comma-separated and split, or rewrite to IN
  // For single param arrays: = ANY($1::text[]) → IN (SELECT COLUMN_VALUE FROM TABLE(APEX_STRING.SPLIT(:b1,',')))
  // Simpler: rewrite = ANY($N::text[]) to use dynamic IN via xmltable or just pass through
  // Best approach for Oracle: rewrite to use INSTR for comma-delimited values
  s = s.replace(/=\s*ANY\s*\(\s*(\$\d+)\s*::\s*text\[\]\s*\)/gi, (_, p) =>
    `IN (SELECT TRIM(COLUMN_VALUE) FROM TABLE(APEX_STRING.SPLIT(${p}, ',')))`
  );
  // Fallback if APEX not available: use xmltable
  // Actually simplest: the server should pass multiple values and use IN ($1,$2,...)
  // For now use MEMBER OF with nested table — but easiest is to handle in route

  // COALESCE(col, true/false) → COALESCE(col, 'T'/'F')
  s = s.replace(/COALESCE\s*\(([^,]+),\s*true\s*\)/gi, "COALESCE($1, 'T')");
  s = s.replace(/COALESCE\s*\(([^,]+),\s*false\s*\)/gi, "COALESCE($1, 'F')");

  // 11. Remove double-quoted lowercase identifiers (Oracle uses unquoted uppercase)
  s = s.replace(/"([a-z][a-z0-9_]*)"/g, '$1');

  // 12. information_schema.columns → ALL_TAB_COLUMNS
  //     current_schema() → SYS_CONTEXT('USERENV','CURRENT_SCHEMA')
  //     table_schema = current_schema() AND table_name = :bN
  //     → owner = SYS_CONTEXT('USERENV','CURRENT_SCHEMA') AND table_name = UPPER(:bN)
  if (/information_schema/i.test(s)) {
    s = s
      .replace(/information_schema\.columns/gi,
        `all_tab_columns`)
      .replace(/information_schema\.tables/gi,
        `all_tables`)
      .replace(/current_schema\s*\(\s*\)/gi,
        `SYS_CONTEXT('USERENV','CURRENT_SCHEMA')`)
      .replace(/table_schema\s*=/gi, 'owner =')
      .replace(/table_name\s*=\s*(:b\d+)/gi, 'table_name = UPPER($1)')
      .replace(/\bcolumn_name\b/gi, 'LOWER(column_name) AS column_name')
      .replace(/\bdata_type\b/gi, 'LOWER(data_type) AS data_type')
      .replace(/character_maximum_length/gi, 'char_length AS character_maximum_length')
      // numeric_precision / numeric_scale → data_precision / data_scale in ALL_TAB_COLUMNS
      .replace(/\bnumeric_precision\b/gi, 'data_precision AS numeric_precision')
      .replace(/\bnumeric_scale\b/gi,     'data_scale AS numeric_scale')
      // is_nullable → NULLABLE in ALL_TAB_COLUMNS ('Y'/'N', not 'YES'/'NO')
      // Wrap to emit 'YES'/'NO' so physMap normalisation code stays consistent
      .replace(/\bis_nullable\b/gi, "CASE NULLABLE WHEN 'Y' THEN 'YES' ELSE 'NO' END AS is_nullable")
      .replace(/\btable_type\b/gi, 'LOWER(object_type) AS table_type')
      .replace(/all_tables\.table_name/gi, 'all_tables.object_name');
  }

  return s;
}


async function appQuery(lable, sql, params = []) {
  const cfg = resolveApp(lable);
  // Non-PG apps: use the multi-DB adapter instead of pg.Pool
  if (cfg.dbtype && cfg.dbtype !== 'postgres' && cfg.dbtype !== 'pg') {
    const { getClient: _gc } = require('../services/db');
    const adpClient = await _gc(lable);
    try {
      // Rewrite PG-specific SQL to Oracle syntax
      let finalSql = cfg.dbtype === 'oracle' ? rewriteSqlForOracle(sql) : sql;
      let finalParams = params;
      // Accept named-param object
      if (params && !Array.isArray(params) && typeof params === 'object') {
        const values = [];
        const nameToIdx = {};
        finalSql = finalSql.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
          if (!(name in nameToIdx)) { values.push(params[name] ?? null); nameToIdx[name] = values.length; }
          return ':' + nameToIdx[name];
        });
        finalParams = values;
      }
      // Skip no-op statements
      if (finalSql.startsWith('-- skip')) return { rows: [], rowCount: 0 };
      return await adpClient.query(finalSql, finalParams);
    } finally {
      adpClient.release();
    }
  }
  const pool   = getPool(lable);
  const client = await pool.connect();
  try {
    await client.query(`SET search_path TO "${cfg.schemaName}", public`);
    // Accept both array and named-param object (convert if needed)
    let finalSql = sql;
    let finalParams = params;
    if (params && !Array.isArray(params) && typeof params === 'object') {
      const values = [];
      const nameToIdx = {};
      finalSql = sql.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
        if (!(name in nameToIdx)) { values.push(params[name] ?? null); nameToIdx[name] = values.length; }
        return '$' + nameToIdx[name];
      });
      finalParams = values;
    }
    return await client.query(finalSql, finalParams);
  } finally {
    client.release();
  }
}

// ── Transaction-aware client checkout (caller must release) ──────────────────
async function getClient(lable) {
  const cfg = resolveApp(lable);
  // Non-PG: use the multi-DB adapter wrapped with SQL rewriter
  if (cfg.dbtype && cfg.dbtype !== 'postgres' && cfg.dbtype !== 'pg') {
    const { getClient: _adpGetClient } = require('../services/db');
    const rawClient = await _adpGetClient(lable);
    // Wrap query() to apply DDL-level rewrites (information_schema → all_tab_columns,
    // NOW() → SYSDATE, etc.) while preserving $N placeholders for the adapter.
    //
    // CRITICAL for Oracle DATE handling:
    //   The adapter's getClient().query() does:
    //     1. _toOraclePlaceholders: $N → :N  (digit-only)
    //     2. /:(\d+)/g rewrite: scans for :N, replaces __oraDate markers with
    //        TO_DATE(:bN,'YYYY-MM-DD'), renames to :bN
    //   If we pre-run rewriteSqlForOracle here it converts $N → :bN already,
    //   so step 1 is a no-op and step 2's /:(\d+)/g regex can't match :bN
    //   → __oraDate objects are passed raw to Oracle → ORA-01861.
    //
    //   Fix: rewriteSqlForOracle only rewrites DDL keywords — it does NOT convert
    //   $N → :bN (that's done by _toOraclePlaceholders inside the adapter).
    //   So the adapter receives SQL with $N intact and handles everything correctly.
    const origQuery = rawClient.query.bind(rawClient);
    rawClient.query = async (sql, params) => {
      const rewritten = cfg.dbtype === 'oracle' ? rewriteSqlForOracle(sql) : sql;
      // Skip empty/whitespace SQL — rewriteSqlForOracle returns '' for no-op statements
      // like SET search_path (not needed in Oracle which uses current schema automatically)
      if (!rewritten || !rewritten.trim()) return { rows: [], rowCount: 0, fields: [] };
      return origQuery(rewritten, params);
    };
    return rawClient;
  }
  const pool   = getPool(lable);
  const client = await pool.connect();
  await client.query(`SET search_path TO "${cfg.schemaName}", public`);
  return client;
}

// ══════════════════════════════════════════════════════════════════════════════
// PUBLIC ROUTES — no token required
// ══════════════════════════════════════════════════════════════════════════════

// ── GET /api/app-users/apps ───────────────────────────────────────────────────
router.get('/apps', (req, res) => {
  try {
    if (!fs.existsSync(DB_JSON)) return res.json({ apps: [] });
    const { display } = JSON.parse(fs.readFileSync(DB_JSON, 'utf8'));
    res.json({ apps: (display || []).map(d => ({ lable: d.lable, schema: d.user })) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// ── POST /api/app-users/:app/login ────────────────────────────────────────────
router.post('/:app/login', async (req, res, next) => {
  try {
    const { app } = req.params;
    const { username, password, prehashed } = req.body;
    const isDevClient = req.body.client === 'dev';

    if (!username || !password)
      return res.status(400).json({ message: 'username and password are required.' });

    // ── Licence limit check — block login if this app is beyond the allowed count
    const { getLicencefile } = require('./validateLicence');
    const licFile  = getLicencefile('Application') || {};
    const maxApps  = parseInt(licFile.noOfApplications || '0', 10);
    if (maxApps > 0) {
      const DB_JSON = path.join((process.env.APP_ROOT || process.cwd()), 'data/databases.json');
      try {
        const dbJson   = JSON.parse(fs.readFileSync(DB_JSON, 'utf8'));
        const allApps  = (dbJson.display || []).map(d => d.lable);
        const appIndex = allApps.indexOf(app);
        if (appIndex >= maxApps) {
          return res.status(403).json({
            message: `Application "${app}" is not covered by your licence (limit: ${maxApps} application${maxApps > 1 ? 's' : ''}). Please contact your administrator.`,
            code: 'LICENCE_LIMIT',
          });
        }
      } catch (_) {}
    }

    await appQuery(app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS chat VARCHAR(1) DEFAULT 'F'`).catch(()=>{});
    await appQuery(app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS chatbot VARCHAR(1) DEFAULT 'F'`).catch(()=>{});
    await appQuery(app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS debug VARCHAR(1) DEFAULT 'F'`).catch(()=>{});
    await appQuery(app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS defaultpage VARCHAR(255) DEFAULT ''`).catch(()=>{});
    const _dbt = resolveDbType(app);
    const { rows } = await appQuery(app, CSS_SQL.selectUser(_dbt), [username]);
    const user = rows[0];
    if (!user) {
      logger.security('LOGIN_FAILED', { reason: 'user_not_found', username, app, ip: req.clientIp || req.ip })
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    // Block inactive users
    if (user.isactive === 'F') {
      return res.status(403).json({ message: 'Your account is inactive. Please contact your administrator.' });
    }

    // Support bcrypt AND MD5 (legacy Oracle)
    // prehashed=true: password is already MD5 hashed (QR login)
    //   - MD5 stored  → direct compare
    //   - bcrypt stored → MD5 hash cannot be bcrypt-compared; fall back to
    //     comparing md5(md5hash) — but that won't match bcrypt either.
    //     Solution: QR users must have MD5-stored passwords in DB.
    //     If bcrypt stored, try bcrypt.compare(md5hash, bcryptHash) as last resort.
    let valid = false;
    if (prehashed) {
      if (user.password && user.password.startsWith('$2')) {
        // bcrypt stored — try direct bcrypt compare with the MD5 string as-is
        valid = await bcrypt.compare(password, user.password);
      } else {
        // MD5 stored — direct compare
        valid = password === user.password;
      }
    } else if (user.password && user.password.startsWith('$2')) {
      valid = await bcrypt.compare(password, user.password);
    } else {
      const md5 = crypto.createHash('md5').update(password).digest('hex');
      valid = md5 === user.password;
    }

    if (!valid) {
      logger.security('LOGIN_FAILED', { reason: 'invalid_password', username, app, ip: req.clientIp || req.ip })
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    // ── css-dev: only users with Build Access (build='T') can login ───────────
    if (isDevClient && user.build !== 'T') {
      return res.status(403).json({
        message: 'Build Access not granted. Contact your administrator.',
        code: 'NO_BUILD_ACCESS',
      });
    }

    // ── Developer licence expiry check (css-dev client only) ─────────────────
    if (isDevClient) {
      try {
        const { getLicencefile } = require('./validateLicence');
        const licFile  = getLicencefile('Developer') || {};
        const expDate  = licFile.expDate;
        if (expDate) {
          const today  = new Date(); today.setHours(0,0,0,0);
          const expiry = new Date(expDate); expiry.setHours(0,0,0,0);
          if (today > expiry) {
            return res.status(403).json({
              message: `Developer licence expired on ${expiry.toLocaleDateString()}. Please renew your licence.`,
              code: 'LICENCE_EXPIRED',
            });
          }
        }
      } catch (_) {}
    }
    // noOfUsers in the licence file = max simultaneous logged-in users
    // Count total cssconnections rows across all registered schemas.
    if (!isDevClient) {
      try {
        const { getLicencefile } = require('./validateLicence');
        const licFile    = getLicencefile('Application') || {};

        // ── Expiry date check ───────────────────────────────────────────────
        const appExpDate = licFile.expDate;
        if (appExpDate) {
          const today  = new Date(); today.setHours(0,0,0,0);
          const expiry = new Date(appExpDate); expiry.setHours(0,0,0,0);
          if (today > expiry) {
            return res.status(403).json({
              message: `Application licence expired on ${expiry.toLocaleDateString()}. Please renew your licence.`,
              code: 'LICENCE_EXPIRED',
            });
          }
        }

        // ── Concurrent user limit ───────────────────────────────────────────
        const maxUsers   = parseInt(licFile.noOfUsers || '0', 10);
        if (maxUsers > 0) {
          const DB_JSON  = path.join((process.env.APP_ROOT || process.cwd()), 'data/databases.json');
          const dbJson   = JSON.parse(fs.readFileSync(DB_JSON, 'utf8'));
          let totalActive = 0;
          for (const d of (dbJson.display || [])) {
            try {
              const r = await appQuery(d.lable,
                `SELECT COUNT(*) AS cnt FROM cssconnections`);
              totalActive += parseInt(r.rows[0]?.cnt ?? r.rows[0]?.CNT ?? 0);
            } catch (_) {}
          }
          if (totalActive >= maxUsers) {
            return res.status(403).json({
              message: `Maximum concurrent users reached (${maxUsers}). Please try again later.`,
              code: 'USER_LIMIT',
            });
          }
        }
      } catch (e) {
        console.error('[login] licence check failed:', e.message);
      }
    }

    // Single active session: block login if the user already has a live
    // connection recorded in cssconnections. (Logout deletes the row.)
    // Skipped for css-dev (developer tool) logins, and for privileged
    // usernames (admin / superadmin / cssadmin) which may hold multiple sessions.
    const SESSION_EXEMPT_USERS = ['admin', 'superadmin', 'cssadmin'];
    const isSessionExempt = SESSION_EXEMPT_USERS.includes(String(user.username ?? '').trim().toLowerCase());
    if (!isDevClient && !isSessionExempt) {
      try {
        const connRes = await appQuery(app, CSS_SQL.checkSession(_dbt), [user.username]);
        if ((connRes.rows[0]?.cnt ?? 0) > 0) {
          return res.status(409).json({
            message: 'This user is already logged in. Please log out from the other session before logging in again.',
          });
        }
      } catch (e) {
        // Never lock everyone out on a check failure — log and allow login.
        console.error('[login] cssconnections check failed:', e.message);
      }
    }

    // ── Resolve effective permissions ────────────────────────────────────────
    // user.userrole may name either:
    //   (a) a User Group (cssusergroups.groupname) — expands to its userroles CSV
    //       → unioned cssuseraccess.tscreen[] across those role names
    //   (b) a single role (one rollname value in cssuseraccess) — direct lookup
    //   (c) 'admin' or 'default' — wildcard, no filtering (full menu)
    // The result is baked into the JWT so each request can gate menu items
    // without a second DB round-trip.
    //
    // Unrestricted check inspects BOTH userrole and usergroup so users assigned
    // to the 'default' group (a common app-bootstrap default) see the full menu
    // without needing every screen explicitly listed in cssuseraccess. The
    // value comparison is case-insensitive and trimmed for resilience against
    // whitespace stored in CHARACTER-typed columns.
    const unrestrictedNames = new Set(['admin', 'default']);
    const userroleNorm  = String(user.userrole  ?? '').trim().toLowerCase();
    const usergroupNorm = String(user.usergroup ?? '').trim().toLowerCase();
    const isUnrestricted = unrestrictedNames.has(userroleNorm)
                        || unrestrictedNames.has(usergroupNorm);

    let effectiveRoles = [];
    let effectiveScreens = [];
    let groupKind = 'role';                  // 'group' | 'role' | 'admin' | 'none'
    if (isUnrestricted) {
      groupKind = 'admin';                   // full-access marker; client treats as wildcard
    } else if (user.userrole) {
      // Try as group first
      const grpRes = await appQuery(app, CSS_SQL.selectUserGroups(_dbt), [String(user.userrole).trim()]);
      if (grpRes.rows.length) {
        groupKind = 'group';
        effectiveRoles = String(grpRes.rows[0].userroles)
          .split(',').map(s => s.trim()).filter(Boolean);
      } else {
        // Fall back to direct role assignment
        groupKind = 'role';
        effectiveRoles = [user.userrole];
      }
      if (effectiveRoles.length) {
        // CSS_SQL.selectRoleAccess builds DB-native IN clause for all DB types
        const accRes = await appQuery(app,
          CSS_SQL.selectRoleAccess(_dbt, effectiveRoles),
          effectiveRoles
        );
        // Build per-screen permission objects; merge duplicate screen rows with OR
        const screenMap = new Map();
        for (const r of accRes.rows) {
          if (!r.tscreen) continue;
          const s = r.tscreen.trim();
          const prev = screenMap.get(s);
          if (prev) {
            // OR-merge: if any role grants a permission, user gets it
            screenMap.set(s, {
              screen: s,
              canNew:    prev.canNew    || r.can_new    !== false,
              canView:   prev.canView   || r.can_view   !== false,
              canEdit:   prev.canEdit   || r.can_edit   !== false,
              canDelete: prev.canDelete || r.can_delete !== false,
              canAll:    prev.canAll    || r.can_all    !== false,
            });
          } else {
            screenMap.set(s, {
              screen: s,
              canNew:    r.can_new    !== false,
              canView:   r.can_view   !== false,
              canEdit:   r.can_edit   !== false,
              canDelete: r.can_delete !== false,
              canAll:    r.can_all    !== false,
            });
          }
        }
        effectiveScreens = Array.from(screenMap.values());
      }
    }

    const token = jwt.sign(
      {
        username: user.username, userrole: user.userrole, app,
        // usergroup is included so per-request middleware (e.g. the menu
        // filter) can recognise unrestricted users (admin/default) without
        // a DB lookup.
        usergroup: user.usergroup,
        permissions: groupKind === 'admin' ? '*' : effectiveScreens,
        groupKind,
      },
      process.env.JWT_SECRET || 'css-secret',
      { expiresIn: '8h' }
    );

    const { password: _pw, ...safeUser } = user;

    // Record the login in cssconnections (logintime defaults to NOW()).
    // Non-blocking: a failure here must never prevent a valid login.
    // Skipped for css-dev so a dev session never occupies a single-session slot.
    if (!isDevClient) {
      try {
        await appQuery(app, CSS_SQL.insertConnection(_dbt), [user.username, user.usergroup ?? null]);
      } catch (e) {
        console.error('[login] cssconnections insert failed:', e.message);
      }
    }

    logger.security('LOGIN_SUCCESS', { username: user.username, app, ip: req.clientIp || req.ip, role: user.userrole })
    res.json({
      token,
      user: { ...safeUser, permissions: groupKind === 'admin' ? '*' : effectiveScreens, groupKind, roles: effectiveRoles, defaultpage: user.defaultpage ?? '' },
      app,
    });

  } catch (err) { next(err); }
});

// ── POST /api/app-users/:app/logout ───────────────────────────────────────────
// Removes the logged-in user's cssconnections row(s). Authenticated so the
// username comes from the JWT (a user can only clear their own connection).
router.post('/:app/logout', authenticate, async (req, res) => {
  try {
    const { app } = req.params;
    const username = req.user?.username;
    if (username) {
      const _dbtL = resolveDbType(app);
    await appQuery(app, CSS_SQL.deleteConnection(_dbtL), [username]);
    }
    res.json({ status: true });
  } catch (err) {
    console.error('[logout] cssconnections delete failed:', err.message);
    res.status(200).json({ status: false, message: err.message });
  }
});

// ── GET /api/app-users/:app/session ───────────────────────────────────────────
// Lightweight session validity check — css-app polls this every 60s.
// Returns 403 if user is inactive or has no cssconnections row (was kicked).
router.get('/:app/session', authenticate, async (req, res) => {
  try {
    const { app } = req.params;
    const username = req.user?.username;
    if (!username) return res.status(401).json({ valid: false, reason: 'no_user' });

    const { rows } = await appQuery(app,
      `SELECT isactive FROM cssusers WHERE username = $1`, [username]);
    if (!rows[0]) return res.status(403).json({ valid: false, reason: 'user_not_found', code: 'USER_INACTIVE' });
    if (rows[0].isactive === 'F') return res.status(403).json({ valid: false, reason: 'inactive', code: 'USER_INACTIVE' });

    // Also check cssconnections (kicked users have no row)
    const conn = await appQuery(app,
      `SELECT COUNT(*) AS cnt FROM cssconnections WHERE username = $1`, [username]);
    if ((conn.rows[0]?.cnt ?? 0) === 0) return res.status(403).json({ valid: false, reason: 'session_expired', code: 'USER_INACTIVE' });

    res.json({ valid: true });
  } catch (err) {
    res.status(500).json({ valid: false, reason: 'error' });
  }
});
// Admin endpoint: force-logout a user by deleting their cssconnections row.
// Called by css-admin when setting a user inactive — their active session
// loses its connection record so the next loginsession check kicks them out.
router.post('/:app/kick/:username', authenticate, async (req, res) => {
  try {
    const { app, username } = req.params;
    await appQuery(app, `DELETE FROM cssconnections WHERE username = $1`, [username]);
    res.json({ status: true, message: `Session for "${username}" cleared.` });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// ── POST /api/app-users/:app/users/me/password ────────────────────────────────
// Authenticated user changes their OWN password. Requires the current password
// in the body so a stolen JWT alone can't change credentials.
//
// Body: { oldPassword, newPassword }
//
// Hash format: stores new passwords as bcrypt ($2*). Legacy MD5 entries are
// migrated forward on first successful change — old MD5 in DB is verified
// against `oldPassword`, the new password is then written as bcrypt.
console.log('[routes/appUsers] mounting POST /:app/users/me/password');
router.post('/:app/users/me/password', authenticate, async (req, res, next) => {
  try {
    const { app } = req.params;
    const { oldPassword, newPassword } = req.body || {};
    const username = req.user?.username;

    if (!username) {
      return res.status(401).json({ status: false, error: { errMessage: 'Not authenticated.' } });
    }
    if (!oldPassword || !newPassword) {
      return res.status(400).json({ status: false, error: { errMessage: 'Old and new password are required.' } });
    }
    if (typeof newPassword !== 'string' || newPassword.length < 6) {
      return res.status(400).json({ status: false, error: { errMessage: 'New password must be at least 6 characters.' } });
    }
    if (oldPassword === newPassword) {
      return res.status(400).json({ status: false, error: { errMessage: 'New password must differ from current password.' } });
    }

    const _pwDbt = resolveDbType(app)
    const { rows } = await appQuery(app,
      _pwDbt === 'oracle'
        ? `SELECT password FROM cssusers WHERE username = :b1`
        : `SELECT password FROM cssusers WHERE username = $1`, [username]);
    if (!rows.length) {
      return res.status(404).json({ status: false, error: { errMessage: 'User not found.' } });
    }
    const stored = rows[0].password;

    // Verify current password using same dual-format check as login
    let valid = false;
    if (stored && stored.startsWith('$2')) {
      valid = await bcrypt.compare(oldPassword, stored);
    } else {
      const md5 = crypto.createHash('md5').update(oldPassword).digest('hex');
      valid = md5 === stored;
    }
    if (!valid) {
      return res.status(401).json({ status: false, error: { errMessage: 'Current password is incorrect.' } });
    }

    // Hash + persist new password as bcrypt regardless of legacy format
    const hashed = await bcrypt.hash(newPassword, 10);
    const _dbtP = resolveDbType(app);
    await appQuery(app, CSS_SQL.updatePassword(_dbtP), [hashed, username]);

    res.json({ status: true, data: { message: 'Password changed.' }, error: null });
  } catch (err) { next(err); }
});

// ══════════════════════════════════════════════════════════════════════════════

// ── GET /api/app-users/:app/forms/:name/prints ────────────────────────────────
// Public — no token required. Returns filtered print report list from the
// report server (REPORT_SERVER env, default http://localhost:5000).
// Filters: only paths matching "{app}/{name}/" prefix are returned.
// Response: { success: true, reports: [{ path, label }] }
router.get('/:app/forms/:name/prints', async (req, res, next) => {
  try {
    const { app, name } = req.params;
    const reportServer = process.env.REPORT_SERVER || 'http://127.0.0.1:5000';

    const response = await fetch(`${reportServer}/api/report`);
    if (!response.ok) {
      return res.status(502).json({ success: false, message: 'Report server unavailable.' });
    }
    const data = await response.json();
    const all = data?.reports ?? [];

    const prefix = `${app}/${name}/`;
    const filtered = all
      .filter(r => r.startsWith(prefix))
      .map(r => ({
        path:  r,
        label: r.slice(prefix.length).replace(/\.frx$/i, ''),
      }));

    res.json({ success: true, reports: filtered });
  } catch (err) { next(err); }
});


// ── GET /api/app-users/:app/screen/:formname/image/:recid/:filename ───────────
// Serve saved image files. Public — no token needed (images embedded in forms).
router.get('/:app/screen/:formname/image/:recid/:filename', (req, res) => {
  const { app, formname, recid, filename } = req.params;
  const filePath = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'screen', formname, 'image', String(recid), filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ message: 'Image not found.' });
  res.sendFile(filePath);
});

// ── GET  /api/app-users/:app/registerimage/:recid ─────────────────────────────
// Serve registered face image. Public — no token needed.
router.get('/:app/registerimage/:recid', (req, res) => {
  const { app, recid } = req.params;
  const dir = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'registerimage');
  for (const ext of ['jpg', 'png', 'jpeg']) {
    const fp = path.join(dir, `${recid}.${ext}`);
    if (fs.existsSync(fp)) return res.sendFile(fp);
  }
  res.status(404).json({ message: 'Register image not found.' });
});

// ── GET /api/app-users/:app/forms/:name/:recid/attachments/:filename ──────────
// ── GET /api/app-users/:app/screen/:screen/image/:recid/:dcname/:filename ────────
router.get('/:app/screen/:screen/image/:recid/:dcname/:filename', (req, res) => {
  const { app, screen, recid, dcname, filename } = req.params
  const filePath = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'screen', screen, 'image', recid, dcname, filename)
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Not found' })
  res.sendFile(filePath)
})

// Declared BEFORE router.use(authenticate) so direct browser links work.
// Auth: token required — from Authorization header OR ?token= query param.
// This lets browser tabs open PDFs directly via a URL with token appended.
router.get('/:app/forms/:name/:recid/attachments/:filename', (req, res) => {
  // Validate JWT from header or query param
  const jwt = require('jsonwebtoken');
  const authHeader = req.headers['authorization'];
  const token = (authHeader && authHeader.split(' ')[1]) || req.query.token;
  if (!token) return res.status(401).json({ message: 'Access token required.' });
  try {
    jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    return res.status(401).json({ message: err.name === 'TokenExpiredError' ? 'Token expired.' : 'Invalid token.' });
  }

  const { app, name, recid, filename } = req.params;
  const decodedFilename = decodeURIComponent(filename);
  const filePath = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'upload', name, String(recid), decodedFilename);
  if (!fs.existsSync(filePath)) {
    console.warn('[attachment] not found:', filePath);
    return res.status(404).json({ message: 'File not found: ' + decodedFilename });
  }
  const mime = require('mime-types');
  const mimeType = mime.lookup(decodedFilename) || 'application/octet-stream';
  const inline = /^(image\/|application\/pdf)/.test(mimeType);
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Content-Disposition',
    (inline ? 'inline' : 'attachment') + '; filename="' + decodedFilename.replace(/"/g, '\\"') + '"');
  res.sendFile(filePath);
});

// ── GET /api/app-users/:app/attachments/share/:shareToken (PUBLIC) ─────────────
// Download attachment via a short-lived share token (used in emails).
// Token encodes { app, name, recid, filename, exp }.
router.get('/:app/attachments/share/:shareToken', (req, res) => {
  const jwt = require('jsonwebtoken');
  try {
    const payload = jwt.verify(req.params.shareToken, process.env.JWT_SECRET || 'css-secret');
    const { app, name, recid, filename } = payload;
    const decodedFilename = decodeURIComponent(filename);
    const filePath = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'upload', name, String(recid), decodedFilename);
    if (!fs.existsSync(filePath)) return res.status(404).json({ message: 'File not found.' });
    const mime = require('mime-types');
    const mimeType = mime.lookup(decodedFilename) || 'application/octet-stream';
    const inline = /^(image\/|application\/pdf)/.test(mimeType);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', (inline ? 'inline' : 'attachment') + '; filename="' + decodedFilename.replace(/"/g, '\"') + '"');
    res.sendFile(filePath);
  } catch (err) {
    return res.status(401).json({ message: err.name === 'TokenExpiredError' ? 'Link expired.' : 'Invalid link.' });
  }
});

// ── QR Login routes ───────────────────────────────────────────────────────────
// POST /:app/qr/generate  — generate HMAC token for a user (admin only)
// POST /:app/qr/login     — verify HMAC token and return JWT (no password needed)

const QR_SECRET = process.env.QR_SECRET || 'CSS-QR-HMAC-Secret-2026-ChangeMe!'

function makeQRToken(app, username) {
  return crypto.createHmac('sha256', QR_SECRET)
    .update(`${app}:${username}`)
    .digest('hex')
}

// Generate QR token — no auth required (HMAC token is safe, secret is server-side only)
router.post('/:app/qr/generate', async (req, res) => {
  try {
    const { app } = req.params
    const { username } = req.body
    if (!username) return res.status(400).json({ message: 'username required' })
    const token = makeQRToken(app, username)
    const url   = `/app/qr/${app}/${username}/${token}`
    res.json({ status: true, token, url })
  } catch (err) {
    res.status(500).json({ message: err.message })
  }
})

// QR Login — verify HMAC token, return JWT with full permissions (same as normal login)
router.post('/:app/qr/login', async (req, res, next) => {
  try {
    const { app } = req.params
    const { username, token } = req.body
    if (!username || !token)
      return res.status(400).json({ message: 'username and token required' })

    // Verify HMAC
    const expected = makeQRToken(app, username)
    if (token !== expected) {
      logger.security('LOGIN_FAILED', { reason: 'invalid_qr_token', username, app, ip: req.clientIp || req.ip })
      return res.status(401).json({ message: 'Invalid QR token' })
    }

    // Fetch user from DB
    const _dbt = resolveDbType(app)
    const { rows } = await appQuery(app, CSS_SQL.selectUser(_dbt), [username])
    const user = rows[0]
    if (!user)  return res.status(401).json({ message: 'User not found' })
    if (user.isactive === 'F') return res.status(403).json({ message: 'Account inactive' })

    // ── Resolve effective permissions (same as normal login) ─────────────────
    const unrestrictedNames = new Set(['admin', 'default'])
    const userroleNorm  = String(user.userrole  ?? '').trim().toLowerCase()
    const usergroupNorm = String(user.usergroup ?? '').trim().toLowerCase()
    const isUnrestricted = unrestrictedNames.has(userroleNorm) || unrestrictedNames.has(usergroupNorm)

    let effectiveRoles = []
    let effectiveScreens = []
    let groupKind = 'role'
    if (isUnrestricted) {
      groupKind = 'admin'
    } else if (user.userrole) {
      const grpRes = await appQuery(app, CSS_SQL.selectUserGroups(_dbt), [String(user.userrole).trim()])
      if (grpRes.rows.length) {
        groupKind = 'group'
        effectiveRoles = String(grpRes.rows[0].userroles).split(',').map(s => s.trim()).filter(Boolean)
      } else {
        groupKind = 'role'
        effectiveRoles = [user.userrole]
      }
      if (effectiveRoles.length) {
        const accRes = await appQuery(app, CSS_SQL.selectRoleAccess(_dbt, effectiveRoles), effectiveRoles)
        const screenMap = new Map()
        for (const r of accRes.rows) {
          if (!r.tscreen) continue
          const s = r.tscreen.trim()
          const prev = screenMap.get(s)
          if (prev) {
            screenMap.set(s, {
              screen: s,
              canNew:    prev.canNew    || r.can_new    !== false,
              canView:   prev.canView   || r.can_view   !== false,
              canEdit:   prev.canEdit   || r.can_edit   !== false,
              canDelete: prev.canDelete || r.can_delete !== false,
              canAll:    prev.canAll    || r.can_all    !== false,
            })
          } else {
            screenMap.set(s, {
              screen: s,
              canNew:    r.can_new    !== false,
              canView:   r.can_view   !== false,
              canEdit:   r.can_edit   !== false,
              canDelete: r.can_delete !== false,
              canAll:    r.can_all    !== false,
            })
          }
        }
        effectiveScreens = Array.from(screenMap.values())
      }
    }

    // ── Build JWT same as normal login ────────────────────────────────────────
    const jwtToken = jwt.sign(
      {
        username: user.username, userrole: user.userrole, app,
        usergroup: user.usergroup,
        permissions: groupKind === 'admin' ? '*' : effectiveScreens,
        groupKind,
      },
      process.env.JWT_SECRET || 'css-secret',
      { expiresIn: '8h' }
    )

    // Record login in cssconnections
    try {
      await appQuery(app, CSS_SQL.insertConnection(_dbt), [user.username, user.usergroup ?? null])
    } catch (e) {
      console.error('[qr/login] cssconnections insert failed:', e.message)
    }

    logger.security('LOGIN_SUCCESS', { username: user.username, app, ip: req.clientIp || req.ip, role: user.userrole, via: 'qr' })

    const { password: _pw, ...safeUser } = user
    res.json({
      token: jwtToken,
      user: { ...safeUser, permissions: groupKind === 'admin' ? '*' : effectiveScreens, groupKind, roles: effectiveRoles, defaultpage: user.defaultpage ?? '' },
      app,
    })
  } catch (err) {
    next(err)
  }
})

// APP-USER ACCESSIBLE ROUTES — any valid JWT (app-user token OR admin token)
// ══════════════════════════════════════════════════════════════════════════════
router.use(authenticate);

// ── POST /api/app-users/:app/attachments/share ────────────────────────────────
// Generate a short-lived share URL for an attachment (for use in emails).
// Body: { name, recid, filename, expiresIn? }  (expiresIn default: '7d')
// Returns: { url }
router.post('/:app/attachments/share', async (req, res) => {
  const jwt = require('jsonwebtoken');
  const { app } = req.params;
  const { name, recid, filename, expiresIn = '7d' } = req.body;
  if (!name || !recid || !filename) return res.status(400).json({ message: 'name, recid, filename required' });
  const shareToken = jwt.sign(
    { app, name, recid: String(recid), filename },
    process.env.JWT_SECRET || 'css-secret',
    { expiresIn }
  );
  const base = process.env.APP_URL || ('http://' + req.headers.host);
  const url = base + '/api/app-users/' + app + '/attachments/share/' + shareToken;
  res.json({ status: true, url, expiresIn });
});

// ── PATCH /api/app-users/:app/form/:name/:id — update specific fields (e.g. image paths) ─
router.patch('/:app/form/:name/:id', appUserAuth, async (req, res) => {
  try {
    const { app, name, id } = req.params
    const updates = req.body || {}
    if (!Object.keys(updates).length) return res.json({ status: true })
    const dbt = resolveDbType(app)
    const isOracle = dbt === 'oracle'
    const tbl = await appQuery(app,
      isOracle
        ? `SELECT tablename FROM cssdocuments WHERE TRIM(tscreen)=:b1 AND (asgrid='F' OR asgrid=0) AND ROWNUM<=1`
        : `SELECT tablename FROM cssdocuments WHERE TRIM(tscreen)=$1 AND (asgrid='F' OR asgrid=false) LIMIT 1`,
      [name.trim()]
    )
    const tableName = (tbl.rows?.[0]?.TABLENAME || tbl.rows?.[0]?.tablename || name).trim()
    const cols = Object.keys(updates)
    const vals = Object.values(updates)
    let sql, params
    if (isOracle) {
      const setClauses = cols.map((c, i) => `${c.toUpperCase()}=:b${i+1}`).join(',')
      sql = `UPDATE ${tableName.toUpperCase()} SET ${setClauses} WHERE ${tableName.toUpperCase()}ID=:b${cols.length+1}`
      params = [...vals, Number(id)]
    } else {
      const setClauses = cols.map((c, i) => `"${c}"=$${i+1}`).join(',')
      sql = `UPDATE "${tableName}" SET ${setClauses} WHERE "${tableName}id"=$${cols.length+1}`
      params = [...vals, Number(id)]
    }
    await appQuery(app, sql, params)
    res.json({ status: true })
  } catch (e) {
    console.error('[PATCH form]', e.message)
    res.status(500).json({ status: false, error: e.message })
  }
})

// ── PATCH /api/app-users/:app/form/:name/grid/:dcname/:rowid — update grid row field ─
router.patch('/:app/form/:name/grid/:dcname/:rowid', appUserAuth, async (req, res) => {
  try {
    const { app, name, dcname, rowid } = req.params
    const updates = req.body || {}
    if (!Object.keys(updates).length) return res.json({ status: true })
    const dbt = resolveDbType(app)
    const isOracle = dbt === 'oracle'
    // Get tableName from cssdocuments
    const tblRes = await appQuery(app,
      isOracle
        ? `SELECT tablename FROM cssdocuments WHERE TRIM(tscreen)=:b1 AND TRIM(name)=:b2 AND ROWNUM<=1`
        : `SELECT tablename FROM cssdocuments WHERE TRIM(tscreen)=$1 AND TRIM(name)=$2 LIMIT 1`,
      [name.trim(), dcname.trim()]
    )
    const tableName = (tblRes.rows?.[0]?.TABLENAME || tblRes.rows?.[0]?.tablename || dcname).trim()
    const cols = Object.keys(updates)
    const vals = Object.values(updates)
    let sql, params
    if (isOracle) {
      const setClauses = cols.map((c, i) => `${c.toUpperCase()}=:b${i+1}`).join(',')
      sql = `UPDATE ${tableName.toUpperCase()} SET ${setClauses} WHERE ${tableName.toUpperCase()}ID=:b${cols.length+1}`
      params = [...vals, Number(rowid)]
    } else {
      const setClauses = cols.map((c, i) => `"${c}"=$${i+1}`).join(',')
      sql = `UPDATE "${tableName}" SET ${setClauses} WHERE "${tableName}id"=$${cols.length+1}`
      params = [...vals, Number(rowid)]
    }
    await appQuery(app, sql, params)
    res.json({ status: true })
  } catch (e) {
    console.error('[PATCH grid row]', e.message)
    res.status(500).json({ status: false, error: e.message })
  }
})

// ── POST /api/app-users/:app/screen/:screen/image/:recid ─────────────────────
// Header image upload: data/{app}/screen/{screen}/image/{recid}/{fileName}
router.post('/:app/screen/:screen/image/:recid', appUserAuth, (req, res) => {
  try {
    const { app, screen, recid } = req.params
    const { image, fileName } = req.body || {}
    if (!image) return res.status(400).json({ status: false, error: 'No image data' })
    const match = image.match(/^data:image\/([\w]+);base64,(.+)$/)
    if (!match) return res.status(400).json({ status: false, error: 'Invalid image' })
    const [, ext, b64] = match
    const finalExt = ext === 'jpeg' ? 'jpg' : ext
    const finalName = fileName || `image.${finalExt}`
    const dir = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'screen', screen, 'image', String(recid))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, finalName), Buffer.from(b64, 'base64'))
    const serverPath = `/api/app-users/${app}/screen/${screen}/image/${recid}/${finalName}`
    res.json({ status: true, path: serverPath })
  } catch (e) {
    console.error('[screen/image POST]', e.message)
    res.status(500).json({ status: false, error: e.message })
  }
})

// ── POST /api/app-users/:app/screen/:screen/gridimage/:recid/:dcname ─────────────
// Saves grid image: data/{app}/screen/{screen}/image/{recid}/{dcname}/{fileName}
router.post('/:app/screen/:screen/gridimage/:recid/:dcname', appUserAuth, (req, res) => {
  try {
    const { app, screen, recid, dcname } = req.params
    const { image, fileName } = req.body || {}
    if (!image) return res.status(400).json({ status: false, error: 'No image data' })

    const match = image.match(/^data:image\/([\w]+);base64,(.+)$/)
    if (!match) return res.status(400).json({ status: false, error: 'Invalid image format' })
    const [, ext, b64] = match
    const finalExt = ext === 'jpeg' ? 'jpg' : ext
    const finalName = fileName || `img_${Date.now()}.${finalExt}`

    const dir = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'screen', screen, 'image', String(recid), dcname)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, finalName), Buffer.from(b64, 'base64'))

    const serverPath = `/api/app-users/${app}/screen/${screen}/image/${recid}/${dcname}/${finalName}`
    res.json({ status: true, path: serverPath })
  } catch (e) {
    console.error('[gridimage]', e.message)
    res.status(500).json({ status: false, error: e.message })
  }
})

// ── POST /api/app-users/:app/uploadimage — temp grid image upload ─────────────
// Accepts multipart/form-data file OR base64 JSON { image }
// Saves to: data/{app}/images/tmp_{timestamp}.ext
// Returns: { status:true, path: '/api/app-users/{app}/screen/{form}/image/{id}/{file}' }
router.post('/:app/uploadimage', appUserAuth, (req, res) => {
  try {
    const { app } = req.params
    const timestamp = Date.now()
    const dir = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'uploads')
    fs.mkdirSync(dir, { recursive: true })
    console.log('[uploadimage] body keys:', Object.keys(req.body || {}), 'contentType:', req.headers['content-type'])

    // JSON base64 upload: { image: 'data:image/png;base64,...' }
    const { image } = req.body || {}
    if (image) {
      const match = image.match(/^data:image\/([\w]+);base64,(.+)$/)
      if (!match) return res.status(400).json({ status: false, error: 'Invalid image format' })
      const ext = match[1] === 'jpeg' ? 'jpg' : match[1]
      const b64 = match[2]
      const fileName = `img_${timestamp}.${ext}`
      fs.writeFileSync(path.join(dir, fileName), Buffer.from(b64, 'base64'))
      console.log('[uploadimage] saved:', fileName)
      return res.json({ status: true, path: `/api/app-users/${app}/uploads/${fileName}` })
    }

    // Multipart file upload
    if (req.file) {
      const ext = (req.file.originalname.split('.').pop() || 'jpg').toLowerCase()
      const fileName = `img_${timestamp}.${ext}`
      const dest = path.join(dir, fileName)
      fs.renameSync(req.file.path, dest)
      console.log('[uploadimage] file saved:', fileName)
      return res.json({ status: true, path: `/api/app-users/${app}/uploads/${fileName}` })
    }

    console.warn('[uploadimage] no image data in request')
    return res.status(400).json({ status: false, error: 'No image data' })
  } catch (e) {
    console.error('[uploadimage]', e.message)
    res.status(500).json({ status: false, error: e.message })
  }
})

// ── GET /api/app-users/:app/uploads/:filename ─────────────────────────────────
router.get('/:app/uploads/:filename', (req, res) => {
  const { app, filename } = req.params
  const filePath = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'uploads', filename)
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Not found' })
  res.sendFile(filePath)
})

// ── POST /api/app-users/:app/registerimage/:recid ────────────────────────────
// Save register face image (base64 data-URL). Requires user JWT.
// Saves to: data/{app}/registerimage/{recid}.jpg
router.post('/:app/registerimage/:recid', (req, res) => {
  try {
    const { app, recid } = req.params;
    const { image } = req.body;
    if (!image) return res.status(400).json({ status: false, error: 'No image data' });
    const match = image.match(/^data:image\/(\w+);base64,(.+)$/s);
    if (!match) return res.status(400).json({ status: false, error: 'Invalid image format' });
    const [, ext, b64] = match;
    const dir = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'registerimage');
    fs.mkdirSync(dir, { recursive: true });
    const fileName = `${recid}.${ext === 'jpeg' ? 'jpg' : ext}`;
    fs.writeFileSync(path.join(dir, fileName), Buffer.from(b64, 'base64'));
    const serverPath = `/api/app-users/${app}/registerimage/${recid}`;
    res.json({ status: true, path: serverPath });
  } catch (e) {
    res.status(500).json({ status: false, error: e.message });
  }
});

// ── GET /api/app-users/:app/forms ─────────────────────────────────────────────
router.get('/:app/forms', async (req, res, next) => {
  try {
    const { rows } = await appQuery(req.params.app,
      `SELECT tscid, name, caption, layout, createdby, createdon, updateby, updateon
       FROM cssforms ORDER BY tscid`
    );
    // Trim CHAR-padded string columns (Oracle stores CHAR(n) padded with spaces)
    const forms = rows.map(r => ({
      ...r,
      name:    typeof r.name    === 'string' ? r.name.trim()    : r.name,
      caption: typeof r.caption === 'string' ? r.caption.trim() : r.caption,
      layout:  typeof r.layout  === 'string' ? r.layout.trim()  : r.layout,
    }));
    res.json({ forms });
  } catch (err) { next(err); }
});

// ── Composite Pages (csspages only; pagetype 'Composite', config in pagedata) ──
// A Page hosts one or more Screens/Reports. It does NOT create a cssforms row —
// the pane layout is stored as JSON in csspages.pagedata.
async function ensurePagedataColumn(app) {
  if (ensurePagedataColumn._done.has(app)) return;
  await appQuery(app, `ALTER TABLE csspages ADD COLUMN IF NOT EXISTS pagedata TEXT`);
  ensurePagedataColumn._done.add(app);
}
ensurePagedataColumn._done = new Set();

// GET — list composite pages
router.get('/:app/pages', authenticate, async (req, res, next) => {
  try {
    await ensurePagedataColumn(req.params.app);
    const { rows } = await appQuery(req.params.app,
      `SELECT id, name, caption, pagedata, pageord, updateon
         FROM csspages
        WHERE pagetype = 'Composite'
        ORDER BY pageord, id`
    );
    res.json({ pages: rows });
  } catch (err) { next(err); }
});

// POST — insert/update a composite page in csspages
router.post('/:app/pages', authenticate, async (req, res, next) => {
  try {
    const app  = req.params.app;
    const user = req.user?.username || req.user?.email || 'admin';
    const b    = req.body || {};
    const name    = String(b.name    ?? '').trim();
    const caption = String(b.caption ?? '').trim();
    if (!name)    return res.status(400).json({ status: false, message: 'name is required.' });
    if (!caption) return res.status(400).json({ status: false, message: 'caption is required.' });

    const pagedata = JSON.stringify(
      (b.pagedata && typeof b.pagedata === 'object')
        ? b.pagedata
        : {
            arrange: b.arrange === 'rows' || b.arrange === 'cols' ? b.arrange : 'tabs',
            panes: Array.isArray(b.panes) ? b.panes : [],
          }
    );

    await ensurePagedataColumn(app);
    const { rows: cntRows } = await appQuery(app, `SELECT COUNT(*) AS cnt FROM csspages`);
    const _pgDbt = resolveDbType(app)
    const _pgCnt = parseInt(cntRows[0]?.cnt ?? cntRows[0]?.CNT ?? 0)
    // Check if page exists
    const _pgChk = await appQuery(app,
      _pgDbt === 'oracle'
        ? `SELECT id FROM csspages WHERE TRIM(name) = :b1 AND ROWNUM <= 1`
        : `SELECT id FROM csspages WHERE TRIM(name) = $1 LIMIT 1`, [name])
    if ((_pgChk.rows||[]).length > 0) {
      // UPDATE existing
      if (_pgDbt === 'oracle') {
        await appQuery(app,
          `UPDATE csspages SET caption=:b1, pagetype='Composite', pagecat=:b2, pagedata=:b3, updateby=:b4, updateon=SYSDATE WHERE TRIM(name)=:b5`,
          [caption, name, pagedata, user, name])
      } else {
        await appQuery(app,
          `UPDATE csspages SET caption=$1, pagetype='Composite', pagecat=$2, pagedata=$3, updateby=$4, updateon=NOW() WHERE TRIM(name)=$5`,
          [caption, name, pagedata, user, name])
      }
    } else {
      // INSERT new
      if (_pgDbt === 'oracle') {
        await appQuery(app,
          `INSERT INTO csspages (name,caption,visible,type,parent,levelno,pageord,createdby,createdon,updateby,updateon,pagetype,pagecat,pagedata)
           VALUES (:b1,:b2,'T','p',null,0,:b3,:b4,SYSDATE,:b5,SYSDATE,'Composite',:b6,:b7)`,
          [name, caption, _pgCnt, user, user, name, pagedata])
      } else {
        await appQuery(app,
          `INSERT INTO csspages (name,caption,visible,type,parent,levelno,pageord,createdby,createdon,updateby,updateon,pagetype,pagecat,pagedata)
           VALUES ($1,$2,'T','p',null,0,$3,$4,NOW(),$4,NOW(),'Composite',$1,$5)`,
          [name, caption, _pgCnt, user, pagedata])
      }
    }
    const _pgRow = await appQuery(app,
      _pgDbt === 'oracle'
        ? `SELECT id, name, caption, pagedata FROM csspages WHERE TRIM(name) = :b1 AND ROWNUM <= 1`
        : `SELECT id, name, caption, pagedata FROM csspages WHERE TRIM(name) = $1 LIMIT 1`, [name])
    res.json({ status: true, page: _pgRow.rows[0] });
  } catch (err) { next(err); }
});

// DELETE — remove a composite page from csspages
router.delete('/:app/pages/:name', authenticate, async (req, res, next) => {
  try {
    const { app } = req.params;
    const name = String(req.params.name ?? '').trim();
    if (!name) return res.status(400).json({ status: false, message: 'name is required.' });

    // ── 1. Get all data tables used by this form (before deleting metadata) ──
    let dataTableRows = [];
    try {
      const { rows } = await appQuery(app,
        `SELECT DISTINCT TRIM(tablename) AS tablename FROM cssdocuments WHERE TRIM(tscreen) = $1`,
        [name]
      );
      dataTableRows = rows;
    } catch { /* cssdocuments may not exist */ }

    // ── 2. Delete all metadata ─────────────────────────────────────────────────
    // cssdcfields — field-level metadata
    await appQuery(app, `DELETE FROM cssdcfields  WHERE TRIM(tscreen) = $1`, [name]).catch(() => {});
    // cssdocuments — document/DC metadata
    await appQuery(app, `DELETE FROM cssdocuments WHERE TRIM(tscreen) = $1`, [name]).catch(() => {});
    // cssforms — form schema/datafile
    await appQuery(app, `DELETE FROM cssforms     WHERE TRIM(name)    = $1`, [name]).catch(() => {});
    // csspages — Screen forms use name='page{name}', pagecat=name
    //            Reports  use name='rpt{rname}',  pagecat=rname
    //            Composite use name=name directly
    await appQuery(app,
      `DELETE FROM csspages WHERE TRIM(pagecat) = $1 OR TRIM(name) = $2 OR TRIM(name) = $3`,
      [name, name, `page${name}`]
    ).catch(() => {});

    // ── 3. DROP the actual data tables ────────────────────────────────────────
    const droppedTables = [];
    for (const row of dataTableRows) {
      const tbl = (row.tablename || '').trim().toLowerCase();
      if (!tbl) continue;
      // Safety: never drop system/CSS metadata tables
      const systemTables = new Set([
        'cssforms','cssdocuments','cssdcfields','csspages','cssconnections',
        'cssscreens','cssuseraccess','cssusers','cssroles','cssusergroups',
        'adminsetup','vouchertype','company','branch','master','financial_year',
        'css_schedules','css_schedule_logs'
      ]);
      if (systemTables.has(tbl)) continue;
      try {
        const _dtDbt = resolveDbType(app);
        if (_dtDbt === 'oracle') {
          // Oracle: no IF EXISTS, no CASCADE — wrap in BEGIN/EXCEPTION
          await appQuery(app, `
            BEGIN
              EXECUTE IMMEDIATE 'DROP TABLE ${tbl.toUpperCase()}';
            EXCEPTION
              WHEN OTHERS THEN
                IF SQLCODE = -942 THEN NULL;
                ELSE RAISE;
                END IF;
            END;`);
        } else {
          await appQuery(app, `DROP TABLE IF EXISTS "${tbl}" CASCADE`);
        }
        droppedTables.push(tbl);
        console.log(`[deleteForm] Dropped table "${tbl}" for form "${name}" in app "${app}"`);
      } catch (e) {
        console.warn(`[deleteForm] Could not drop table "${tbl}":`, e.message);
      }
    }

    res.json({ status: true, deleted: 1, droppedTables });
  } catch (err) { next(err); }
});

// ── GET /api/app-users/:app/forms/:name — load single form datafile ────────────
router.get('/:app/forms/:name', async (req, res, next) => {
  try {
    const { rows } = await appQuery(req.params.app,
      `SELECT tscid, name, caption, layout, datafile, createdby, createdon, updateby, updateon
       FROM cssforms WHERE TRIM(name) = $1`,
      [req.params.name.trim()]
    );
    if (!rows.length)
      return res.status(404).json({ message: `Form "${req.params.name}" not found.` });
    const form = rows[0];
    // Parse the stored JSON — return full IFormBase
    const data = form.datafile ? JSON.parse(form.datafile) : { name: form.name, caption: form.caption, layout: form.layout };
    // Inject tscid from the DB row so the frontend always has the correct ID
    data.tscId = form.tscid;

    // Trim all top-level string fields — Oracle CHAR columns pad values with
    // trailing spaces to the column width (e.g. caption CHAR(255) → 247 spaces).
    // Also trim nested caption fields in documents/tables/fields.
    const trimStr = (v) => (typeof v === 'string' ? v.trim() : v);
    data.name    = trimStr(data.name);
    data.caption = trimStr(data.caption);
    data.layout  = trimStr(data.layout);
    data.filterData = trimStr(data.filterData);
    data.mparent    = trimStr(data.mparent);
    if (Array.isArray(data.documents)) {
      data.documents = data.documents.map(doc => ({
        ...doc,
        name:      trimStr(doc.name),
        caption:   trimStr(doc.caption),
        tScreen:   trimStr(doc.tScreen),
        tableName: trimStr(doc.tableName),
        fields: Array.isArray(doc.fields) ? doc.fields.map(f => ({
          ...f,
          name:      trimStr(f.name),
          caption:   trimStr(f.caption),
          tableName: trimStr(f.tableName),
          dcname:    trimStr(f.dcname),
          tScreen:   trimStr(f.tScreen),
        })) : doc.fields,
      }));
    }
    if (Array.isArray(data.tables)) {
      data.tables = data.tables.map(tbl => ({
        ...tbl,
        tableName: trimStr(tbl.tableName),
        fields: Array.isArray(tbl.fields) ? tbl.fields.map(f => ({
          ...f,
          name:      trimStr(f.name),
          caption:   trimStr(f.caption),
          tableName: trimStr(f.tableName),
          dcname:    trimStr(f.dcname),
          tScreen:   trimStr(f.tScreen),
        })) : tbl.fields,
      }));
    }

    res.json({ status: true, data });
  } catch (err) { next(err); }
});


// ── POST /api/app-users/:app/execute-sql ─────────────────────────────────────
// Executes a SELECT query against the app schema and returns column metadata
// (mirrors Oracle's metaData response shape used by the form designer Run button)
router.post('/:app/execute-sql', async (req, res, next) => {
  try {
    const { sql: sqlRaw, paramTypes = {} } = req.body;   // paramTypes: { paramName: 'date'|'numeric'|'character'|... }
    // Strip optional-param marker (* suffix) from bind params before execution
    // :reqno* means optional (null allowed) — the * is a CSS Platform convention, not valid SQL
    const sql = sqlRaw ? sqlRaw.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)\*/g, ':$1') : sqlRaw;
    if (!sql || !sql.trim())
      return res.status(400).json({ status: false, error: { errCode: 400, errMessage: 'SQL is required.' } });

    // Only allow SELECT statements — block any DDL/DML
    const normalized = sql.trim().toLowerCase();
    if (!normalized.startsWith('select'))
      return res.status(400).json({
        status: false,
        error: { errCode: 403, errMessage: 'Only SELECT statements are allowed.' },
      });

    // Run with LIMIT 0 — we only need metadata, no actual rows.
    // Replace :paramname with typed NULLs only when type is known.
    // Default: untyped NULL — works with any column type (bigint, varchar, etc.)
    // Only cast when: explicit paramTypes provided OR name heuristic detects date.
    // NOTE: NULL::varchar caused "operator does not exist: bigint = varchar" when
    //       a param is compared to a bigint column (e.g. branch=:branchid).
    const sanitized = sql.trim()
      .replace(/;+$/, '')
      .replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, paramName) => {
        const explicitType = paramTypes[paramName] || paramTypes[paramName.toLowerCase()]
        if (explicitType) {
          const t = String(explicitType).toLowerCase()
          if (t === 'date')                        return 'NULL::date'
          if (t === 'numeric' || t === 'number')   return 'NULL::numeric'
          if (t === 'boolean' || t === 'binary')   return 'NULL::boolean'
          return 'NULL'   // character/varchar → untyped NULL (avoids bigint = varchar error)
        }
        // Heuristic: param names containing date/dt → NULL::date (needed for date functions)
        const lp = paramName.toLowerCase()
        if (lp.includes('date') || lp.endsWith('_dt') || lp === 'dt')
          return 'NULL::date'
        // Default: untyped NULL — compatible with any column type
        return 'NULL'
      })

    const cfg = resolveApp(req.params.app);
    const isNonPgEx = cfg.dbtype && cfg.dbtype !== 'postgres' && cfg.dbtype !== 'pg';
    const limitedSQL = isNonPgEx
      ? `SELECT * FROM (${sanitized}) WHERE 1=0`   // Oracle: no LIMIT 0, use WHERE 1=0
      : `SELECT * FROM (${sanitized}) __q LIMIT 0`;
    if (isNonPgEx) {
      // Non-PG (Oracle/MSSQL/MySQL): normalise metadata into the same
      // data.metaData shape as the PostgreSQL branch so the frontend works
      // identically for all DB types.
      //
      // Oracle appQuery returns result.fields[] where each field has:
      //   f.name          — column name (UPPERCASE for Oracle)
      //   f.dataTypeID    — oracledb DbType object e.g. { num:2010, name:'DB_TYPE_NUMBER',
      //                       columnTypeName:'NUMBER', ... }
      //   f.dbTypeName    — may also be present directly (MSSQL/MySQL adapter)
      try {
        const result = await appQuery(req.params.app, limitedSQL, []);
        const fields = result.fields || result.metaData || [];

        // Map Oracle/MSSQL/MySQL type info → unified metaData shape
        const ORA_TYPE_MAP = {
          // Oracle DB_TYPE_* num codes → CSS type name
          2001: 'VARCHAR2',   // DB_TYPE_VARCHAR
          2002: 'CHAR',       // DB_TYPE_CHAR
          2003: 'DATE',       // DB_TYPE_DATE
          2004: 'RAW',
          2005: 'CLOB',
          2006: 'BLOB',
          2007: 'BOOLEAN',
          2008: 'OBJECT',
          2009: 'CURSOR',
          2010: 'NUMBER',     // DB_TYPE_NUMBER
          2011: 'FLOAT',      // DB_TYPE_BINARY_FLOAT
          2012: 'TIMESTAMP',  // DB_TYPE_TIMESTAMP
          2013: 'TIMESTAMP WITH TIME ZONE',
          2014: 'TIMESTAMP WITH LOCAL TIME ZONE',
          2015: 'INTERVAL YEAR TO MONTH',
          2016: 'INTERVAL DAY TO SECOND',
          2017: 'UROWID',
          2018: 'NCHAR',
          2019: 'NCLOB',
          2020: 'NVARCHAR2',
          2021: 'XMLTYPE',
          2022: 'BINARY_DOUBLE',
          2023: 'LONG',
          2024: 'LONG RAW',
          2025: 'BFILE',
          2026: 'JSON',
          2027: 'VECTOR',
          2028: 'ROWID',
        };

        // Resolve CSS dbTypeName from various adapter field shapes
        const resolveTypeName = (f) => {
          // Oracle: f.dataTypeID is an object { num, name, columnTypeName }
          if (f.dataTypeID && typeof f.dataTypeID === 'object') {
            return f.dataTypeID.columnTypeName
              || ORA_TYPE_MAP[f.dataTypeID.num]
              || f.dataTypeID.name?.replace('DB_TYPE_', '') || 'VARCHAR2';
          }
          // MSSQL/MySQL adapters may put type name directly
          if (f.dbTypeName)  return String(f.dbTypeName).toUpperCase();
          if (f.type)        return String(f.type).toUpperCase();
          // Oracle dataTypeID as numeric (some adapter versions)
          if (typeof f.dataTypeID === 'number') {
            return ORA_TYPE_MAP[f.dataTypeID] || 'VARCHAR2';
          }
          return 'VARCHAR2';
        };

        // Map CSS dbTypeName → fetchType / dbType nums (Oracle num codes)
        const typeNumFor = (typeName) => {
          const t = (typeName || '').toUpperCase();
          if (t === 'NUMBER' || t === 'FLOAT' || t.startsWith('BINARY_FLOAT') || t.startsWith('BINARY_DOUBLE')) return 2010;
          if (t === 'DATE')   return 2003;
          if (t.startsWith('TIMESTAMP')) return 2012;
          if (t === 'CHAR' || t === 'NCHAR')   return 2002;
          if (t === 'CLOB' || t === 'NCLOB')   return 2005;
          if (t === 'BLOB')   return 2006;
          if (t === 'BOOLEAN') return 2007;
          return 2001; // VARCHAR2 / NVARCHAR2 / default
        };

        const metaData = fields.map(f => {
          const colName  = String(f.name || f.NAME || '').toUpperCase();
          const typeName = resolveTypeName(f);
          const typeNum  = typeNumFor(typeName);
          return {
            name:       colName,
            fetchType:  typeNum,
            dbType:     typeNum,
            dbTypeName: typeName,
            nullable:   true,
          };
        });

        return res.json({
          status: true,
          data: { metaData, bindNames: [], statementType: 1 },
          error: { errCode: 284210, errMessage: '' },
        });
      } catch(e) {
        return res.status(200).json({
          status: false,
          data:   { metaData: [], bindNames: [], statementType: 1 },
          error:  { errCode: 500, errMessage: e.message },
        });
      }
    }
    const pool  = getPool(req.params.app);
    const client = await pool.connect();

    let result;
    try {
      await client.query(`SET search_path TO "${cfg.schemaName}", public`);
      result = await client.query({ text: limitedSQL, rowMode: 'array' });
    } finally {
      client.release();
    }

    // Build Oracle-compatible metaData from pg field descriptors
    // pg DataTypeIDs → Oracle-style fetchType / dbTypeName mapping
    const PG_TYPE_MAP = {
      16:   { fetchType: 2007, dbType: 2007, dbTypeName: 'BOOLEAN'   },
      20:   { fetchType: 2010, dbType: 2010, dbTypeName: 'NUMBER'     }, // int8
      21:   { fetchType: 2010, dbType: 2010, dbTypeName: 'NUMBER'     }, // int2
      23:   { fetchType: 2010, dbType: 2010, dbTypeName: 'NUMBER'     }, // int4
      700:  { fetchType: 2011, dbType: 2011, dbTypeName: 'FLOAT'      }, // float4
      701:  { fetchType: 2011, dbType: 2011, dbTypeName: 'FLOAT'      }, // float8
      1700: { fetchType: 2010, dbType: 2010, dbTypeName: 'NUMBER'     }, // numeric
      1082: { fetchType: 2003, dbType: 2003, dbTypeName: 'DATE'       },
      1114: { fetchType: 2012, dbType: 2012, dbTypeName: 'TIMESTAMP'  },
      1184: { fetchType: 2012, dbType: 2012, dbTypeName: 'TIMESTAMP'  },
      1043: { fetchType: 2001, dbType: 2001, dbTypeName: 'VARCHAR2'   }, // varchar
      25:   { fetchType: 2001, dbType: 2001, dbTypeName: 'VARCHAR2'   }, // text
      1042: { fetchType: 2001, dbType: 2001, dbTypeName: 'CHAR'       }, // bpchar
      2950: { fetchType: 2001, dbType: 2001, dbTypeName: 'VARCHAR2'   }, // uuid
    };

    const metaData = (result.fields || []).map(f => {
      const typeInfo = PG_TYPE_MAP[f.dataTypeID] || { fetchType: 2001, dbType: 2001, dbTypeName: 'VARCHAR2' };
      const meta = {
        name:        f.name.toUpperCase(),
        fetchType:   typeInfo.fetchType,
        dbType:      typeInfo.dbType,
        dbTypeName:  typeInfo.dbTypeName,
        nullable:    true,
      };
      if (f.columnLength && f.columnLength > 0) meta.byteSize = f.columnLength;
      return meta;
    });

    res.json({
      status: true,
      data: {
        metaData,
        bindNames:     [],
        statementType: 1,
      },
      error: { errCode: 284210, errMessage: '' },
    });

  } catch (err) {
    console.error('[execute-sql]', err.message);
    res.status(200).json({
      status: false,
      data:   { metaData: [], bindNames: [], statementType: 1 },
      error:  { errCode: 500, errMessage: err.message },
    });
  }
});


// ── POST /api/app-users/:app/query ───────────────────────────────────────────
// Executes a SELECT and returns ACTUAL ROWS (not just metadata).
// Used by AppParameterModal to populate parameter dropdowns.
// Supports :paramname bind variables replaced with supplied params object.
// ── /execute — DDL / DML statements (CREATE VIEW, INSERT, UPDATE, etc.) ──────
// Used by report/form action scripts that need to run non-SELECT SQL.
// If databases.json has a superuser { user, password } for the app, uses that
// connection so cross-schema tables (transprefixseq etc.) are accessible.
// ── POST /api/app-users/:app/activepage — update current page for user ────────
router.post('/:app/activepage', authenticate, async (req, res) => {
  try {
    const { app } = req.params
    const { page } = req.body
    const username = req.user?.username
    if (!username) return res.status(400).json({ message: 'No username in token' })
    const dt = resolveDbType(app)

    // Ensure currentpage column exists (Oracle: check ORA-00904, PG: IF NOT EXISTS)
    if (dt === 'oracle') {
      // Try SELECT — if ORA-00904 (invalid identifier), column missing → add it
      try {
        await appQuery(app, `SELECT currentpage FROM cssconnections WHERE ROWNUM=1`)
      } catch(e) {
        if (e.message && (e.message.includes('ORA-00904') || e.message.includes('invalid identifier'))) {
          try { await appQuery(app, `ALTER TABLE cssconnections ADD (currentpage VARCHAR2(200))`) } catch(_) {}
        }
      }
      await appQuery(app,
        `UPDATE cssconnections SET currentpage = :b1 WHERE username = :b2`,
        [page || null, username]
      )
    } else {
      await appQuery(app,
        `ALTER TABLE cssconnections ADD COLUMN IF NOT EXISTS currentpage VARCHAR(200)`
      ).catch(() => {})
      await appQuery(app,
        `UPDATE cssconnections SET currentpage = $1 WHERE username = $2`,
        [page || null, username]
      )
    }
    res.json({ success: true })
  } catch (e) {
    res.status(500).json({ message: e.message })
  }
})

router.post('/:app/execute', async (req, res, next) => {
  try {
    const { sql, params = {} } = req.body
    if (!sql || !sql.trim())
      return res.status(400).json({ status: false, message: 'SQL is required.' })

    const norm = sql.trim().toLowerCase()
    // Block raw SELECT via this endpoint — use /query instead
    if (norm.startsWith('select'))
      return res.status(400).json({ status: false, message: 'Use /query for SELECT statements.' })

    // Replace :paramname → $1, $2 … positional params
    // Use negative lookbehind (?<!:) to skip PostgreSQL ::cast operators (::text, ::numeric etc.)
    const paramValues = []; const paramMap = {}; let idx = 1
    const paramSQL = sql.trim().replace(/;+$/, '').replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
      if (!(name in paramMap)) {
        paramMap[name] = idx++
        // resolveParamVal: :_field=FK value, :field=display label
        const raw = resolveParamVal(name, params)
        paramValues.push(raw !== null ? raw : null)
      }
      const baseName = name.startsWith('_') ? name.slice(1) : name
      const v = params[baseName] ?? params[name]
      // If value is a large integer (CSS Platform FK bigint), cast explicitly
      const isLargInt = (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) > 2147483647) ||
                        (typeof v === 'string' && /^\d+$/.test(v) && v.length > 9)
      return isLargInt ? `$${paramMap[name]}::bigint` : `$${paramMap[name]}`
    })

    const cfg  = resolveApp(req.params.app)
    const isNonPg = cfg.dbtype && cfg.dbtype !== 'postgres' && cfg.dbtype !== 'pg'

    if (isNonPg) {
      // Non-PG: use appQuery (handles Oracle SQL rewriting + adapter routing)
      // Strip $N::bigint casts — non-PG doesn't support them
      const cleanSql = paramSQL.replace(/\$\d+::bigint/g, m => m.replace('::bigint',''))
      const result = await appQuery(req.params.app, cleanSql, paramValues)
      return res.json({ status: true, rowCount: result.rowCount, command: 'EXECUTE' })
    }

    // Use superuser connection if configured in databases.json for cross-schema access
    let client
    if (cfg.superuser) {
      const { Pool: PgPool } = require('pg')
      const suPool = new PgPool({
        host: cfg.host, port: cfg.port, database: cfg.database,
        user: cfg.superuser.user, password: cfg.superuser.password,
        max: 2, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000,
      })
      client = await suPool.connect()
    } else {
      const pool = getPool(req.params.app)
      client = await pool.connect()
    }

    try {
      await client.query(`SET search_path TO "${cfg.schemaName}", public`)
      const result = await client.query(paramSQL, paramValues)
      res.json({ status: true, rowCount: result.rowCount, command: result.command })
    } finally { client.release() }
  } catch (err) {
    console.error('[execute]', err.message)
    res.status(500).json({ status: false, message: err.message })
  }
})


// ── POST /api/app-users/:app/activepage — update current page for user ────────


router.post('/:app/query', async (req, res, next) => {
  try {
    const { sql: _sqlRaw, params = {}, paramTypes = {}, search, searchCols, limit } = req.body;
    // Strip optional-param marker (* suffix) — :reqno* is CSS Platform convention, not valid SQL
    const sql = _sqlRaw ? _sqlRaw.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)\*/g, ':$1') : _sqlRaw;
    if (!sql || !sql.trim())
      return res.status(400).json({ status: false, message: 'SQL is required.' });

    const normalized = sql.trim().toLowerCase();
    if (!normalized.startsWith('select'))
      return res.status(400).json({ status: false, message: 'Only SELECT statements are allowed.' });

    // Server-side live search: wrap the user SELECT in a subquery and filter the
    // chosen columns with ILIKE, capped by LIMIT. Column names are sanitised to
    // identifier chars only; the search term binds as a normal param.
    let effSql = sql;
    // Auto-inject username/uname from JWT so :username/:uname always resolves
    const jwtUser = req.user?.username || ''
    const effParams = { username: jwtUser, uname: jwtUser, ...params };
    const effTypes  = { ...paramTypes };
    if (typeof search === 'string' && Array.isArray(searchCols) && searchCols.length) {
      const safeCols = searchCols
        .map(c => String(c).toLowerCase().replace(/[^a-z0-9_]/g, ''))
        .filter(Boolean);
      if (safeCols.length) {
        const lim = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
        const inner = sql.trim().replace(/;\s*$/, '');
        if (search.trim()) {
          const where = safeCols.map(c => `${c}::text ILIKE :livesearch__`).join(' OR ');
          effSql = `SELECT * FROM (${inner}) __live WHERE (${where}) LIMIT ${lim}`;
          effParams.livesearch__ = `%${search.trim()}%`;
          effTypes.livesearch__  = 'character';
        } else {
          effSql = `SELECT * FROM (${inner}) __live LIMIT ${lim}`;
        }
      }
    }

    const cfg = resolveApp(req.params.app);
    const isNonPg = cfg.dbtype && cfg.dbtype !== 'postgres' && cfg.dbtype !== 'pg';

    let result;
    if (isNonPg) {
      // Non-PG: rewrite SQL and pass named params directly to adapter
      // Pre-expand LIMIT :paramname → LIMIT N (numeric value) before SQL rewriting
      // Oracle/MSSQL/MySQL don't support LIMIT with named params — inline the value
      let _preSql = effSql;
      _preSql = _preSql.replace(/\bLIMIT\s+:(\w+)/gi, (_, p) => {
        const v = effParams[p] ?? effParams[p.toUpperCase()] ?? effParams[p.toLowerCase()];
        return v !== undefined && v !== null ? `LIMIT ${parseInt(v, 10)}` : 'LIMIT 1000';
      });
      _preSql = _preSql.replace(/\bOFFSET\s+:(\w+)/gi, (_, p) => {
        const v = effParams[p] ?? effParams[p.toUpperCase()] ?? effParams[p.toLowerCase()];
        return v !== undefined && v !== null ? `OFFSET ${parseInt(v, 10)}` : 'OFFSET 0';
      });
      // DO NOT use buildParamSQL — it adds PG-specific $N::cast syntax
      // Instead pass the named :param SQL directly to appQuery which handles Oracle binding
      let oraSQL = cfg.dbtype === 'oracle' ? rewriteSqlForOracle(_preSql) : _preSql;

      // Replace :PARAMNAME with :bN positional binds for Oracle
      // and build ordered params array
      const oraParamValues = [];
      let oraIdx = 1;
      // Each :param occurrence gets its OWN positional index + value.
      // Oracle counts each occurrence as a separate bind placeholder (NJS-098).
      // Do NOT deduplicate — push the value again for every occurrence.
      // For date params (paramTypes[name]==='date'|'datetime'), wrap with TO_DATE().
      oraSQL = oraSQL.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
        const upperName = name.toUpperCase();
        const lowerName = name.toLowerCase();
        // Use resolveParamVal: :_field=value(FK), :field=label(text)
        const val = resolveParamVal(name, effParams);

        // Check if this param is declared as a date type
        const pType = (effTypes[name] || effTypes[upperName] || effTypes[lowerName] || '').toLowerCase();
        const isDate = pType === 'date' || pType === 'datetime';

        if (isDate && val !== null && val !== undefined) {
          // Extract YYYY-MM-DD from ISO string or date value
          let dateStr = null;
          if (val instanceof Date) {
            dateStr = val.toISOString().slice(0, 10);
          } else if (typeof val === 'string') {
            const m = val.match(/^(\d{4}-\d{2}-\d{2})/);
            dateStr = m ? m[1] : null;
          }
          if (dateStr) {
            oraParamValues.push(dateStr);
            return `TO_DATE(:b${oraIdx++},'YYYY-MM-DD')`;
          }
        }

        oraParamValues.push(val);        // push value for EVERY occurrence
        return `:b${oraIdx++}`;          // new index for EVERY occurrence
      });

      result = await appQuery(req.params.app, oraSQL, oraParamValues);
    } else {
      const { sql: paramSQL, values: paramValues } = buildParamSQL(effSql, effParams, effTypes);
      const pool   = getPool(req.params.app);
      const client = await pool.connect();
      try {
        await client.query(`SET search_path TO "${cfg.schemaName}", public`);
        result = await client.query(paramSQL, paramValues);
      } finally {
        client.release();
      }
    }

    // Coerce numeric/boolean columns
    const PG_NUMERIC_OIDS = new Set([20, 21, 23, 700, 701, 1700]);
    const PG_BOOL_OIDS    = new Set([16]);
    const fieldTypeMap = {};
    for (const f of result.fields || []) {
      if (PG_NUMERIC_OIDS.has(f.dataTypeID)) fieldTypeMap[f.name] = 'numeric';
      else if (PG_BOOL_OIDS.has(f.dataTypeID)) fieldTypeMap[f.name] = 'boolean';
    }
    const coercedRows = (result.rows || []).map(row => {
      const out = {};
      for (const [k, v] of Object.entries(row)) {
        if (v === null || v === undefined) { out[k] = v; continue; }
        if (fieldTypeMap[k] === 'numeric') {
          const n = Number(v); out[k] = isNaN(n) ? v : n;
        } else if (fieldTypeMap[k] === 'boolean') {
          out[k] = v === true || v === 't' || v === 'true' || v === 'T' || v === 'Y';
        } else {
          out[k] = v;
        }
      }
      return out;
    });

    res.json({ status: true, rows: coercedRows, rowCount: result.rowCount });
  } catch (err) {
    console.error('[query]', err.message);
    res.status(200).json({ status: false, rows: [], message: err.message });
  }
});

// ── POST /api/app-users/:app/forms ────────────────────────────────────────────
router.post('/:app/forms', async (req, res, next) => {
  try {
    const { name, caption, layout = 'default' } = req.body;
    if (!name || !caption)
      return res.status(400).json({ message: 'name and caption are required.' });
    const _fmDbt = resolveDbType(req.params.app)
    const _fmUser = req.user?.username || req.user?.email || 'admin'
    if (_fmDbt === 'oracle') {
      await appQuery(req.params.app,
        `INSERT INTO cssforms (name,caption,layout,datafile,createdby,createdon,updateby,updateon)
         VALUES (:b1,:b2,:b3,:b4,:b5,SYSDATE,:b6,SYSDATE)`,
        [name, caption, layout, '{}', _fmUser, _fmUser])
    } else {
      await appQuery(req.params.app,
        `INSERT INTO cssforms (name,caption,layout,datafile,createdby,createdon,updateby,updateon)
         VALUES ($1,$2,$3,$4,$5,NOW(),$5,NOW())`,
        [name, caption, layout, '{}', _fmUser])
    }
    const _fmRow = await appQuery(req.params.app,
      _fmDbt === 'oracle'
        ? `SELECT tscid,name,caption,layout,createdby,createdon FROM cssforms WHERE TRIM(name)=:b1 AND ROWNUM<=1`
        : `SELECT tscid,name,caption,layout,createdby,createdon FROM cssforms WHERE TRIM(name)=$1 LIMIT 1`,
      [name])
    res.status(201).json({ form: _fmRow.rows[0] });
  } catch (err) { next(err); }
});

// ── GET /api/app-users/:app/reports ───────────────────────────────────────────
router.get('/:app/reports', async (req, res, next) => {
  try {
    const { rows } = await appQuery(req.params.app,
      `SELECT iviewid, rname, rcaption, grandtotal, rowheight, createdby, createdon, updateby, updateon
       FROM cssiviews ORDER BY iviewid`
    );
    res.json({ reports: rows });
  } catch (err) { next(err); }
});

// ── GET /api/app-users/:app/reports/:iviewId — load single report ─────────────
router.get('/:app/reports/:iviewId', async (req, res, next) => {
  try {
    const { rows } = await appQuery(req.params.app,
      'SELECT * FROM cssiviews WHERE iviewid = $1',
      [req.params.iviewId]
    );
    if (!rows.length)
      return res.status(404).json({ message: 'Report iviewId "' + req.params.iviewId + '" not found.' });
    res.json({ status: true, data: rows[0] });
  } catch (err) { next(err); }
});

// ── POST /api/app-users/:app/reports — create new report ──────────────────────
// css-dev's "Save Report" form sends a body with the full report definition.
// The cssiviews table has dedicated TEXT columns for each piece (instead of a
// single JSON blob) so we map body fields to specific columns and JSON-encode
// arrays/objects on the way in.
//
// Field → column mapping (body camelCase → schema lowercase):
//   rname         → rname           (VARCHAR, required, unique)
//   rcaption      → rcaption        (VARCHAR, required, unique)
//   sqlData       → sqldata         (TEXT, raw SQL)
//   column[]      → columnname      (TEXT, JSON array of column defs)
//   paramData[]   → paramdata       (TEXT, JSON array)
//   groups[]      → groupdata       (TEXT, JSON array)
//   actions[]     → actiondata      (TEXT, JSON array)
//   tasks[]       → taskdata        (TEXT, JSON array)
//   summary[]     → summarydata     (TEXT, JSON array)
//   grandTotal    → grandtotal      (BOOLEAN)
//   hiddenCBox    → hiddencbox      (BOOLEAN)
//   rowHeight     → rowheight       (NUMERIC)
//   loadFormData  → loadformdata    (VARCHAR)
//   pivot, title1/2/3 → props       (TEXT, JSON catch-all for editor extras)
//
// Note: rname AND rcaption have UNIQUE constraints in this schema, so we
// pre-check both to give a clear 409 instead of letting Postgres throw a
// less friendly "duplicate key" error.
router.post('/:app/reports', async (req, res, next) => {
  try {
    const b = req.body || {};
    const rname    = String(b.rname    ?? '').trim();
    const rcaption = String(b.rcaption ?? '').trim();
    if (!rname)    return res.status(400).json({ status: false, message: 'rname is required.' });
    if (!rcaption) return res.status(400).json({ status: false, message: 'rcaption is required.' });

    const user = req.user?.username || req.user?.email || 'admin';

    // Reject duplicates early on either UNIQUE column
    const _ivDbt = resolveDbType(req.params.app)
    const dup = await appQuery(req.params.app,
      _ivDbt === 'oracle'
        ? `SELECT rname, rcaption FROM cssiviews WHERE (TRIM(rname) = :b1 OR TRIM(rcaption) = :b2) AND ROWNUM <= 1`
        : `SELECT rname, rcaption FROM cssiviews WHERE TRIM(rname) = $1 OR TRIM(rcaption) = $2 LIMIT 1`,
      [rname, rcaption]
    );
    if (dup.rowCount > 0) {
      const existing = dup.rows[0];
      const which = existing.rname?.trim() === rname ? 'rname' : 'rcaption';
      return res.status(409).json({ status: false, message: `Report ${which} already exists.` });
    }

    // Coerce the boolean fields — clients may send true/false, 'true'/'false', or 'Y'/'N'
    const toBool = (v) => v === true || v === 'true' || v === 'Y' || v === 'y' || v === 1;

    // The "props" catch-all stores anything not pulled into a dedicated column
    // (pivot config, title strings, etc). Done as JSON so we can roundtrip
    // unknown future fields without losing them.
    const props = JSON.stringify({
      pivot:          b.pivot          ?? [],
      title1:         b.title1         ?? '',
      title2:         b.title2         ?? '',
      title3:         b.title3         ?? '',
      exportExcel:    toBool(b.exportExcel),
      showColumn:     toBool(b.showColumn),
      autoFitColumn:  b.autoFitColumn  === false ? false : true,
      paramColumn:    Number(b.paramColumn) || 0,
      pagination:     toBool(b.pagination),
      perPageCount:   [10,20,50,100].includes(Number(b.perPageCount)) ? Number(b.perPageCount) : 20,
      eachPageCall:   toBool(b.eachPageCall),
      grouping:       toBool(b.grouping),
      print:          toBool(b.print),
      defaultCollapse: toBool(b.defaultCollapse),
    });

    const _ivParams = [
      rname,
      rcaption,
      b.sqlData ?? '',
      JSON.stringify(b.column    ?? []),
      JSON.stringify(b.paramData ?? []),
      JSON.stringify(b.groups    ?? []),
      JSON.stringify(b.actions   ?? []),
      JSON.stringify(b.tasks     ?? []),
      JSON.stringify(b.summary   ?? []),
      props,
      toBool(b.grandTotal),
      toBool(b.hiddenCBox),
      b.rowHeight ?? 24,
      b.loadFormData ?? '',
      user,
    ]
    // Oracle: $15 cannot be reused for updateby — pass user twice as :b16
    const { rows } = await appQuery(req.params.app,
      _ivDbt === 'oracle'
        ? `INSERT INTO cssiviews
             (rname, rcaption, sqldata, columnname, paramdata, groupdata,
              actiondata, taskdata, summarydata, props,
              grandtotal, hiddencbox, rowheight, loadformdata,
              createdby, createdon, updateby, updateon)
           VALUES (:b1,:b2,:b3,:b4,:b5,:b6,
                   :b7,:b8,:b9,:b10,
                   :b11,:b12,:b13,:b14,
                   :b15,SYSDATE,:b16,SYSDATE)`
        : `INSERT INTO cssiviews
             (rname, rcaption, sqldata, columnname, paramdata, groupdata,
              actiondata, taskdata, summarydata, props,
              grandtotal, hiddencbox, rowheight, loadformdata,
              createdby, createdon, updateby, updateon)
           VALUES ($1,$2,$3,$4,$5,$6,
                   $7,$8,$9,$10,
                   $11,$12,$13,$14,
                   $15,NOW(),$15,NOW())`,
      _ivDbt === 'oracle' ? [..._ivParams, user] : _ivParams
    );
    // Fetch inserted row (avoids RETURNING which Oracle doesn't support)
    const _ivFetch = await appQuery(req.params.app,
      resolveDbType(req.params.app) === 'oracle'
        ? `SELECT * FROM cssiviews WHERE TRIM(rname) = :b1 AND ROWNUM <= 1`
        : `SELECT * FROM cssiviews WHERE TRIM(rname) = $1 LIMIT 1`, [rname])
    const _ivRows = _ivFetch.rows

    // ── Insert into csspages so the report appears in the menu ───────────────
    // name      = 'rpt' + rname  (unique key, distinguishes from form pages)
    // pagetype  = 'Report'       (css-app uses this to render the report viewer)
    // pagecat   = rname          (identifies which report to load)
    // type      = 'p'            (leaf page, not a header)
    const { rows: countRows } = await appQuery(req.params.app,
      `SELECT COUNT(*) AS cnt FROM csspages`
    );
    const pageOrd = countRows[0]?.cnt ?? 0;

    await upsertCssPage(req.params.app, `rpt${rname}`, rcaption, pageOrd, user, rname, 'Report');
    res.status(201).json({ status: true, data: rows[0] });
  } catch (err) { next(err); }
});

// ── PUT /api/app-users/:app/reports/:iviewId — update report ──────────────────
// See POST above for the full field-to-column mapping. UPDATE here mirrors it.
// On rename, we still pre-check both UNIQUE columns against OTHER rows to
// give a clear 409.
router.put('/:app/reports/:iviewId', async (req, res, next) => {
  try {
    const app = req.params.app;
    const iviewId = req.params.iviewId;
    const b = req.body || {};
    const rname    = String(b.rname    ?? '').trim();
    const rcaption = String(b.rcaption ?? '').trim();
    if (!rname)    return res.status(400).json({ status: false, message: 'rname is required.' });
    if (!rcaption) return res.status(400).json({ status: false, message: 'rcaption is required.' });

    const user   = req.user?.username || req.user?.email || 'admin';
    const dt     = resolveDbType(app);
    const isOra  = dt === 'oracle';
    const toBool = (v) => v === true || v === 'true' || v === 'Y' || v === 'y' || v === 1;
    const toB    = (v) => isOra ? (toBool(v) ? 'T' : 'F') : toBool(v);

    // ── Fetch existing record first (needed for Oracle — no RETURNING on UPDATE) ──
    const fetchSQL = isOra
      ? `SELECT iviewid, rname, rcaption FROM cssiviews WHERE iviewid = :b1 AND ROWNUM <= 1`
      : `SELECT iviewid, rname, rcaption FROM cssiviews WHERE iviewid = $1 LIMIT 1`;
    const { rows: existRows } = await appQuery(app, fetchSQL, [iviewId]);
    if (!existRows.length) return res.status(404).json({ message: 'Report not found.' });
    const oldRname = String(existRows[0]?.rname || existRows[0]?.RNAME || '').trim();

    // ── Duplicate check ────────────────────────────────────────────────────────
    const dupSQL = isOra
      ? `SELECT rname, rcaption FROM cssiviews WHERE (TRIM(rname)=:b1 OR TRIM(rcaption)=:b2) AND iviewid<>:b3 AND ROWNUM<=1`
      : `SELECT rname, rcaption FROM cssiviews WHERE (TRIM(rname)=$1 OR TRIM(rcaption)=$2) AND iviewid<>$3 LIMIT 1`;
    const dup = await appQuery(app, dupSQL, [rname, rcaption, iviewId]);
    if ((dup.rows||[]).length > 0) {
      const existing = dup.rows[0];
      const which = String(existing.rname || existing.RNAME || '').trim() === rname ? 'rname' : 'rcaption';
      return res.status(409).json({ status: false, message: `Report ${which} already exists.` });
    }

    const props = JSON.stringify({
      pivot:           b.pivot          ?? [],
      title1:          b.title1         ?? '',
      title2:          b.title2         ?? '',
      title3:          b.title3         ?? '',
      exportExcel:     toBool(b.exportExcel),
      showColumn:      toBool(b.showColumn),
      autoFitColumn:   b.autoFitColumn  === false ? false : true,
      paramColumn:     Number(b.paramColumn) || 0,
      pagination:      toBool(b.pagination),
      perPageCount:    [10,20,50,100].includes(Number(b.perPageCount)) ? Number(b.perPageCount) : 20,
      eachPageCall:    toBool(b.eachPageCall),
      grouping:        toBool(b.grouping),
      print:           toBool(b.print),
      defaultCollapse: toBool(b.defaultCollapse),
    });

    // ── UPDATE cssiviews ───────────────────────────────────────────────────────
    if (isOra) {
      await appQuery(app,
        `UPDATE cssiviews SET
            rname        = :b1,
            rcaption     = :b2,
            sqldata      = :b3,
            columnname   = :b4,
            paramdata    = :b5,
            groupdata    = :b6,
            actiondata   = :b7,
            taskdata     = :b8,
            summarydata  = :b9,
            props        = :b10,
            grandtotal   = :b11,
            hiddencbox   = :b12,
            rowheight    = :b13,
            loadformdata = :b14,
            updateby     = :b15,
            updateon     = SYSDATE
          WHERE iviewid = :b16`,
        [
          rname, rcaption,
          b.sqlData ?? '',
          JSON.stringify(b.column    ?? []),
          JSON.stringify(b.paramData ?? []),
          JSON.stringify(b.groups    ?? []),
          JSON.stringify(b.actions   ?? []),
          JSON.stringify(b.tasks     ?? []),
          JSON.stringify(b.summary   ?? []),
          props,
          toB(b.grandTotal), toB(b.hiddenCBox),
          b.rowHeight ?? 24,
          b.loadFormData ?? '',
          user, iviewId,
        ]
      );
    } else {
      const { rowCount } = await appQuery(app,
        `UPDATE cssiviews SET
            rname        = $1,
            rcaption     = $2,
            sqldata      = $3,
            columnname   = $4,
            paramdata    = $5,
            groupdata    = $6,
            actiondata   = $7,
            taskdata     = $8,
            summarydata  = $9,
            props        = $10,
            grandtotal   = $11,
            hiddencbox   = $12,
            rowheight    = $13,
            loadformdata = $14,
            updateby     = $15,
            updateon     = NOW()
          WHERE iviewid = $16`,
        [
          rname, rcaption,
          b.sqlData ?? '',
          JSON.stringify(b.column    ?? []),
          JSON.stringify(b.paramData ?? []),
          JSON.stringify(b.groups    ?? []),
          JSON.stringify(b.actions   ?? []),
          JSON.stringify(b.tasks     ?? []),
          JSON.stringify(b.summary   ?? []),
          props,
          toBool(b.grandTotal), toBool(b.hiddenCBox),
          b.rowHeight ?? 24,
          b.loadFormData ?? '',
          user, iviewId,
        ]
      );
      if (!rowCount) return res.status(404).json({ message: 'Report not found.' });
    }

    // ── Sync csspages ──────────────────────────────────────────────────────────
    if (oldRname && oldRname !== rname) {
      // Renamed — drop old menu entry, create fresh one
      const delSQL = isOra
        ? `DELETE FROM csspages WHERE TRIM(name) = :b1`
        : `DELETE FROM csspages WHERE TRIM(name) = $1`;
      await appQuery(app, delSQL, [`rpt${oldRname}`]);
      const cntSQL = isOra
        ? `SELECT COUNT(*) AS cnt FROM csspages`
        : `SELECT COUNT(*) AS cnt FROM csspages`;
      const { rows: cntRows } = await appQuery(app, cntSQL);
      const pageOrd = Number(cntRows[0]?.cnt || cntRows[0]?.CNT || 0);
      await upsertCssPage(app, `rpt${rname}`, rcaption.trim(), pageOrd, user, rname, 'Report');
    } else {
      // Caption-only update
      const updSQL = isOra
        ? `UPDATE csspages SET caption=:b1,updateby=:b2,updateon=SYSDATE WHERE TRIM(name)=:b3`
        : `UPDATE csspages SET caption=$1,updateby=$2,updateon=NOW() WHERE TRIM(name)=$3`;
      await appQuery(app, updSQL, [rcaption.trim(), user, `rpt${rname}`]);
    }

    res.json({ status: true, data: { iviewid: iviewId, rname, rcaption } });
  } catch (err) { next(err); }
});

// ── DELETE /api/app-users/:app/reports/:iviewId — remove report ───────────────
router.delete('/:app/reports/:iviewId', async (req, res, next) => {
  try {
    const app     = req.params.app;
    const iviewId = req.params.iviewId;
    const dt      = resolveDbType(app);
    const isOra   = dt === 'oracle';

    // Fetch rname before deleting so we can remove the csspages entry too
    const fetchSQL = isOra
      ? `SELECT rname FROM cssiviews WHERE iviewid = :b1 AND ROWNUM <= 1`
      : `SELECT rname FROM cssiviews WHERE iviewid = $1 LIMIT 1`;
    const { rows: rptRows } = await appQuery(app, fetchSQL, [iviewId]);
    if (!rptRows.length) return res.status(404).json({ message: 'Report not found.' });
    const rname = String(rptRows[0]?.rname || rptRows[0]?.RNAME || '').trim();

    const delSQL = isOra
      ? `DELETE FROM cssiviews WHERE iviewid = :b1`
      : `DELETE FROM cssiviews WHERE iviewid = $1`;
    const { rowCount } = await appQuery(app, delSQL, [iviewId]);
    if (!rowCount) return res.status(404).json({ message: 'Report not found.' });

    // Remove the corresponding csspages menu entry
    if (rname) {
      const pgDelSQL = isOra
        ? `DELETE FROM csspages WHERE TRIM(name) = :b1`
        : `DELETE FROM csspages WHERE TRIM(name) = $1`;
      await appQuery(app, pgDelSQL, [`rpt${rname}`])
        .catch(e => console.warn('[delete report] csspages cleanup failed:', e.message));
    }

    res.json({ status: true });
  } catch (err) { next(err); }
});

// ── POST /api/app-users/:app/selectparam — execute SELECT with :named params ──
// Response shape: { Data: [ rows[], metaData[] ] }
// Multi-DB: uses appQuery so Oracle/MSSQL/MySQL all work correctly.
router.post('/:app/selectparam', async (req, res, next) => {
  try {
    const app = req.params.app;
    const { sql, params = {}, paramTypes = {} } = req.body;
    if (!sql || !sql.trim())
      return res.status(400).json({ status: false, message: 'SQL is required.' });
    if (!sql.trim().toLowerCase().startsWith('select'))
      return res.status(400).json({ status: false, message: 'Only SELECT statements are allowed.' });

    const dt = resolveDbType(app);

    // ── Rewrite named params → positional placeholders per DB dialect ────────
    // Supports {{key}} and :key tokens (skips ::cast for PG)
    // IN (:param) with a comma-separated value is expanded to the correct dialect syntax.

    // Step 0: detect and pre-expand IN (:param) patterns BEFORE normal placeholder rewriting
    // This rewrites IN (:iono) → expanded IN clause for all DB types
    let expandedSql = sql;
    const inParamExpansions = {};  // paramName → true (marks it as already handled)
    expandedSql = expandedSql.replace(/IN\s*\(\s*:([a-zA-Z_][a-zA-Z0-9_]*)\s*\)/gi, (match, name) => {
      const val = params[name];
      if (val == null || val === '') return match;  // no value — leave as-is
      inParamExpansions[name] = true;
      if (dt === 'oracle') {
        // Oracle: APEX_STRING.SPLIT for IN with comma-separated values
        return `IN (SELECT TRIM(COLUMN_VALUE) FROM TABLE(APEX_STRING.SPLIT(:${name},',')))`;
      }
      // PostgreSQL/MySQL/MSSQL: = ANY(string_to_array($N, ',')) handled via positional
      // For MySQL: expand inline since it doesn't support string_to_array
      if (dt === 'mysql') {
        const items = String(val).split(',').map(s => s.trim()).filter(Boolean);
        return `IN (${items.map(() => '?').join(', ')})`;
      }
      if (dt === 'mssql') {
        return `IN (SELECT value FROM STRING_SPLIT(:${name}, ','))`;
      }
      // PostgreSQL
      return `= ANY(string_to_array(:${name}, ','))`;
    });

    const tokenOrder = [];
    const seen = {};
    const collectTokens = (s) => {
      s.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => {
        if (!(k in seen)) { seen[k] = tokenOrder.length; tokenOrder.push(k); }
      });
      s.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) => {
        if (!(k in seen)) { seen[k] = tokenOrder.length; tokenOrder.push(k); }
      });
    };
    collectTokens(expandedSql);
    // Replace original sql with expanded version
    const sqlToProcess = expandedSql;
    const positional = tokenOrder.map(k => params[k] !== undefined ? params[k] : null);

    // Rewrite placeholders per dialect
    let resolved = sqlToProcess;
    const stripDual = (s) => s.replace(/FROM\s+DUAL/gi, '');
    const safeLimit = 500;

    let finalSQL, finalParams;
    if (dt === 'oracle') {
      resolved = resolved.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => `:b${seen[k] + 1}`);
      resolved = resolved.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g,   (_, k) => `:b${seen[k] + 1}`);
      finalSQL    = `SELECT * FROM (${resolved.trim().replace(/;+$/, '')}) WHERE ROWNUM <= ${safeLimit}`;
      finalParams = positional;
    } else if (dt === 'mssql') {
      resolved = stripDual(resolved);
      resolved = resolved.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => `@p${seen[k] + 1}`);
      resolved = resolved.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g,  (_, k) => `@p${seen[k] + 1}`);
      finalSQL    = `SELECT TOP ${safeLimit} * FROM (${resolved.trim().replace(/;+$/, '')}) __q`;
      finalParams = positional;
    } else if (dt === 'mysql') {
      // MySQL ? params must be re-collected in appearance order
      const mysqlParams = [];
      resolved = sql
        .replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => { mysqlParams.push(params[k] ?? null); return '?'; })
        .replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g,   (_, k) => { mysqlParams.push(params[k] ?? null); return '?'; });
      finalSQL    = `SELECT * FROM (${resolved.trim().replace(/;+$/, '')}) __q LIMIT ${safeLimit}`;
      finalParams = mysqlParams;
    } else {
      // PostgreSQL
      resolved = stripDual(resolved);
      resolved = resolved.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => `$${seen[k] + 1}`);
      resolved = resolved.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g,  (_, k) => `$${seen[k] + 1}`);
      finalSQL    = `SELECT * FROM (${resolved.trim().replace(/;+$/, '')}) __q LIMIT ${safeLimit}`;
      finalParams = positional;
    }

    const result = await appQuery(app, finalSQL, finalParams);
    const rows   = result.rows || [];
    const fields = result.fields || result.metaData || [];

    // ── Normalise rows — Oracle returns UPPERCASE keys, coerce numerics ───────
    const PG_NUMERIC_OIDS = new Set([20, 21, 23, 700, 701, 1700]);
    const PG_BOOL_OIDS    = new Set([16]);
    const ORA_NUM_TYPES   = new Set(['DB_TYPE_NUMBER', 'DB_TYPE_BINARY_FLOAT', 'DB_TYPE_BINARY_DOUBLE']);

    const isNumericField = (f) => {
      if (typeof f.dataTypeID === 'number') return PG_NUMERIC_OIDS.has(f.dataTypeID);
      if (f.dataTypeID?.name) return ORA_NUM_TYPES.has(f.dataTypeID.name);
      if (typeof f.dataTypeID === 'object' && f.dataTypeID?.num)
        return [2010, 2011, 2022].includes(f.dataTypeID.num);
      return false;
    };
    const isBoolField = (f) => typeof f.dataTypeID === 'number' && PG_BOOL_OIDS.has(f.dataTypeID);

    const ftMap = {};
    for (const f of fields) {
      const colName = String(f.name || f.NAME || '').toLowerCase();
      if (isNumericField(f)) ftMap[colName] = 'numeric';
      else if (isBoolField(f)) ftMap[colName] = 'boolean';
    }

    const coercedRows = rows.map(row => {
      const out = {};
      for (const [k, v] of Object.entries(row)) {
        const lk = k.toLowerCase();
        if (v === null || v === undefined) { out[lk] = v; continue; }
        if (ftMap[lk] === 'numeric') { const n = Number(v); out[lk] = isNaN(n) ? v : n; }
        else if (ftMap[lk] === 'boolean') { out[lk] = v === true || v === 't' || v === 'true'; }
        else out[lk] = typeof v === 'string' ? v.trimEnd() : v; // trim CHAR padding
      }
      return out;
    });

    // metaData — normalise field names to lowercase for consistent frontend use
    const metaData = fields.map(f => ({
      name: String(f.name || f.NAME || '').toLowerCase(),
    }));

    res.json({ status: true, Data: [coercedRows, metaData] });
  } catch (err) {
    console.error('[selectparam]', err.message);
    res.status(200).json({ status: false, message: err.message, Data: [[], []] });
  }
});

// ── POST /api/app-users/:app/form — full IFormBase save ───────────────────────
// Inserts into: cssforms, cssdocuments, cssdcfields, csspages
// Creates / alters table schema from tables[]

// ── applyDbTriggers — create or drop PL/pgSQL triggers for all documents ─────
// Called from both POST and PUT /api/app-users/:app/form after the schema is
// saved. For each IDocumentData that has a dbTriggers array:
//   enabled:true  → CREATE OR REPLACE FUNCTION + TRIGGER
//   enabled:false → DROP TRIGGER IF EXISTS + DROP FUNCTION IF EXISTS
//
// Equivalent to Oracle:
//   CREATE OR REPLACE TRIGGER GARMENT.ACCGRNQTYUPVAL
//     BEFORE UPDATE ON "ACCGRNDET" FOR EACH ROW
//   BEGIN ... END;
//
// PL/pgSQL equivalent generated here:
//   CREATE OR REPLACE FUNCTION trg_fn() RETURNS TRIGGER LANGUAGE plpgsql AS $$
//   BEGIN ... END; $$;
//   CREATE OR REPLACE TRIGGER trg ON "TABLE" BEFORE UPDATE FOR EACH ROW
//   EXECUTE FUNCTION trg_fn();
async function applyDbTriggers(app, documents) {
  if (!Array.isArray(documents)) return;
  for (const doc of documents) {
    const triggers = doc.dbTriggers;
    if (!Array.isArray(triggers) || !triggers.length) continue;
    const tableName = (doc.tableName || doc.name || '').trim();
    if (!tableName) continue;

    for (const t of triggers) {
      const name = (t.name || '').toLowerCase().replace(/[^a-z0-9_]/g, '_');
      if (!name) continue;
      const fnName  = `${name}_fn`;
      const trgName = name;
      try {
        if (!t.enabled) {
          // Drop trigger + function when disabled
          await appQuery(app, `DROP TRIGGER IF EXISTS "${trgName}" ON "${tableName}"`);
          await appQuery(app, `DROP FUNCTION IF EXISTS "${fnName}"()`);
          console.log(`\x1b[33m  🗑 DROPPED TRIGGER "${trgName}" ON "${tableName}"\x1b[0m`);
          continue;
        }

        const event   = (t.triggerEvent || 'BEFORE').toUpperCase();
        const ops     = (t.triggerOps   || 'UPDATE').toUpperCase();
        const rowStmt = t.timing === 'STATEMENT' ? 'FOR EACH STATEMENT' : 'FOR EACH ROW';
        const body    = (t.body || '  RETURN NEW;').trimEnd();

        // Build function DDL
        const fnDDL = [
          `CREATE OR REPLACE FUNCTION "${fnName}"()`,
          `RETURNS TRIGGER LANGUAGE plpgsql AS $$`,
          `BEGIN`,
          body,
          `END;`,
          `$$;`,
        ].join('\n');

        // Build trigger DDL
        const trgDDL = [
          `CREATE OR REPLACE TRIGGER "${trgName}"`,
          `  ${event} ${ops}`,
          `  ON "${tableName}"`,
          `  ${rowStmt}`,
          `  EXECUTE FUNCTION "${fnName}"();`,
        ].join('\n');

        await appQuery(app, fnDDL);
        await appQuery(app, trgDDL);
        console.log(`\x1b[32m  ✅ TRIGGER "${trgName}" (${event} ${ops}) ON "${tableName}"\x1b[0m`);
      } catch (err) {
        console.error(`\x1b[31m  ✗ TRIGGER "${trgName}" ON "${tableName}" FAILED: ${err.message}\x1b[0m`);
        // Non-fatal — schema save continues; trigger error logged only
      }
    }
  }
}

router.post('/:app/form', async (req, res, next) => {
  // Declare name and app before try so the catch cleanup block can reference them
  let name = '';
  let app  = req.params.app;
  try {
    const frmData = req.body;
    if (!frmData || Object.keys(frmData).length === 0)
      return res.status(400).json({ status: false, error: { message: 'Form data is empty.' } });

    const {
      name: rawName, caption: rawCaption, layout = 'default',
      documents = [], tables = [],
      mparent = null, isSaveAs = false,
    } = frmData;

    // Trim trailing spaces — cssforms stores name as CHARACTER(6) which pads with spaces.
    name = (rawName || '').trim();
    // Trim caption — Oracle CHAR padding may leave trailing spaces in stored/exported JSON
    const caption = (rawCaption || '').trim();

    if (!name || !caption)
      return res.status(400).json({ status: false, error: { message: 'name and caption are required.' } });

    const user     = req.user?.username || req.user?.email || 'admin';
    // Store clean caption in datafile — overwrite any padded value from Oracle CHAR column
    frmData.caption = caption;
    frmData.name    = name;
    const datafile = JSON.stringify(frmData);

    // helper: map field type to PG column type
    // Reference fields (isReference: true) store a FK integer ID regardless of fieldType
    const pgType = (f) => {
      if (f.isReference && f.sql?.sourceField) return 'BIGINT';
      if (f.fieldType === 'numeric')  return `NUMERIC(${f.fieldWidth || 18}, ${f.fieldDecimal || 0})`;
      if (f.fieldType === 'date')     return 'DATE';
      if (f.fieldType === 'datetime') return 'TIMESTAMP';
      if (f.fieldType === 'binary')   return 'BOOLEAN';
      return `VARCHAR(${f.fieldWidth || 50})`;
    };

    // Oracle-native type mapper — produces Oracle DDL types directly,
    // never passed through rewriteSqlForOracle (avoids double-translation)
    const oraType = (f) => {
      if (f.isReference && f.sql?.sourceField) return 'NUMBER(19)';
      if (f.fieldType === 'numeric')  return `NUMBER(${f.fieldWidth || 18},${f.fieldDecimal || 0})`;
      if (f.fieldType === 'date')     return 'DATE';
      if (f.fieldType === 'datetime') return 'TIMESTAMP';
      if (f.fieldType === 'binary')   return 'VARCHAR2(1)';
      return `VARCHAR2(${f.fieldWidth || 50})`;
    };

    // helper: check if a constraint already exists (avoid duplicate constraint errors)
    // constraintExistsPost — Oracle uses ALL_CONSTRAINTS, PG uses information_schema
    const constraintExistsPost = async (tblName, cName) => {
      if (_fsDbt === 'oracle') {
        const { rows } = await appQuery(app,
          `SELECT 1 FROM all_constraints
            WHERE owner = SYS_CONTEXT('USERENV','CURRENT_SCHEMA')
              AND table_name      = :b1
              AND constraint_name = :b2`,
          [tblName.toUpperCase(), cName.toUpperCase().substring(0, 30)]
        );
        return rows.length > 0;
      }
      const { rows } = await appQuery(app,
        `SELECT 1 FROM information_schema.table_constraints
          WHERE table_schema  = current_schema()
            AND table_name    = $1
            AND constraint_name = $2`, [tblName, cName]
      );
      return rows.length > 0;
    };

    // helper: add FK constraint for a reference field (single-schema only)
    const addFK = async (tblName, f, appName) => {
      if (!f.isReference || !f.sql?.sourceField || !f.sql?.sourceTable) return;
      if (f.sql.sourceTable.toString().split('.').length !== 1) return;
      const tScreen = (f.tScreen || name).trim();
      const fkCName = `CSS_FK_${f.name}${tScreen}`;
      const refCol  = f.sql.sourceField.toLowerCase();

      if (_fsDbt === 'oracle') {
        const U = (s) => String(s).toUpperCase();
        const exists = await constraintExistsPost(tblName, fkCName);
        if (!exists) {
          const oraCon = fkCName.toUpperCase().substring(0, 30);
          await appQuery(appName,
            `ALTER TABLE ${U(tblName)} ADD CONSTRAINT ${oraCon}
             FOREIGN KEY (${U(f.name)}) REFERENCES ${U(f.sql.sourceTable)} (${U(refCol)})`
          ).catch(err => console.warn(`  ⚠ FK skipped: ${err.message}`));
          console.log(`\x1b[32m    + FK "${fkCName}" → "${f.sql.sourceTable}"."${refCol}"\x1b[0m`);
        }
        return;
      }

      // PostgreSQL / MSSQL — ensure BIGINT before adding FK
      const { rows: colInfo } = await appQuery(appName,
        `SELECT data_type FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name   = $1
            AND column_name  = $2`, [tblName, f.name]
      );
      if (colInfo.length && !['integer','bigint'].includes(
            String(colInfo[0]?.data_type ?? '').toLowerCase())) {
        await appQuery(appName,
          `ALTER TABLE "${tblName}"
             ALTER COLUMN "${f.name}" TYPE BIGINT
               USING CASE WHEN "${f.name}" ~ '^[0-9]+$' THEN "${f.name}"::BIGINT ELSE NULL END`
        ).catch(err => console.warn(`  ⚠ column type fix skipped: ${err.message}`));
        console.log(`\x1b[35m  🔄 TYPE FIX "${tblName}"."${f.name}" → BIGINT (for FK)\x1b[0m`);
      }
      const exists = await constraintExistsPost(tblName, fkCName);
      if (exists) {
        console.log(`\x1b[33m    ~ FK "${fkCName}" already exists — skipped\x1b[0m`);
        return;
      }
      try {
        await appQuery(appName,
          `ALTER TABLE "${tblName}"
             ADD CONSTRAINT "${fkCName}"
             FOREIGN KEY ("${f.name}")
             REFERENCES "${f.sql.sourceTable}" ("${refCol}")`);
        console.log(`\x1b[32m    + FK "${fkCName}" → "${f.sql.sourceTable}"."${refCol}"\x1b[0m`);
      } catch (err) {
        console.error(`\x1b[31m  ✗ FK "${fkCName}" FAILED: ${err.message}\x1b[0m`);
      }
    };

    // ── Steps 1-3 run inside a transaction so that if the data table CREATE
    // fails in step 4, we can roll back cssforms + cssdocuments + cssdcfields.
    // Oracle DDL (CREATE TABLE) is auto-committed and cannot be rolled back —
    // so the transaction only guards the metadata rows in the three CSS tables.
    const _fsDbt = resolveDbType(app)
    const _txClient = await getClient(app);
    let savedForm, tscId;

    try {
      await _txClient.query('BEGIN');

      // ── 1. Upsert cssforms ────────────────────────────────────────────────
      const _fsChk = await _txClient.query(
        _fsDbt==='oracle' ? `SELECT tscid FROM cssforms WHERE TRIM(name)=:b1 AND ROWNUM<=1` : `SELECT tscid FROM cssforms WHERE TRIM(name)=$1 LIMIT 1`,
        [name]
      );
      if (_fsDbt==='oracle') {
        if ((_fsChk.rows||[]).length > 0) {
          await _txClient.query(
            `UPDATE cssforms SET caption=:b1,layout=:b2,datafile=:b3,updateby=:b4,updateon=SYSDATE WHERE TRIM(name)=:b5`,
            [caption, layout, typeof datafile==='string'?datafile:JSON.stringify(datafile), user, name]
          );
        } else {
          await _txClient.query(
            `INSERT INTO cssforms (name,caption,layout,datafile,createdby,createdon,updateby,updateon) VALUES (:b1,:b2,:b3,:b4,:b5,SYSDATE,:b6,SYSDATE)`,
            [name, caption, layout, typeof datafile==='string'?datafile:JSON.stringify(datafile), user, user]
          );
        }
      } else {
        await _txClient.query(
          `INSERT INTO cssforms (name, caption, layout, datafile, createdby, createdon, updateby, updateon)
           VALUES ($1,$2,$3,$4,$5,NOW(),$5,NOW())
           ON CONFLICT (name) DO UPDATE
             SET caption  = EXCLUDED.caption,
                 layout   = EXCLUDED.layout,
                 datafile = EXCLUDED.datafile,
                 updateby = EXCLUDED.updateby,
                 updateon = NOW()`,
          [name, caption, layout, datafile, user]
        );
      }
      const _fsFetch = await _txClient.query(
        _fsDbt==='oracle' ? `SELECT tscid,name,caption,layout,createdby,createdon FROM cssforms WHERE TRIM(name)=:b1 AND ROWNUM<=1`
                          : `SELECT tscid,name,caption,layout,createdby,createdon FROM cssforms WHERE TRIM(name)=$1 LIMIT 1`,
        [name]
      );
      savedForm = _fsFetch.rows[0];
      tscId     = savedForm.tscid;

      // ── 2. Clean old documents + fields before re-insert ──────────────────
      await _txClient.query(
        _fsDbt==='oracle' ? `DELETE FROM cssdcfields  WHERE TRIM(tscreen) = :b1` : `DELETE FROM cssdcfields  WHERE TRIM(tscreen) = $1`,
        [name]
      );
      await _txClient.query(
        _fsDbt==='oracle' ? `DELETE FROM cssdocuments WHERE TRIM(tscreen) = :b1` : `DELETE FROM cssdocuments WHERE TRIM(tscreen) = $1`,
        [name]
      );

      // ── 3. Insert cssdocuments + cssdcfields (inside transaction) ───────────
      const _isNonPgPost = _fsDbt === 'oracle' || _fsDbt === 'mssql' || _fsDbt === 'mysql';
      const _bPost = (v) => _isNonPgPost ? (v ? 'T' : 'F') : v;

      for (let dcIdx = 0; dcIdx < documents.length; dcIdx++) {
        const doc = documents[dcIdx];
        let tsdocId;

        if (_fsDbt === 'oracle') {
          // Oracle: no RETURNING — INSERT then SELECT back tsdocid
          await _txClient.query(
            `INSERT INTO cssdocuments
               (tscreen, name, caption, tablename, asgrid,
                allowchanges, allowempty, allownewrow, allowdelrow,
                popup, dcno)
             VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10,:b11)`,
            [
              name, doc.name, doc.caption || doc.name, doc.tableName || name,
              _bPost(doc.asGrid), _bPost(doc.allowChanges), _bPost(doc.allowEmpty),
              _bPost(doc.allowNewRow), _bPost(doc.allowDelRow), _bPost(doc.asPopGrid), dcIdx,
            ]
          );
          const { rows: _docSel } = await _txClient.query(
            `SELECT tsdocid FROM cssdocuments WHERE TRIM(tscreen)=:b1 AND TRIM(name)=:b2 AND ROWNUM<=1`,
            [name, doc.name]
          );
          tsdocId = _docSel[0]?.tsdocid ?? _docSel[0]?.TSDOCID;
        } else {
          const { rows: docRows } = await _txClient.query(
            `INSERT INTO cssdocuments
               (tscreen, name, caption, tablename, asgrid,
                allowchanges, allowempty, allownewrow, allowdelrow,
                popup, dcno)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    `,
            [
              name, doc.name, doc.caption || doc.name, doc.tableName || name,
              !!doc.asGrid, !!doc.allowChanges, !!doc.allowEmpty,
              !!doc.allowNewRow, !!doc.allowDelRow, !!doc.asPopGrid, dcIdx,
            ]
          );
          tsdocId = docRows[0]?.tsdocid;
        }

        // Insert fields (skip recid)
        const dbFields3 = (doc.fields || []).filter(f => f.name !== 'recid');
        for (const f of dbFields3) {
          if (_fsDbt === 'oracle') {
            await _txClient.query(
              `INSERT INTO cssdcfields
                 (name, caption, tscreen, dcname, modeofentry, fieldtype,
                  fieldwidth, fielddecimal, allowduplicate, allowempty,
                  savecontrol, formid, documenttsdocid, tablename)
               VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10,:b11,:b12,:b13,:b14)`,
              [
                f.name, f.caption, name, doc.name,
                f.modeOfEntry, f.fieldType,
                f.fieldWidth   || 0,
                f.fieldDecimal || 0,
                _bPost(f.allowDuplicate !== false),
                _bPost(f.allowEmpty     !== false),
                _bPost(f.saveControl    !== false),
                String(tscId),
                tsdocId,
                f.tableName || doc.tableName || name,
              ]
            );
          } else {
            await _txClient.query(
              `INSERT INTO cssdcfields
                 (name, caption, tscreen, dcname, modeofentry, fieldtype,
                  fieldwidth, fielddecimal, allowduplicate, allowempty,
                  savecontrol, formid, documenttsdocid, tablename)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
              [
                f.name, f.caption, name, doc.name,
                f.modeOfEntry, f.fieldType,
                f.fieldWidth   || 0,
                f.fieldDecimal || 0,
                f.allowDuplicate !== false,
                f.allowEmpty     !== false,
                f.saveControl    !== false,
                String(tscId),
                tsdocId,
                f.tableName || doc.tableName || name,
              ]
            );
          }
        }
      }

      // ── COMMIT metadata (cssforms + cssdocuments + cssdcfields) ─────────────
      // Step 4 (CREATE TABLE) is DDL — auto-committed in all DBs, cannot be
      // rolled back. We commit the metadata first so the form is saved even if
      // a subsequent table DDL step needs a retry, and we clean up on DDL error.
      await _txClient.query('COMMIT');

    } catch (metaErr) {
      // Metadata insert failed — roll back cssforms + cssdocuments + cssdcfields
      try { await _txClient.query('ROLLBACK'); } catch (_) {}
      _txClient.release();
      console.error('POST /:app/form metadata error (rolled back):', metaErr);
      return res.status(409).json({ status: false, error: { message: metaErr.message || 'Form metadata save failed' } });
    } finally {
      // Release the transactional client — step 4 uses appQuery (auto-commit per statement)
      try { _txClient.release(); } catch (_) {}
    }

    // ── 4. Create / alter data table schema ───────────────────────────────────
    if (!isSaveAs) {

      // Resolve master (dc1) table name — used as FK target for all grid tables
      const masterDoc   = documents.find(d => !d.asGrid) || documents[0];
      const masterTable = masterDoc?.tableName || name;

      // Merge multiple table entries that share the same tableName (e.g. two non-grid
      // documents mapped to the same physical table). Processing them separately causes
      // the second pass to see the first pass's columns as "deleted" → DROP+ADD loop.
      const mergedTablesMap = new Map();
      for (const tbl of tables) {
        const key = (tbl.tableName || name) + '|' + (!!tbl.isGrid);
        if (mergedTablesMap.has(key)) {
          // Merge fields — deduplicate by field name (last definition wins)
          const existing = mergedTablesMap.get(key);
          const fieldMap = new Map(existing.fields.map(f => [f.name, f]));
          for (const f of (tbl.fields || [])) fieldMap.set(f.name, f);
          existing.fields = Array.from(fieldMap.values());
        } else {
          mergedTablesMap.set(key, { ...tbl, fields: [...(tbl.fields || [])] });
        }
      }
      const mergedTables = Array.from(mergedTablesMap.values());

      for (const tbl of mergedTables) {
        const tblName  = tbl.tableName || name;
        const isGrid   = !!tbl.isGrid;
        const dbFields = (tbl.fields || []).filter(f => f.saveControl !== false && f.name !== 'recid');
        if (!dbFields.length) continue;

        // Build full column definition: TYPE [NOT NULL]
        // UNIQUE is added as a separate ALTER after CREATE (cleaner + named constraint)
        const colDef = (f) => {
          const type     = pgType(f);
          const notNull  = f.allowEmpty === false ? ' NOT NULL' : '';
          return `"${f.name}" ${type}${notNull}`;
        };

        const { rows: exists } = await appQuery(app,
          `SELECT 1 FROM information_schema.tables
            WHERE table_schema = current_schema() AND table_name = $1`,
          [_fsDbt === 'oracle' ? tblName.toUpperCase() : tblName]
        );

        if (!exists.length) {
          // ── Grid tables get extra relation/tracking columns ───────────────
          const gridCols = isGrid ? [
            `${masterTable}id BIGINT`,
            `sourcedetid     BIGINT`,
            `table_row        INTEGER`,
            `srcdc            VARCHAR(6)`,
          ] : [];

          const auditCols = isGrid ? [] : [
            `tsid        VARCHAR(6)`,
            `cancel      VARCHAR(1)`,
            `sourceid    BIGINT`,
            `mapname     VARCHAR(25)`,
            `postname    VARCHAR(25)`,
            `username    VARCHAR(25)`,
            `createdby   VARCHAR(60)`,
            `createdon   TIMESTAMP DEFAULT NOW()`,
            `updateby    VARCHAR(60)`,
            `updateon    TIMESTAMP DEFAULT NOW()`,
          ];

          if (_fsDbt === 'oracle') {
            // ── Oracle CREATE TABLE ─────────────────────────────────────────
            // Oracle differences vs PostgreSQL:
            //   • No CREATE TABLE IF NOT EXISTS — wrap in BEGIN/EXCEPTION (ORA-00955 = already exists)
            //   • No nextval() function — use CSS_RECID_SEQ.NEXTVAL
            //   • No BIGINT/VARCHAR/BOOLEAN — use NUMBER(19)/VARCHAR2/VARCHAR2(1)
            //   • No DEFAULT NOW() — use DEFAULT SYSDATE
            //   • All identifiers UPPERCASE unquoted
            const U = (s) => String(s).toUpperCase();

            const oraColDef = (f) => {
              const t = oraType(f);
              const notNull = f.allowEmpty === false ? ' NOT NULL' : '';
              return `${U(f.name)} ${t}${notNull}`;
            };

            const oraGridCols = isGrid ? [
              `${U(masterTable)}ID NUMBER(19)`,
              `SOURCEDETID      NUMBER(19)`,
              `TABLE_ROW        NUMBER(10)`,
              `SRCDC            VARCHAR2(6)`,
            ] : [];

            const oraAuditCols = isGrid ? [] : [
              `TSID      VARCHAR2(6)`,
              `CANCEL    VARCHAR2(1)`,
              `SOURCEID  NUMBER(19)`,
              `MAPNAME   VARCHAR2(25)`,
              `POSTNAME  VARCHAR2(25)`,
              `USERNAME  VARCHAR2(25)`,
              `CREATEDBY VARCHAR2(60)`,
              `CREATEDON TIMESTAMP DEFAULT SYSDATE`,
              `UPDATEBY  VARCHAR2(60)`,
              `UPDATEON  TIMESTAMP DEFAULT SYSDATE`,
            ];

            const oraCols = [
              `${U(tblName)}ID NUMBER(19) DEFAULT CSS_RECID_SEQ.NEXTVAL PRIMARY KEY`,
              ...dbFields.map(f => oraColDef(f)),
              ...oraGridCols,
              ...oraAuditCols,
            ].join(', ');

            // Oracle: no IF NOT EXISTS on CREATE TABLE — use BEGIN/EXCEPTION block
            // Use q'[...]' alternative quoting to safely embed the DDL (avoids
            // escaping issues if column defaults contain single quotes)
            await appQuery(app, `
              BEGIN
                EXECUTE IMMEDIATE q'[CREATE TABLE ${U(tblName)} (${oraCols})]';
              EXCEPTION
                WHEN OTHERS THEN
                  IF SQLCODE = -955 THEN NULL;
                  ELSE RAISE;
                  END IF;
              END;`);
          } else {
            // ── PostgreSQL / MSSQL / MySQL CREATE TABLE ─────────────────────
            const cols = [
              `${tblName}id BIGINT DEFAULT nextval('css_recid_seq') PRIMARY KEY`,
              ...dbFields.map(f => colDef(f)),
              ...gridCols,
              ...auditCols,
            ].join(', ');
            await appQuery(app, `CREATE TABLE IF NOT EXISTS "${tblName}" (${cols})`);
          }
          console.log(`\x1b[32m  ➕ CREATE TABLE "${tblName}" (isGrid:${isGrid})\x1b[0m`);

          // FK from grid table → master table
          if (isGrid && masterTable !== tblName) {
            const gridFkName = `CSS_FK_${tblName}_${masterTable}`.substring(0, 63);
            // Oracle: unquoted uppercase identifiers; quoted lowercase fails
            const _fkTbl = _fsDbt === 'oracle' ? tblName.toUpperCase() : `"${tblName}"`;
            const _fkRef = _fsDbt === 'oracle' ? masterTable.toUpperCase() : `"${masterTable}"`;
            const _fkCol = _fsDbt === 'oracle' ? `${masterTable.toUpperCase()}ID` : `"${masterTable}id"`;
            const _fkCon = _fsDbt === 'oracle' ? gridFkName.toUpperCase().substring(0,30) : `"${gridFkName}"`;
            await appQuery(app,
              `ALTER TABLE ${_fkTbl}
                 ADD CONSTRAINT ${_fkCon}
                 FOREIGN KEY (${_fkCol})
                 REFERENCES ${_fkRef} (${_fkCol})`
            ).catch(err => console.warn(`  ⚠ grid FK skipped: ${err.message}`));
            console.log(`\x1b[32m    + grid FK "${tblName}"."${masterTable}id" → "${masterTable}"\x1b[0m`);
          }

          // Add UNIQUE + FK constraints for user-defined fields
          for (const f of dbFields) {
            if (f.allowDuplicate === false && !isGrid) {
              const uqName = `CSS_U_${f.tScreen || name}_${f.name.substring(0, 15)}`;
              const _uqTbl = _fsDbt === 'oracle' ? tblName.toUpperCase() : `"${tblName}"`;
              const _uqCol = _fsDbt === 'oracle' ? f.name.toUpperCase() : `"${f.name}"`;
              const _uqCon = _fsDbt === 'oracle' ? uqName.toUpperCase().substring(0,30) : `"${uqName}"`;
              await appQuery(app,
                `ALTER TABLE ${_uqTbl} ADD CONSTRAINT ${_uqCon} UNIQUE (${_uqCol})`
              ).catch(() => {});
              console.log(`\x1b[32m    + UNIQUE "${uqName}" on "${tblName}"."${f.name}"\x1b[0m`);
            }
            await addFK(tblName, f, app);
          }
        } else {
          // Table exists — ADD new user-defined columns only
          // (grid system cols are already present from initial CREATE)
          const { rows: existCols } = await appQuery(app,
            `SELECT column_name FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = $1`,
            [_fsDbt === 'oracle' ? tblName.toUpperCase() : tblName]
          );
          // Oracle returns column_name uppercase — normalise to lowercase for comparison
          const existing = new Set(existCols.map(c =>
            String(c.column_name ?? c.COLUMN_NAME ?? '').toLowerCase()
          ));
          for (const f of dbFields) {
            if (existing.has(f.name.toLowerCase())) {
              // Column already exists — but still ensure FK is present for reference fields.
              // addFK is idempotent (constraintExistsPost check inside), so safe every save.
              if (f.isReference && f.sql?.sourceField) {
                await addFK(tblName, f, app);
              }
              continue;
            }
            // New column — Oracle uses different DDL syntax
            const notNull = f.allowEmpty === false ? ' NOT NULL' : '';
            if (_fsDbt === 'oracle') {
              const U = (s) => String(s).toUpperCase();
              await appQuery(app, `
                BEGIN
                  EXECUTE IMMEDIATE q'[ALTER TABLE ${U(tblName)} ADD ${U(f.name)} ${oraType(f)}${notNull}]';
                EXCEPTION WHEN OTHERS THEN IF SQLCODE=-1430 THEN NULL; ELSE RAISE; END IF;
                END;`);
              if (f.allowDuplicate === false && !isGrid) {
                const uqName = `CSS_U_${(f.tScreen||name).trim()}_${f.name.substring(0,15)}`.toUpperCase().substring(0,30);
                await appQuery(app,
                  `ALTER TABLE ${U(tblName)} ADD CONSTRAINT ${uqName} UNIQUE (${U(f.name)})`
                ).catch(() => {});
              }
            } else {
              await appQuery(app,
                `ALTER TABLE "${tblName}" ADD COLUMN IF NOT EXISTS "${f.name}" ${pgType(f)}${notNull}`);
              if (f.allowDuplicate === false && !isGrid) {
                const uqName = `CSS_U_${(f.tScreen || name).trim()}_${f.name.substring(0, 15)}`;
                await appQuery(app,
                  `ALTER TABLE "${tblName}" ADD CONSTRAINT "${uqName}" UNIQUE ("${f.name}")`
                ).catch(() => {});
              }
            }
            await addFK(tblName, f, app);
          }
        }
      }
    }

    // ── 5. Upsert csspages ────────────────────────────────────────────────────
    let parentLevel = 0;
    if (mparent) {
      const { rows: parentRows } = await appQuery(app,
        `SELECT levelno FROM csspages WHERE TRIM(name) = $1`, [mparent]
      );
      parentLevel = parentRows.length ? (parentRows[0].levelno + 1) : 0;
    }
    const { rows: countRows } = await appQuery(app, `SELECT COUNT(*) AS cnt FROM csspages`);
    const pageOrd = parseInt(countRows[0].cnt, 10);

    // Oracle: ON CONFLICT not supported; use check-then-insert/update
    // Also: $8 (user) cannot be reused for updateby on Oracle — pass as :b9
    if (_fsDbt === 'oracle') {
      const _pgChk = await appQuery(app, `SELECT id FROM csspages WHERE TRIM(name) = :b1 AND ROWNUM <= 1`, [`page${name}`])
      if ((_pgChk.rows||[]).length > 0) {
        await appQuery(app,
          `UPDATE csspages SET caption=:b1,updateby=:b2,updateon=SYSDATE WHERE TRIM(name)=:b3`,
          [(caption||'').trim(), user, `page${name}`])
      } else {
        await appQuery(app,
          `INSERT INTO csspages (name,caption,visible,type,parent,levelno,pageord,createdby,createdon,updateby,updateon,pagetype,pagecat)
           VALUES (:b1,:b2,'T','p',:b3,:b4,:b5,:b6,SYSDATE,:b7,SYSDATE,'Screen',:b8)`,
          [`page${name}`, (caption||'').trim(), mparent || null, parentLevel, pageOrd, user, user, name])
      }
    } else {
      await appQuery(app,
        `INSERT INTO csspages
           (name, caption, visible, type, parent, levelno, pageord,
            createdby, createdon, updateby, updateon, pagetype, pagecat)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW(),$8,NOW(),$9,$10)
         ON CONFLICT (name) DO UPDATE
           SET caption  = EXCLUDED.caption,
               updateby = EXCLUDED.updateby,
               updateon = NOW()`,
        [ `page${name}`, caption, 'T', 'p', mparent || null,
          parentLevel, pageOrd, user, 'Screen', name ]
      );
    }

    // ── Apply DB triggers ─────────────────────────────────────────────────────
    await applyDbTriggers(app, documents);

    console.log(`\x1b[32m✅ Form "${caption}" [${name}] saved — tscId: ${tscId}\x1b[0m`);

    res.status(201).json({ status: true, error: undefined, data: savedForm });

  } catch (err) {
    // Step 4 (DDL: CREATE TABLE / ALTER TABLE) failed.
    // The metadata in cssforms/cssdocuments/cssdcfields was already committed
    // in the transaction above — clean it up so the DB stays consistent.
    // Oracle DDL is auto-committed and cannot be rolled back, so we manually
    // delete the orphaned metadata rows.
    if (name) {
      try {
        await appQuery(app, `DELETE FROM cssdcfields  WHERE TRIM(tscreen) = $1`, [name]).catch(() => {});
        await appQuery(app, `DELETE FROM cssdocuments WHERE TRIM(tscreen) = $1`, [name]).catch(() => {});
        await appQuery(app, `DELETE FROM cssforms     WHERE TRIM(name)    = $1`, [name]).catch(() => {});
        console.warn(`[POST /form] DDL error — rolled back metadata for "${name}"`);
      } catch (_) {}
    }
    console.error('POST /:app/form error:', err);
    res.status(409).json({ status: false, error: { message: err.message || 'Form save failed' } });
  }
});

// ── PUT /api/app-users/:app/form — full IFormBase update (requires tscId) ─────
// Mirrors Oracle FormBuilder.updateForm:
//   • tscId required — rejects if missing (BUPF006)
//   • preserves createdby / createdon from the existing DB row
//   • detects removed grid tables → DROP TABLE
//   • ALTER TABLE for existing tables, CREATE TABLE for new grid tables
//   • re-inserts cssdocuments + cssdcfields after DELETE
//   • updates csspages caption / updateby
router.put('/:app/form', async (req, res, next) => {
  try {
    const frmData = req.body;
    if (!frmData || Object.keys(frmData).length === 0)
      return res.status(400).json({ status: false, error: { message: 'Form data is empty.' } });

    const { name: rawName, caption: rawCaption2, layout = 'default', documents = [], tables = [], mparent = null } = frmData;

    // Trim trailing spaces — cssforms CHARACTER(6) pads name with spaces
    const name = (rawName || '').trim();
    // Trim caption — Oracle CHAR(255) pads with spaces
    const caption = (rawCaption2 || '').trim();

    if (!name || !caption)
      return res.status(400).json({ status: false, error: { message: 'name and caption are required.' } });

    // ── BUPF006: tscId is mandatory for updates ───────────────────────────────
    if (frmData.tscId === undefined || frmData.tscId === null || frmData.tscId === '')
      return res.status(400).json({ status: false, error: { message: 'BUPF006: form tscId is required for update.' } });

    const app  = req.params.app;
    const user = req.user?.username || req.user?.email || 'admin';
    const tscId = frmData.tscId;

    // helper: map field type → PG column type
    // isReference fields store the FK integer ID regardless of their fieldType
    const pgType = (f) => {
      if (f.isReference && f.sql?.sourceField) return 'BIGINT';
      if (f.fieldType === 'numeric')  return `NUMERIC(${f.fieldWidth || 18}, ${f.fieldDecimal || 0})`;
      if (f.fieldType === 'date')     return 'DATE';
      if (f.fieldType === 'datetime') return 'TIMESTAMP';
      if (f.fieldType === 'binary')   return 'BOOLEAN';
      return `VARCHAR(${f.fieldWidth || 50})`;
    };

    // DB type for this app — used throughout DDL and metadata branches below
    const _appDbtype = (resolveApp(app).dbtype || 'postgres').toLowerCase();

    // Oracle-native type mapper for PUT /form DDL (never goes through rewriteSqlForOracle)
    const oraType = (f) => {
      if (f.isReference && f.sql?.sourceField) return 'NUMBER(19)';
      if (f.fieldType === 'numeric')  return `NUMBER(${f.fieldWidth || 18},${f.fieldDecimal || 0})`;
      if (f.fieldType === 'date')     return 'DATE';
      if (f.fieldType === 'datetime') return 'TIMESTAMP';
      if (f.fieldType === 'binary')   return 'VARCHAR2(1)';
      return `VARCHAR2(${f.fieldWidth || 50})`;
    };

    // ── 1. Load existing row — preserve createdby / createdon ────────────────
    const { rows: existRows } = await appQuery(app,
      `SELECT tscid, name, createdby, createdon FROM cssforms WHERE tscid = $1`, [tscId]
    );
    if (!existRows.length)
      return res.status(404).json({ status: false, error: { message: `Form tscId "${tscId}" not found.` } });

    const existing    = existRows[0];
    const createdby   = existing.createdby;
    const createdon   = existing.createdon;

    // ── 2. Detect removed grid tables (old tables not in new tables[]) ────────
    const { rows: oldDocRows } = await appQuery(app,
      `SELECT tablename, asgrid FROM cssdocuments WHERE TRIM(tscreen) = $1`, [name]
    );
    const newTableNames = new Set((tables || []).map(t => t.tableName || name));
    const droppedGridTables = oldDocRows.filter(
      old => old.asgrid === true && !newTableNames.has(old.tablename)
    );

    // ── 3. Update table schema — mirrors Oracle updateTable exactly ─────────────
    //
    //  For each table in tables[]:
    //    • Table doesn't exist yet            → CREATE TABLE (new grid doc added)
    //    • Table exists, field is NEW         → ADD COLUMN  (+FK / UNIQUE if needed)
    //    • Table exists, field type changed   → DROP COLUMN + ADD COLUMN (type change)
    //    • Table exists, width/decimal/null   → ALTER COLUMN … TYPE (same pg type, size)
    //    • Table exists, allowDuplicate toggled→ ADD / REMOVE UNIQUE constraint
    //    • Old field removed from designer    → DROP COLUMN (+FK / UNIQUE cleanup)
    //  After all tables processed:
    //    • Grid tables removed from designer  → DROP TABLE

    // Helper: unique constraint name (mirrors Oracle CSS_U_<tScreen>_<fieldName15>)
    // Always trim tScreen — cssforms CHARACTER(6) pads with trailing spaces
    const uqName  = (tScreen, fName) => `CSS_U_${(tScreen||'').trim()}_${fName.substring(0, 15)}`;
    const fkName  = (fName, tScreen) => `CSS_FK_${fName}${(tScreen||'').trim()}`;

    // Helper: check if a constraint exists in pg
    // ── Constraint helpers — dialect-aware ──────────────────────────────────
    // Oracle uses ALL_CONSTRAINTS (no information_schema.table_constraints).
    // Constraint names are UPPERCASE in Oracle; quoted lowercase fails.
    const constraintExists = async (tblName, cName) => {
      if (_appDbtype === 'oracle') {
        const { rows } = await appQuery(app,
          `SELECT 1 FROM all_constraints
            WHERE owner = SYS_CONTEXT('USERENV','CURRENT_SCHEMA')
              AND table_name      = :b1
              AND constraint_name = :b2`,
          [tblName.toUpperCase(), cName.toUpperCase().substring(0, 30)]
        );
        return rows.length > 0;
      }
      const { rows } = await appQuery(app,
        `SELECT 1 FROM information_schema.table_constraints
          WHERE table_schema  = current_schema()
            AND table_name    = $1
            AND constraint_name = $2`, [tblName, cName]
      );
      return rows.length > 0;
    };

    // Helper: add UNIQUE constraint
    const addUnique = async (tblName, f) => {
      const cName = uqName(f.tScreen || name, f.name);
      const exists = await constraintExists(tblName, cName);
      if (!exists) {
        if (_appDbtype === 'oracle') {
          const U = (s) => String(s).toUpperCase();
          const oraCon = cName.toUpperCase().substring(0, 30);
          await appQuery(app,
            `ALTER TABLE ${U(tblName)} ADD CONSTRAINT ${oraCon} UNIQUE (${U(f.name)})`);
        } else {
          await appQuery(app,
            `ALTER TABLE "${tblName}" ADD CONSTRAINT "${cName}" UNIQUE ("${f.name}")`);
        }
        console.log(`\x1b[36m    + UNIQUE "${cName}" on "${tblName}"\x1b[0m`);
      }
    };

    // Helper: drop UNIQUE constraint
    const dropUnique = async (tblName, f) => {
      const cName = uqName(f.tScreen || name, f.name);
      const exists = await constraintExists(tblName, cName);
      if (exists) {
        if (_appDbtype === 'oracle') {
          const oraCon = cName.toUpperCase().substring(0, 30);
          await appQuery(app,
            `ALTER TABLE ${tblName.toUpperCase()} DROP CONSTRAINT ${oraCon}`
          ).catch(() => {});
        } else {
          await appQuery(app,
            `ALTER TABLE "${tblName}" DROP CONSTRAINT IF EXISTS "${cName}"`).catch(() => {});
        }
        console.log(`\x1b[33m    - UNIQUE "${cName}" from "${tblName}"\x1b[0m`);
      }
    };

    // Helper: add FK constraint (single-schema only)
    const addFK = async (tblName, f) => {
      if (!f.isReference || !f.sql?.sourceField || !f.sql?.sourceTable) return;
      if (f.sql.sourceTable.toString().split('.').length !== 1) return;
      const cName  = fkName(f.name, f.tScreen || name);
      const refCol = f.sql.sourceField.toLowerCase();

      if (_appDbtype === 'oracle') {
        // Oracle: check ALL_CONSTRAINTS, use UPPERCASE unquoted identifiers
        const U   = (s) => String(s).toUpperCase();
        const exists = await constraintExists(tblName, cName);
        if (!exists) {
          const oraCon = cName.toUpperCase().substring(0, 30);
          await appQuery(app,
            `ALTER TABLE ${U(tblName)} ADD CONSTRAINT ${oraCon}
             FOREIGN KEY (${U(f.name)}) REFERENCES ${U(f.sql.sourceTable)} (${U(refCol)})`
          ).catch(err => console.warn(`  ⚠ FK skipped: ${err.message}`));
          console.log(`\x1b[36m    + FK "${cName}" → "${f.sql.sourceTable}"."${refCol}"\x1b[0m`);
        }
        return;
      }

      // PostgreSQL / MSSQL / MySQL — ensure column is BIGINT before adding FK
      const { rows: colInfo } = await appQuery(app,
        `SELECT data_type FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name   = $1
            AND column_name  = $2`, [tblName, f.name]
      );
      if (colInfo.length && !['integer','bigint','number'].includes(
            String(colInfo[0]?.data_type ?? colInfo[0]?.DATA_TYPE ?? '').toLowerCase())) {
        const dropCName = fkName(f.name, f.tScreen || name);
        await appQuery(app,
          `ALTER TABLE "${tblName}" DROP CONSTRAINT IF EXISTS "${dropCName}"`
        ).catch(() => {});
        await appQuery(app,
          `ALTER TABLE "${tblName}"
             ALTER COLUMN "${f.name}" TYPE BIGINT
               USING CASE WHEN "${f.name}" ~ '^[0-9]+$' THEN "${f.name}"::BIGINT ELSE NULL END`
        ).catch(err => console.warn(`  ⚠ column type fix skipped: ${err.message}`));
        console.log(`\x1b[35m  🔄 TYPE FIX "${tblName}"."${f.name}" → BIGINT (for FK)\x1b[0m`);
      }
      const exists = await constraintExists(tblName, cName);
      if (!exists) {
        await appQuery(app,
          `ALTER TABLE "${tblName}"
             ADD CONSTRAINT "${cName}"
             FOREIGN KEY ("${f.name}")
             REFERENCES "${f.sql.sourceTable}" ("${refCol}")`);
        console.log(`\x1b[36m    + FK "${cName}" → "${f.sql.sourceTable}"."${refCol}"\x1b[0m`);
      }
    };

    // Helper: drop FK constraint
    const dropFK = async (tblName, f) => {
      const cName = fkName(f.name, f.tScreen || name);
      const exists = await constraintExists(tblName, cName);
      if (exists) {
        if (_appDbtype === 'oracle') {
          await appQuery(app,
            `ALTER TABLE ${tblName.toUpperCase()} DROP CONSTRAINT ${cName.toUpperCase().substring(0,30)}`
          ).catch(() => {});
        } else {
          await appQuery(app,
            `ALTER TABLE "${tblName}" DROP CONSTRAINT IF EXISTS "${cName}"`).catch(() => {});
        }
        console.log(`\x1b[33m    - FK "${cName}" from "${tblName}"\x1b[0m`);
      }
    };

    // Resolve master (dc1) table — FK target for all grid tables
    const masterDoc   = documents.find(d => !d.asGrid) || documents[0];
    const masterTable = masterDoc?.tableName || name;

    // Merge multiple table entries that share the same tableName (e.g. two non-grid
    // documents mapped to the same physical table). Processing them separately causes
    // the second pass to see the first pass's columns as "deleted" → DROP+ADD loop.
    const mergedTablesMap = new Map();
    for (const tbl of tables) {
      const key = (tbl.tableName || name) + '|' + (!!tbl.isGrid);
      if (mergedTablesMap.has(key)) {
        const existing = mergedTablesMap.get(key);
        const fieldMap = new Map(existing.fields.map(f => [f.name, f]));
        for (const f of (tbl.fields || [])) fieldMap.set(f.name, f);
        existing.fields = Array.from(fieldMap.values());
      } else {
        mergedTablesMap.set(key, { ...tbl, fields: [...(tbl.fields || [])] });
      }
    }
    const mergedTables = Array.from(mergedTablesMap.values());

    for (const tbl of mergedTables) {
      const tblName  = tbl.tableName || name;
      const isGrid   = !!tbl.isGrid;
      // Only fields that should be in the DB (saveControl=true, skip recid)
      const dbFields = (tbl.fields || []).filter(
        f => f.saveControl !== false && f.name !== 'recid'
      );

      const _appCfg = resolveApp(app); // used for connection config if needed

      // ── Does the physical table exist? ────────────────────────────────────
      // Oracle: all_tables.table_name is UPPERCASE; pass UPPER(tblName) for match.
      // rewriteSqlForOracle converts information_schema.tables → all_tables and
      // table_schema → owner, but does NOT uppercase the bind value.
      const { rows: tableExists } = await appQuery(app,
        `SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema() AND table_name = $1`,
        [_appDbtype === 'oracle' ? tblName.toUpperCase() : tblName]
      );

      if (!tableExists.length) {
        // ── CREATE — brand-new table (new grid doc, or table was renamed) ──
        if (!dbFields.length) continue;

        const colDef = (f) => {
          const type    = pgType(f);
          const notNull = f.allowEmpty === false ? ' NOT NULL' : '';
          return `"${f.name}" ${type}${notNull}`;
        };

        const gridCols = isGrid ? [
          `${masterTable}id BIGINT`,
          `sourcedetid     BIGINT`,
          `table_row        INTEGER`,
          `srcdc            VARCHAR(6)`,
        ] : [];

        // Grid tables only get the PK + user fields + grid relation cols (no audit cols)
        const auditCols = isGrid ? [] : [
          `tsid        VARCHAR(6)`,
          `cancel      VARCHAR(1)`,
          `sourceid    BIGINT`,
          `mapname     VARCHAR(25)`,
          `postname    VARCHAR(25)`,
          `username    VARCHAR(25)`,
          `createdby   VARCHAR(60)`,
          `createdon   TIMESTAMP DEFAULT NOW()`,
          `updateby    VARCHAR(60)`,
          `updateon    TIMESTAMP DEFAULT NOW()`,
        ];
        if (_appDbtype === 'oracle') {
          // Oracle CREATE TABLE — no IF NOT EXISTS, NUMBER not BIGINT/VARCHAR, SYSDATE not NOW()
          const U = (s) => String(s).toUpperCase();
          const oraColDef2 = (f) => {
            const notNull = f.allowEmpty === false ? ' NOT NULL' : '';
            return `${U(f.name)} ${oraType(f)}${notNull}`;
          };
          const oraGridCols = isGrid ? [
            `${U(masterTable)}ID NUMBER(19)`, `SOURCEDETID NUMBER(19)`,
            `TABLE_ROW NUMBER(10)`, `SRCDC VARCHAR2(6)`,
          ] : [];
          const oraAuditCols = isGrid ? [] : [
            `TSID VARCHAR2(6)`, `CANCEL VARCHAR2(1)`, `SOURCEID NUMBER(19)`,
            `MAPNAME VARCHAR2(25)`, `POSTNAME VARCHAR2(25)`, `USERNAME VARCHAR2(25)`,
            `CREATEDBY VARCHAR2(60)`, `CREATEDON TIMESTAMP DEFAULT SYSDATE`,
            `UPDATEBY VARCHAR2(60)`,  `UPDATEON TIMESTAMP DEFAULT SYSDATE`,
          ];
          const oraCols2 = [
            `${U(tblName)}ID NUMBER(19) DEFAULT CSS_RECID_SEQ.NEXTVAL PRIMARY KEY`,
            ...dbFields.map(f => oraColDef2(f)),
            ...oraGridCols, ...oraAuditCols,
          ].join(', ');
          await appQuery(app, `
            BEGIN
              EXECUTE IMMEDIATE q'[CREATE TABLE ${U(tblName)} (${oraCols2})]';
            EXCEPTION WHEN OTHERS THEN IF SQLCODE=-955 THEN NULL; ELSE RAISE; END IF;
            END;`);
        } else {
          const cols = [
            `${tblName}id BIGINT DEFAULT nextval('css_recid_seq') PRIMARY KEY`,
            ...dbFields.map(f => colDef(f)),
            ...gridCols, ...auditCols,
          ].join(', ');
          await appQuery(app, `CREATE TABLE IF NOT EXISTS "${tblName}" (${cols})`);
        }
        console.log(`\x1b[36m  ➕ CREATE TABLE "${tblName}" (isGrid:${isGrid})\x1b[0m`);

        // Grid FK → master table
        if (isGrid && masterTable !== tblName) {
          const gridFkName = `CSS_FK_${tblName}_${masterTable}`.substring(0, 63);
          if (_appDbtype === 'oracle') {
            const U = (s) => String(s).toUpperCase();
            await appQuery(app,
              `ALTER TABLE ${U(tblName)} ADD CONSTRAINT ${gridFkName.toUpperCase().substring(0,30)} FOREIGN KEY (${U(masterTable)}ID) REFERENCES ${U(masterTable)} (${U(masterTable)}ID)`
            ).catch(err => console.warn(`  ⚠ grid FK skipped: ${err.message}`));
          } else {
            await appQuery(app,
              `ALTER TABLE "${tblName}" ADD CONSTRAINT "${gridFkName}" FOREIGN KEY ("${masterTable}id") REFERENCES "${masterTable}" ("${masterTable}id")`
            ).catch(err => console.warn(`  ⚠ grid FK skipped: ${err.message}`));
          }
          console.log(`\x1b[36m    + grid FK "${tblName}"."${masterTable}id" → "${masterTable}"\x1b[0m`);
        }

        // Add FK / UNIQUE for each user-defined field after creation
        for (const f of dbFields) {
          await addFK(tblName, f);
          if (f.allowDuplicate === false && !isGrid) await addUnique(tblName, f);
        }
        continue;
      }

      // ── Table EXISTS — load original state from TWO sources ─────────────────
      //
      // information_schema.columns  → ground truth for physical col type/size
      //   (cssdcfields INSERT never writes tablename, so WHERE tablename = X
      //    always returns 0 rows — that was causing every field to look "new"
      //    and ADD COLUMN IF NOT EXISTS to silently no-op instead of ALTER)
      //
      // cssdcfields (by tscreen, no tablename filter) → logical metadata:
      //   fieldtype, allowduplicate for constraint decisions

      // Fetch physical columns — Oracle returns uppercase column names,
      // so normalise all keys to lowercase for consistent physMap lookups.
      // Oracle all_tab_columns.table_name is UPPERCASE — must pass UPPER(tblName).
      const { rows: physCols } = await appQuery(app,
        `SELECT
           column_name,
           data_type,
           character_maximum_length,
           numeric_precision,
           numeric_scale,
           is_nullable
         FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name   = $1`,
        [_appDbtype === 'oracle' ? tblName.toUpperCase() : tblName]
      );
      // Map: colName (lowercase) → physical row (also lowercase-normalised)
      const physMap = {};
      for (const c of physCols) {
        const colName = String(c.column_name ?? c.COLUMN_NAME ?? '').toLowerCase();
        physMap[colName] = {
          column_name:              colName,
          data_type:                String(c.data_type              ?? c.DATA_TYPE              ?? '').toLowerCase(),
          character_maximum_length: c.character_maximum_length      ?? c.CHARACTER_MAXIMUM_LENGTH ?? null,
          numeric_precision:        c.numeric_precision             ?? c.NUMERIC_PRECISION        ?? null,
          numeric_scale:            c.numeric_scale                 ?? c.NUMERIC_SCALE            ?? null,
          is_nullable:              String(c.is_nullable            ?? c.IS_NULLABLE              ?? 'YES').toUpperCase(),
        };
      }

      const { rows: metaRows } = await appQuery(app,
        _appDbtype === 'oracle'
          ? `SELECT name, fieldtype, fieldwidth, fielddecimal,
                    allowempty, allowduplicate, savecontrol
               FROM cssdcfields
              WHERE TRIM(tscreen) = :b1 AND savecontrol = 'T'`
          : `SELECT name, fieldtype, fieldwidth, fielddecimal,
                    allowempty, allowduplicate, savecontrol
               FROM cssdcfields
              WHERE TRIM(tscreen) = $1 AND savecontrol = true`,
        [name]
      );
      // Map: fieldName (lowercase) → metadata row
      const metaMap = {};
      for (const m of metaRows) {
        const k = String(m.name ?? m.NAME ?? '').toLowerCase();
        metaMap[k] = {
          name:            k,
          fieldtype:       String(m.fieldtype       ?? m.FIELDTYPE       ?? '').toLowerCase(),
          fieldwidth:      m.fieldwidth      ?? m.FIELDWIDTH      ?? 0,
          fielddecimal:    m.fielddecimal    ?? m.FIELDDECIMAL    ?? 0,
          allowempty:      m.allowempty      ?? m.ALLOWEMPTY,
          allowduplicate:  m.allowduplicate  ?? m.ALLOWDUPLICATE,
          savecontrol:     m.savecontrol     ?? m.SAVECONTROL,
        };
      }

      // "original field" = any non-system column that physically exists in the table.
      // Do NOT require metaMap presence — if cssdcfields was missing (e.g. first save
      // had no saveControl fields), the column still exists physically and must be
      // compared / altered correctly rather than treated as new.
      const systemCols = new Set([
        `${tblName}id`,
        // grid relation columns — present on every asGrid=true table
        `${masterTable}id`, 'sourcedetid', 'table_row', 'srcdc',
        // audit/tracking columns — present on master (non-grid) tables only
        ...(!isGrid ? ['tsid', 'cancel', 'sourceid', 'mapname', 'postname', 'username',
          'createdby', 'createdon', 'updateby', 'updateon'] : []),
      ]);
      const origFields = Object.keys(physMap)
        .filter(col => !systemCols.has(col))
        .map(col => ({ name: col, ...(metaMap[col] || {}) }));

      // ── Fields deleted in designer → DROP COLUMN ─────────────────────────
      const delFields = origFields.filter(
        orig => !dbFields.some(cur => cur.name === orig.name)
      );
      for (const f of delFields) {
        // Drop FK first, then UNIQUE, then column
        await dropFK(tblName, f);
        if (f.allowduplicate === false && !isGrid) await dropUnique(tblName, f);
        if (_appDbtype === 'oracle') {
          // Oracle: no DROP COLUMN IF EXISTS — wrap in BEGIN/EXCEPTION
          await appQuery(app, `
            BEGIN
              EXECUTE IMMEDIATE q'[ALTER TABLE ${tblName.toUpperCase()} DROP COLUMN ${f.name.toUpperCase()}]';
            EXCEPTION
              WHEN OTHERS THEN
                IF SQLCODE = -904 OR SQLCODE = -942 THEN NULL;
                ELSE RAISE;
                END IF;
            END;`);
        } else {
          await appQuery(app, `ALTER TABLE "${tblName}" DROP COLUMN IF EXISTS "${f.name}"`);
        }
        console.log(`\x1b[31m  🗑  DROP COLUMN "${tblName}"."${f.name}"\x1b[0m`);
      }

      // ── Walk current fields — ADD / ALTER / UNIQUE changes ────────────────
      for (const f of dbFields) {
        const orig = origFields.find(o => o.name === f.name);

        if (!orig) {
          // ── NEW field — column does not physically exist yet → ADD COLUMN ──
          // Double-check physMap to be safe (handles race conditions)
          if (physMap[f.name]) {
            // Column physically exists but wasn't in origFields — this shouldn't
            // happen after the fix above, but guard it: fall through to ALTER check
            console.log(`\x1b[33m  ⚠  "${f.name}" exists physically but not in origFields — skipping ADD\x1b[0m`);
          } else {
            if (_appDbtype === 'oracle') {
              // Oracle: ADD without COLUMN keyword, unquoted uppercase, no IF NOT EXISTS
              const _oraColDef = `${f.name.toUpperCase()} ${oraType(f)}`;
              await appQuery(app, `
                BEGIN
                  EXECUTE IMMEDIATE q'[ALTER TABLE ${tblName.toUpperCase()} ADD ${_oraColDef}]';
                EXCEPTION
                  WHEN OTHERS THEN
                    IF SQLCODE = -1430 THEN NULL;
                    ELSE RAISE;
                    END IF;
                END;`);
            } else {
              await appQuery(app,
                `ALTER TABLE "${tblName}" ADD COLUMN "${f.name}" ${pgType(f)}`);
            }
            console.log(`\x1b[36m  ✏️  ADD COLUMN "${tblName}"."${f.name}" ${_appDbtype === 'oracle' ? oraType(f) : pgType(f)}\x1b[0m`);
            await addFK(tblName, f);
            if (f.allowDuplicate === false && !isGrid) await addUnique(tblName, f);
          }

        } else {
          // ── EXISTING field — compare against physical column (ground truth) ─
          const phys = physMap[f.name]; // information_schema row

          // Type changed: map designer fieldType → DB-native data_type family.
          // Must match what ALL_TAB_COLUMNS / information_schema.columns returns
          // for each DB so typeChanged doesn't fire spuriously every save.
          const dbFamily = (field) => {
            if (field.isReference && field.sql?.sourceField) {
              return _appDbtype === 'oracle' ? 'number' : 'bigint';
            }
            if (field.fieldType === 'numeric') {
              return _appDbtype === 'oracle' ? 'number' : 'numeric';
            }
            if (field.fieldType === 'date')     return 'date';
            if (field.fieldType === 'datetime') {
              return _appDbtype === 'oracle' ? 'timestamp(6)' : 'timestamp without time zone';
            }
            if (field.fieldType === 'binary') {
              return _appDbtype === 'oracle' ? 'varchar2' : 'boolean';
            }
            // character → varchar2 (Oracle) or character varying (PG)
            return _appDbtype === 'oracle' ? 'varchar2' : 'character varying';
          };
          const typeChanged = phys && dbFamily(f) !== phys.data_type;

          // Size changed: compare varchar length or numeric precision/scale.
          // Skip for types with no meaningful length: boolean, date, datetime, reference.
          const isRef = !!(f.isReference && f.sql?.sourceField);
          // isNoLength: types where length/scale comparison is meaningless (skip sizeChanged)
          const isNoLength = isRef ||
            f.fieldType === 'binary' ||
            f.fieldType === 'date' ||
            f.fieldType === 'datetime';
          // isNoNullable: types where nullability should NOT be auto-managed by the designer.
          // binary/boolean columns: pg handles nullability internally.
          // date/datetime: safe to manage, but no user need currently.
          // isRef is intentionally NOT excluded — ref fields can have allowEmpty toggled.
          const isNoNullable = f.fieldType === 'binary' ||
            f.fieldType === 'date' ||
            f.fieldType === 'datetime';
          // Use || not ?? for physLen: Oracle returns char_length=0 for NUMBER columns.
          // 0 ?? x stays 0 (??  only skips null/undefined, not falsy zero).
          // 0 || x picks x  (|| treats zero as missing → correct for length/precision).
          const physLen   = phys ? (phys.character_maximum_length || phys.numeric_precision || 0) : 0;
          const physScale = phys ? (phys.numeric_scale || 0) : 0;
          const curLen     = f.fieldWidth  || (f.fieldType === 'numeric' ? 18 : 50);
          const curScale   = f.fieldDecimal || 0;
          const physNullable = phys ? (phys.is_nullable === 'YES') : true;

          const sizeChanged = !typeChanged && !isNoLength && phys && (
            physLen   !== curLen   ||
            physScale !== curScale
          );
          // Nullable change is handled separately — only needs SET/DROP NOT NULL,
          // never a full ALTER COLUMN TYPE (that rewrites the column → data loss).
          const nullableChanged = !typeChanged && !isNoNullable && phys &&
            physNullable !== !!f.allowEmpty;

          // Constraint change: compare from metadata (allowduplicate)
          // Normalize both sides — pg bool may come back as string 't'/'f' in some drivers.
          // If orig.allowduplicate is undefined (field not yet in cssdcfields meta),
          // default to true (allow duplicates) so we don't fire uniqueChanged spuriously.
          const origDupRaw = orig.allowduplicate;
          const origDup = origDupRaw === undefined ? true
            : (origDupRaw === true || origDupRaw === 't' || origDupRaw === 'true');
          const curDup  = f.allowDuplicate !== false;
          const uniqueChanged = origDup !== curDup;

          if (typeChanged || sizeChanged) {
            await dropFK(tblName, f);
            if (!origDup && !isGrid) await dropUnique(tblName, f);

            if (_appDbtype === 'oracle') {
              if (sizeChanged && !typeChanged) {
                // Oracle sizeChanged only: use MODIFY — preserves existing data.
                // MODIFY can safely resize VARCHAR2 (up or down if no data exceeds new size)
                // and NUMBER precision/scale without data loss.
                await appQuery(app,
                  `ALTER TABLE ${tblName.toUpperCase()} MODIFY ${f.name.toUpperCase()} ${oraType(f)}`
                ).catch(err => console.warn(`  ⚠ MODIFY skipped for "${f.name}": ${err.message}`));
              } else {
                // typeChanged: DROP + ADD (type family changed — data conversion needed)
                await appQuery(app, `
                  BEGIN
                    EXECUTE IMMEDIATE q'[ALTER TABLE ${tblName.toUpperCase()} DROP COLUMN ${f.name.toUpperCase()}]';
                  EXCEPTION WHEN OTHERS THEN IF SQLCODE=-904 THEN NULL; ELSE RAISE; END IF;
                  END;`);
                const _oraColDef = `${f.name.toUpperCase()} ${oraType(f)}`;
                await appQuery(app, `
                  BEGIN
                    EXECUTE IMMEDIATE q'[ALTER TABLE ${tblName.toUpperCase()} ADD ${_oraColDef}]';
                  EXCEPTION WHEN OTHERS THEN IF SQLCODE=-1430 THEN NULL; ELSE RAISE; END IF;
                  END;`);
              }
            } else if (typeChanged) {
              // PG typeChanged: DROP + ADD
              await appQuery(app, `ALTER TABLE "${tblName}" DROP COLUMN IF EXISTS "${f.name}"`);
              await appQuery(app, `ALTER TABLE "${tblName}" ADD COLUMN "${f.name}" ${pgType(f)}`);
            } else {
              // PG sizeChanged only: ALTER COLUMN TYPE in place
              await appQuery(app,
                `ALTER TABLE "${tblName}"
                   ALTER COLUMN "${f.name}" TYPE ${pgType(f)}
                     USING "${f.name}"::text::${pgType(f)}`);
            }
            console.log(`\x1b[35m  🔄 ${typeChanged ? 'TYPE' : 'SIZE'} CHANGE "${tblName}"."${f.name}" → ${_appDbtype === 'oracle' ? oraType(f) : pgType(f)}\x1b[0m`);
            await addFK(tblName, f);
            if (f.allowDuplicate === false && !isGrid) await addUnique(tblName, f);

          } else if (false) {
            // (sizeChanged merged above — kept as placeholder for else-if chain)
          } else {
            // No structural change — but still ensure FK exists for reference fields.
            // addFK is idempotent (checks constraintExists before ALTER), so safe to
            // call every save. This handles the case where FK was missing from a prior
            // save (e.g., first POST on a new form where FK creation failed silently).
            if (f.isReference && f.sql?.sourceField) {
              await addFK(tblName, f);
            }
          }

          // Nullable changed independently — SET/DROP NOT NULL never rewrites data
          if (nullableChanged) {
            if (_appDbtype === 'oracle') {
              // Oracle: MODIFY col TYPE [NOT] NULL
              const _oraNN = f.allowEmpty ? 'NULL' : 'NOT NULL';
              await appQuery(app,
                `ALTER TABLE ${tblName.toUpperCase()} MODIFY ${f.name.toUpperCase()} ${oraType(f)} ${_oraNN}`
              ).catch(() => {});
            } else if (f.allowEmpty) {
              await appQuery(app,
                `ALTER TABLE "${tblName}" ALTER COLUMN "${f.name}" DROP NOT NULL`
              ).catch(() => {});
            } else {
              // Before SET NOT NULL: update existing NULLs to a default value
              // so the constraint doesn't fail on existing rows.
              // Use empty string for character fields, 0 for numeric, today for date.
              const _pgType = pgType(f).toLowerCase()
              let _defaultFill = "''"
              if (_pgType.includes('int') || _pgType.includes('numeric') || _pgType.includes('float') || _pgType.includes('decimal')) {
                _defaultFill = '0'
              } else if (_pgType.includes('date') || _pgType.includes('timestamp')) {
                _defaultFill = 'CURRENT_DATE'
              } else if (_pgType.includes('bool')) {
                _defaultFill = 'false'
              }
              await appQuery(app,
                `UPDATE "${tblName}" SET "${f.name}" = ${_defaultFill} WHERE "${f.name}" IS NULL`
              ).catch(() => {});
              await appQuery(app,
                `ALTER TABLE "${tblName}" ALTER COLUMN "${f.name}" SET NOT NULL`
              ).catch((err) => {
                console.warn(`\x1b[33m  ⚠ SET NOT NULL failed for "${tblName}"."${f.name}": ${err?.message}\x1b[0m`);
              });
            }
            console.log(`\x1b[35m  🔄 ${f.allowEmpty ? 'DROP' : 'SET'} NOT NULL "${tblName}"."${f.name}"\x1b[0m`);
          }

          if (uniqueChanged) {
            // allowDuplicate toggled
            if (f.allowDuplicate === true) {
              await dropUnique(tblName, f);          // was unique → now allow dups
            } else if (!isGrid) {
              await addUnique(tblName, f);           // was dup → now unique
            }
          }
        }
      }
    }

    // ── DROP removed grid tables ─────────────────────────────────────────────
    for (const dropped of droppedGridTables) {
      const _drpDbt = resolveDbType(app);
      try {
        if (_drpDbt === 'oracle') {
          await appQuery(app, `
            BEGIN
              EXECUTE IMMEDIATE 'DROP TABLE ${dropped.tablename.toUpperCase()}';
            EXCEPTION
              WHEN OTHERS THEN
                IF SQLCODE = -942 THEN NULL;
                ELSE RAISE;
                END IF;
            END;`);
        } else {
          await appQuery(app, `DROP TABLE IF EXISTS "${dropped.tablename}"`);
        }
        console.log(`\x1b[33m  🗑  DROP TABLE "${dropped.tablename}"\x1b[0m`);
      } catch (e) {
        console.warn(`[PUT /form] Could not drop grid table "${dropped.tablename}":`, e.message);
      }
    }

    // ── 4. Build datafile — strip tscId to avoid stale id in blob ────────────
    const { tscId: _id, ...frmDataClean } = frmData;
    const datafile = JSON.stringify({
      ...frmDataClean,
      updateby: user,
      updateon: new Date(),
    });

    // ── 5. Update cssforms row by tscId — preserve createdby/createdon ────────
    // _appDbtype declared at top of table loop above
    let savedForm;
    if (_appDbtype !== 'postgres' && _appDbtype !== 'pg') {
      // Oracle/MSSQL/MySQL: no RETURNING clause — UPDATE then SELECT
      await appQuery(app,
        `UPDATE cssforms SET caption=$1, layout=$2, datafile=$3, updateby=$4, updateon=NOW() WHERE tscid=$5`,
        [caption, layout, datafile, user, tscId]
      );
      const { rows: _sel } = await appQuery(app,
        `SELECT tscid, name, caption, layout, createdby, createdon, updateby, updateon FROM cssforms WHERE tscid=$1`,
        [tscId]
      );
      savedForm = _sel[0];
    } else {
      await appQuery(app,
        `UPDATE cssforms SET caption=$1,layout=$2,datafile=$3,updateby=$4,updateon=NOW() WHERE tscid=$5`,
        [caption, layout, datafile, user, tscId]
      );
      const { rows: _upd } = await appQuery(app,
        `SELECT tscid,name,caption,layout,createdby,createdon,updateby,updateon FROM cssforms WHERE tscid=$1 LIMIT 1`,
        [tscId])
      savedForm = _upd[0];
    }

    // ── 6. Smart sync cssdocuments + cssdcfields ─────────────────────────────
    // Strategy: UPDATE existing rows, INSERT new ones, DELETE removed ones.
    // This preserves tsdocid / tscid primary keys across saves so the sequence
    // does not keep incrementing (old behaviour: DELETE-all + re-INSERT gave new
    // PKs every save: 4,5 → 6,7,8 → 9,10,11 etc.)
    //
    // Keying:
    //   cssdocuments: keyed by (tscreen, name)  — doc.name is stable
    //   cssdcfields:  keyed by (tscreen, dcname, name) — field.name is stable

    const _b6   = (v, nonPg) => nonPg ? (v ? 'T' : 'F') : v;
    const _isNonPg6 = _appDbtype !== 'postgres' && _appDbtype !== 'pg';
    const _isOracle6 = _appDbtype === 'oracle';

    // ── a. Load existing cssdocuments for this tscreen ───────────────────────
    const { rows: existingDocs } = await appQuery(app,
      _isOracle6
        ? `SELECT tsdocid, name FROM cssdocuments WHERE TRIM(tscreen)=:b1`
        : `SELECT tsdocid, name FROM cssdocuments WHERE TRIM(tscreen)=$1`,
      [name]
    );
    const existingDocMap = {};
    existingDocs.forEach(r => {
      // Oracle returns uppercase column names; normalise with || fallback
      const k = String(r.name ?? r.NAME ?? '').trim();
      const v = r.tsdocid ?? r.TSDOCID;
      if (k) existingDocMap[k] = Number(v);
    });

    // ── b. Load existing cssdcfields for this tscreen ────────────────────────
    const { rows: existingFields } = await appQuery(app,
      _isOracle6
        ? `SELECT tscid, name, dcname FROM cssdcfields WHERE TRIM(tscreen)=:b1`
        : `SELECT tscid, name, dcname FROM cssdcfields WHERE TRIM(tscreen)=$1`,
      [name]
    );
    const existingFieldMap = {};
    existingFields.forEach(r => {
      const dc   = String(r.dcname  ?? r.DCNAME  ?? '').trim();
      const nm   = String(r.name    ?? r.NAME    ?? '').trim();
      const id   = r.tscid ?? r.TSCID;
      if (dc && nm) existingFieldMap[`${dc}::${nm}`] = Number(id);
    });

    // ── c. Track which doc names + field keys are in the incoming payload ─────
    const incomingDocNames  = new Set(documents.map(d => d.name.trim()));
    const incomingFieldKeys = new Set();
    documents.forEach(doc => {
      (doc.fields || [])
        .filter(f => f.name !== 'recid' && f.saveControl !== false)
        .forEach(f => incomingFieldKeys.add(`${doc.name.trim()}::${f.name.trim()}`));
    });

    // ── d. Delete cssdcfields rows for removed fields ─────────────────────────
    for (const [key, oldTscid] of Object.entries(existingFieldMap)) {
      if (!incomingFieldKeys.has(key)) {
        await appQuery(app,
          _isOracle6
            ? `DELETE FROM cssdcfields WHERE tscid=:b1`
            : `DELETE FROM cssdcfields WHERE tscid=$1`,
          [oldTscid]
        );
      }
    }

    // ── e. Delete cssdocuments rows for removed documents ─────────────────────
    for (const [docName, oldTsdocid] of Object.entries(existingDocMap)) {
      if (!incomingDocNames.has(docName)) {
        await appQuery(app,
          _isOracle6
            ? `DELETE FROM cssdcfields  WHERE documenttsdocid=:b1`
            : `DELETE FROM cssdcfields  WHERE documenttsdocid=$1`,
          [oldTsdocid]
        );
        await appQuery(app,
          _isOracle6
            ? `DELETE FROM cssdocuments WHERE tsdocid=:b1`
            : `DELETE FROM cssdocuments WHERE tsdocid=$1`,
          [oldTsdocid]
        );
      }
    }

    // ── f. Upsert each document + its fields ──────────────────────────────────
    for (let dcIdx = 0; dcIdx < documents.length; dcIdx++) {
      const doc = documents[dcIdx];
      const docKey = doc.name.trim();
      let tsdocId = existingDocMap[docKey];

      if (tsdocId) {
        // ── UPDATE existing cssdocuments row (preserve tsdocid) ───────────────
        if (_isOracle6) {
          await appQuery(app,
            `UPDATE cssdocuments SET caption=:b1,tablename=:b2,asgrid=:b3,allowchanges=:b4,
             allowempty=:b5,allownewrow=:b6,allowdelrow=:b7,popup=:b8,dcno=:b9
             WHERE tsdocid=:b10`,
            [
              doc.caption || doc.name, doc.tableName || name,
              _b6(doc.asGrid,true), _b6(doc.allowChanges,true), _b6(doc.allowEmpty,true),
              _b6(doc.allowNewRow,true), _b6(doc.allowDelRow,true), _b6(doc.asPopGrid,true),
              dcIdx, tsdocId,
            ]
          );
        } else {
          await appQuery(app,
            `UPDATE cssdocuments SET caption=$1,tablename=$2,asgrid=$3,allowchanges=$4,
             allowempty=$5,allownewrow=$6,allowdelrow=$7,popup=$8,dcno=$9
             WHERE tsdocid=$10`,
            [
              doc.caption || doc.name, doc.tableName || name,
              !!doc.asGrid, !!doc.allowChanges, !!doc.allowEmpty,
              !!doc.allowNewRow, !!doc.allowDelRow, !!doc.asPopGrid,
              dcIdx, tsdocId,
            ]
          );
        }
      } else {
        // ── INSERT new cssdocuments row ───────────────────────────────────────
        if (_isOracle6) {
          await appQuery(app,
            `INSERT INTO cssdocuments
               (tscreen,name,caption,tablename,asgrid,allowchanges,allowempty,allownewrow,allowdelrow,popup,dcno)
             VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10,:b11)`,
            [
              name, doc.name, doc.caption || doc.name, doc.tableName || name,
              _b6(doc.asGrid,true), _b6(doc.allowChanges,true), _b6(doc.allowEmpty,true),
              _b6(doc.allowNewRow,true), _b6(doc.allowDelRow,true), _b6(doc.asPopGrid,true), dcIdx,
            ]
          );
          const { rows: _ds } = await appQuery(app,
            `SELECT tsdocid FROM cssdocuments WHERE TRIM(tscreen)=:b1 AND TRIM(name)=:b2 AND ROWNUM<=1`,
            [name, doc.name]
          );
          tsdocId = _ds[0]?.tsdocid ?? _ds[0]?.TSDOCID;
        } else {
          const { rows: _dr } = await appQuery(app,
            `INSERT INTO cssdocuments
               (tscreen,name,caption,tablename,asgrid,allowchanges,allowempty,allownewrow,allowdelrow,popup,dcno)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
             RETURNING tsdocid`,
            [
              name, doc.name, doc.caption || doc.name, doc.tableName || name,
              !!doc.asGrid, !!doc.allowChanges, !!doc.allowEmpty,
              !!doc.allowNewRow, !!doc.allowDelRow, !!doc.asPopGrid, dcIdx,
            ]
          );
          tsdocId = _dr[0]?.tsdocid;
        }
        if (!tsdocId) throw new Error(`Failed to get tsdocid for document "${doc.name}"`);
      }

      // ── g. Upsert each field ──────────────────────────────────────────────
      const dbFields = (doc.fields || []).filter(f => f.name !== 'recid');
      for (const f of dbFields) {
        const fieldKey = `${doc.name.trim()}::${f.name.trim()}`;
        const existingTscid = existingFieldMap[fieldKey];

        if (existingTscid) {
          // UPDATE existing cssdcfields row (preserve tscid)
          if (_isOracle6) {
            await appQuery(app,
              `UPDATE cssdcfields SET caption=:b1,modeofentry=:b2,fieldtype=:b3,fieldwidth=:b4,
               fielddecimal=:b5,allowduplicate=:b6,allowempty=:b7,savecontrol=:b8,
               formid=:b9,documenttsdocid=:b10,tablename=:b11
               WHERE tscid=:b12`,
              [
                f.caption, f.modeOfEntry, f.fieldType,
                f.fieldWidth || 0, f.fieldDecimal || 0,
                _b6(f.allowDuplicate !== false, true),
                _b6(f.allowEmpty     !== false, true),
                _b6(f.saveControl    !== false, true),
                String(tscId), tsdocId,
                f.tableName || doc.tableName || name,
                existingTscid,
              ]
            );
          } else {
            await appQuery(app,
              `UPDATE cssdcfields SET caption=$1,modeofentry=$2,fieldtype=$3,fieldwidth=$4,
               fielddecimal=$5,allowduplicate=$6,allowempty=$7,savecontrol=$8,
               formid=$9,documenttsdocid=$10,tablename=$11
               WHERE tscid=$12`,
              [
                f.caption, f.modeOfEntry, f.fieldType,
                f.fieldWidth || 0, f.fieldDecimal || 0,
                _b6(f.allowDuplicate !== false, false),
                _b6(f.allowEmpty     !== false, false),
                _b6(f.saveControl    !== false, false),
                String(tscId), tsdocId,
                f.tableName || doc.tableName || name,
                existingTscid,
              ]
            );
          }
        } else {
          // INSERT new cssdcfields row
          if (_isOracle6) {
            await appQuery(app,
              `INSERT INTO cssdcfields
                 (name,caption,tscreen,dcname,modeofentry,fieldtype,fieldwidth,fielddecimal,
                  allowduplicate,allowempty,savecontrol,formid,documenttsdocid,tablename)
               VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10,:b11,:b12,:b13,:b14)`,
              [
                f.name, f.caption, name, doc.name,
                f.modeOfEntry, f.fieldType,
                f.fieldWidth || 0, f.fieldDecimal || 0,
                _b6(f.allowDuplicate !== false, true),
                _b6(f.allowEmpty     !== false, true),
                _b6(f.saveControl    !== false, true),
                String(tscId), tsdocId,
                f.tableName || doc.tableName || name,
              ]
            );
          } else {
            await appQuery(app,
              `INSERT INTO cssdcfields
                 (name,caption,tscreen,dcname,modeofentry,fieldtype,fieldwidth,fielddecimal,
                  allowduplicate,allowempty,savecontrol,formid,documenttsdocid,tablename)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
              [
                f.name, f.caption, name, doc.name,
                f.modeOfEntry, f.fieldType,
                f.fieldWidth || 0, f.fieldDecimal || 0,
                _b6(f.allowDuplicate !== false, false),
                _b6(f.allowEmpty     !== false, false),
                _b6(f.saveControl    !== false, false),
                String(tscId), tsdocId,
                f.tableName || doc.tableName || name,
              ]
            );
          }
        }
      }
    }

    // ── 7. Update csspages caption / updateby ─────────────────────────────────
    let parentLevel = 0;
    if (mparent) {
      const { rows: parentRows } = await appQuery(app,
        `SELECT levelno FROM csspages WHERE TRIM(name) = $1`, [mparent]
      );
      parentLevel = parentRows.length ? (parentRows[0].levelno + 1) : 0;
    }
    await appQuery(app,
      `UPDATE csspages
          SET caption  = $1,
              updateby = $2,
              updateon = NOW()
        WHERE name = $3`,
      [caption,  user, `page${name}`]
    );

    // ── Apply DB triggers ─────────────────────────────────────────────────────
    await applyDbTriggers(app, documents);

    console.log(`\x1b[32m✅ Form "${caption}" [${name}] updated — tscId: ${tscId}\x1b[0m`);

    res.status(200).json({ status: true, error: undefined, data: savedForm });

  } catch (err) {
    console.error('PUT /:app/form error:', err.message || err);
    res.status(409).json({ status: false, error: { message: err.message || 'Form update failed' } });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// DATA CRUD ROUTES — app-user accessible (used by css-app FormService)
// These mirror the css-app client calls:
//   POST   /:app/form/:name         → create record
//   PUT    /:app/form/:name         → update record
//   GET    /:app/form/:name/:id     → fetch one record by primary key
//   POST   /:app/form/:name/find    → search / list records
//   DELETE /:app/form/:name/:id     → delete record
// ══════════════════════════════════════════════════════════════════════════════

// ── Resolve primary key column for a form's master table ─────────────────────

// ── Image field helpers ───────────────────────────────────────────────────────
// Detect whether a value is a base64 data-URL and extract MIME / extension.
function getImageInfo(value) {
  if (typeof value !== 'string') return { sourceType: 'unknown' }
  // Strip _pending_: prefix (added by client before upload)
  const v = value.startsWith('_pending_:') ? value.slice(10) : value
  const m = v.match(/^data:image\/([a-zA-Z+]+);base64,(.+)$/)
  if (m) {
    const mime = m[1].toLowerCase()
    const ext  = mime === 'jpeg' ? 'jpg' : mime === 'svg+xml' ? 'svg' : mime
    return { sourceType: 'data-url', mime, extension: ext, data: m[2] }
  }
  if (v.startsWith('/')) return { sourceType: 'server-path' }
  return { sourceType: 'unknown' }
}

// Process all Image-mode fields in the master data object.
// • Saves the image file to data/{appName}/screen/{formName}/image/{recid}/{fieldName}.{ext}
// • Replaces the base64 value with the server path in-place on `obj`
function processImageFields(obj, schemaFields, appName, formName, recid) {
  // Handle modeOfEntry=Image, imgUpload=true, camera=true fields
  const imageFields = schemaFields.filter(f =>
    f.modeOfEntry === 'Image' || f.imgUpload || f.camera || f.isImage
  )
  for (const f of imageFields) {
    const fieldKey = Object.keys(obj).find(k => k.toLowerCase() === f.name.toLowerCase());
    if (!fieldKey) continue;
    const value = obj[fieldKey];
    if (!value) continue;
    const info = getImageInfo(value);
    if (info.sourceType !== 'data-url') continue;   // already a path or not an image
    const ext = info.extension ?? 'jpg';
    const dir = path.join((process.env.APP_ROOT || process.cwd()), 'data', appName, 'screen', formName, 'image', String(recid));
    fs.mkdirSync(dir, { recursive: true });
    const fileName = `${f.name}.${ext}`;
    fs.writeFileSync(path.join(dir, fileName), Buffer.from(info.data, 'base64'));
    // Replace base64 with server path
    const serverPath = `/api/app-users/${appName}/screen/${formName}/image/${recid}/${fileName}`;
    obj[fieldKey] = serverPath;
  }
}

// Load schema fields for a form (from cssforms.datafile JSON)
async function getSchemaFields(app, formName) {
  const key = formName.trim();
  const cached = schemaCache.getFields(app, key);
  if (cached) return cached;
  const { rows } = await appQuery(app,
    'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [key]
  );
  let value = [];
  if (rows.length) {
    try {
      const schema = JSON.parse(rows[0].datafile || '{}');
      value = schema.documents?.flatMap(d => d.fields ?? []) ?? [];
    } catch { /* keep value=[] */ }
  }
  schemaCache.setFields(app, key, value);
  return value;
}

async function getMasterTablePK(app, formName) {
  const name = formName.trim();
  const cached = schemaCache.getMaster(app, name);
  if (cached) return cached;
  const { rows } = await appQuery(app,
    `SELECT tablename FROM cssdocuments
      WHERE TRIM(tscreen) = $1 AND asgrid = false
      ORDER BY dcno ASC LIMIT 1`,
    [name]
  );
  const tableName = rows[0]?.tablename?.trim() ?? name;
  const value = { tableName, pkCol: `${tableName}id` };
  schemaCache.setMaster(app, name, value);
  return value;
}

// ── Helper: read physical column names + types from information_schema ──────────
async function getPhysicalColumns(app, tableName) {
  const cached = schemaCache.getCols(app, tableName);
  if (cached) return cached;

  const cfg    = resolveApp(app);
  const dbtype = (cfg.dbtype || 'postgres').toLowerCase();

  // Use CSS_SQL.physicalColumns — returns DB-native introspection SQL
  const physSql = CSS_SQL.physicalColumns(dbtype, cfg.schemaName);
  const params  = dbtype === 'oracle'
    ? [tableName.toUpperCase()]   // Oracle: UPPER() comparison
    : [tableName];
  const { rows } = await appQuery(app, physSql, params);

  const nameSet = new Set(rows.map(r => r.column_name.toLowerCase()));
  nameSet.dbtype = dbtype;   // store so coerceForColumn can apply Oracle T/F logic
  nameSet.types = new Map(rows.map(r => {
    let fullType = r.data_type;
    if (r.character_maximum_length != null) fullType += `(${r.character_maximum_length})`;
    return [r.column_name.toLowerCase(), fullType];
  }));
  schemaCache.setCols(app, tableName, nameSet);
  return nameSet;
}

// ── coerceForColumn — cast JS value to match DB column type ─────────────────
// dataType: the raw type string from getPhysicalColumns (e.g. 'varchar2(1)',
//           'boolean', 'numeric(15,2)', 'timestamp(6)')
// dbtype:   optional DB engine hint from physCols.dbtype ('oracle','postgres',...)
function coerceForColumn(value, dataType, dbtype) {
  if (value === null || value === undefined) return null;
  const dt  = (dataType || '').toLowerCase();
  const dbt = (dbtype   || '').toLowerCase();

  // ── Oracle VARCHAR2(1) boolean columns ─────────────────────────────────────
  // Oracle stores booleans as VARCHAR2(1) 'T'/'F'.
  // The field may send custom labels ('Yes'/'No', 'Y'/'N', '1'/'0', true/false).
  // ANY value that is not exactly 1 char must be normalised to 'T' or 'F'.
  if (dbt === 'oracle' && dt === 'varchar2(1)') {
    // Truthy: true, 'true', 'T', 't', 'Y', 'y', '1', 'yes', 'YES' etc.
    // Falsy:  false, 'false', 'F', 'f', 'N', 'n', '0', 'no', 'NO' etc.
    const s = String(value).trim().toLowerCase();
    const isTrue = value === true || s === 't' || s === 'true' || s === 'y'
                || s === 'yes'  || s === '1';
    return isTrue ? 'T' : 'F';
  }

  // ── Numeric types ──────────────────────────────────────────────────────────
  if (dt.includes('int') || dt === 'numeric' || dt === 'decimal' || dt === 'real'
      || dt.includes('double') || dt === 'money' || dt.startsWith('number')
      || dt.includes('float')) {
    if (typeof value === 'number') return value;
    const n = Number(value);
    return isNaN(n) ? null : n;
  }

  // ── Date / timestamp types ─────────────────────────────────────────────────
  if (dt === 'date' || dt.includes('timestamp') || dt.includes('time')) {
    // Oracle: delegate to adapter.coerce() which produces { __oraDate: 'YYYY-MM-DD' }
    // markers for DATE columns. The Oracle query() method then rewrites the SQL
    // placeholder to TO_DATE(:bN, 'YYYY-MM-DD') — fixing ORA-01861.
    // Without this, passing a JS Date or ISO string directly to oracledb thin mode
    // causes ORA-01861 "literal does not match format string".
    if (dbt === 'oracle') {
      // Inline the Oracle adapter's coerce() logic for DATE/TIMESTAMP:
      // produces { __oraDate: 'YYYY-MM-DD' } markers for DATE columns.
      // The Oracle query() method rewrites: :bN → TO_DATE(:bN, 'YYYY-MM-DD').
      const parseDate = (v) => {
        if (v instanceof Date) return v;
        if (typeof v !== 'string' || !v.trim()) return null;
        const s = v.trim();
        const m1 = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (m1) return new Date(+m1[1], +m1[2]-1, +m1[3]);
        const d = new Date(s);
        return isNaN(d.getTime()) ? null : d;
      };
      const d = parseDate(value);
      if (!d) return null;
      if (dt === 'date') {
        const yyyy = d.getFullYear();
        const mm   = String(d.getMonth()+1).padStart(2,'0');
        const dd   = String(d.getDate()).padStart(2,'0');
        return { __oraDate: `${yyyy}-${mm}-${dd}` };
      }
      return d; // TIMESTAMP — bind as JS Date
    }
    // PostgreSQL / MSSQL / MySQL — pass JS Date object
    if (value instanceof Date) return value;
    if (typeof value === 'string' && value.trim()) {
      const d = new Date(value);
      return isNaN(d.getTime()) ? null : d;
    }
    return null;
  }

  // ── PostgreSQL native boolean ──────────────────────────────────────────────
  if (dt === 'boolean') {
    if (typeof value === 'boolean') return value;
    return value === 'true' || value === '1' || value === true
        || value === 'T'    || value === 'Y' || value === 'yes';
  }

  // ── All other types (character, text, clob, etc.) ─────────────────────────
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

// ── Helper: insert/update grid rows for a given sub-table ─────────────────────
// client is passed in from the POST/PUT transaction so all grid INSERTs/UPDATEs
// run on the same connection and are rolled back together on any error.
async function saveGridRows(app, gridTableName, masterPkCol, masterId, rows, client, screenName) {
  const physCols = await getPhysicalColumns(app, gridTableName);
  // physCols is already a lowercase Set with a .types Map — use it directly
  // Always resolve dbtype from app config — never rely on cached value alone
  physCols.dbtype = (resolveApp(app).dbtype || 'postgres').toLowerCase();

  const gridPkCol = `${gridTableName}id`;

  // masterPkCol MUST be in SKIP — arrives in payload as 0 but appended explicitly
  const SKIP = new Set([
    gridPkCol.toLowerCase(),
    masterPkCol.toLowerCase(),
    'table_row',
  ]);

  // query runner — use shared transaction client when available
  const run = (sql, params) => client
    ? client.query(sql, params)
    : appQuery(app, sql, params);

  // ── DELETE rows removed by the user ──────────────────────────────────────
  // Collect the PKs that are present in the current payload (rowId > 0)
  const keepIds = (rows || [])
    .map(r => r[gridPkCol])
    .filter(id => id && id !== 0);

  if (keepIds.length > 0) {
    // Delete any existing rows for this master that are NOT in the keep list
    const placeholders = keepIds.map((_, i) => `$${i + 2}`).join(', ');
    await run(
      `DELETE FROM "${gridTableName}" WHERE "${masterPkCol}" = $1 AND "${gridPkCol}" NOT IN (${placeholders})`,
      [masterId, ...keepIds]
    );
  } else {
    // No existing rows in payload — delete ALL rows for this master
    await run(
      `DELETE FROM "${gridTableName}" WHERE "${masterPkCol}" = $1`,
      [masterId]
    );
  }

  // ── INSERT / UPDATE remaining rows ────────────────────────────────────────
  if (!rows?.length) return;

  for (const [index, row] of rows.entries()) {
    const rowId = row[gridPkCol] ?? 0;

    const cols = Object.keys(row).filter(k => {
      const lower = k.toLowerCase();
      return physCols.has(lower) && !SKIP.has(lower) && row[k] !== undefined;
    });

    if (!cols.length && !masterId) continue;

    const colValues = cols.map(c => {
      const raw      = row[c] ?? null;
      const dataType = physCols.types?.get(c.toLowerCase());
      const coerced  = dataType ? coerceForColumn(raw, dataType, physCols.dbtype) : raw;
      return coerced;
    });
    // ── Server-side grid image handling ───────────────────────────────────
    // If a column value has _grid_img_: prefix, save it to disk and replace with path
    const imageUpdates = {};
    for (let ci = 0; ci < cols.length; ci++) {
      const val = colValues[ci];
      if (typeof val === 'string' && val.startsWith('_grid_img_:')) {
        const base64 = val.slice(11);
        const matchExt = base64.match(/^data:image\/(\w+);base64,(.+)$/s);
        if (matchExt) {
          const ext = matchExt[1] === 'jpeg' ? 'jpg' : matchExt[1];
          const rowNo = index + 1;
          const fieldName = cols[ci];
          const fileName = `${rowNo}${fieldName}.${ext}`;
          const dcName = gridTableName.toLowerCase();
          const tempRecid = rowId || 'new';
          const sName = screenName || gridTableName;
          const dir = require('path').join((process.env.APP_ROOT || process.cwd()), 'data', app, 'screen', sName, 'image', String(masterId), dcName);
          require('fs').mkdirSync(dir, { recursive: true });
          require('fs').writeFileSync(require('path').join(dir, fileName), Buffer.from(matchExt[2], 'base64'));
          const serverPath = `/api/app-users/${app}/screen/${sName}/image/${masterId}/${dcName}/${fileName}`;
          colValues[ci] = serverPath;
          imageUpdates[fieldName] = serverPath;
        } else {
          colValues[ci] = null; // invalid base64 → null
        }
      }
    }
    const allCols   = [...cols, masterPkCol, 'table_row'];
    const allVals   = [...colValues, masterId, index + 1];

    if (!rowId || rowId === 0) {
      // INSERT new row
      // For Oracle DATE columns, coerceForColumn returns { __oraDate: 'YYYY-MM-DD' }.
      // The Oracle adapter's getClient().query() handles __oraDate markers by
      // rewriting the placeholder to TO_DATE(:bN,'YYYY-MM-DD').
      // Build colNames/colParams, then let the adapter handle everything.
      const colNames  = allCols.map(c => `"${c}"`).join(', ');
      const colParams = allCols.map((_, i) => `$${i + 1}`).join(', ');
      await run(
        `INSERT INTO "${gridTableName}" (${colNames}) VALUES (${colParams})`,
        allVals
      );
    } else {
      // UPDATE existing row
      const setClauses = allCols.map((c, i) => `"${c}" = $${i + 1}`).join(', ');
      await run(
        `UPDATE "${gridTableName}" SET ${setClauses} WHERE "${gridPkCol}" = $${allCols.length + 1}`,
        [...allVals, rowId]
      );
    }
  }
}


// ── executeSDMapInTx ───────────────────────────────────────────────────────────
// Runs sdMap entries inside an ALREADY-OPEN transaction client.
// Called from POST and PUT /form/:name just before COMMIT.
// Throws on the first map error so the caller's catch block can ROLLBACK.
//
// Each map entry updates columns in the TARGET table using add/less/replace/
// increment/decrement arithmetic — same logic as the standalone /sdmap route
// but inside the save transaction so failures roll back the whole record.
//
// Cross-app maps (targetApp != sourceApp) use their own connection but are
// wrapped in their own BEGIN/COMMIT; if they fail the source tx is also rolled
// back (the source ROLLBACK is best-effort since cross-app atomicity cannot be
// guaranteed across two Postgres instances).
async function executeSDMapInTx(sourceApp, maps, rows, oldRows, operation) {
  if (!Array.isArray(maps) || !maps.length || !rows.length) return;

  const unwrap = v => (v && typeof v === 'object' && 'value' in v) ? v.value : v;

  for (const map of maps) {
    const { targetTableName, targetMapField, sourceMapField, mapControl, fields = [] } = map;
    const targetApp = (map.appName || '').trim() || sourceApp;

    if (!targetApp || !targetTableName || !targetMapField || !sourceMapField || !fields.length) continue;
    if (mapControl && mapControl.trim() === 'false') continue;

    // Build deltas: { fkValue: { targetField: { type, newSum, oldSum } } }
    const deltas = {};
    for (const row of rows) {
      const fkVal = unwrap(row[sourceMapField]);
      if (fkVal == null || fkVal === '') continue;
      const key = String(fkVal);
      if (!deltas[key]) deltas[key] = {};
      for (const fm of fields) {
        const newVal = Number(unwrap(row[fm.sourceField])) || 0;
        if (!deltas[key][fm.targetField])
          deltas[key][fm.targetField] = { type: fm.type, newSum: 0, oldSum: 0 };
        deltas[key][fm.targetField].newSum += newVal;
      }
    }
    if ((operation === 'update' || operation === 'delete') && Array.isArray(oldRows)) {
      for (const row of oldRows) {
        const fkVal = unwrap(row[sourceMapField]);
        if (fkVal == null || fkVal === '') continue;
        const key = String(fkVal);
        for (const fm of fields) {
          const oldVal = Number(unwrap(row[fm.sourceField])) || 0;
          if (!deltas[key]) deltas[key] = {};
          if (!deltas[key][fm.targetField])
            deltas[key][fm.targetField] = { type: fm.type, newSum: 0, oldSum: 0 };
          deltas[key][fm.targetField].oldSum += oldVal;
        }
      }
    }
    if (!Object.keys(deltas).length) continue;

    // Connect to target (may differ from source for cross-app maps)
    const cfg    = resolveApp(targetApp);
    const pool   = getPool(targetApp);
    const txClient = await pool.connect();
    try {
      await txClient.query('SET search_path TO "' + cfg.schemaName + '", public');
      await txClient.query('BEGIN');

      for (const [fkVal, fieldDeltas] of Object.entries(deltas)) {
        const setClauses = [];
        const params     = [];
        let   idx        = 1;

        for (const [targetField, info] of Object.entries(fieldDeltas)) {
          const { type, newSum, oldSum } = info;
          if (type === 'replace') {
            const val = operation === 'delete' ? 0 : newSum;
            setClauses.push('"' + targetField + '" = $' + idx++);
            params.push(val);
          } else if (type === 'add') {
            const delta = operation === 'insert' ?  newSum
                        : operation === 'update' ? (newSum - oldSum)
                        :                         -oldSum;
            setClauses.push('"' + targetField + '" = COALESCE("' + targetField + '", 0) + $' + idx++);
            params.push(delta);
          } else if (type === 'less') {
            const delta = operation === 'insert' ? -newSum
                        : operation === 'update' ? -(newSum - oldSum)
                        :                           oldSum;
            setClauses.push('"' + targetField + '" = COALESCE("' + targetField + '", 0) + $' + idx++);
            params.push(delta);
          } else if (type === 'increment' && operation !== 'delete') {
            setClauses.push('"' + targetField + '" = COALESCE("' + targetField + '", 0) + 1');
          } else if (type === 'decrement' && operation !== 'delete') {
            setClauses.push('"' + targetField + '" = COALESCE("' + targetField + '", 0) - 1');
          }
        }
        if (!setClauses.length) continue;

        params.push(fkVal);
        const tbl = targetTableName.trim();
        const sql = 'UPDATE "' + tbl + '" SET ' + setClauses.join(', ') + ' WHERE "' + targetMapField + '" = $' + idx;
        await txClient.query(sql, params);
        // Note: rowCount 0 is not an error here — the FK row may not exist yet
      }

      await txClient.query('COMMIT');
      console.log('[sdMap] map "' + map.name + '" committed (' + operation + ')');

    } catch (err) {
      await txClient.query('ROLLBACK').catch(() => {});
      // Re-throw so the calling form save transaction also rolls back
      throw new Error('[sdMap:' + map.name + '] ' + err.message);
    } finally {
      txClient.release();
    }
  }
}

// ── POST /api/app-users/:app/form/:name — create master + grid rows ───────────
router.post('/:app/form/:name', async (req, res, next) => {
  const { app, name } = req.params;
  const { data = {} } = req.body;
  const client = await getClient(app);
  // Declare physCols outside try so the catch block can access it for error enrichment
  let physCols;
  try {
    await client.query('BEGIN');

    const { tableName, pkCol } = await getMasterTablePK(app, name);
    physCols = await getPhysicalColumns(app, tableName);
    physCols.dbtype = (resolveApp(app).dbtype || 'postgres').toLowerCase();

    // tsid is always set server-side to the form name — never trust the client value
    // Image-mode fields (base64 data-URLs) are EXCLUDED from INSERT — varchar(255) would overflow.
    // They are saved to disk after INSERT and written back via a separate UPDATE.
    const schemaFields = await getSchemaFields(app, name);
    const imageFieldNames = new Set(
      schemaFields.filter(f => f.modeOfEntry === 'Image').map(f => f.name.toLowerCase())
    );

    const SKIP = new Set([pkCol, 'recid', 'tsid', 'createdon', 'updateon', 'createdby', 'updateby', 'username']);
    const scalarCols = Object.keys(data).filter(k =>
      !Array.isArray(data[k]) &&
      physCols.has(k.toLowerCase()) &&
      !SKIP.has(k.toLowerCase()) &&
      !imageFieldNames.has(k.toLowerCase()) &&   // ← exclude image fields from INSERT
      data[k] !== undefined
    );

    if (!scalarCols.length && imageFieldNames.size === 0) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(400).json({ status: false, error: { errMessage: 'No saveable fields found in payload.' } });
    }

    const colValues = scalarCols.map(c => {
      const raw      = data[c] ?? null;
      const dataType = physCols.types?.get(c.toLowerCase());
      return dataType ? coerceForColumn(raw, dataType, physCols.dbtype) : raw;
    });
    const user      = req.user?.username || req.user?.email || 'user';

    // Inject tsid = form name if the table has a tsid column
    const hasTsid   = physCols.has('tsid');
    const extraCols = hasTsid ? ', "tsid"' : '';
    const extraVals = hasTsid ? `, $${scalarCols.length + 2}` : '';

    let id;
    const _postDbt = physCols.dbtype || (resolveApp(app).dbtype || 'postgres').toLowerCase();
    const _isOraPost = _postDbt === 'oracle';

    if (scalarCols.length) {
      const colNames  = scalarCols.map(c => `"${c}"`).join(', ');
      const colParams = scalarCols.map((_, i) => `$${i + 1}`).join(', ');
      if (_isOraPost) {
        // Oracle: no RETURNING on INSERT — INSERT then SELECT MAX(pk) for this tsid/user
        await client.query(
          `INSERT INTO "${tableName}" (${colNames}${extraCols}, username, createdby, createdon, updateby, updateon)
           VALUES (${colParams}${extraVals}, $${scalarCols.length + 1}, $${scalarCols.length + 1}, SYSDATE, $${scalarCols.length + 1}, SYSDATE)`,
          hasTsid ? [...colValues, user, name] : [...colValues, user]
        );
        // Retrieve the PK just inserted via CSS_RECID_SEQ.CURRVAL (same session)
        const { rows: pkRows } = await client.query(
          `SELECT CSS_RECID_SEQ.CURRVAL AS id FROM DUAL`
        );
        id = pkRows[0]?.id ?? pkRows[0]?.ID;
      } else {
        const { rows } = await client.query(
          `INSERT INTO "${tableName}" (${colNames}${extraCols}, username, createdby, createdon, updateby, updateon)
           VALUES (${colParams}${extraVals}, $${scalarCols.length + 1}, $${scalarCols.length + 1}, NOW(), $${scalarCols.length + 1}, NOW())
           RETURNING "${pkCol}" AS id`,
          hasTsid ? [...colValues, user, name] : [...colValues, user]
        );
        id = rows[0]?.id;
      }
    } else {
      // Only image fields — insert minimal row first
      if (_isOraPost) {
        await client.query(
          `INSERT INTO "${tableName}" (${hasTsid ? '"tsid", ' : ''}username, createdby, createdon, updateby, updateon)
           VALUES (${hasTsid ? `$1, ` : ''}$${hasTsid ? 2 : 1}, $${hasTsid ? 2 : 1}, SYSDATE, $${hasTsid ? 2 : 1}, SYSDATE)`,
          hasTsid ? [name, user] : [user]
        );
        const { rows: pkRows } = await client.query(
          `SELECT CSS_RECID_SEQ.CURRVAL AS id FROM DUAL`
        );
        id = pkRows[0]?.id ?? pkRows[0]?.ID;
      } else {
        const { rows } = await client.query(
          `INSERT INTO "${tableName}" (${hasTsid ? '"tsid", ' : ''}username, createdby, createdon, updateby, updateon)
           VALUES (${hasTsid ? `$1, ` : ''}$${hasTsid ? 2 : 1}, $${hasTsid ? 2 : 1}, NOW(), $${hasTsid ? 2 : 1}, NOW())
           RETURNING "${pkCol}" AS id`,
          hasTsid ? [name, user] : [user]
        );
        id = rows[0]?.id;
      }
    }

    // Process Image-mode fields: base64 → save file → replace data[field] with server path
    processImageFields(data, schemaFields, app, name, id);
    // UPDATE master row with resolved image paths
    const imageFieldKeys = [...imageFieldNames].filter(k =>
      data[k] && typeof data[k] === 'string' && data[k].startsWith('/')
    );
    if (imageFieldKeys.length) {
      const setClauses = imageFieldKeys.map((k, i) => `"${k}" = $${i + 2}`).join(', ');
      const imgVals    = imageFieldKeys.map(k => data[k]);
      await client.query(
        `UPDATE "${tableName}" SET ${setClauses} WHERE "${pkCol}" = $1`,
        [id, ...imgVals]
      );
    }

    // Save all grid sub-tables on the same transaction client
    const gridKeys = Object.keys(data).filter(k => Array.isArray(data[k]));
    for (const gridTable of gridKeys) {
      await saveGridRows(app, gridTable, pkCol, id, data[gridTable], client, name);
    }

    // ── sdPost: all posts run atomically — any failure rolls back EVERYTHING ────
    // executeSDPostsInTx manages cross-app clients; same-app posts reuse `client`
    // (the source transaction) so a trigger RAISE EXCEPTION in ANY post rolls back
    // the main record, all previous posts, and all cross-app posts together.
    const schema = JSON.parse((await appQuery(app, 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [name.trim()])
      .then(r => r.rows[0]?.datafile)) || '{}');
    const sdPosts = schema.sdPost ?? [];
    if (sdPosts.length) {
      // Re-fetch saved grid rows with their REAL PKs using the SAME transaction client.
      const savedData = { ...data, recid: id, id };
      const { rows: gridDocsList } = await client.query(
        'SELECT name, tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true', [name.trim()]
      );
      for (const gd of gridDocsList) {
        const gt = gd.tablename.trim();
        const { rows: freshRows } = await client.query(
          'SELECT * FROM "' + gt + '" WHERE "' + tableName + 'id" = $1 ORDER BY table_row NULLS LAST', [id]
        ).catch(() => ({ rows: [] }));
        savedData[gt] = freshRows;
      }
      const user = req.user?.username || req.user?.email || 'user';
      // Throws on any post error → caught by outer catch → ROLLBACK main record
      await executeSDPostsInTx(app, client, sdPosts, savedData, user);
    }

    // ── sdMap: run inside transaction — errors roll back the whole save ─────────
    if (req.body.sdMaps?.length && req.body.sdRows?.length) {
      await executeSDMapInTx(
        app,
        req.body.sdMaps,
        req.body.sdRows,
        req.body.sdOldRows || [],
        'insert'
      );
    }

    await client.query('COMMIT');
    res.status(201).json({ status: true, data: { id, recid: id }, error: null });
  } catch (err) {
    await client.query('ROLLBACK');

    // For error code 22001 (string_data_right_truncation), PostgreSQL does not
    // populate err.column. Identify the offending field by checking each column
    // value length against the DB column's character varying limit.
    let enrichedMessage = err.message;
    if (err.code === '22001' && physCols?.types && typeof data === 'object' && data !== null) {
      try {
        const varcharRe = /^character varying\((\d+)\)$/i;
        for (const col of Object.keys(data)) {
          const val = data[col];
          if (typeof val !== 'string') continue;
          const dbType = physCols.types.get(col.toLowerCase()) || '';
          const m = varcharRe.exec(dbType);
          if (m) {
            const maxLen = parseInt(m[1], 10);
            if (val.length > maxLen) {
              enrichedMessage = `Field "${col}" value too long: ${val.length} chars (max ${maxLen}). ${err.message}`;
              break;
            }
          }
        }
      } catch (_) { /* ignore */ }
    }

    console.error('[POST form/:name]', enrichedMessage, { detail: err.detail, hint: err.hint, where: err.where, column: err.column, table: err.table, code: err.code });
    res.status(200).json({ status: false, error: { errMessage: enrichedMessage, detail: err.detail || null, hint: err.hint || null, where: err.where || null, column: err.column || null, table: err.table || null, code: err.code || null } });
  } finally {
    client.release();
  }
});

// ── POST /api/app-users/:app/form/:name/bulk — insert multiple rows in one tx ──
// Body: { rows: [{ field: value, ... }, ...] }
// Returns: { status: true, data: { inserted: N, ids: [...] } }
// This endpoint is intentionally excluded from the write rate-limiter (handled in app.js)
// because it is a single request regardless of row count.
router.post('/:app/form/:name/bulk', async (req, res, next) => {
  const { app, name } = req.params;
  const { rows = [] } = req.body;
  if (!Array.isArray(rows) || rows.length === 0) {
    return res.status(400).json({ status: false, error: { errMessage: 'rows must be a non-empty array' } });
  }
  const client = await getClient(app);
  try {
    await client.query('BEGIN');
    const { tableName, pkCol } = await getMasterTablePK(app, name);
    const physCols = await getPhysicalColumns(app, tableName);
    physCols.dbtype = (resolveApp(app).dbtype || 'postgres').toLowerCase();
    const schemaFields = await getSchemaFields(app, name);
    const imageFieldNames = new Set(schemaFields.filter(f => f.modeOfEntry === 'Image').map(f => f.name.toLowerCase()));
    const hasTsid = physCols.has('tsid');
    const SKIP = new Set([pkCol, 'recid', 'tsid', 'createdon', 'updateon', 'createdby', 'updateby', 'username']);
    const user = req.user?.username || req.user?.email || 'user';

    // Determine column set from first row — must be consistent across all rows
    const firstRow = rows[0];
    const scalarCols = Object.keys(firstRow).filter(k =>
      !Array.isArray(firstRow[k]) &&
      physCols.has(k.toLowerCase()) &&
      !SKIP.has(k.toLowerCase()) &&
      !imageFieldNames.has(k.toLowerCase()) &&
      firstRow[k] !== undefined
    );
    if (!scalarCols.length) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(400).json({ status: false, error: { errMessage: 'No saveable fields found in payload.' } });
    }

    const colNames  = scalarCols.map(c => `"${c}"`).join(', ');
    const extraCols = hasTsid ? ', "tsid"' : '';
    const ids = [];

    // Insert rows in chunks of 200 to keep param count manageable
    const CHUNK = 200;
    for (let ci = 0; ci < rows.length; ci += CHUNK) {
      const chunk = rows.slice(ci, ci + CHUNK);
      // Build multi-row VALUES
      const valueSets = [];
      const params    = [];
      let   pIdx      = 1;
      for (const row of chunk) {
        const vals = scalarCols.map(c => {
          const raw = row[c] ?? null;
          const dataType = physCols.types?.get(c.toLowerCase());
          return dataType ? coerceForColumn(raw, dataType, physCols.dbtype) : raw;
        });
        const placeholders = scalarCols.map(() => `$${pIdx++}`);
        const extraPlaceholder = hasTsid ? `, $${pIdx++}` : '';
        const usrPlaceholder = `$${pIdx++}`;
        valueSets.push(`(${placeholders.join(', ')}${extraPlaceholder}, ${usrPlaceholder}, ${usrPlaceholder}, NOW(), ${usrPlaceholder}, NOW())`);
        params.push(...vals);
        if (hasTsid) params.push(name);
        params.push(user);
      }
      const sql = `INSERT INTO "${tableName}" (${colNames}${extraCols}, username, createdby, createdon, updateby, updateon)
                   VALUES ${valueSets.join(',\n')}
                   RETURNING "${pkCol}" AS id`;
      const { rows: inserted } = await client.query(sql, params);
      ids.push(...inserted.map(r => r.id));
    }

    await client.query('COMMIT');
    res.status(201).json({ status: true, data: { inserted: ids.length, ids }, error: null });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[POST form/:name/bulk]', err.message);
    res.status(200).json({ status: false, error: { errMessage: err.message } });
  } finally {
    client.release();
  }
});
router.put('/:app/form/:name', async (req, res, next) => {
  const { app, name } = req.params;
  const { data = {} } = req.body;
  const client = await getClient(app);
  let physCols;
  try {
    await client.query('BEGIN');

    const { tableName, pkCol } = await getMasterTablePK(app, name);
    physCols = await getPhysicalColumns(app, tableName);
    physCols.dbtype = (resolveApp(app).dbtype || 'postgres').toLowerCase();

    const recid = data.recid ?? data[pkCol];
    if (!recid) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(400).json({ status: false, error: { errMessage: 'recid is required for update.' } });
    }

    // Process Image-mode fields: base64 data-URL → save to disk → replace with path
    const putSchemaFields = await getSchemaFields(app, name);
    processImageFields(data, putSchemaFields, app, name, recid);

    // ── mapfield protection ───────────────────────────────────────────────────
    // Fields marked mapfield:true in the form designer are updated ONLY via
    // sdMap arithmetic (add/subtract/replace). A direct form save must NOT
    // overwrite them with the stale value the user loaded — that would erase
    // any sdMap updates that happened between load and save (lost-update race).
    // Example: css1 loaded minusqty=0, admin's POS sdMap set minusqty=1,
    //          css1 saves → without this guard minusqty would revert to 0.
    const mapFieldNames = new Set(
      putSchemaFields
        .filter(f => f.mapfield === true)
        .map(f => (f.name || '').toLowerCase())
    );

    const SKIP = new Set([pkCol, 'recid', 'tsid', 'createdon', 'createdby', 'username', 'updateby', 'updateon']);
    const scalarCols = Object.keys(data).filter(k =>
      !Array.isArray(data[k]) &&
      physCols.has(k.toLowerCase()) &&
      !SKIP.has(k.toLowerCase()) &&
      !mapFieldNames.has(k.toLowerCase()) &&   // ← skip mapfield columns
      data[k] !== undefined
    );

    if (!scalarCols.length) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(400).json({ status: false, error: { errMessage: 'No saveable fields found in payload.' } });
    }

    const user       = req.user?.username || req.user?.email || 'user';
    const setClauses = scalarCols.map((c, i) => '"' + c + '" = $' + (i + 1)).join(', ');
    const colValues  = scalarCols.map(c => {
      const raw      = data[c] ?? null;
      const dataType = physCols.types?.get(c.toLowerCase());
      return dataType ? coerceForColumn(raw, dataType, physCols.dbtype) : raw;
    });

    const { rowCount } = await client.query(
      `UPDATE "${tableName}"
          SET ${setClauses}, updateby = $${scalarCols.length + 1}, updateon = NOW()
        WHERE "${pkCol}" = $${scalarCols.length + 2}`,
      [...colValues, user, recid]
    );

    if (!rowCount) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(404).json({ status: false, error: { errMessage: 'Record not found.' } });
    }

    // ── Fetch original record BEFORE grid update (needed for sdPost deletedList) ─
    const schemaPut = JSON.parse((await appQuery(app, 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [name.trim()])
      .then(r => r.rows[0]?.datafile)) || '{}');
    const sdPostsPut = schemaPut.sdPost ?? [];

    // Fetch original grid rows for each grid DC (to compute deleted rows after update)
    let originalGridData = {};
    if (sdPostsPut.length) {
      const { rows: gridDocsPut } = await appQuery(app,
        'SELECT name, tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true', [name.trim()]
      );
      for (const gd of gridDocsPut) {
        const gt = gd.tablename.trim();
        const { rows: origRows } = await appQuery(app,
          'SELECT * FROM "' + gt + '" WHERE "' + tableName + 'id" = $1 ORDER BY table_row NULLS LAST', [recid]
        ).catch(() => ({ rows: [] }));
        originalGridData[gt] = origRows;
      }
    }

    // Save all grid sub-tables on the same transaction client
    const gridKeys = Object.keys(data).filter(k => Array.isArray(data[k]));
    for (const gridTable of gridKeys) {
      await saveGridRows(app, gridTable, pkCol, recid, data[gridTable], client, name);
    }

    // ── sdPost UPDATE: all posts run atomically — any failure rolls back EVERYTHING ─
    // executeSDPostsUpdateInTx handles UPDATE/DELETE of existing target records
    // AND INSERT for new ones, all inside coordinated transactions.
    if (sdPostsPut.length) {
      const savedData = { ...data, recid, id: recid };
      for (const [gt, rows] of Object.entries(originalGridData)) savedData[gt] = data[gt] ?? rows;
      const user    = req.user?.username || req.user?.email || 'user';
      const srcPage = name.trim();
      await executeSDPostsUpdateInTx(app, client, sdPostsPut, savedData, user, srcPage, data, originalGridData, recid);
    }

    // ── sdMap: run inside transaction — errors roll back the whole save ─────────
    if (req.body.sdMaps?.length && req.body.sdRows?.length) {
      await executeSDMapInTx(
        app,
        req.body.sdMaps,
        req.body.sdRows,
        req.body.sdOldRows || [],
        'update'
      );
    }

    await client.query('COMMIT');
    res.json({ status: true, data: { id: recid, recid }, error: null });
  } catch (err) {
    await client.query('ROLLBACK');

    let enrichedMessage = err.message;
    if (err.code === '22001' && typeof data === 'object' && data !== null) {
      try {
        const varcharRe = /^character varying\((\d+)\)$/i;
        for (const col of Object.keys(data)) {
          const val = data[col];
          if (typeof val !== 'string') continue;
          const dbType = physCols.types?.get(col.toLowerCase()) || '';
          const m = varcharRe.exec(dbType);
          if (m) {
            const maxLen = parseInt(m[1], 10);
            if (val.length > maxLen) {
              enrichedMessage = `Field "${col}" value too long: ${val.length} chars (max ${maxLen}). ${err.message}`;
              break;
            }
          }
        }
      } catch (_) { /* ignore */ }
    }

    console.error('[PUT form/:name]', enrichedMessage, {
      detail:     err.detail,
      hint:       err.hint,
      where:      err.where,
      column:     err.column,
      table:      err.table,
      constraint: err.constraint,
      code:       err.code,
    });
    res.status(200).json({
      status: false,
      error: {
        errMessage: enrichedMessage,
        detail:     err.detail     || null,
        hint:       err.hint       || null,
        where:      err.where      || null,
        column:     err.column     || null,
        table:      err.table      || null,
        constraint: err.constraint || null,
        code:       err.code       || null,
      }
    });
  } finally {
    client.release();
  }
});

// ── GET /api/app-users/:app/form/:name/:id — fetch one record ─────────────────
router.get('/:app/form/:name/:id', async (req, res, next) => {
  try {
    const { app, name, id } = req.params;
    const { tableName, pkCol } = await getMasterTablePK(app, name);

    const { rows } = await appQuery(app,
      `SELECT * FROM "${tableName}" WHERE "${pkCol}" = $1 LIMIT 1`,
      [id]
    );
    if (!rows[0]) return res.status(404).json({ status: false, error: { errMessage: 'Record not found.' } });

    // Also fetch related grid document rows
    const { rows: gridDocs } = await appQuery(app,
      `SELECT name, tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true`,
      [name.trim()]
    );
    const record = { ...rows[0] };
    for (const gd of gridDocs) {
      const gridTable = gd.tablename.trim();
      const fkCol     = `${tableName}id`;
      const { rows: gridRows } = await appQuery(app,
        `SELECT * FROM "${gridTable}" WHERE "${fkCol}" = $1 ORDER BY table_row NULLS LAST`,
        [id]
      ).catch(() => ({ rows: [] }));
      record[gridTable] = gridRows;
    }

    // ── Resolve Select+isReference FK fields from cssforms datafile JSON ──
    try {
      const dbt = resolveDbType(app)
      const isOracle = dbt === 'oracle'
      // Get schema JSON from cssforms
      const schemaSql = isOracle
        ? `SELECT DATAFILE FROM CSSFORMS WHERE UPPER(TRIM(NAME))=UPPER(:b1) AND ROWNUM<=1`
        : `SELECT datafile FROM cssforms WHERE TRIM(name)=$1 LIMIT 1`
      const { rows: schemaRows } = await appQuery(app, schemaSql, [name.trim()])
      if (schemaRows.length) {
        const rawSchema = schemaRows[0].datafile || schemaRows[0].DATAFILE
        const schema = typeof rawSchema === 'string' ? JSON.parse(rawSchema) : rawSchema
        const allFields = (schema.documents || []).flatMap(d => d.fields || [])
        // Get only Select+isReference fields with SQL
        const selectFields = allFields.filter(f =>
          f.modeOfEntry === 'Select' && f.isReference && f.sql?.sql?.trim() && f.sql?.sourceField
        )
        console.log('[FK selectFields]', selectFields.map(f => f.name + '/' + (f.sql?.sourceField||'?')))
        // Helper to resolve a single FK value
        const resolveFK = async (sql, sourceField, raw) => {
          const ph = isOracle ? ':b1' : '$1'
          const lim = isOracle ? 'AND ROWNUM<=1' : 'LIMIT 1'
          const hasJoin = /\bJOIN\b/i.test(sql) || /\bFROM\b.+,/i.test(sql) || /\bFROM\s*\(/i.test(sql)
          console.log('[resolveFK]', sourceField, 'hasJoin=', hasJoin, 'sql[:30]=', sql.slice(0,30))
          // Try simple lookup first (no JOIN, no alias)
          const colMatch = sql.match(/SELECT\s+(.+?)\s+FROM\s+(\w+)/i)
          if (!hasJoin && !colMatch) return null
          let lookupSql
          if (!hasJoin) {
            const cols = colMatch[1].split(',').map(c => {
              const t = c.trim().split(/\s+/)[0]
              const d = t.indexOf('.'); return d !== -1 ? t.slice(d+1) : t
            }).filter(c => /^\w+$/.test(c))
            const tbl = colMatch[2]
            if (!tbl || !cols.length) return null
            const inlineVal = typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw))
              ? Number(raw)
              : `'${String(raw).replace(/'/g, "''")}'`
            const lim2 = isOracle ? 'AND ROWNUM<=1' : 'LIMIT 1'
            lookupSql = `SELECT ${cols.join(',')} FROM ${tbl} WHERE ${sourceField}=${inlineVal} ${lim2}`
          } else {
            // Complex SQL with JOIN
            const cleanSql = sql.trim().replace(/;+$/, '')
            const hasBindParams = /:[a-zA-Z_]\w*|\$\d+/i.test(cleanSql)

            if (hasBindParams) {
              // SQL has params — build simple lookup from source table only
              // Find which table alias owns the sourceField
              // e.g. "a1.stylenumid" → alias "a1" → find table for a1 in FROM clause
              const sfAliasMatch = cleanSql.match(new RegExp('(\\w+)\\.' + sourceField + '\\b', 'i'))
              const sfAlias = sfAliasMatch ? sfAliasMatch[1] : null

              // Parse FROM clause to find tables with aliases
              // Handle case where FROM is a subquery — find first real table in full SQL
              const fromMatch = cleanSql.match(/\bFROM\b(.+?)(?:\bWHERE\b|\bGROUP\b|\bORDER\b|$)/is)
              let fromClause = fromMatch ? fromMatch[1].trim() : ''
              // If FROM starts with '(' it's a subquery — find first table in entire SQL
              if (fromClause.startsWith('(')) {
                const allFroms = [...cleanSql.matchAll(/\bFROM\b\s+(\w+)\s+(\w+)/gi)]
                fromClause = allFroms.map(m => `${m[1]} ${m[2]}`).join(',')
              }
              const tableMap = {}
              fromClause.split(',').forEach(part => {
                const m = part.trim().match(/^(\w+)(?:\s+(?:AS\s+)?(\w+))?/i)
                if (m) {
                  const tbl = m[1]; const alias = m[2] || m[1]
                  tableMap[alias.toLowerCase()] = tbl
                  tableMap[tbl.toLowerCase()] = tbl
                }
              })

              // Find source table using alias
              const srcTbl = sfAlias
                ? (tableMap[sfAlias.toLowerCase()] ?? sfAlias)
                : Object.values(tableMap)[0]

              console.log('[FK param SQL]', sourceField, 'sfAlias=', sfAlias, 'srcTbl=', srcTbl, 'raw=', raw)
              if (!srcTbl) return null

              // Find label column from outermost SELECT
              const outerSelectPart = cleanSql.match(/^SELECT\s+(.*?)\s+FROM/is)?.[1]
                ?? cleanSql.match(/SELECT\s+(.+?)\s+FROM/is)?.[1] ?? ''
              const selCols = outerSelectPart.replace(/^\s*DISTINCT\s+/i, '').split(',').map(c => {
                const t = c.trim().split(/\s+/)[0]
                const d = t.indexOf('.'); return (d !== -1 ? t.slice(d+1) : t).replace(/[^a-zA-Z0-9_]/g, '')
              }).filter(c => c && /^\w+$/.test(c))
              const labelCol = selCols.find(c => c.toUpperCase() !== sourceField.toUpperCase()) ?? selCols[0] ?? sourceField
              console.log('[FK param SQL labelCol]', sourceField, 'srcTbl=', srcTbl, 'labelCol=', labelCol)

              const inlineVal = typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw))
                ? Number(raw) : `'${String(raw).replace(/'/g, "''")}'`
              const lim2 = isOracle ? 'AND ROWNUM<=1' : 'LIMIT 1'
              lookupSql = `SELECT ${sourceField},${labelCol} FROM ${srcTbl} WHERE ${sourceField}=${inlineVal} ${lim2}`
            } else {
              // No params — wrap as subquery with inline value filter
              const sfWhere = isOracle ? sourceField : sourceField.toLowerCase()
              const inlineVal = typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw))
                ? Number(raw) : `'${String(raw).replace(/'/g, "''")}'`
              const lim2 = isOracle ? 'AND ROWNUM<=1' : 'LIMIT 1'
              lookupSql = `SELECT * FROM (${cleanSql}) _sub_ WHERE ${sfWhere}=${inlineVal} ${lim2}`
            }
          }
          const { rows: optRows } = await appQuery(app, lookupSql, []).catch(() => ({ rows: [] }))
          if (!optRows.length) return null
          const r = optRows[0]
          const keys = Object.keys(r)
          // Find value column (sourceField match)
          const valKey = keys.find(k => k.toUpperCase() === sourceField.toUpperCase()) ?? keys[0]
          // Find label column (first non-value column)
          const lblKey = keys.find(k => k.toUpperCase() !== sourceField.toUpperCase()) ?? keys[1] ?? keys[0]
          const extra = {}
          keys.forEach(k => { extra[k.toUpperCase()] = r[k]; extra[k] = r[k] })
          return { value: r[valKey], label: String(r[lblKey] ?? r[valKey] ?? ''), ...extra }
        }

        const isRawFK = v => v !== null && v !== undefined && v !== '' &&
          typeof v !== 'object' &&
          (typeof v === 'number' || (typeof v === 'string' && /^\d{8,}$/.test(String(v))))

        // Resolve header fields
        for (const fd of selectFields) {
          const fieldName = String(fd.name || '').trim().toLowerCase()
          const sql = String(fd.sql.sql || '').trim()
          const sourceField = String(fd.sql.sourceField || '').trim().toUpperCase()
          if (!fieldName || !sql || !sourceField) continue
          const raw = record[fieldName]
          const _isRaw = isRawFK(raw)
          if (fieldName === 'pono') console.log('[pono debug]', JSON.stringify(raw), 'isRawFK=', _isRaw, 'len=', String(raw??'').length)
          console.log('[FK check]', fieldName, 'raw=', raw, 'type=', typeof raw)
          if (!_isRaw) continue
          try {
            const opt = await resolveFK(sql, sourceField, raw)
            if (opt) record[fieldName] = opt
          } catch (e2) { console.warn('[FK resolve header]', fieldName, e2.message) }
        }

        // Resolve grid rows for all asGrid documents
        const gridDocs2 = (schema.documents || []).filter(d => d.asGrid)
        for (const gd of gridDocs2) {
          const gridFields = (gd.fields || []).filter(f =>
            f.modeOfEntry === 'Select' && f.isReference && f.sql?.sql?.trim() && f.sql?.sourceField
          )
          const gridTable = (gd.tableName || gd.name || '').trim().toLowerCase()
          const gridRows = record[gridTable]
          if (!gridFields.length) continue
          if (!Array.isArray(gridRows)) continue
          for (let ri = 0; ri < gridRows.length; ri++) {
            const row = { ...gridRows[ri] }
            for (const fd of gridFields) {
              const fieldName = String(fd.name || '').trim().toLowerCase()
              const sql = String(fd.sql.sql || '').trim()
              const sourceField = String(fd.sql.sourceField || '').trim().toUpperCase()
              if (!fieldName || !sql || !sourceField) continue
              const raw = row[fieldName]
              if (!isRawFK(raw)) continue
              try {
                const opt = await resolveFK(sql, sourceField, raw)
                if (opt) row[fieldName] = opt
              } catch (e2) { /* skip */ }
            }
            gridRows[ri] = row
          }
        }
      }
    } catch (fkErr) {
      console.warn('[form GET] FK resolve warn:', fkErr.message)
    }

    res.json({ status: true, data: record });
  } catch (err) {
    console.error('[GET form/:name/:id]', err.message);
    res.status(500).json({ status: false, error: { errMessage: err.message } });
  }
});

// ── POST /api/app-users/:app/form/:name/find — search / list records ──────────
// Body: { param: { fieldName: value, ... } }
// Values with % are treated as ILIKE, others as exact match.
router.post('/:app/form/:name/find', async (req, res, next) => {
  try {
    const { app, name } = req.params;
    const param = req.body?.param ?? {};
    const { tableName } = await getMasterTablePK(app, name);

    const conditions = [];
    const values     = [];
    let   idx        = 1;

    for (const [col, val] of Object.entries(param)) {
      if (val === null || val === undefined || val === '') continue;
      if (typeof val === 'string' && val.includes('%')) {
        conditions.push(`"${col}" ILIKE $${idx++}`)
      } else {
        conditions.push(`"${col}" = $${idx++}`)
      }
      values.push(val);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await appQuery(app,
      `SELECT * FROM "${tableName}" ${where} ORDER BY 1 DESC LIMIT 200`,
      values
    );

    res.json({ status: true, data: rows });
  } catch (err) {
    console.error('[POST form/:name/find]', err.message);
    res.status(500).json({ status: false, error: { errMessage: err.message } });
  }
});

// ── DELETE /api/app-users/:app/form/:name/:id — delete record ─────────────────
// Deletes child grid rows first (FK constraint), then master — all in one transaction.
router.delete('/:app/form/:name/:id', async (req, res, next) => {
  const { app, name, id } = req.params;
  const client = await getClient(app);
  try {
    await client.query('BEGIN');

    const { tableName, pkCol } = await getMasterTablePK(app, name);

    // Fetch all grid (child) tables for this form
    const { rows: gridDocs } = await client.query(
      `SELECT tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true`,
      [name.trim()]
    );

    // Delete child rows first to satisfy FK constraints
    for (const gd of gridDocs) {
      const gridTable = gd.tablename.trim();
      const fkCol     = `${tableName}id`;
      await client.query(`DELETE FROM "${gridTable}" WHERE "${fkCol}" = $1`, [id]);
    }

    // Now delete the master record
    const { rowCount } = await client.query(
      `DELETE FROM "${tableName}" WHERE "${pkCol}" = $1`,
      [id]
    );
    if (!rowCount) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(404).json({ status: false, error: { errMessage: 'Record not found.' } });
    }

    // ── sdPost: delete linked records in target apps ──────────────────────────
    const schemaDel = JSON.parse((await appQuery(app, 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [name.trim()])
      .then(r => r.rows[0]?.datafile)) || '{}');
    const sdPostsDel = schemaDel.sdPost ?? [];
    if (sdPostsDel.length) {
      const user = req.user?.username || req.user?.email || 'user';
      for (const post of sdPostsDel) {
        if (!(post.appName || '').trim()) post.appName = app;   // empty → current app
        const { appName: targetApp, targetPage, sourcePage: postSrcPage } = post;
        if (!targetApp || !targetPage) continue;
        try {
          const { tableName: tTbl, pkCol: tPk } = await getMasterTablePK(targetApp, targetPage);
          const tPhysCols = await getPhysicalColumns(targetApp, tTbl);
          tPhysCols.dbtype = (resolveApp(targetApp).dbtype || 'postgres').toLowerCase();

          // Load source grid rows so we can find each target record by its sourceid
          const srcPage = (postSrcPage || name).trim();
          let sourceIds = [];
          if (post.basedOn && post.basedOn !== 'dc1') {
            // Grid-based post — find all target records linked to any of the source grid rows
            // We stored sourceid = grid row PK at insert time
            // Get those grid row PKs from the source table
            const { rows: srcSchemaRows } = await appQuery(app, 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [srcPage]);
            if (srcSchemaRows.length) {
              const srcForm = JSON.parse(srcSchemaRows[0].datafile || '{}');
              const basedOnDoc = (srcForm.documents || []).find(d => d.name === post.basedOn);
              if (basedOnDoc) {
                const gridTbl = basedOnDoc.tableName;
                const gridPk  = gridTbl + 'id';
                const { rows: gridRows } = await appQuery(app,
                  'SELECT "' + gridPk + '" FROM "' + gridTbl + '" WHERE "' + tableName + 'id" = $1',
                  [id]
                );
                sourceIds = gridRows.map(r => String(r[gridPk]));
              }
            }
          } else {
            // Header-based post — target sourceid = source record id
            sourceIds = [String(id)];
          }

          if (!sourceIds.length) continue;

          for (const sid of sourceIds) {
            // Build lookup with optional sourcepage
            let delLookupSql = 'SELECT "' + tPk + '" FROM "' + tTbl + '" WHERE sourceid = $1';
            let delLookupVals = [sid];
            if (tPhysCols.has('sourcepage')) {
              delLookupSql += ' AND TRIM(sourcepage) = $2';
              delLookupVals.push(srcPage);
            }
            const { rows: targRows } = await appQuery(targetApp, delLookupSql, delLookupVals);

            for (const tr of targRows) {
              const tId = tr[tPk];
              const targetClient = await getClient(targetApp);
              try {
                // Cascade DELETE to target's own sdPost chain (e.g. acctr → apptr)
                console.log('[DELETE cascade] targetPage=', targetPage, 'tId=', tId, 'tPk=', tPk);
                await cascadeDeleteSDPost(targetApp, targetPage, tId, tPk, targetClient, user);
                // Delete target grid rows first
                const { rows: tGridDocs } = await targetClient.query(
                  'SELECT tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true',
                  [targetPage.trim()]
                );
                for (const tgd of tGridDocs) {
                  const tGridTbl = tgd.tablename.trim();
                  await targetClient.query('DELETE FROM "' + tGridTbl + '" WHERE "' + tTbl + 'id" = $1', [tId]);
                }
                await targetClient.query('DELETE FROM "' + tTbl + '" WHERE "' + tPk + '" = $1', [tId]);
              } finally {
                targetClient.release();
              }
            }
          }
        } catch (delErr) {
          console.error('[sdPost DELETE:' + post.postName + ']', delErr.message);
          // Log but don't block source delete
        }
      }
    }

    await client.query('COMMIT');
    res.json({ status: true });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[DELETE form/:name/:id]', err.message);
    res.status(500).json({ status: false, error: { errMessage: err.message } });
  } finally {
    client.release();
  }
});



// ── parsePost — mirror of Oracle #parsePost ──────────────────────────────────
// Builds a list of target-form data objects from one sdPost config entry.
// Called within the same DB transaction as the source record save.
//
// post:       one sdPost config entry (postName, basedOn, targetPage, appName, maps, postControl)
// sourceData: fully saved source record (header scalars + grid arrays keyed by tableName)
// user:       username to stamp on created records
// Returns array of { targetData, targetApp, targetPage } ready for insertion.


// ── executeSDPostsUpdateInTx ──────────────────────────────────────────────────
// Atomic UPDATE-mode sdPost executor.
// Handles INSERT/UPDATE/DELETE of target records across all post entries.
// All target apps get their own pooled client with BEGIN; any failure
// rolls back all targets AND throws so the source transaction rolls back.
async function executeSDPostsUpdateInTx(sourceApp, sourceClient, sdPosts, savedData, user, srcPage, data, originalGridData, recid) {
  if (!sdPosts.length) return;

  const targetClients = new Map(); // appKey → pg.Client (with BEGIN)

  const getTargetClient = async (targetApp) => {
    if (targetApp === sourceApp) return sourceClient;
    if (targetClients.has(targetApp)) return targetClients.get(targetApp);
    // Use getClient() — handles PG, MSSQL, Oracle, MySQL via the multi-DB adapter
    const tc = await getClient(targetApp);
    await tc.query('BEGIN');
    targetClients.set(targetApp, tc);
    return tc;
  };

  const rollbackAll = async (err) => {
    for (const [tApp, tc] of targetClients) {
      try { await tc.query('ROLLBACK'); } catch (e) { console.error('[sdPost PUT ROLLBACK ' + tApp + ']', e.message); }
      tc.release();
    }
    targetClients.clear();
    throw err;
  };

  try {
    for (const post of sdPosts) {
      try {
        if (!(post.appName || '').trim()) post.appName = sourceApp;
        const targetApp = post.appName.trim() || sourceApp;
        const postResults = await parsePost(post, savedData, user, sourceApp);

        // Resolve basedOn → sourceIdList + deletedList
        const { rows: srcDocRows } = await appQuery(sourceApp,
          'SELECT name, tablename, asgrid FROM cssdocuments WHERE TRIM(tscreen) = $1 AND name = $2 LIMIT 1',
          [srcPage, post.basedOn]
        );
        const basedOnDoc    = srcDocRows[0];
        const basedOnTbl    = basedOnDoc?.tablename?.trim();
        const basedOnPk     = basedOnTbl ? basedOnTbl + 'id' : null;
        const basedOnIsGrid = basedOnDoc?.asgrid;

        let sourceIdList = [];
        let deletedList  = [];
        if (basedOnIsGrid && basedOnTbl) {
          const currentRows = data[basedOnTbl] ?? [];
          sourceIdList = currentRows.map(r => r[basedOnPk] ?? r[basedOnPk?.toUpperCase()]).filter(Boolean).map(String);
          const origPks = (originalGridData[basedOnTbl] ?? []).map(r => String(r[basedOnPk]));
          deletedList = origPks.filter(id => !sourceIdList.includes(id));
        } else {
          sourceIdList = [String(recid)];
        }

        const { tableName: tTbl, pkCol: tPk } = await getMasterTablePK(targetApp, post.targetPage);
        const tPhysCols  = await getPhysicalColumns(targetApp, tTbl);
        const hasMpName  = tPhysCols.has('mapname');
        const hasPostName = tPhysCols.has('postname');
        const hasSrcPage  = tPhysCols.has('sourcepage');

        const findTarget = async (sid) => {
          // Use the targetClient (already in the target transaction with correct search_path)
          // rather than appQuery which opens a separate connection outside the transaction.
          // This ensures cross-app MSSQL/Oracle targets use the correct schema/connection.
          const tc = await getTargetClient(targetApp);
          let sql = 'SELECT * FROM "' + tTbl + '" WHERE sourceid = $1';
          let vals = [sid]; let idx = 2;
          if (hasMpName)   { sql += ' AND TRIM(mapname) = $'  + idx++; vals.push(srcPage); }
          if (hasPostName) { sql += ' AND TRIM(postname) = $' + idx++; vals.push(post.postName); }
          sql += ' LIMIT 1';
          const { rows } = await tc.query(sql, vals);
          return rows[0] ?? null;
        };
        for (const sourceId of sourceIdList) {
          const resultPostData = postResults.find(p => String(p.targetData.sourceid) === sourceId);
          const oldTargetRow   = await findTarget(sourceId);
          if (resultPostData) {
            const { targetData } = resultPostData;
            if (hasMpName)   targetData.mapname    = srcPage;
            if (hasPostName) targetData.postname   = post.postName;
            if (hasSrcPage)  targetData.sourcepage = srcPage;
            const tc = await getTargetClient(targetApp);
            if (oldTargetRow) {
              const existId   = oldTargetRow[tPk];
              const SKIP_UP   = new Set([tPk, 'recid', 'createdon', 'createdby', 'username', 'tsid', 'updateby', 'updateon']);
              const updCols   = Object.keys(targetData).filter(k =>
                !Array.isArray(targetData[k]) && tPhysCols.has(k.toLowerCase()) && !SKIP_UP.has(k.toLowerCase())
              );
              const updVals   = updCols.map(c => coerceForColumn(targetData[c] ?? null, tPhysCols.types?.get(c.toLowerCase()), tPhysCols.dbtype));
              const setClauses = updCols.map((c, i) => '"' + c + '" = $' + (i + 1)).join(', ');
              await tc.query(
                'UPDATE "' + tTbl + '" SET ' + setClauses + ', updateby = $' + (updCols.length + 1) + ', updateon = NOW() WHERE "' + tPk + '" = $' + (updCols.length + 2),
                [...updVals, user, existId]
              );
              for (const gt of Object.keys(targetData).filter(k => Array.isArray(targetData[k]))) {
                await saveGridRows(targetApp, gt, tPk, existId, targetData[gt], tc, null);
              }
              // Cascade: propagate update to target's own sdPost chain (e.g. acctr → apptr)
              await cascadeSDPost(targetApp, post.targetPage, targetData, existId, tPk, tc, user, 'update');
            } else {
              await saveFormData(targetApp, post.targetPage, targetData, tc, user);
            }
          } else if (oldTargetRow) {
            const existId = oldTargetRow[tPk];
            const tc = await getTargetClient(targetApp);
            // Cascade DELETE to target's own sdPost chain before deleting
            await cascadeDeleteSDPost(targetApp, post.targetPage, existId, tPk, tc, user);
            const { rows: tGridDocs } = await tc.query(
              'SELECT tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true', [post.targetPage.trim()]
            );
            for (const tgd of tGridDocs) {
              await tc.query('DELETE FROM "' + tgd.tablename.trim() + '" WHERE "' + tTbl + 'id" = $1', [existId]);
            }
            await tc.query('DELETE FROM "' + tTbl + '" WHERE "' + tPk + '" = $1', [existId]);
          }
        }

        // ── DELETE target rows for removed source grid rows ───────────────
        for (const deletedId of deletedList) {
          const oldTargetRow = await findTarget(deletedId);
          if (!oldTargetRow) continue;
          const existId = oldTargetRow[tPk];
          const tc = await getTargetClient(targetApp);
          // Cascade DELETE to target's own sdPost chain before deleting
          await cascadeDeleteSDPost(targetApp, post.targetPage, existId, tPk, tc, user);
          const { rows: tGridDocs } = await tc.query(
            'SELECT tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true', [post.targetPage.trim()]
          );
          for (const tgd of tGridDocs) {
            await tc.query('DELETE FROM "' + tgd.tablename.trim() + '" WHERE "' + tTbl + 'id" = $1', [existId]);
          }
          await tc.query('DELETE FROM "' + tTbl + '" WHERE "' + tPk + '" = $1', [existId]);
        }

      } catch (postErr) {
        console.error('[sdPost PUT:' + post.postName + '] ERROR — rolling back all:', postErr.message);
        await rollbackAll(new Error('[' + post.postName + '] ' + postErr.message));
      }
    }

    // All posts succeeded → commit cross-app targets
    for (const [tApp, tc] of [...targetClients]) {
      try {
        await tc.query('COMMIT');
      } catch (commitErr) {
        await rollbackAll(new Error('[sdPost PUT COMMIT ' + tApp + '] ' + commitErr.message));
      } finally {
        tc.release();
        targetClients.delete(tApp);
      }
    }
  } finally {
    for (const [, tc] of targetClients) { try { tc.release(); } catch {} }
    targetClients.clear();
  }
}

// ── executeSDPostsInTx ─────────────────────────────────────────────────────────
// Runs ALL sdPost entries atomically.
//
// Problem with the old approach:
//   Each post opened its own connection → its own transaction.
//   Post1 (Customer) committed, Post2 (Stock Minus trigger fires RAISE EXCEPTION),
//   Post3 (Return Stock) → Post2 and Post3 rolled back BUT Post1 already committed.
//   Main record also already committed. Result: data inconsistency.
//
// New approach — two-phase commit across all target apps:
//   Phase 1: Open a client for each UNIQUE target app, BEGIN on each.
//             Run all inserts/updates. If ANY fails → ROLLBACK all targets,
//             then throw so the source transaction also rolls back.
//   Phase 2: All targets succeeded → COMMIT all targets, then let the
//             source caller COMMIT the main record.
//
// Same-app posts: reuse sourceClient (already in the source transaction)
//   so they are covered by the source ROLLBACK automatically.
//
async function executeSDPostsInTx(sourceApp, sourceClient, sdPosts, savedData, user) {
  if (!sdPosts.length) return;

  // Pool of target clients: appKey → client (with BEGIN already issued)
  const targetClients = new Map(); // appKey → pg.Client

  const getTargetClient = async (targetApp) => {
    // Same app → reuse the source transaction client (no separate BEGIN needed)
    if (targetApp === sourceApp) return sourceClient;
    if (targetClients.has(targetApp)) return targetClients.get(targetApp);
    // Use getClient() — handles PG, MSSQL, Oracle, MySQL via the multi-DB adapter
    const tc = await getClient(targetApp);
    await tc.query('BEGIN');
    targetClients.set(targetApp, tc);
    return tc;
  };

  const rollbackAll = async (err) => {
    for (const [tApp, tc] of targetClients) {
      try { await tc.query('ROLLBACK'); } catch (e) { console.error('[sdPost ROLLBACK ' + tApp + ']', e.message); }
      tc.release();
    }
    targetClients.clear();
    throw err;
  };

  try {
    for (const post of sdPosts) {
      try {
        if (!(post.appName || '').trim()) post.appName = sourceApp;
        const targetApp = post.appName.trim() || sourceApp;
        const postResults = await parsePost(post, savedData, user, sourceApp);

        for (const { targetData, targetApp: ta, targetPage } of postResults) {
          const tc = await getTargetClient(ta || targetApp);
          await saveFormData(ta || targetApp, targetPage, targetData, tc, user);
        }
      } catch (postErr) {
        console.error('[sdPost:' + post.postName + '] ERROR — rolling back all targets:', postErr.message);
        await rollbackAll(new Error('[' + post.postName + '] ' + postErr.message));
      }
    }

    // Phase 2: all posts succeeded → commit cross-app targets
    // (source transaction is committed by the caller after this returns)
    for (const [tApp, tc] of targetClients) {
      try { await tc.query('COMMIT'); }
      catch (commitErr) {
        // Commit failed on one target — rollback remaining targets and throw
        for (const [app2, tc2] of targetClients) {
          if (app2 !== tApp) {
            try { await tc2.query('ROLLBACK'); } catch {}
            tc2.release();
          }
        }
        tc.release();
        targetClients.clear();
        throw new Error('[sdPost COMMIT ' + tApp + '] ' + commitErr.message);
      } finally {
        if (targetClients.has(tApp)) {
          targetClients.get(tApp).release();
          targetClients.delete(tApp);
        }
      }
    }
  } finally {
    // Safety: release any remaining clients (e.g. if thrown path missed one)
    for (const [, tc] of targetClients) {
      try { tc.release(); } catch {}
    }
    targetClients.clear();
  }
}

async function parsePost(post, sourceData, user, sourceApp) {
  const { basedOn, targetPage, maps = [], postControl } = post;
  // Empty target App means "post into the current (source) application".
  const targetApp = (post.appName || '').trim() || sourceApp;

  // Load target form schema
  const { rows: schemaRows } = await appQuery(targetApp,
    'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [targetPage.trim()]
  );
  if (!schemaRows.length) throw new Error('[parsePost] target form not found in ' + targetApp + ': "' + targetPage.trim() + '"');
  const tForm = JSON.parse(schemaRows[0].datafile || '{}');
  const tDocs = tForm.documents || [];
  console.log('[parsePost]', post.postName, '→', targetApp + '/' + targetPage.trim(), '| tDocs:', tDocs.map(d => d.name + (d.asGrid?'[grid]':'[hdr]') + ':' + d.tableName));

  const unwrap = v => (v && typeof v === 'object' && 'value' in v) ? v.value : v;

  // Resolve basedOn DC name -> tableName using the SOURCE form schema
  // post.sourcePage is the source form name (e.g. "expjl")
  const sourcePage = (post.sourcePage || '').trim();
  let basedOnTableName = null;
  if (sourcePage) {
    const { rows: srcSchemaRows } = await appQuery(sourceApp,
      'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [sourcePage]
    );
    if (srcSchemaRows.length) {
      const srcForm = JSON.parse(srcSchemaRows[0].datafile || '{}');
      const basedOnDoc = (srcForm.documents || []).find(
        d => d.name === post.basedOn || d.tableName === post.basedOn
      );
      if (basedOnDoc) basedOnTableName = basedOnDoc.tableName;
    }
  }
  // Fallback: scan sourceData for array key matching dc name or resolved tableName
  let basedOnRows = null;
  let basedOnIsGrid = false;
  let basedOnIdKey = null;

  for (const [key, val] of Object.entries(sourceData)) {
    if (!Array.isArray(val)) continue;
    const keyLower = key.toLowerCase();
    if (basedOnTableName && keyLower === basedOnTableName.toLowerCase()) {
      basedOnRows = val; basedOnIsGrid = true; basedOnIdKey = keyLower + 'id'; break;
    }
    if (keyLower === (post.basedOn || '').toLowerCase()) {
      basedOnRows = val; basedOnIsGrid = true; basedOnIdKey = keyLower + 'id'; break;
    }
  }
  // basedOn is header dc — iterate once over sourceData
  if (!basedOnIsGrid) {
    basedOnRows = [sourceData];
  }

  const resultDataList = [];

  for (const bData of basedOnRows) {
    const mapData = basedOnIsGrid ? { ...sourceData, ...bData } : { ...sourceData };

    // Evaluate postControl expression
    // ""/"true"  → always run
    // "false"    → designer explicitly disabled this post → always skip
    // expression → evaluate dynamically against row data
    let allowSave = true;
    if (postControl && postControl.trim()) {
      const ctrl = postControl.trim();
      if (ctrl === 'false') {
        allowSave = false;
      } else if (ctrl !== 'true') {
        try {
          const lowerData = Object.fromEntries(
            Object.entries(mapData).map(([k, v]) => {
              let val = unwrap(v);
              // Coerce string booleans so postControl expressions like
              // "vapproval === true" work correctly when DB stores "true"/"false"
              if (val === 'true')  val = true;
              if (val === 'false') val = false;
              if (val === 'T')     val = true;
              if (val === 'F')     val = false;
              return [k.toLowerCase(), val];
            })
          );
          const fn = new Function(...Object.keys(lowerData), 'return (' + ctrl + ')');
          allowSave = !!fn(...Object.values(lowerData));
        } catch { allowSave = true; }
      }
    }
    if (!allowSave) continue;

    // Build target data structure from maps
    const targetData = {};
    // sourceid: for grid-based post use the row's own PK; for header use the record PK
    if (basedOnIsGrid) {
      // Try basedOnIdKey first (e.g. expensedtlid), then first field ending with 'id'
      const rowPk = unwrap(bData[basedOnIdKey]) ??
        unwrap(bData[Object.keys(bData).find(k => k.toLowerCase().endsWith('id') && k.toLowerCase() !== 'recid')]);
      targetData['sourceid'] = rowPk ?? unwrap(sourceData.recid ?? sourceData.id);
    } else {
      targetData['sourceid'] = unwrap(sourceData.recid ?? sourceData.id);
    }
    targetData['sourcepage'] = (post.sourcePage || '').trim();
    targetData['mapname']    = (post.sourcePage || '').trim();
    targetData['postname']   = post.postName || '';

    for (const mapEntry of maps) {
      const { dcname, rowControl, fields: dcFields = [] } = mapEntry;
      // Find target DC in target form
      const tarDC = tDocs.find(d => d.name === dcname);
      if (!tarDC) {
        console.warn('[parsePost]', post.postName, '| target DC "' + dcname + '" not found in', tDocs.map(d => d.name));
        continue;
      }
      const isGrid = tarDC.asGrid;
      console.log('[parsePost]', post.postName, '| mapping', dcname, isGrid ? '[grid → ' + tarDC.tableName + ']' : '[header]', '| fields:', dcFields.length);

      if (!isGrid) {
        // ── Header (non-grid) target DC: flat field list ─────────────────────
        for (const fm of dcFields) {
          let value = null;
          if (fm.sourceField && fm.sourceField.trim()) {
            value = unwrap(mapData[fm.sourceField]) ?? unwrap(mapData[fm.sourceField.toUpperCase()]) ?? null;
          } else if (fm.defaultValue !== undefined && fm.defaultValue !== null && fm.defaultValue !== '') {
            const dv = String(fm.defaultValue);
            // Evaluate {expression} templates in defaultValue — supports both:
            //   {varname}                  → simple variable lookup from mapData
            //   {tdscontrol === false ? 'Advance' : null}  → full JS expression
            if (dv.includes('{')) {
              const resolved = dv.replace(/\{([^}]+)\}/g, (_m, expr) => {
                const trimmed = expr.trim();
                if (/^\w+$/.test(trimmed)) {
                  // Simple variable name
                  const v = mapData[trimmed] ?? mapData[trimmed.toUpperCase()];
                  return v !== undefined && v !== null ? String(unwrap(v)) : '';
                }
                // JS expression — evaluate with mapData as scope
                try {
                  const keys = Object.keys(mapData).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k));
                  const vals = keys.map(k => unwrap(mapData[k]));
                  // eslint-disable-next-line no-new-func
                  const result = new Function(...keys, '"use strict"; return (' + trimmed + ')')(...vals);
                  return result !== undefined && result !== null ? String(result) : '';
                } catch (e) {
                  console.warn('[parsePost] expr eval error in defaultValue:', trimmed, e?.message);
                  return '';
                }
              });
              // Single {expr} block that resolved to empty → treat as null
              value = (dv.startsWith('{') && dv.endsWith('}') && dv.indexOf('{', 1) === -1 && resolved === '')
                ? null
                : resolved;
            } else {
              value = dv;
            }
          }
          if (fm.targetField) targetData[fm.targetField] = value;
        }
      } else {
        // ── Grid target DC: iterate sdcname source DC entries ─────────────────
        // dcFields is an array of { sdcname, rowControl, fields[] }
        // One entry per source DC — all their rows get appended to the target grid table.
        // Normalize grid table key — some schemas store tableName with different case
        const gridTableKey = tarDC.tableName || (tarDC.name + 'dtl');
        if (!targetData[gridTableKey]) targetData[gridTableKey] = [];
        // Alias so code below uses consistent key
        const _origTableName = tarDC.tableName;
        if (tarDC.tableName !== gridTableKey) tarDC.tableName = gridTableKey;

        // Detect structure: new nested (sdcname entries) vs legacy flat fields
        const isNestedSdc = dcFields.length > 0 && dcFields[0] != null && typeof dcFields[0] === 'object' && 'sdcname' in dcFields[0];

        if (isNestedSdc) {
          // New multi-source-DC structure: dcFields = [ { sdcname, rowControl, fields[] }, ... ]
          for (const sdcEntry of dcFields) {
            const sdcName = sdcEntry.sdcname;  // source form DC name e.g. "dc1", "dc2"
            const rowFields = sdcEntry.fields || [];
            const rControl  = sdcEntry.rowControl;

            // Resolve source data for this sdcname
            // sdcname refers to a DC name → find its tableName from source schema
            let srcRows = null;
            // Check if sourceData has the sdcname as a direct key (tableName or dcname match)
            for (const [key, val] of Object.entries(sourceData)) {
              if (!Array.isArray(val)) continue;
              if (key.toLowerCase() === sdcName.toLowerCase()) { srcRows = val; break; }
            }
            console.log('[parsePost] sdcName:', sdcName, '| srcRows from direct key:', srcRows ? srcRows.length : 'not found');
            // If sdcname is a DC name (dc1/dc2), resolve via source schema
            if (!srcRows) {
              const { rows: sdcDocRows } = await appQuery(sourceApp,
                'SELECT tablename, asgrid FROM cssdocuments WHERE TRIM(tscreen) = $1 AND name = $2 LIMIT 1',
                [(post.sourcePage || '').trim(), sdcName]
              ).catch(() => ({ rows: [] }));
              const sdcDoc = sdcDocRows[0];
              if (sdcDoc) {
                const tblKey = sdcDoc.tablename.trim();
                if (sdcDoc.asgrid && Array.isArray(sourceData[tblKey])) {
                  srcRows = sourceData[tblKey];
                } else if (!sdcDoc.asgrid) {
                  // Header DC — treat sourceData itself as single row
                  srcRows = [sourceData];
                }
              }
            }
            // Final fallback — header row
            if (!srcRows) srcRows = [sourceData];

            for (const srcRow of srcRows) {
              const rowMapData = { ...sourceData, ...srcRow };

              // Evaluate rowControl expression
              let allowRow = true;
              if (rControl && rControl.trim()) {
                try {
                  const lowerRow = Object.fromEntries(
                    Object.entries(rowMapData).map(([k, v]) => {
                      let val = unwrap(v);
                      if (val === 'true')  val = true;
                      if (val === 'false') val = false;
                      if (val === 'T')     val = true;
                      if (val === 'F')     val = false;
                      return [k.toLowerCase(), val];
                    })
                  );
                  const fn = new Function(...Object.keys(lowerRow), 'return (' + rControl.trim() + ')');
                  allowRow = !!fn(...Object.values(lowerRow));
                } catch { allowRow = true; }
              }
              if (!allowRow) continue;

              const rowData = {};
              // Stamp source references
              const srcPkKey = Object.keys(srcRow).find(k => k.toLowerCase().endsWith('id') && k.toLowerCase() !== 'recid');
              rowData['sourcedetid'] = srcPkKey ? unwrap(srcRow[srcPkKey]) : null;
              rowData['srcdc'] = sdcName;

              for (const f of rowFields) {
                let value = null;
                if (f.sourceField && f.sourceField.trim()) {
                  value = unwrap(rowMapData[f.sourceField]) ?? unwrap(rowMapData[f.sourceField.toUpperCase()]) ?? null;
                } else if (f.defaultValue !== undefined && f.defaultValue !== null && f.defaultValue !== '') {
                  const dv = String(f.defaultValue);
                  if (dv.includes('{')) {
                    // {expression} template eval — same logic as header defaultValue
                    const resolved = dv.replace(/\{([^}]+)\}/g, (_m, expr) => {
                      const trimmed = expr.trim();
                      if (/^\w+$/.test(trimmed)) {
                        const v = rowMapData[trimmed] ?? rowMapData[trimmed.toUpperCase()];
                        return v !== undefined && v !== null ? String(unwrap(v)) : '';
                      }
                      try {
                        const keys = Object.keys(rowMapData).filter(k => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k));
                        const vals = keys.map(k => unwrap(rowMapData[k]));
                        const result = new Function(...keys, '"use strict"; return (' + trimmed + ')')(...vals);
                        return result !== undefined && result !== null ? String(result) : '';
                      } catch (e) {
                        console.warn('[parsePost grid] expr eval error:', trimmed, e?.message);
                        return '';
                      }
                    });
                    value = (dv.startsWith('{') && dv.endsWith('}') && dv.indexOf('{', 1) === -1 && resolved === '')
                      ? null : resolved;
                  } else {
                    value = dv;
                  }
                }
                if (f.targetField) rowData[f.targetField] = value;
              }
              targetData[tarDC.tableName].push(rowData);
            }
          }
        } else {
          // Legacy flat structure: dcFields = [ { sourceField, targetField, defaultValue }, ... ]
          // Single source = basedOn grid rows
          for (const srcRow of basedOnRows) {
            const rowMapData = { ...sourceData, ...srcRow };
            const rowData = {};
            for (const f of dcFields) {
              let value = null;
              if (f.sourceField && f.sourceField.trim()) {
                value = unwrap(rowMapData[f.sourceField]) ?? unwrap(rowMapData[f.sourceField.toUpperCase()]) ?? null;
              } else if (f.defaultValue !== undefined && f.defaultValue !== null && f.defaultValue !== '') {
                value = f.defaultValue;
              }
              if (f.targetField) rowData[f.targetField] = value;
            }
            targetData[tarDC.tableName].push(rowData);
          }
        }
      }
    }
    resultDataList.push({ targetData, targetApp, targetPage: targetPage.trim() });
  }
  return resultDataList;
}

// ── saveFormData — insert or update one record + grids on an existing client ──
// Used by sdPost to save target records inside the source transaction.
// ── cascadeDeleteSDPost — delete cascade records in target's own sdPost chain ──
async function cascadeDeleteSDPost(targetApp, targetPage, recordId, pkCol, client, user) {
  try {
    const { rows: tSchemaRows } = await appQuery(targetApp,
      'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [targetPage.trim()]
    ).catch(() => ({ rows: [] }));
    if (!tSchemaRows.length) return;
    const tSchema = JSON.parse(tSchemaRows[0].datafile || '{}');
    const tSdPosts = tSchema.sdPost ?? [];
    if (!tSdPosts.length) return;

    for (const post of tSdPosts) {
      try {
        const postTargetPage = (post.targetPage || '').trim();
        if (!postTargetPage) continue;
        const postTargetApp  = (post.appName || '').trim() || targetApp;
        // Find target record where sourceid = recordId and sourcepage = targetPage
        const { rows: tSchRows } = await appQuery(postTargetApp,
          'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [postTargetPage]
        ).catch(() => ({ rows: [] }));
        if (!tSchRows.length) continue;
        const tForm = JSON.parse(tSchRows[0].datafile || '{}');
        const tTblName = (tForm.tables?.[0]?.tableName || '').trim();
        if (!tTblName) continue;
        const { rows: pkRows } = await appQuery(postTargetApp,
          `SELECT a.attname FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey) WHERE c.contype = 'p' AND c.conrelid = '"${tTblName}"'::regclass LIMIT 1`
        ).catch(() => ({ rows: [] }));
        const tPkCol = pkRows[0]?.attname || (tTblName + 'id');

        // Use appQuery for cascade target (may be different app/schema)
        // Find cascade records by sourceid matching current record
        const cascadeClient = await getClient(postTargetApp);
        try {
          const cfg2 = resolveApp(postTargetApp);
          await cascadeClient.query('SET search_path TO "' + cfg2.schemaName + '", public');

          // Check sourceid column exists
          const { rows: srcIdCheck } = await cascadeClient.query(
            `SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND column_name = 'sourceid' LIMIT 1`,
            [tTblName]
          ).catch(() => ({ rows: [] }));
          if (!srcIdCheck.length) { cascadeClient.release(); continue; }

          // Find cascade records — try sourceid = recordId, also try without sourcepage filter
          let cascadeRows = [];
          const { rows: cr1 } = await cascadeClient.query(
            'SELECT "' + tPkCol + '" FROM "' + tTblName + '" WHERE sourceid = $1 AND TRIM(sourcepage) = $2',
            [recordId, targetPage.trim()]
          ).catch(() => ({ rows: [] }));
          cascadeRows = cr1;
          // Fallback: try without sourcepage (in case sourcepage stored differently)
          if (!cascadeRows.length) {
            const { rows: cr2 } = await cascadeClient.query(
              'SELECT "' + tPkCol + '" FROM "' + tTblName + '" WHERE sourceid = $1',
              [recordId]
            ).catch(() => ({ rows: [] }));
            cascadeRows = cr2;
            if (cr2.length) console.log('[cascadeDeleteSDPost] found via sourceid only (no sourcepage match)');
          }
          console.log('[cascadeDeleteSDPost]', targetPage.trim(), '->', postTargetPage,
            '| recordId=', recordId, '| found', cascadeRows.length);

          for (const crow of cascadeRows) {
            const cId = crow[tPkCol];
            // Recurse deeper (e.g. apptr → further chain)
            await cascadeDeleteSDPost(postTargetApp, postTargetPage, cId, tPkCol, cascadeClient, user);
            // Delete grid rows of cascade target
            const { rows: cGridDocs } = await cascadeClient.query(
              'SELECT tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true',
              [postTargetPage]
            ).catch(() => ({ rows: [] }));
            for (const cgd of cGridDocs) {
              await cascadeClient.query('DELETE FROM "' + cgd.tablename.trim() + '" WHERE "' + tTblName + 'id" = $1', [cId]);
            }
            await cascadeClient.query('DELETE FROM "' + tTblName + '" WHERE "' + tPkCol + '" = $1', [cId]);
            console.log('[cascadeDeleteSDPost] deleted', postTargetPage, tTblName, 'id=', cId);
          }
        } finally {
          cascadeClient.release();
        }
      } catch (e) {
        console.error('[cascadeDeleteSDPost inner:', targetPage, '->', post.targetPage, ']', e.message);
        throw e;
      }
    }
  } catch (cascadeErr) {
    console.error('[cascadeDeleteSDPost:', targetPage, ']', cascadeErr.message);
    throw cascadeErr;
  }
}

// ── cascadeSDPost — run target form's own sdPost after INSERT or UPDATE ───────
async function cascadeSDPost(targetApp, targetPage, targetData, id, pkCol, client, user, operation) {
  try {
    // Load target form schema
    const { rows: tSchemaRows } = await appQuery(targetApp,
      'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [targetPage.trim()]
    ).catch(() => ({ rows: [] }));
    if (!tSchemaRows.length) return;
    const tSchema = JSON.parse(tSchemaRows[0].datafile || '{}');
    const tSdPosts = tSchema.sdPost ?? [];
    console.log('[cascadeSDPost]', operation, targetPage.trim(), '| sdPost count:', tSdPosts.length);
    if (!tSdPosts.length) return;

    // Build savedData with real PKs
    const savedData = { ...targetData, recid: id, id };
    const { rows: gridDocsList } = await appQuery(targetApp,
      'SELECT name, tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true',
      [targetPage.trim()]
    ).catch(() => ({ rows: [] }));
    const { tableName: tMasterTbl } = await getMasterTablePK(targetApp, targetPage).catch(() => ({ tableName: null }));
    for (const gd of gridDocsList) {
      const gt = gd.tablename.trim();
      const fkCol = tMasterTbl ? tMasterTbl + 'id' : pkCol;
      const { rows: freshRows } = await appQuery(targetApp,
        'SELECT * FROM "' + gt + '" WHERE "' + fkCol + '" = $1 ORDER BY table_row NULLS LAST', [id]
      ).catch(() => ({ rows: [] }));
      savedData[gt] = freshRows;
      console.log('[cascadeSDPost] fetched grid', gt, '| rows:', freshRows.length);
    }
    tSdPosts.forEach(p => { if (!p.sourcePage) p.sourcePage = targetPage; });
    console.log('[cascadeSDPost] savedData keys:', Object.keys(savedData), '| vapproval:', savedData.vapproval);

    // Execute each sdPost directly using parsePost + saveFormData within the SAME client transaction
    // Do NOT use executeSDPostsInTx/UpdateInTx — those manage their own transaction lifecycle
    // and would conflict with the outer transaction already in progress on `client`.
    for (const post of tSdPosts) {
      if (!(post.appName || '').trim()) post.appName = targetApp;
      try {
        if (operation === 'insert') {
          const postResults = await parsePost(post, savedData, user, targetApp);
          for (const { targetData: td, targetApp: ta, targetPage: tp } of postResults) {
            // Set schema for same-app posts
            const cfg2 = resolveApp(ta || targetApp);
            await client.query('SET search_path TO "' + cfg2.schemaName + '", public');
            await saveFormData(ta || targetApp, tp, td, client, user);
          }
        } else {
          // UPDATE: find existing target record and update or delete
          const postResults = await parsePost(post, savedData, user, targetApp);
          const { tableName: tTbl, pkCol: tPk } = await getMasterTablePK(targetApp, (post.targetPage || '').trim());
          const tPhysCols = await getPhysicalColumns(targetApp, tTbl);
          tPhysCols.dbtype = (resolveApp(targetApp).dbtype || 'postgres').toLowerCase();
          for (const { targetData: td, targetApp: ta, targetPage: tp } of postResults) {
            // Find existing record
            let findSql = 'SELECT "' + tPk + '" FROM "' + tTbl + '" WHERE sourceid = $1';
            const findVals = [id];
            if (tPhysCols.has('sourcepage')) { findSql += ' AND TRIM(sourcepage) = $2'; findVals.push(targetPage.trim()); }
            const { rows: existRows } = await client.query(findSql, findVals).catch(() => ({ rows: [] }));
            const cfg2 = resolveApp(ta || targetApp);
            await client.query('SET search_path TO "' + cfg2.schemaName + '", public');
            if (existRows.length) {
              const existId = existRows[0][tPk];
              const SKIP_UP = new Set([tPk, 'recid', 'createdon', 'createdby', 'username', 'tsid', 'updateby', 'updateon']);
              const updCols = Object.keys(td).filter(k => !Array.isArray(td[k]) && tPhysCols.has(k.toLowerCase()) && !SKIP_UP.has(k.toLowerCase()));
              if (updCols.length) {
                const setClauses = updCols.map((c, i) => '"' + c + '" = $' + (i + 1)).join(', ');
                const updVals = updCols.map(c => coerceForColumn(td[c] ?? null, tPhysCols.types?.get(c.toLowerCase()), tPhysCols.dbtype));
                await client.query('UPDATE "' + tTbl + '" SET ' + setClauses + ', updateby = $' + (updCols.length + 1) + ', updateon = NOW() WHERE "' + tPk + '" = $' + (updCols.length + 2), [...updVals, user, existId]);
              }
              for (const gt of Object.keys(td).filter(k => Array.isArray(td[k]))) {
                await saveGridRows(targetApp, gt, tPk, existId, td[gt], client, null);
              }
            } else {
              await saveFormData(ta || targetApp, tp, td, client, user);
            }
          }
        }
      } catch (postErr) {
        console.error('[cascadeSDPost post error:', post.postName, ']', postErr.message);
        throw postErr;
      }
    }
    console.log('[cascadeSDPost] done', operation, targetPage.trim());
  } catch (cascadeErr) {
    console.error('[cascadeSDPost ' + operation + ':' + targetPage + ']', cascadeErr.message);
    throw cascadeErr;
  }
}

async function saveFormData(targetApp, targetPage, targetData, client, user) {
  const cfg = resolveApp(targetApp);
  await client.query('SET search_path TO "' + cfg.schemaName + '", public');

  const { tableName, pkCol } = await getMasterTablePK(targetApp, targetPage);
  const physCols = await getPhysicalColumns(targetApp, tableName);
  const SKIP = new Set([pkCol, 'recid', 'createdon', 'updateon', 'createdby', 'updateby', 'username']);

  const scalarCols = Object.keys(targetData).filter(k =>
    !Array.isArray(targetData[k]) &&
    physCols.has(k.toLowerCase()) &&
    !SKIP.has(k.toLowerCase()) &&
    targetData[k] !== undefined
  );
  const colValues = scalarCols.map(c => {
    const raw      = targetData[c] ?? null;
    const dataType = physCols.types?.get(c.toLowerCase());
    return dataType ? coerceForColumn(raw, dataType, physCols.dbtype) : raw;
  });
  const hasTsid   = physCols.has('tsid');
  const extraCols = hasTsid ? ', "tsid"' : '';
  const extraVals = hasTsid ? ', $' + (scalarCols.length + 2) : '';
  const colNames  = scalarCols.map(c => '"' + c + '"').join(', ');
  const colParams = scalarCols.map((_, i) => '$' + (i + 1)).join(', ');

  // Use INSERT ... ON CONFLICT DO UPDATE to handle re-imports without duplicate key errors.
  // Detect the unique column from the target table's unique constraints.
  let upsertClause = '';
  try {
    const { rows: uqRows } = await client.query(
      `SELECT a.attname
       FROM pg_constraint c
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
       WHERE c.contype = 'u'
         AND c.conrelid = '"${tableName}"'::regclass
       LIMIT 1`
    );
    if (uqRows.length) {
      const uqCol = uqRows[0].attname;
      // Build SET clause for all non-pk, non-readonly cols
      const updateCols = scalarCols.filter(c => c.toLowerCase() !== pkCol.toLowerCase());
      if (updateCols.length) {
        const setClause = updateCols.map((c, i) => '"' + c + '" = EXCLUDED."' + c + '"').join(', ');
        upsertClause = ' ON CONFLICT ("' + uqCol + '") DO UPDATE SET ' + setClause + ', "updateby" = EXCLUDED."username", "updateon" = NOW()';
      }
    }
  } catch (_) { /* if constraint lookup fails, fall back to plain INSERT */ }

  const { rows } = await client.query(
    'INSERT INTO "' + tableName + '" (' + colNames + extraCols + ', username, createdby, createdon, updateby, updateon) ' +
    'VALUES (' + colParams + extraVals + ', $' + (scalarCols.length + 1) + ', $' + (scalarCols.length + 1) + ', NOW(), $' + (scalarCols.length + 1) + ', NOW()) ' +
    upsertClause +
    ' RETURNING "' + pkCol + '" AS id',
    hasTsid ? [...colValues, user, targetPage] : [...colValues, user]
  );
  const id = rows[0]?.id;

  // Save grid sub-tables
  const gridKeys = Object.keys(targetData).filter(k => Array.isArray(targetData[k]));
  for (const gridTable of gridKeys) {
    await saveGridRows(targetApp, gridTable, pkCol, id, targetData[gridTable], client, null);
  }

  // Cascade: run target form's own sdPost chain (e.g. acctr → apptr)
  console.log('[saveFormData] cascade for', targetPage.trim(), '| id=', id, '| vapproval=', targetData.vapproval);
  await cascadeSDPost(targetApp, targetPage, targetData, id, pkCol, client, user, 'insert');

  return id;
}

// ── POST /api/app-users/:app/sdmap ────────────────────────────────────────────
// Executes sdMap cross-app data mappings after a form save / delete.
//
// Body:
//   maps      — sdMap[] from the form schema
//   rows      — the DC rows that were just saved (array of objects)
//   operation — 'insert' | 'update' | 'delete'
//   oldRows   — previous DC rows (for update delta calculation)
router.post('/:app/sdmap', authenticate, async (req, res, next) => {
  const { app } = req.params;
  const { maps = [], rows = [], operation = 'insert', oldRows = [] } = req.body;

  if (!maps.length || !rows.length) {
    return res.json({ status: true, results: [] });
  }

  const results = [];

  for (const map of maps) {
    const {
      targetTableName,
      targetMapField,
      sourceMapField,
      mapControl,
      fields = [],
    } = map;
    // Empty target App means "post into the current application".
    const targetApp = (map.appName || '').trim() || app;

    if (!targetApp || !targetTableName || !targetMapField || !sourceMapField || !fields.length) {
      results.push({ map: map.name, status: 'skipped', reason: 'incomplete config' });
      continue;
    }

    try {
      // mapControl: empty or 'true' = always run; 'false' = skip
      if (mapControl && mapControl.trim() === 'false') {
        results.push({ map: map.name, status: 'skipped', reason: 'mapControl=false' });
        continue;
      }

      // Unwrap Reference field option objects  { value, label } → primitive
      const unwrap = v => (v && typeof v === 'object' && 'value' in v) ? v.value : v;

      // Build deltas: { fkValue: { targetField: { type, newSum, oldSum } } }
      const deltas = {};

      for (const row of rows) {
        const fkVal = unwrap(row[sourceMapField]);
        if (fkVal == null || fkVal === '') continue;
        const key = String(fkVal);
        if (!deltas[key]) deltas[key] = {};
        for (const fm of fields) {
          const newVal = Number(unwrap(row[fm.sourceField])) || 0;
          if (!deltas[key][fm.targetField]) {
            deltas[key][fm.targetField] = { type: fm.type, newSum: 0, oldSum: 0 };
          }
          deltas[key][fm.targetField].newSum += newVal;
        }
      }

      // Accumulate old values for update/delete
      if ((operation === 'update' || operation === 'delete') && oldRows.length) {
        for (const row of oldRows) {
          const fkVal = unwrap(row[sourceMapField]);
          if (fkVal == null || fkVal === '') continue;
          const key = String(fkVal);
          for (const fm of fields) {
            const oldVal = Number(unwrap(row[fm.sourceField])) || 0;
            if (!deltas[key]) deltas[key] = {};
            if (!deltas[key][fm.targetField]) {
              deltas[key][fm.targetField] = { type: fm.type, newSum: 0, oldSum: 0 };
            }
            deltas[key][fm.targetField].oldSum += oldVal;
          }
        }
      }

      if (!Object.keys(deltas).length) {
        results.push({ map: map.name, status: 'no-rows' });
        continue;
      }

      // Connect to target app database
      const cfg    = resolveApp(targetApp);
      const pool   = getPool(targetApp);
      const client = await pool.connect();
      let updated  = 0;

      try {
        await client.query('SET search_path TO "' + cfg.schemaName + '", public');
        await client.query('BEGIN');

        for (const [fkVal, fieldDeltas] of Object.entries(deltas)) {
          const setClauses = [];
          const params     = [];
          let   idx        = 1;

          for (const [targetField, info] of Object.entries(fieldDeltas)) {
            const { type, newSum, oldSum } = info;

            if (type === 'replace') {
              const val = operation === 'delete' ? 0 : newSum;
              setClauses.push('"' + targetField + '" = $' + idx++);
              params.push(val);

            } else if (type === 'add') {
              const delta =
                operation === 'insert' ?  newSum :
                operation === 'update' ? (newSum - oldSum) :
                                        -oldSum;
              setClauses.push('"' + targetField + '" = COALESCE("' + targetField + '", 0) + $' + idx++);
              params.push(delta);

            } else if (type === 'less') {
              const delta =
                operation === 'insert' ? -newSum :
                operation === 'update' ? -(newSum - oldSum) :
                                          oldSum;
              setClauses.push('"' + targetField + '" = COALESCE("' + targetField + '", 0) + $' + idx++);
              params.push(delta);

            } else if (type === 'increment' && operation !== 'delete') {
              setClauses.push('"' + targetField + '" = COALESCE("' + targetField + '", 0) + 1');

            } else if (type === 'decrement' && operation !== 'delete') {
              setClauses.push('"' + targetField + '" = COALESCE("' + targetField + '", 0) - 1');
            }
          }

          if (!setClauses.length) continue;

          params.push(fkVal);
          const tbl = targetTableName.trim();
          const sql = 'UPDATE "' + tbl + '" SET ' + setClauses.join(', ') + ' WHERE "' + targetMapField + '" = $' + idx;
          const { rowCount } = await client.query(sql, params);
          updated += rowCount;
        }

        await client.query('COMMIT');
        results.push({ map: map.name, status: 'ok', updated });

      } catch (err) {
        await client.query('ROLLBACK');
        console.error('[sdmap:' + map.name + ']', err.message);
        results.push({ map: map.name, status: 'error', message: err.message });
      } finally {
        client.release();
      }

    } catch (err) {
      console.error('[sdmap:' + map.name + '] outer error', err.message);
      results.push({ map: map.name, status: 'error', message: err.message });
    }
  }

  res.json({ status: true, results });
});

// ── GET /api/app-users/:app/menu ─────────────────────────────────────────────
// ── GET /api/app-users/:app/menu ─────────────────────────────────────────────
// Returns the menu for the current user. The JWT (set at login) carries a
// `permissions` array of allowed csspages.name values, or '*' for admin.
//
// Filtering rules:
//   - permissions === '*'  → return full menu (admin / unrestricted)
//   - permissions is array → return only leaf rows whose `name` is in the
//                            allowed set, plus all ancestor headers needed
//                            to render those leaves (otherwise leaves would
//                            be orphaned visually)
//   - no permissions       → if no role/group resolved (groupKind === 'none'),
//                            user sees nothing. We treat this as a backend
//                            misconfiguration and return an empty menu rather
//                            than the full one — fail closed.
//   - JWT pre-dates this   → fall back to full menu so existing sessions
//                            don't break mid-flight (will resolve next login)
router.get('/:app/menu', authenticate, async (req, res, next) => {
  try {
    await ensurePagedataColumn(req.params.app);
    const { rows } = await appQuery(req.params.app,
      `SELECT name, caption, visible, type, parent, pageord, levelno,
              pagetype, pagecat, url, pagedata
       FROM csspages
       ORDER BY levelno ASC, pageord ASC`
    );

    const perms = req.user?.permissions;
    const groupKind = req.user?.groupKind;

    // Defense-in-depth bypass: if the JWT names admin/default in either
    // userrole or usergroup, treat as unrestricted regardless of the
    // permissions array. This catches sessions issued before the
    // login-time fix that may have an empty permissions array baked into
    // an otherwise unrestricted user's JWT.
    const unrestrictedNames = new Set(['admin', 'default']);
    const userroleNorm  = String(req.user?.userrole  ?? '').trim().toLowerCase();
    const usergroupNorm = String(req.user?.usergroup ?? '').trim().toLowerCase();
    const isUnrestricted = unrestrictedNames.has(userroleNorm)
                        || unrestrictedNames.has(usergroupNorm);

    // Admin / default / legacy JWT with no permissions field → full menu
    if (isUnrestricted || perms === '*' || perms === undefined) {
      return res.json({ menu: rows });
    }

    // Empty role / no group → empty menu (fail closed)
    if (!Array.isArray(perms) || perms.length === 0) {
      // Still let the user see the login/logout screens (pagecat slogin/slogou)
      // so they can sign out — otherwise they'd be stuck on a blank page.
      const sessionRows = rows.filter(r =>
        r.pagecat === 'slogin' || r.pagecat === 'slogou'
      );
      return res.json({ menu: sessionRows, groupKind });
    }

    // Build allowed-set including ancestors so headers leading to allowed
    // leaves are visible. csspages rows are name-keyed; parent points at
    // another row's name (or null for top-level).
    const allowed = new Set(perms.map(p => String(typeof p === 'object' && p !== null ? (p.screen ?? '') : p).trim()).filter(Boolean));
    const byName  = new Map(rows.map(r => [String(r.name).trim(), r]));

    // Walk up from each allowed leaf, marking parents as visible
    const ancestorsToInclude = new Set();
    for (const screen of allowed) {
      let cur = byName.get(screen);
      while (cur) {
        ancestorsToInclude.add(String(cur.name).trim());
        const parent = (cur.parent ?? '').trim();
        if (!parent) break;
        cur = byName.get(parent);
      }
    }

    const filtered = rows.filter(r => {
      const nm = String(r.name).trim();
      // Always include session-control screens (login/logout) so the user
      // can navigate out even with restricted permissions
      if (r.pagecat === 'slogin' || r.pagecat === 'slogou') return true;
      return ancestorsToInclude.has(nm);
    });

    res.json({ menu: filtered, groupKind });
  } catch (err) { next(err); }
});

// ── PUT /api/app-users/:app/menu ─────────────────────────────────────────────
// Bulk-update the menu tree (ordno + parent + levelno + caption + visible)
router.put('/:app/menu', async (req, res, next) => {
  try {
    const { menu } = req.body;
    if (!Array.isArray(menu))
      return res.status(400).json({ message: 'menu must be an array.' });

    const user = req.user?.username || req.user?.email || 'admin';

    const _bulkDbt = resolveDbType(req.params.app);
    for (const item of menu) {
      if (_bulkDbt === 'oracle') {
        await appQuery(req.params.app,
          `UPDATE csspages
              SET caption  = :b1,
                  visible  = :b2,
                  parent   = :b3,
                  pageord  = :b4,
                  levelno  = :b5,
                  pagetype = :b6,
                  pagecat  = :b7,
                  pagedata = :b8,
                  url      = :b9,
                  updateby = :b10,
                  updateon = SYSDATE
            WHERE TRIM(name) = :b11`,
          [
            item.caption,
            item.visible  ?? 'T',
            item.parent   ?? null,
            item.ordno    ?? 0,
            item.levelno  ?? 0,
            item.pagetype ?? null,
            item.pagecat  ?? null,
            item.pagedata ?? null,
            item.url      ?? null,
            user,
            item.name,
          ]
        );
      } else {
        await appQuery(req.params.app,
          `UPDATE csspages
              SET caption  = $1,
                  visible  = $2,
                  parent   = $3,
                  pageord  = $4,
                  levelno  = $5,
                  pagetype = $6,
                  pagecat  = $7,
                  pagedata = $8,
                  url      = $9,
                  updateby = $10,
                  updateon = NOW()
            WHERE name = $11`,
          [
            item.caption,
            item.visible  ?? 'T',
            item.parent   ?? null,
            item.ordno    ?? 0,
            item.levelno  ?? 0,
            item.pagetype ?? null,
            item.pagecat  ?? null,
            item.pagedata ?? null,
            item.url      ?? null,
            user,
            item.name,
          ]
        );
      }
    }
    res.json({ success: true });
  } catch (err) { next(err); }
});

// ── POST /api/app-users/:app/menu ────────────────────────────────────────────
// Insert a new menu item (group header)
router.post('/:app/menu', async (req, res, next) => {
  try {
    const { name, caption, visible = 'T', type = 'h', parent = null,
            ordno = 0, levelno = 0, pagetype = 'head', pagecat = null, url = null } = req.body;
    if (!name || !caption)
      return res.status(400).json({ message: 'name and caption are required.' });
    const user = req.user?.username || req.user?.email || 'admin';
    const _mnDbt = resolveDbType(req.params.app)
    if (_mnDbt === 'oracle') {
      const _mnChk = await appQuery(req.params.app, `SELECT id FROM csspages WHERE TRIM(name)=:b1 AND ROWNUM<=1`, [name])
      if ((_mnChk.rows||[]).length > 0) {
        await appQuery(req.params.app,
          `UPDATE csspages SET caption=:b1,visible=:b2,parent=:b3,pageord=:b4,levelno=:b5,pagetype=:b6,pagecat=:b7,url=:b8,updateby=:b9,updateon=SYSDATE WHERE TRIM(name)=:b10`,
          [caption, visible, parent, ordno, levelno, pagetype, pagecat, url, user, name])
      } else {
        await appQuery(req.params.app,
          `INSERT INTO csspages (name,caption,visible,type,parent,pageord,levelno,pagetype,pagecat,url,createdby,createdon,updateby,updateon)
           VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10,:b11,SYSDATE,:b12,SYSDATE)`,
          [name, caption, visible, type, parent, ordno, levelno, pagetype, pagecat, url, user, user])
      }
    } else {
      await appQuery(req.params.app,
        `INSERT INTO csspages (name,caption,visible,type,parent,pageord,levelno,pagetype,pagecat,url,createdby,createdon,updateby,updateon)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW(),$11,NOW())
         ON CONFLICT (name) DO UPDATE
           SET caption=EXCLUDED.caption, visible=EXCLUDED.visible, parent=EXCLUDED.parent,
               pageord=EXCLUDED.pageord, levelno=EXCLUDED.levelno, updateby=EXCLUDED.updateby, updateon=NOW()`,
        [name, caption, visible, type, parent, ordno, levelno, pagetype, pagecat, url, user])
    }
    const _mnRow = await appQuery(req.params.app,
      _mnDbt==='oracle' ? `SELECT * FROM csspages WHERE TRIM(name)=:b1 AND ROWNUM<=1` : `SELECT * FROM csspages WHERE TRIM(name)=$1 LIMIT 1`, [name])
    res.status(201).json({ item: _mnRow.rows[0] });
  } catch (err) { next(err); }
});

// ── PATCH /api/app-users/:app/menu/:name ─────────────────────────────────────
// Update a single menu item's properties
router.patch('/:app/menu/:name', async (req, res, next) => {
  try {
    const { app, name } = req.params;

    const user = req.user?.username || req.user?.email || 'admin';
    const fields = [], values = [];
    let idx = 1;
    const { caption, visible, pagecat, pagetype, pagedata, url, type } = req.body;
    if (caption  !== undefined) { fields.push(`caption  = $${idx++}`); values.push(caption); }
    if (visible  !== undefined) { fields.push(`visible  = $${idx++}`); values.push(visible); }
    if (pagecat  !== undefined) { fields.push(`pagecat  = $${idx++}`); values.push(pagecat); }
    if (pagetype !== undefined) { fields.push(`pagetype = $${idx++}`); values.push(pagetype); }
    if (pagedata !== undefined) { fields.push(`pagedata = $${idx++}`); values.push(pagedata); }
    if (url      !== undefined) { fields.push(`url      = $${idx++}`); values.push(url); }
    if (type     !== undefined) { fields.push(`type     = $${idx++}`); values.push(type); }
    if (!fields.length) return res.status(400).json({ message: 'Nothing to update.' });
    fields.push(`updateby = $${idx++}`); values.push(user);
    fields.push(`updateon = NOW()`);
    values.push(name);
    const _menuDbt = resolveDbType(app);
    let menuRows = [], menuRowCount = 0;
    if (_menuDbt === 'oracle') {
      await appQuery(app,
        `UPDATE csspages SET ${fields.join(', ').replace(/\$\d+/g, (_, i) => ':b' + (i + 1))} WHERE TRIM(name) = :b${idx}`,
        values
      );
      const { rows: sel } = await appQuery(app,
        `SELECT * FROM csspages WHERE TRIM(name) = :b1 AND ROWNUM <= 1`, [name]
      );
      menuRows = sel; menuRowCount = sel.length;
    } else {
      const { rows, rowCount } = await appQuery(app,
        `UPDATE csspages SET ${fields.join(', ')} WHERE TRIM(name) = $${idx} RETURNING *`,
        values
      );
      menuRows = rows; menuRowCount = rowCount ?? rows.length;
    }
    if (!menuRowCount) return res.status(404).json({ message: 'Menu item not found.' });
    res.json({ item: menuRows[0] });
  } catch (err) { next(err); }
});

// ── DELETE /api/app-users/:app/menu/:name ────────────────────────────────────
router.delete('/:app/menu/:name', async (req, res, next) => {
  try {
    const { rowCount } = await appQuery(req.params.app,
      `DELETE FROM csspages WHERE TRIM(name) = $1`, [req.params.name]
    );
    if (!rowCount) return res.status(404).json({ message: 'Menu item not found.' });
    res.json({ success: true });
  } catch (err) { next(err); }
});


// ── POST /api/app-users/:app/report/print ─────────────────────────────────────
// Proxy print request to ReportServer. Requires valid user JWT (not admin).
// ReportServer API: POST http://localhost:5000/api/report
// Body sent: { report, appname, screen, recordid, param (JSON string) }
// ReportServer returns: { success, data: "<base64 PDF>" }
// This route decodes base64 → Buffer and streams PDF back to client.
router.post('/:app/report/print', async (req, res, next) => {
  try {
    const reportServer = process.env.REPORT_SERVER || 'http://127.0.0.1:5000';
    const { appname, screen, report, param, recordid } = req.body;

    // param must be a JSON string for ReportServer
    const paramStr = typeof param === 'string' ? param : JSON.stringify(param ?? {});

    const response = await fetch(`${reportServer}/api/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ report: report.replace(/\.frx$/i, ''), appname, screen, recordid: String(recordid ?? ''), param: paramStr }),
    });

    const json = await response.json();

    if (!json.success) {
      return res.status(500).json({ message: json.message || 'Report generation failed.' });
    }

    // Decode base64 PDF and stream back
    const pdfBuffer = Buffer.from(json.data, 'base64');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', pdfBuffer.length);
    res.send(pdfBuffer);
  } catch (err) { next(err); }
});


// ── GET  /api/app-users/:app/forms/:name/:recid/attachments ───────────────────
// List all uploaded attachments for a record.
// Returns: { success, files: [{ filename, size, url }] }
router.get('/:app/forms/:name/:recid/attachments', (req, res) => {
  const { app, name, recid } = req.params;
  const dir = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'upload', name, String(recid));
  if (!fs.existsSync(dir)) return res.json({ success: true, files: [] });
  const files = fs.readdirSync(dir)
    .filter(f => !f.startsWith('.'))
    .map(f => {
      const stat = fs.statSync(path.join(dir, f));
      return {
        filename: f,
        size: stat.size,
        url: `/api/app-users/${app}/forms/${name}/${recid}/attachments/${encodeURIComponent(f)}`,
      };
    });
  res.json({ success: true, files });
});

// (attachment download route moved before authenticate middleware above)

// ── POST /api/app-users/:app/forms/:name/:recid/attachments ───────────────────
// Upload one or more files. Saved to data/{app}/upload/{name}/{recid}/
// Returns: { success, files: [{ filename, size, url }] }
router.post('/:app/forms/:name/:recid/attachments',
  attachUpload.array('files'),
  (req, res) => {
    const { app, name, recid } = req.params;
    const saved = (req.files ?? []).map(f => ({
      filename: f.filename,
      size: f.size,
      url: `/api/app-users/${app}/forms/${name}/${recid}/attachments/${encodeURIComponent(f.filename)}`,
    }));
    res.json({ success: true, files: saved });
  }
);

// ── DELETE /api/app-users/:app/forms/:name/:recid/attachments/:filename ────────
// Remove a single uploaded attachment.
router.delete('/:app/forms/:name/:recid/attachments/:filename', (req, res) => {
  const { app, name, recid, filename } = req.params;
  const filePath = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'upload', name, String(recid), filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ message: 'File not found.' });
  fs.unlinkSync(filePath);
  res.json({ success: true });
});

// ── DELETE /api/app-users/:app/forms/:name/:recid/attachments ──────────────────
// Remove the entire attachment folder for a record (called on record delete).
router.delete('/:app/forms/:name/:recid/attachments', (req, res) => {
  const { app, name, recid } = req.params;
  const dir = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'upload', name, String(recid));
  if (!fs.existsSync(dir)) return res.json({ success: true, message: 'No attachments folder.' });
  fs.rmSync(dir, { recursive: true, force: true });
  res.json({ success: true });
});

// ══════════════════════════════════════════════════════════════════════════════
// ROLE MANAGEMENT  (per-app cssuseraccess only)
// ══════════════════════════════════════════════════════════════════════════════
//
// A "Role" is just a name that appears as cssuseraccess.rollname. Creating a
// role means inserting access rows under a new rollname; deleting means
// removing all rows with that rollname; renaming means UPDATEing the rollname
// across all its rows. The rolls themselves have no separate definitions
// table — the User Roles tab does NOT touch cssusergroups.
//
// cssusergroups is owned by the User Groups tab (where each group's
// userroles CSV column lists the role names assigned to that group).
//
// cssuseraccess columns: rollname, tscreen, caption, stype, updatedon
//   - rollname: role name (free text)
//   - tscreen:  csspages.name (form/menu node identifier)
//   - caption:  cached from csspages.caption (denormalised for fast list reads)
//   - stype:    'p' (page/form) or 'h' (header) — same convention as csspages.type
//
// Save strategy: replace, not merge. On PUT we DELETE all rows for the role
// then INSERT the new set inside one transaction. Atomic and avoids stale rows.

// ── GET /api/app-users/:app/roles ─────────────────────────────────────────────
// List of distinct roles, with the count of granted permissions per role.
// Roles are derived from the distinct rollname values in cssuseraccess.
router.get('/:app/roles', authenticate, async (req, res, next) => {
  try {
    const { app } = req.params;
    const _dbt = resolveDbType(app);
    const { rows } = await appQuery(app,
      _dbt === 'oracle'
        ? `SELECT TRIM(rollname) AS name, CAST(COUNT(*) AS INTEGER) AS permcount
             FROM cssuseraccess
            WHERE rollname IS NOT NULL AND TRIM(rollname) <> ' '
         GROUP BY TRIM(rollname)
         ORDER BY TRIM(rollname)`
        : `SELECT TRIM(rollname) AS name, COUNT(*)::int AS permcount
             FROM cssuseraccess
            WHERE rollname IS NOT NULL AND TRIM(rollname) <> ''
         GROUP BY TRIM(rollname)
         ORDER BY name`
    );
    res.json({ status: true, roles: rows.map(r => ({
      name: (r.name ?? r.NAME ?? '').trim(),
      permcount: Number(r.permcount ?? r.PERMCOUNT ?? 0)
    })) });
  } catch (err) { next(err); }
});

// ── GET /api/app-users/:app/roles/:name/permissions ───────────────────────────
// Returns the array of granted screen names for a role.
// `:name` is URL-encoded (since it's free text, not numeric).
router.get('/:app/roles/:name/permissions', authenticate, async (req, res, next) => {
  try {
    const { app } = req.params;
    const name = decodeURIComponent(req.params.name);
    const _dbt2 = resolveDbType(app);
    const { rows } = await appQuery(app,
      _dbt2 === 'oracle'
        ? `SELECT TRIM(tscreen) AS tscreen, caption, stype,
                  COALESCE(can_new, 'T') AS can_new,
                  COALESCE(can_view, 'T') AS can_view,
                  COALESCE(can_edit, 'T') AS can_edit,
                  COALESCE(can_delete, 'T') AS can_delete,
                  COALESCE(can_all, 'T') AS can_all
             FROM cssuseraccess WHERE TRIM(rollname) = :b1`
        : `SELECT TRIM(tscreen) AS tscreen, caption, stype,
                  COALESCE(can_new, true) AS can_new,
                  COALESCE(can_view, true) AS can_view,
                  COALESCE(can_edit, true) AS can_edit,
                  COALESCE(can_delete, true) AS can_delete,
                  COALESCE(can_all, true) AS can_all
             FROM cssuseraccess WHERE TRIM(rollname) = $1`,
      [name.trim()]
    );
    // Normalize boolean values (Oracle returns 'T'/'F', PG returns true/false)
    const _truthy = (v) => v === true || v === 'T' || v === 't' || v === 1;
    res.json({
      status: true, name,
      permissions: rows.filter(r => (r.tscreen ?? r.TSCREEN)).map(r => ({
        screen: (r.tscreen ?? r.TSCREEN ?? '').trim(),
        caption: r.caption ?? r.CAPTION ?? '',
        stype: r.stype ?? r.STYPE ?? 'p',
        canNew: _truthy(r.can_new ?? r.CAN_NEW),
        canView: _truthy(r.can_view ?? r.CAN_VIEW),
        canEdit: _truthy(r.can_edit ?? r.CAN_EDIT),
        canDelete: _truthy(r.can_delete ?? r.CAN_DELETE),
        canAll: _truthy(r.can_all ?? r.CAN_ALL),
      }))
    });
  } catch (err) { next(err); }
});

// ── POST /api/app-users/:app/roles ────────────────────────────────────────────
// Create a new role by inserting access rows. Body: { name, permissions: [] }
// If permissions is empty we don't insert any rows — but we error if the
// rollname already exists in cssuseraccess (would silently merge otherwise).
router.post('/:app/roles', authenticate, async (req, res, next) => {
  const { app } = req.params;
  const { name, permissions = [] } = req.body || {};
  const trimmed = (name || '').trim();
  if (!trimmed) {
    return res.status(400).json({ status: false, error: { errMessage: 'Role name is required.' } });
  }
  if (!Array.isArray(permissions)) {
    return res.status(400).json({ status: false, error: { errMessage: 'permissions must be an array.' } });
  }
  try {
    const _dbt = resolveDbType(app);
    const dup = await appQuery(app,
      _dbt === 'oracle'
        ? `SELECT 1 FROM cssuseraccess WHERE TRIM(rollname) = :b1 AND ROWNUM <= 1`
        : `SELECT 1 FROM cssuseraccess WHERE TRIM(rollname) = $1 LIMIT 1`, [trimmed]);
    if ((dup.rows||[]).length)
      return res.status(409).json({ status: false, error: { errMessage: 'Role name already exists.' } });

    let permcount = 0;
    if (permissions.length > 0) {
      const scrNames = permissions.map(p => (typeof p === 'object' && p !== null ? p.screen : String(p)).trim());
      const metaRows = [];
      for (const sn of scrNames) {
        const r = await appQuery(app,
          _dbt === 'oracle'
            ? `SELECT name, caption, type FROM csspages WHERE TRIM(name) = :b1`
            : `SELECT name, caption, type FROM csspages WHERE TRIM(name) = $1`, [sn]);
        if (r.rows[0]) metaRows.push(r.rows[0]);
      }
      const metaMap = new Map(metaRows.map(r => [(r.name||r.NAME||'').trim().toLowerCase(), r]));
      const now = new Date().toISOString();
      const _bool = (v) => _dbt === 'oracle' ? (v !== false ? 'T' : 'F') : (v !== false);
      for (const screen of permissions) {
        const crud = (typeof screen === 'object' && screen !== null) ? screen : { screen: String(screen).trim() };
        const scrName = (crud.screen ?? String(screen).trim()).trim();
        const m = metaMap.get(scrName.toLowerCase());
        if (_dbt === 'oracle') {
          await appQuery(app,
            `INSERT INTO cssuseraccess (rollname, tscreen, caption, stype, updatedon, can_new, can_view, can_edit, can_delete, can_all)
             VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10)`,
            [trimmed, scrName, m?.caption ?? m?.CAPTION ?? crud.caption ?? '',
             m?.type ?? m?.TYPE ?? crud.stype ?? 'p', now,
             _bool(crud.canNew), _bool(crud.canView), _bool(crud.canEdit), _bool(crud.canDelete), _bool(crud.canAll)]);
        } else {
          await appQuery(app,
            `INSERT INTO cssuseraccess (rollname, tscreen, caption, stype, updatedon, can_new, can_view, can_edit, can_delete, can_all)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [trimmed, scrName, m?.caption ?? crud.caption ?? '',
             m?.type ?? crud.stype ?? 'p', now,
             crud.canNew !== false, crud.canView !== false, crud.canEdit !== false, crud.canDelete !== false, crud.canAll !== false]);
        }
        permcount++;
      }
    }
    res.status(201).json({ status: true, data: { name: trimmed, permcount }, error: null });
  } catch (err) { next(err); }
});

// Replace a role's permissions. Optionally renames the role across both
// cssuseraccess and any cssusergroups.userroles CSV that contains it (so
// existing User Group assignments don't break when a role is renamed).
//
// Body: { newName?: "...", permissions: ["screen1", ...] }
router.put('/:app/roles/:name/permissions', authenticate, async (req, res, next) => {
  const { app } = req.params;
  const oldName = decodeURIComponent(req.params.name).trim();
  const { newName, permissions = [] } = req.body || {};
  if (!Array.isArray(permissions)) {
    return res.status(400).json({ status: false, error: { errMessage: 'permissions must be an array.' } });
  }
  const finalName = (newName && String(newName).trim()) || oldName;

  try {
    const _dbt = resolveDbType(app);
    const _lim = (sql) => _dbt === 'oracle' ? sql.replace('LIMIT 1', 'AND ROWNUM <= 1') : sql;
    const _p   = (n)   => _dbt === 'oracle' ? `:b${n}` : `$${n}`;

    const exists = await appQuery(app,
      _dbt === 'oracle'
        ? `SELECT 1 FROM cssuseraccess WHERE TRIM(rollname) = :b1 AND ROWNUM <= 1`
        : `SELECT 1 FROM cssuseraccess WHERE TRIM(rollname) = $1 LIMIT 1`, [oldName]);
    if (!(exists.rows||[]).length)
      return res.status(404).json({ status: false, error: { errMessage: 'Role not found.' } });

    if (finalName !== oldName) {
      const collision = await appQuery(app,
        _dbt === 'oracle'
          ? `SELECT 1 FROM cssuseraccess WHERE TRIM(rollname) = :b1 AND ROWNUM <= 1`
          : `SELECT 1 FROM cssuseraccess WHERE TRIM(rollname) = $1 LIMIT 1`, [finalName]);
      if ((collision.rows||[]).length)
        return res.status(409).json({ status: false, error: { errMessage: 'Role name already exists.' } });

      const grps = await appQuery(app,
        _dbt === 'oracle'
          ? `SELECT groupid, userroles FROM cssusergroups WHERE userroles IS NOT NULL`
          : `SELECT groupid, userroles FROM cssusergroups WHERE userroles IS NOT NULL`);
      for (const g of (grps.rows||[])) {
        const gid = g.groupid ?? g.GROUPID;
        const groles = g.userroles ?? g.USERROLES ?? '';
        const parts = String(groles).split(',').map(s => s.trim()).filter(Boolean);
        if (!parts.includes(oldName)) continue;
        const updated = parts.map(p => p === oldName ? finalName : p).join(',');
        await appQuery(app,
          _dbt === 'oracle'
            ? `UPDATE cssusergroups SET userroles = :b1 WHERE groupid = :b2`
            : `UPDATE cssusergroups SET userroles = $1 WHERE groupid = $2`,
          [updated, gid]);
      }
    }

    await appQuery(app,
      _dbt === 'oracle'
        ? `DELETE FROM cssuseraccess WHERE TRIM(rollname) = :b1`
        : `DELETE FROM cssuseraccess WHERE TRIM(rollname) = $1`, [oldName]);

    if (permissions.length > 0) {
      const scrNames = permissions.map(p => (typeof p === 'object' && p !== null ? p.screen : String(p)).trim());
      const metaRows = [];
      for (const sn of scrNames) {
        const r = await appQuery(app,
          _dbt === 'oracle'
            ? `SELECT name, caption, type FROM csspages WHERE TRIM(name) = :b1`
            : `SELECT name, caption, type FROM csspages WHERE TRIM(name) = $1`, [sn]);
        if (r.rows[0]) metaRows.push(r.rows[0]);
      }
      const metaMap = new Map(metaRows.map(r => [(r.name||r.NAME||'').trim().toLowerCase(), r]));
      const now = new Date().toISOString();
      const _bool = (v) => _dbt === 'oracle' ? (v !== false ? 'T' : 'F') : (v !== false);
      for (const screen of permissions) {
        const crud = (typeof screen === 'object' && screen !== null) ? screen : { screen: String(screen).trim() };
        const scrName = (crud.screen ?? String(screen).trim()).trim();
        const m = metaMap.get(scrName.toLowerCase());
        if (_dbt === 'oracle') {
          await appQuery(app,
            `INSERT INTO cssuseraccess (rollname, tscreen, caption, stype, updatedon, can_new, can_view, can_edit, can_delete, can_all)
             VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10)`,
            [finalName, scrName, m?.caption ?? m?.CAPTION ?? crud.caption ?? '',
             m?.type ?? m?.TYPE ?? crud.stype ?? 'p', now,
             _bool(crud.canNew), _bool(crud.canView), _bool(crud.canEdit), _bool(crud.canDelete), _bool(crud.canAll)]);
        } else {
          await appQuery(app,
            `INSERT INTO cssuseraccess (rollname, tscreen, caption, stype, updatedon, can_new, can_view, can_edit, can_delete, can_all)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [finalName, scrName, m?.caption ?? crud.caption ?? '',
             m?.type ?? crud.stype ?? 'p', now,
             crud.canNew !== false, crud.canView !== false, crud.canEdit !== false, crud.canDelete !== false, crud.canAll !== false]);
        }
      }
    }
    res.json({ status: true, data: { name: finalName, permcount: permissions.length }, error: null });
  } catch (err) { next(err); }
});

// ── DELETE /api/app-users/:app/roles/:name ────────────────────────────────────
// Remove a role: deletes all cssuseraccess rows with that rollname, and
// removes the role from any User Groups (cssusergroups.userroles CSV) that
// reference it. Refuses if any user (cssusers.userrole) is currently set to
// this role name — better to surface the conflict than silently break logins.
router.delete('/:app/roles/:name', authenticate, async (req, res, next) => {
  const { app } = req.params;
  const name = decodeURIComponent(req.params.name).trim();
  try {
    const _dbt = resolveDbType(app);
    const refs = await appQuery(app,
      _dbt === 'oracle'
        ? `SELECT CAST(COUNT(*) AS NUMBER) AS n FROM cssusers WHERE TRIM(userrole) = :b1`
        : `SELECT COUNT(*)::int AS n FROM cssusers WHERE TRIM(userrole) = $1`, [name]);
    const n = refs.rows[0]?.n ?? refs.rows[0]?.N ?? 0;
    if (Number(n) > 0)
      return res.status(409).json({ status: false, error: { errMessage: `Cannot delete: ${n} user(s) are directly assigned to this role.` } });

    const del = await appQuery(app,
      _dbt === 'oracle'
        ? `DELETE FROM cssuseraccess WHERE TRIM(rollname) = :b1`
        : `DELETE FROM cssuseraccess WHERE TRIM(rollname) = $1`, [name]);
    if (!(del.rows||del.rowCount)) {
      // Check if it actually existed
    }

    const grps = await appQuery(app, `SELECT groupid, userroles FROM cssusergroups WHERE userroles IS NOT NULL`);
    for (const g of (grps.rows||[])) {
      const gid = g.groupid ?? g.GROUPID;
      const groles = g.userroles ?? g.USERROLES ?? '';
      const parts = String(groles).split(',').map(s => s.trim()).filter(Boolean);
      if (!parts.includes(name)) continue;
      const updated = parts.filter(p => p !== name).join(',');
      await appQuery(app,
        _dbt === 'oracle'
          ? `UPDATE cssusergroups SET userroles = :b1 WHERE groupid = :b2`
          : `UPDATE cssusergroups SET userroles = $1 WHERE groupid = $2`,
        [updated, gid]);
    }
    res.json({ status: true, data: { name }, error: null });
  } catch (err) { next(err); }
});

// ── GET /api/app-users/:app/screens ───────────────────────────────────────────
// Returns the menu hierarchy as a tree, with form leaves underneath. Used by
// the role-permissions UI. The structure mirrors csspages: type 'h' = header
// (folder), type 'p' = page (form leaf with checkbox).
router.get('/:app/screens', authenticate, async (req, res, next) => {
  try {
    const { app } = req.params;
    const { rows } = await appQuery(app, `
      SELECT name, caption, type, parent, pageord, levelno, pagetype, visible
        FROM csspages
       ORDER BY levelno ASC, pageord ASC
    `);
    // Build a tree from the flat list. parent is either null/'' (top-level) or
    // another row's name. We also expose every row as a flat list so the
    // client can compute "select all" / counts cheaply.
    const trimmed = rows.map(r => ({
      name:    (r.name ?? '').trim(),
      caption: r.caption ?? '',
      type:    r.type ?? 'p',
      parent:  (r.parent ?? '').trim() || null,
      pagetype: r.pagetype ?? '',
      visible: r.visible ?? '',
      children: [],
    }));
    const byName = new Map(trimmed.map(r => [r.name, r]));
    const roots = [];
    for (const r of trimmed) {
      if (r.parent && byName.has(r.parent)) byName.get(r.parent).children.push(r);
      else roots.push(r);
    }
    res.json({ status: true, tree: roots, flat: trimmed.map(({ children, ...rest }) => rest) });
  } catch (err) { next(err); }
});


// ══════════════════════════════════════════════════════════════════════════════
// USER-GROUP MANAGEMENT  (per-app cssusergroups)
// ══════════════════════════════════════════════════════════════════════════════
//
// A "User Group" is a row in cssusergroups whose userroles column is a CSV
// of role names. Each role name maps to a rollname in cssuseraccess.
//
// One user (cssusers.userrole) is assigned ONE group → at login the server
// expands group → CSV of roles → unioned cssuseraccess.tscreen → JWT.permissions.
//
// Backwards compatible: if user.userrole names a single role directly (not a
// group), login still works.

// ── GET /api/app-users/:app/usergroups ────────────────────────────────────────
// List of groups with role-count badges.
router.get('/:app/usergroups', authenticate, async (req, res, next) => {
  try {
    const { app } = req.params;
    const { rows } = await appQuery(app, `
      SELECT groupid AS id,
             groupname AS name,
             COALESCE(userroles, '') AS userroles
        FROM cssusergroups
       ORDER BY groupname
    `);
    const groups = rows.map(r => {
      const id   = r.id   ?? r.ID   ?? r.groupid   ?? r.GROUPID;
      const name = r.name ?? r.NAME ?? r.groupname  ?? r.GROUPNAME ?? '';
      const ur   = r.userroles ?? r.USERROLES ?? '';
      const roles = String(ur).split(',').map(s => s.trim()).filter(Boolean);
      return { id, name, roles, rollcount: roles.length };
    });
    res.json({ status: true, groups });
  } catch (err) { next(err); }
});

// ── GET /api/app-users/:app/usergroups/:id ────────────────────────────────────
// Single group with the array of role names it contains.
router.get('/:app/usergroups/:id', authenticate, async (req, res, next) => {
  try {
    const { app, id } = req.params;
    const grp = await appQuery(app,
      `SELECT groupid AS id, groupname AS name, COALESCE(userroles, '') AS userroles
         FROM cssusergroups WHERE groupid = $1`, [id]);
    if (!grp.rows.length) return res.status(404).json({ status: false, error: { errMessage: 'Group not found.' } });
    const r = grp.rows[0];
    const roles = String(r.userroles).split(',').map(s => s.trim()).filter(Boolean);
    res.json({ status: true, group: { id: r.id, name: r.name, roles } });
  } catch (err) { next(err); }
});

// ── POST /api/app-users/:app/usergroups ───────────────────────────────────────
// Create a group. Body: { name, roles: ["role1", "role2", ...] }
router.post('/:app/usergroups', authenticate, async (req, res, next) => {
  const { app } = req.params;
  const { name, roles = [] } = req.body || {};
  const trimmed = (name || '').trim();
  if (!trimmed) {
    return res.status(400).json({ status: false, error: { errMessage: 'Group name is required.' } });
  }
  if (!Array.isArray(roles)) {
    return res.status(400).json({ status: false, error: { errMessage: 'roles must be an array.' } });
  }
  try {
    const _dbt = resolveDbType(app);
    const dup = await appQuery(app,
      _dbt === 'oracle'
        ? `SELECT 1 FROM cssusergroups WHERE TRIM(groupname) = :b1`
        : `SELECT 1 FROM cssusergroups WHERE TRIM(groupname) = $1`, [trimmed]);
    if ((dup.rows||[]).length)
      return res.status(409).json({ status: false, error: { errMessage: 'Group name already exists.' } });

    const csv = roles.map(r => String(r).trim()).filter(Boolean).join(',');
    await appQuery(app,
      _dbt === 'oracle'
        ? `INSERT INTO cssusergroups (groupname, userroles) VALUES (:b1, :b2)`
        : `INSERT INTO cssusergroups (groupname, userroles) VALUES ($1, $2)`,
      [trimmed, csv]);

    // Fetch new group id
    const newGrp = await appQuery(app,
      _dbt === 'oracle'
        ? `SELECT groupid FROM cssusergroups WHERE TRIM(groupname) = :b1`
        : `SELECT groupid FROM cssusergroups WHERE TRIM(groupname) = $1`, [trimmed]);
    const newId = (newGrp.rows[0]?.groupid ?? newGrp.rows[0]?.GROUPID) || null;

    res.status(201).json({
      status: true,
      data: { id: newId, name: trimmed, roles: csv ? csv.split(',') : [], rollcount: csv ? csv.split(',').length : 0 },
      error: null,
    });
  } catch (err) { next(err); }
});

// ── PUT /api/app-users/:app/usergroups/:id ────────────────────────────────────
// Update a group's name and/or role list. Body: { name?, roles? }
router.put('/:app/usergroups/:id', authenticate, async (req, res, next) => {
  const { app, id } = req.params;
  const { name, roles } = req.body || {};
  if (roles !== undefined && !Array.isArray(roles)) {
    return res.status(400).json({ status: false, error: { errMessage: 'roles must be an array.' } });
  }
  try {
    const _dbt = resolveDbType(app);
    const grp = await appQuery(app,
      _dbt === 'oracle'
        ? `SELECT groupname FROM cssusergroups WHERE groupid = :b1`
        : `SELECT groupname FROM cssusergroups WHERE groupid = $1`, [id]);
    if (!(grp.rows||[]).length)
      return res.status(404).json({ status: false, error: { errMessage: 'Group not found.' } });

    const oldName = String(grp.rows[0]?.groupname ?? grp.rows[0]?.GROUPNAME ?? '').trim();
    const finalName = (name && String(name).trim()) || oldName;
    if (finalName !== oldName) {
      const dup = await appQuery(app,
        _dbt === 'oracle'
          ? `SELECT 1 FROM cssusergroups WHERE TRIM(groupname) = :b1 AND groupid <> :b2`
          : `SELECT 1 FROM cssusergroups WHERE TRIM(groupname) = $1 AND groupid <> $2`, [finalName, id]);
      if ((dup.rows||[]).length)
        return res.status(409).json({ status: false, error: { errMessage: 'Group name already exists.' } });
      await appQuery(app,
        _dbt === 'oracle'
          ? `UPDATE cssusers SET userrole = :b1 WHERE TRIM(userrole) = :b2`
          : `UPDATE cssusers SET userrole = $1 WHERE TRIM(userrole) = $2`, [finalName, oldName]);
    }
    const csv = roles !== undefined ? roles.map(r => String(r).trim()).filter(Boolean).join(',') : null;
    if (csv !== null) {
      await appQuery(app,
        _dbt === 'oracle'
          ? `UPDATE cssusergroups SET groupname = :b1, userroles = :b2 WHERE groupid = :b3`
          : `UPDATE cssusergroups SET groupname = $1, userroles = $2 WHERE groupid = $3`,
        [finalName, csv, id]);
    } else {
      await appQuery(app,
        _dbt === 'oracle'
          ? `UPDATE cssusergroups SET groupname = :b1 WHERE groupid = :b2`
          : `UPDATE cssusergroups SET groupname = $1 WHERE groupid = $2`,
        [finalName, id]);
    }
    const csvFinal = (roles ?? []).map(r => String(r).trim()).filter(Boolean);
    res.json({ status: true, data: { id: parseInt(id, 10), name: finalName, roles: csvFinal, rollcount: csvFinal.length }, error: null });
  } catch (err) { next(err); }
});

// ── DELETE /api/app-users/:app/usergroups/:id ─────────────────────────────────
// Refuses if any user (cssusers.userrole) is assigned to this group.
router.delete('/:app/usergroups/:id', authenticate, async (req, res, next) => {
  const { app, id } = req.params;
  try {
    const _dbt = resolveDbType(app);
    const grp = await appQuery(app,
      _dbt === 'oracle'
        ? `SELECT groupname FROM cssusergroups WHERE groupid = :b1`
        : `SELECT groupname FROM cssusergroups WHERE groupid = $1`, [id]);
    if (!(grp.rows||[]).length)
      return res.status(404).json({ status: false, error: { errMessage: 'Group not found.' } });
    const groupname = String(grp.rows[0]?.groupname ?? grp.rows[0]?.GROUPNAME ?? '').trim();
    const refs = await appQuery(app,
      _dbt === 'oracle'
        ? `SELECT CAST(COUNT(*) AS NUMBER) AS n FROM cssusers WHERE TRIM(userrole) = :b1`
        : `SELECT COUNT(*)::int AS n FROM cssusers WHERE TRIM(userrole) = $1`, [groupname]);
    const n = refs.rows[0]?.n ?? refs.rows[0]?.N ?? 0;
    if (Number(n) > 0)
      return res.status(409).json({ status: false, error: { errMessage: `Cannot delete: ${n} user(s) are assigned to this group.` } });
    await appQuery(app,
      _dbt === 'oracle'
        ? `DELETE FROM cssusergroups WHERE groupid = :b1`
        : `DELETE FROM cssusergroups WHERE groupid = $1`, [id]);
    res.json({ status: true, data: { id: parseInt(id, 10) }, error: null });
  } catch (err) {
    next(err);
  } finally {
    client.release();
  }
});


// ── Record Lock Store ─────────────────────────────────────────────────────────
// In-memory map: `${app}::${formName}::${recId}` → { username, lockedAt }
// Locks auto-expire after LOCK_TTL_MS (default 30 min) to handle browser crashes.
// On an explicit unlock (form close / navigate away) the client calls DELETE /lock.
const LOCK_TTL_MS = parseInt(process.env.RECORD_LOCK_TTL_MS || String(30 * 60 * 1000), 10);
const _recordLocks = new Map(); // key → { username, lockedAt }

function _lockKey(app, form, recId) {
  return `${app}::${form}::${recId}`;
}
function _pruneExpiredLocks() {
  const now = Date.now();
  for (const [key, lock] of _recordLocks) {
    if (now - lock.lockedAt > LOCK_TTL_MS) _recordLocks.delete(key);
  }
}

// Middleware: verify app-user JWT (username+app payload, not admin id+email payload).
// App users send the same Bearer token issued at /:app/login.
function appUserAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ status: false, error: { errMessage: 'Token required.' } });
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'css-secret');
    req.appUser = decoded; // { username, userrole, app, usergroup, ... }
    next();
  } catch {
    return res.status(401).json({ status: false, error: { errMessage: 'Invalid or expired token.' } });
  }
}

// POST /api/app-users/:app/form/:name/:id/lock
router.post('/:app/form/:name/:id/lock', appUserAuth, (req, res) => {
  _pruneExpiredLocks();
  const { app, name, id } = req.params;
  const username = req.appUser?.username || 'unknown';
  const key = _lockKey(app, name, id);
  const existing = _recordLocks.get(key);

  if (existing) {
    if (existing.username === username) {
      existing.lockedAt = Date.now();
      return res.json({ locked: true });
    }
    return res.json({ locked: false, lockedBy: existing.username, lockedAt: existing.lockedAt });
  }

  _recordLocks.set(key, { username, lockedAt: Date.now() });
  res.json({ locked: true });
});

// DELETE /api/app-users/:app/form/:name/:id/lock
router.delete('/:app/form/:name/:id/lock', appUserAuth, (req, res) => {
  const { app, name, id } = req.params;
  const username = req.appUser?.username || 'unknown';
  const key = _lockKey(app, name, id);
  const existing = _recordLocks.get(key);
  if (!existing) return res.json({ released: true });
  const isAdmin = req.appUser?.userrole === 'admin';
  if (existing.username !== username && !isAdmin) {
    return res.status(403).json({ status: false, error: { errMessage: 'Lock held by another user.' } });
  }
  _recordLocks.delete(key);
  res.json({ released: true });
});

// GET /api/app-users/:app/form/:name/:id/lock
router.get('/:app/form/:name/:id/lock', appUserAuth, (req, res) => {
  _pruneExpiredLocks();
  const { app, name, id } = req.params;
  const key = _lockKey(app, name, id);
  const existing = _recordLocks.get(key);
  if (!existing) return res.json({ locked: false });
  res.json({ locked: true, lockedBy: existing.username, lockedAt: existing.lockedAt });
});

// ══════════════════════════════════════════════════════════════════════════════
// ADMIN-ONLY ROUTES — app-user tokens are blocked below this line
// ══════════════════════════════════════════════════════════════════════════════

// Admin guard — app-user tokens carry 'username'+'app', admin tokens carry 'id'+'email'
router.use((req, res, next) => {
  if (!req.user?.id && !req.user?.email) {
    return res.status(403).json({ message: 'Admin token required.' });
  }
  next();
});

// ── GET /api/app-users/:app  — list users ────────────────────────────────────
router.get('/:app', async (req, res, next) => {
  try {
    // Lazy, idempotent migration: ensure sms/captcha exist on this schema's
    // cssusers (no-op once added) so schemas created before these columns
    // existed keep working.
    await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS sms VARCHAR(255) DEFAULT 'F'`);
    await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS captcha VARCHAR(255) DEFAULT 'F'`);
    await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS application VARCHAR(255) DEFAULT 'F'`);
    await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS loginsession VARCHAR(255) DEFAULT 'F'`);
    await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS isactive VARCHAR(1) DEFAULT 'T'`);
    await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS skiplogincontrol VARCHAR(255) DEFAULT 'F'`);
    await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS pwdchgdt DATE DEFAULT CURRENT_DATE`);
    await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS chat VARCHAR(1) DEFAULT 'F'`);
    await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS chatbot VARCHAR(1) DEFAULT 'F'`);
    const { rows } = await appQuery(req.params.app,
      `SELECT username, userrole, rollno, build, email, reportingto, usergroup, sms, captcha, application, loginsession, skiplogincontrol, isactive, chat, COALESCE(chatbot,'F') as chatbot, COALESCE(debug,'F') as debug, COALESCE(defaultpage,'') as defaultpage FROM cssusers ORDER BY username`
    );
    res.json({ users: rows, app: req.params.app });
  } catch (err) { next(err); }
});

// ── POST /api/app-users/:app  — create user ──────────────────────────────────
router.post('/:app', async (req, res, next) => {
  try {
    const { username, password, userrole = 'default', rollno = 1,
            build = 'F', email = '', reportingto = '', usergroup = 'default',
            sms = 'F', captcha = 'F', application = 'F', loginsession = 'F', skiplogincontrol = 'F',
            isactive = 'T', chat = 'F', chatbot = 'F', debug = 'F' } = req.body;
    if (!username || !password)
      return res.status(400).json({ message: 'username and password are required.' });
    // Only run DDL migrations on PG (Oracle/MSSQL columns already created by createDBDefTable)
    if ((resolveDbType(req.params.app) || 'postgres') === 'postgres') {
      await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS skiplogincontrol VARCHAR(255) DEFAULT 'F'`).catch(()=>{});
      await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS isactive VARCHAR(1) DEFAULT 'T'`).catch(()=>{});
      await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS chat VARCHAR(1) DEFAULT 'F'`).catch(()=>{});
      await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS chatbot VARCHAR(1) DEFAULT 'F'`).catch(()=>{});
    }
    const hashed = await bcrypt.hash(password, 10);
    const _dbt = resolveDbType(req.params.app);
    // Check if user already exists
    const _existRes = await appQuery(req.params.app,
      CSS_SQL.selectUser(_dbt), [username]);
    if (_existRes.rows[0]) return res.status(409).json({ message: `Username "${username}" already exists.` });
    // Insert new user (DB-native SQL — no RETURNING, no ON CONFLICT)
    if (_dbt === 'oracle') {
      await appQuery(req.params.app,
        await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS debug VARCHAR(1) DEFAULT 'F'`).catch(()=>{})
        `INSERT INTO cssusers (username, password, userrole, rollno, build, email, reportingto, usergroup, sms, captcha, application, loginsession, skiplogincontrol, isactive, chat, chatbot, debug)
         VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10,:b11,:b12,:b13,:b14,:b15,:b16)`,
        [username, hashed, userrole, rollno, build, email, reportingto, usergroup, sms, captcha, application, loginsession, skiplogincontrol, isactive, chat, chatbot, debug ?? 'F']
      );
    } else {
      await appQuery(req.params.app,
        `INSERT INTO cssusers (username, password, userrole, rollno, build, email, reportingto, usergroup, sms, captcha, application, loginsession, skiplogincontrol, isactive, chat, chatbot, debug)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [username, hashed, userrole, rollno, build, email, reportingto, usergroup, sms, captcha, application, loginsession, skiplogincontrol, isactive, chat, chatbot, debug ?? 'F']
      );
    }
    const _newUser = await appQuery(req.params.app, CSS_SQL.selectUser(_dbt), [username]);
    res.status(201).json({ user: _newUser.rows[0] || { username }, app: req.params.app });
  } catch (err) { next(err); }
});

// ── PUT /api/app-users/:app/:username  — update user ─────────────────────────
router.put('/:app/:username', async (req, res, next) => {
  try {
    const { app, username } = req.params;
    if ((resolveDbType(app) || 'postgres') === 'postgres') {
      await appQuery(app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS skiplogincontrol VARCHAR(255) DEFAULT 'F'`).catch(()=>{});
      await appQuery(app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS isactive VARCHAR(1) DEFAULT 'T'`).catch(()=>{});
      await appQuery(app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS chat VARCHAR(1) DEFAULT 'F'`).catch(()=>{});
      await appQuery(app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS chatbot VARCHAR(1) DEFAULT 'F'`).catch(()=>{});
    }
    const { password, userrole, rollno, build, email, reportingto, usergroup, sms, captcha, application, loginsession, skiplogincontrol, isactive, chat, chatbot, debug, defaultpage } = req.body;
    const fields = [], values = [];
    let idx = 1;
    if (userrole    !== undefined) { fields.push(`userrole    = $${idx++}`); values.push(userrole); }
    if (rollno      !== undefined) { fields.push(`rollno      = $${idx++}`); values.push(rollno); }
    if (build       !== undefined) { fields.push(`build       = $${idx++}`); values.push(build); }
    if (email       !== undefined) { fields.push(`email       = $${idx++}`); values.push(email); }
    if (reportingto !== undefined) { fields.push(`reportingto = $${idx++}`); values.push(reportingto); }
    if (usergroup   !== undefined) { fields.push(`usergroup   = $${idx++}`); values.push(usergroup); }
    if (sms         !== undefined) { fields.push(`sms         = $${idx++}`); values.push(sms); }
    if (captcha     !== undefined) { fields.push(`captcha     = $${idx++}`); values.push(captcha); }
    if (application  !== undefined) { fields.push(`application  = $${idx++}`); values.push(application); }
    if (loginsession !== undefined) { fields.push(`loginsession = $${idx++}`); values.push(loginsession); }
    if (skiplogincontrol !== undefined) { fields.push(`skiplogincontrol = $${idx++}`); values.push(skiplogincontrol); }
    if (isactive    !== undefined) { fields.push(`isactive    = $${idx++}`); values.push(isactive); }
    if (chat        !== undefined) { fields.push(`chat        = $${idx++}`); values.push(chat); }
    if (chatbot     !== undefined) { fields.push(`chatbot     = $${idx++}`); values.push(chatbot); }
    // Ensure debug column exists (migration guard — runs once, safe to repeat)
    await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS debug VARCHAR(1) DEFAULT 'F'`).catch(()=>{})
    if (debug       !== undefined) { fields.push(`debug       = $${idx++}`); values.push(debug); }
    // defaultpage — open specific form/report/cview/dashboard after login
    await appQuery(req.params.app, `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS defaultpage VARCHAR(255) DEFAULT ''`).catch(()=>{})
    if (defaultpage !== undefined) { fields.push(`defaultpage = $${idx++}`); values.push(defaultpage); }
    if (password) { fields.push(`password = $${idx++}`); values.push(await bcrypt.hash(password, 10)); fields.push(`pwdchgdt = CURRENT_DATE`); }
    if (!fields.length) return res.status(400).json({ message: 'No fields to update.' });
    values.push(username);
    const _updDbt = resolveDbType(app);
    let _updSQL;
    if (_updDbt === 'oracle') {
      // Oracle: convert $N params to :bN
      let _oraFields = fields.map((f, i) => {
        // replace $N placeholder with :bN
        return f.replace(/\$\d+/, `:b${i + 1}`);
      });
      // Also fix CURRENT_DATE → TRUNC(SYSDATE) for Oracle
      _oraFields = _oraFields.map(f => f.replace(/CURRENT_DATE/g, 'TRUNC(SYSDATE)'));
      _updSQL = `UPDATE cssusers SET ${_oraFields.join(', ')} WHERE username = :b${idx}`;
    } else {
      _updSQL = `UPDATE cssusers SET ${fields.join(', ')} WHERE username = $${idx}`;
    }
    await appQuery(app, _updSQL, values);
    // Fetch updated user
    const _updRes = await appQuery(app, CSS_SQL.selectUser(_updDbt), [username]);
    if (!_updRes.rows[0]) return res.status(404).json({ message: 'User not found.' });
    res.json({ user: _updRes.rows[0], app });
  } catch (err) { next(err); }
});

// ── DELETE /api/app-users/:app/:username ─────────────────────────────────────
router.delete('/:app/:username', async (req, res, next) => {
  try {
    const { app, username } = req.params;
    if (username === 'admin') return res.status(403).json({ message: 'Cannot delete admin.' });
    const { rowCount } = await appQuery(app, 'DELETE FROM cssusers WHERE username = $1', [username]);
    if (!rowCount) return res.status(404).json({ message: 'User not found.' });
    res.status(204).send();
  } catch (err) { next(err); }
});



// ── GET /api/app-users/:app/connections — list active sessions ────────────────
router.get('/:app/connections', authenticate, async (req, res) => {
  try {
    const { app } = req.params
    const dt = resolveDbType(app)

    // Check if currentpage column exists (DB-aware)
    let hasCurrentPage = false
    try {
      if (dt === 'oracle') {
        // Try selecting it — ORA-00904 means it does not exist
        await appQuery(app, `SELECT currentpage FROM cssconnections WHERE ROWNUM=1`)
        hasCurrentPage = true
      } else {
        const colCheck = await appQuery(app,
          `SELECT 1 FROM information_schema.columns
           WHERE table_name='cssconnections' AND column_name='currentpage' LIMIT 1`)
        hasCurrentPage = colCheck.rows.length > 0
      }
    } catch (e) {
      hasCurrentPage = false
    }

    let rows
    if (dt === 'oracle') {
      const selectCols = hasCurrentPage
        ? `username, usergroup, logintime, currentpage, COUNT(*) OVER (PARTITION BY username) AS logincount`
        : `username, usergroup, logintime, NULL AS currentpage, COUNT(*) OVER (PARTITION BY username) AS logincount`
      const r = await appQuery(app,
        `SELECT ${selectCols} FROM cssconnections ORDER BY logintime DESC NULLS LAST`)
      // Normalize Oracle uppercase column names
      rows = (r.rows || []).map(row => ({
        username:    row.username    || row.USERNAME,
        usergroup:   row.usergroup   || row.USERGROUP,
        logintime:   row.logintime   || row.LOGINTIME,
        currentpage: row.currentpage || row.CURRENTPAGE || null,
        logincount:  Number(row.logincount || row.LOGINCOUNT || 1),
      }))
    } else {
      const selectCols = hasCurrentPage
        ? `username, usergroup, logintime, currentpage, COUNT(*) OVER (PARTITION BY username) AS logincount`
        : `username, usergroup, logintime, NULL AS currentpage, COUNT(*) OVER (PARTITION BY username) AS logincount`
      const r = await appQuery(app,
        `SELECT ${selectCols} FROM cssconnections ORDER BY logintime DESC NULLS LAST`)
      rows = r.rows
    }
    res.json({ connections: rows })
  } catch (e) {
    res.status(500).json({ message: e.message })
  }
})

// ── DELETE /api/app-users/:app/connections/:username — kick single user ───────
router.delete('/:app/connections/:username', authenticate, async (req, res) => {
  try {
    const { app, username } = req.params
    await appQuery(app, `DELETE FROM cssconnections WHERE username = $1`, [username])
    res.json({ success: true })
  } catch (e) {
    res.status(500).json({ message: e.message })
  }
})

// ── DELETE /api/app-users/:app/connections — kick all users ──────────────────
router.delete('/:app/connections', authenticate, async (req, res) => {
  try {
    const { app } = req.params
    await appQuery(app, `DELETE FROM cssconnections`)
    res.json({ success: true })
  } catch (e) {
    res.status(500).json({ message: e.message })
  }
})


// ── upsertCssPage: Oracle-safe csspages upsert ───────────────────────────────
async function upsertCssPage(app, name, caption, pageord, user, pagecat, pagetype) {
  const dt = resolveDbType(app)
  if (dt === 'oracle') {
    const chk = await appQuery(app, `SELECT id FROM csspages WHERE TRIM(name)=:b1 AND ROWNUM<=1`, [name])
    if ((chk.rows||[]).length > 0) {
      await appQuery(app,
        `UPDATE csspages SET caption=:b1,pagetype=:b2,pagecat=:b3,updateby=:b4,updateon=SYSDATE WHERE TRIM(name)=:b5`,
        [caption, pagetype||'Form', pagecat||name, user, name])
    } else {
      await appQuery(app,
        `INSERT INTO csspages (name,caption,visible,type,parent,levelno,pageord,createdby,createdon,updateby,updateon,pagetype,pagecat)
         VALUES (:b1,:b2,'T','p',null,0,:b3,:b4,SYSDATE,:b5,SYSDATE,:b6,:b7)`,
        [name, caption, pageord||0, user, user, pagetype||'Form', pagecat||name])
    }
  } else {
    await appQuery(app,
      `INSERT INTO csspages (name,caption,visible,type,parent,levelno,pageord,createdby,createdon,updateby,updateon,pagetype,pagecat)
       VALUES ($1,$2,'T','p',null,0,$3,$4,NOW(),$4,NOW(),$5,$6)
       ON CONFLICT (name) DO UPDATE
         SET caption=EXCLUDED.caption, pagetype=EXCLUDED.pagetype, pagecat=EXCLUDED.pagecat,
             updateby=EXCLUDED.updateby, updateon=NOW()`,
      [name, caption, pageord||0, user, pagetype||'Form', pagecat||name])
  }
}

module.exports = router;
module.exports.closeAllPools = closeAllPools;
module.exports.getPool = getPool;
module.exports.appQuery = appQuery;
module.exports.resolveDbType = resolveDbType;