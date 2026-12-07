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
const { authenticate, isSuperAdminReq } = require('../middleware/auth');
const mfa = require('../services/mfa');
const frxRender = require('../services/frxRender');
const { convertFr3 } = require('../services/fr3Convert');
const schemaCache = require('../services/schemaCache');
const { CSS_SQL, resolveDbType } = require('../services/db_router');
const { encryptPII, decryptPII } = require('../services/piiEncryption');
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
    // default port follows the database type — a 5432 fallback sent an Oracle app saved
    // without a port (CView) to the PostgreSQL port, and every connection was dropped
    port:     parseInt(parts.port || (dbtype === 'oracle' ? '1521' : dbtype === 'mssql' ? '1433' : dbtype === 'mysql' ? '3306' : '5432')),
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

// ── SQL text helpers: quoted strings / comments are not code ─────────────────
// Splits SQL into [isCode, text] parts: '...' ('' escape), "..." identifiers, $tag$...$tag$,
// -- line and /* */ block comments are kept as non-code so :params / keywords inside them
// are left alone (e.g. to_char(dt,'HH24:MI') must not turn :MI into a bind).
function _sqlParts(sql) {
  const out = []; let i = 0, start = 0; const n = sql.length;
  const push = (code, a, b) => { if (b > a) out.push([code, sql.slice(a, b)]); };
  while (i < n) {
    const c = sql[i], d = sql[i + 1];
    let end = -1;
    if (c === "'") { let j = i + 1; while (j < n) { if (sql[j] === "'") { if (sql[j + 1] === "'") { j += 2; continue; } break; } j++; } end = Math.min(j + 1, n); }
    else if (c === '"') { const j = sql.indexOf('"', i + 1); end = j < 0 ? n : j + 1; }
    else if (c === '-' && d === '-') { const j = sql.indexOf('\n', i); end = j < 0 ? n : j; }
    else if (c === '/' && d === '*') { const j = sql.indexOf('*/', i + 2); end = j < 0 ? n : j + 2; }
    else if (c === '$') { const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i)); if (m) { const j = sql.indexOf(m[0], i + m[0].length); end = j < 0 ? n : j + m[0].length; } }
    if (end > 0) { push(true, start, i); push(false, i, end); i = start = end; }
    else i++;
  }
  push(true, start, n);
  return out;
}
// String.replace applied to the code parts only
function _replaceInCode(sql, re, fn) {
  return _sqlParts(String(sql)).map(([code, t]) => (code ? t.replace(re, fn) : t)).join('');
}
// Report / lookup SQL must only read: one statement, no data-changing CTE
// (WITH d AS (DELETE ... RETURNING *) SELECT 1 starts with WITH but deletes rows).
function _readOnlySqlError(sql) {
  const code = _sqlParts(String(sql)).filter(([c]) => c).map(([, t]) => t).join(' ').trim().replace(/;+\s*$/, '');
  if (code.includes(';')) return 'Only one SELECT statement is allowed.';
  if (/\b(insert\s+into|update\s+[\w."]+\s+set|delete\s+from|merge\s+into|truncate|drop|alter|create|grant|revoke|copy)\b/i.test(code))
    return 'Only SELECT statements are allowed (no INSERT / UPDATE / DELETE / DDL).';
  return null;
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
  let processed = _replaceInCode(sql.trim().replace(/;+$/, ''), 
    /\bIN\s*\(\s*:([a-zA-Z_][a-zA-Z0-9_]*)\s*\)/gi,
    (_, name) => {
      if (!(name in paramMap)) {
        paramMap[name] = idx++;
        // same lookup as single params: case-insensitive, :_x = value / :x = label, option objects
        let raw = resolveParamVal(name, params);
        if (Array.isArray(raw)) raw = raw.map(v => (v && typeof v === 'object') ? (v.value ?? v.label ?? '') : v).join(',');
        else if (raw && typeof raw === 'object') raw = raw.value ?? raw.label ?? null;
        paramValues.push(raw !== null && raw !== undefined && raw !== '' ? String(raw) : null);
        paramCasts[name] = '';
      }
      return `= ANY(string_to_array($${paramMap[name]}, ','))`;
    }
  );

  // Step 2: remaining :param → $N::cast
  // Supports :_field (value/FK) and :field (label/text) conventions
  processed = _replaceInCode(processed, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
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
  // Remember the FIRST failing statement of a transaction. When a caller swallows that error and keeps
  // going, PostgreSQL answers every later command with 25P02 "current transaction is aborted" — this
  // lets the save routes show the real cause instead (see _firstTxError).
  if (!client.__txTrace) {
    client.__txTrace = true;
    const _oq = client.query.bind(client);
    client.query = function (...args) {
      const t = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].text) || '';
      if (/^\s*(BEGIN|START\s+TRANSACTION)/i.test(t)) client.__firstErr = null;
      const r = _oq(...args);
      if (r && typeof r.then === 'function') {
        return r.then(x => x, e => {
          if (e && e.code !== '25P02' && !client.__firstErr && !/^\s*(ROLLBACK|COMMIT)/i.test(t))
            client.__firstErr = { message: e.message, code: e.code, sql: t.replace(/\s+/g, ' ').slice(0, 300) };
          throw e;
        });
      }
      return r;
    };
  }
  client.__firstErr = null;
  return client;
}

// ══════════════════════════════════════════════════════════════════════════════
// PUBLIC ROUTES — no token required
// ══════════════════════════════════════════════════════════════════════════════

// ── GET /api/app-users/apps ───────────────────────────────────────────────────
// Grid DCs of a form: the schema JSON (cssforms.datafile) is authoritative; cssdocuments rows of an
// imported application can be missing or out of step, so they are only used to fill the gaps.
const _gridDocsOf = (schema, rows) => {
  const out = new Map();
  for (const r of rows ?? []) {
    const t = String(r.tablename ?? '').trim();
    if (t) out.set(t.toLowerCase(), { name: String(r.name ?? '').trim(), tablename: t });
  }
  for (const d of (schema?.documents ?? [])) {
    if (!d?.asGrid) continue;
    const t = String(d.tableName ?? '').trim();
    if (t && !out.has(t.toLowerCase())) out.set(t.toLowerCase(), { name: String(d.name ?? '').trim(), tablename: t });
  }
  return [...out.values()];
};
// sdPost may be stored as "" / null / an object by older designer versions — only a real array counts
const _trimSdPost = (arr) => (Array.isArray(arr) ? arr : []).map(p => p && typeof p === 'object' ? { ...p, ...(typeof p.appName === 'string' ? { appName: p.appName.trim() } : {}), ...(typeof p.sourcePage === 'string' ? { sourcePage: p.sourcePage.trim() } : {}), ...(typeof p.targetPage === 'string' ? { targetPage: p.targetPage.trim() } : {}) } : p)

// ── Post tab → Application (Target) "Is Dynamic" ───────────────────────────────
// post.appDynamic = true + post.appField = a header (dc1) field: that field's value on the
// source record is the target application (post.appName stays the design-time / fallback app).
const _isDynPost = (p) => !!p && (p.appDynamic === true || String(p.appDynamic).toLowerCase() === 'true') && !!String(p.appField || '').trim();
function _applyDynamicPostApp(post, rec) {
  if (!_isDynPost(post) || !rec || typeof rec !== 'object') return post;
  const f = String(post.appField).trim().toLowerCase();
  const k = Object.keys(rec).find(x => x.toLowerCase() === f);
  let v = k ? rec[k] : undefined;
  if (v && typeof v === 'object' && 'value' in v) v = v.value;
  v = String(v ?? '').trim();
  if (!v) return post;                                  // empty → keep the design-time app
  try {   // databases.json labels are matched exactly by resolveApp — use the configured spelling
    const { display = [] } = JSON.parse(fs.readFileSync(DB_JSON, 'utf8'));
    const hit = display.find(d => String(d.lable || '').trim().toLowerCase() === v.toLowerCase());
    if (hit) post.appName = hit.lable;
    // not a configured app (e.g. a record saved as 'Accounts' before the app was renamed
    // 'Finance') → keep the post's own Application instead of failing the save
    else console.warn(`[sdPost:${post.postName}] ${post.appField} = "${v}" is not an application — using "${post.appName || '(current app)'}"`);
  } catch { post.appName = v; }
  return post;
}
// Same, reading the source header row from the database (delete / cancel paths)
async function _applyDynamicPostAppsFromDb(app, posts, tableName, pkCol, id, client) {
  if (!Array.isArray(posts) || !posts.some(_isDynPost)) return;
  const q = `SELECT * FROM "${tableName}" WHERE "${pkCol}" = $1`;
  const r = await (client ? client.query(q, [id]) : appQuery(app, q, [id])).catch(() => ({ rows: [] }));
  posts.forEach(p => _applyDynamicPostApp(p, r.rows?.[0]));
}


// ── csstrace: stock-trace metadata (one row per Trace Type × traced Post) ────────────────────
// Written on every form save when Form Properties → Trace = true; cleared when Trace = false / form deleted.
// Columns: screenname, screencaption, tracetype, scrtablename (1st DC table), postname, traceeffect,
//          posttablename (Target Form's 1st DC table). Never blocks the form save.
async function syncCssTrace(app, frm) {
  try {
    if (resolveDbType(app) === 'oracle') return;
    const name = String(frm?.name || '').trim();
    if (!name) return;
    await appQuery(app, `DELETE FROM csstrace WHERE TRIM(screenname) = $1`, [name]).catch(() => {});
    if (!frm.trace) return;
    await appQuery(app, `CREATE TABLE IF NOT EXISTS csstrace (
      id bigserial PRIMARY KEY, screenname varchar(100), screencaption varchar(255), tracetype varchar(30),
      scrtablename varchar(100), postname varchar(100), traceeffect varchar(10), posttablename varchar(100),
      createdon timestamp DEFAULT now(), updatedon timestamp DEFAULT now())`);
    const firstTable = (f) => String(((f && f.documents) || []).find(d => d && d.tableName)?.tableName || '').trim();
    const scrTable = firstTable(frm);
    const types = (Array.isArray(frm.traceType) ? frm.traceType : [frm.traceType || 'Trace 1']).filter(Boolean);
    const posts = (Array.isArray(frm.sdPost) ? frm.sdPost : []).filter(p => p && p.trace);
    const pts = [];
    for (const p of posts) {
      let postTable = '';
      try {
        const tApp = String(p.appName || '').trim() || app;
        const { rows } = await appQuery(tApp, `SELECT datafile FROM cssforms WHERE TRIM(name) = $1`, [String(p.targetPage || '').trim()]);
        if (rows.length && rows[0].datafile) postTable = firstTable(typeof rows[0].datafile === 'string' ? JSON.parse(rows[0].datafile) : rows[0].datafile);
      } catch { /* leave blank */ }
      pts.push({ postname: String(p.postName || '').trim(), effect: String(p.traceEffect || 'None'), postTable });
    }
    const cap = String(frm.caption || '').trim();
    for (const t of types) {
      const list = pts.length ? pts : [{ postname: '', effect: '', postTable: '' }];
      for (const x of list) {
        await appQuery(app,
          `INSERT INTO csstrace (screenname, screencaption, tracetype, scrtablename, postname, traceeffect, posttablename) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [name, cap, t, scrTable, x.postname, x.effect, x.postTable]);
      }
    }
  } catch (e) { console.error('[csstrace] sync failed:', e.message); }
}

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
// ── css-app → css-dev handoff ("Developer Mode" in the css-app user menu) ─────────
// The signed-in css-app user (Build access) opens css-dev in a new tab without typing the
// password again. css-dev's 2FA still applies. Only a ONE-TIME code (single use, 60 s) goes to
// the new tab in the URL; the tab swaps it for its own css-dev session (redeem).
const _devHandoffs = new Map();   // code → { app, username, tokenPayload, respUser, exp }
function _issueDevHandoff(p) {
  const now = Date.now();
  for (const [k, v] of _devHandoffs) if (v.exp < now) _devHandoffs.delete(k);
  const code = require('crypto').randomBytes(24).toString('base64url');
  _devHandoffs.set(code, { app: p.app, username: p.username, tokenPayload: p.tokenPayload, respUser: p.respUser, exp: now + 60_000 });
  return code;
}

router.post('/:app/dev-handoff', authenticate, async (req, res, next) => {
  try {
    const { app } = req.params;
    if (!req.user?.username || (req.user.app && req.user.app !== app))
      return res.status(403).json({ message: 'Sign in to this application first.' });
    const _dbt = resolveDbType(app);
    const { rows } = await appQuery(app, CSS_SQL.selectUser(_dbt), [req.user.username]);
    const user = rows[0];
    // same checks as a css-dev login
    if (!user || user.isactive === 'F') return res.status(403).json({ message: 'User is not active.' });
    if (String(user.build ?? '').trim().toUpperCase() !== 'T')
      return res.status(403).json({ message: 'Build Access not granted. Contact your administrator.', code: 'NO_BUILD_ACCESS' });
    try {
      const { getLicencefile } = require('./validateLicence');
      const expDate = (getLicencefile('Developer') || {}).expDate;
      if (expDate) {
        const today = new Date(); today.setHours(0, 0, 0, 0);
        const expiry = new Date(expDate); expiry.setHours(0, 0, 0, 0);
        if (today > expiry) return res.status(403).json({ message: `Developer licence expired on ${expiry.toLocaleDateString()}. Please renew your licence.`, code: 'LICENCE_EXPIRED' });
      }
    } catch (_) {}
    const { tokenPayload, respUser } = await buildLoginIdentity(app, user, _dbt);
    const pending = { app, username: user.username, tokenPayload, respUser, handoff: true };
    if (mfa.isRequiredForDev()) {
      const lockUntil = mfa.lockState(app, user.username);
      if (lockUntil) return res.status(429).json({ message: `Too many wrong codes. Try again after ${new Date(lockUntil).toLocaleTimeString()}.`, code: 'MFA_LOCKED' });
      const stage = mfa.isEnabled(app, user.username) ? 'verify' : 'setup';
      logger.security('DEV_HANDOFF_MFA_PENDING', { username: user.username, app, stage, ip: req.clientIp || req.ip });
      return res.json({ mfaRequired: true, mfaStage: stage, mfaToken: mfa.signPending({ ...pending, stage }), user: { username: user.username }, app });
    }
    logger.security('DEV_HANDOFF', { username: user.username, app, ip: req.clientIp || req.ip });
    res.json({ handoffCode: _issueDevHandoff(pending), devUrl: process.env.CSS_DEV_URL || null });
  } catch (err) { next(err); }
});

// css-dev (new tab): one-time code → css-dev session (same token a css-dev login issues)
router.post('/:app/dev-handoff/redeem', (req, res) => {
  const { app } = req.params;
  const code = String(req.body?.code || '');
  const h = _devHandoffs.get(code);
  _devHandoffs.delete(code);                     // single use, valid or not
  if (!h || h.exp < Date.now() || h.app !== app)
    return res.status(401).json({ message: 'This Developer Mode link has expired. Open Developer Mode again from css-app.', code: 'HANDOFF_EXPIRED' });
  const token = jwt.sign({ ...h.tokenPayload, client: 'dev', amr: ['handoff'] }, process.env.JWT_SECRET || 'css-secret', { expiresIn: '8h' });
  logger.security('LOGIN_SUCCESS', { username: h.username, app, ip: req.clientIp || req.ip, via: 'css-app handoff' });
  res.json({ token, user: h.respUser, app });
});

/** Token payload + response user for a signed-in user (permissions resolved from user
 *  groups / roles). Shared by the login and the css-app → css-dev handoff, so both
 *  produce exactly the same session. */
async function buildLoginIdentity(app, user, _dbt) {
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

  const tokenPayload = {
    username: user.username, userrole: user.userrole, app,
    // usergroup is included so per-request middleware (e.g. the menu
    // filter) can recognise unrestricted users (admin/default) without
    // a DB lookup.
    usergroup: user.usergroup,
    permissions: groupKind === 'admin' ? '*' : effectiveScreens,
    groupKind,
  };

  const { password: _pw, ...safeUser } = user;
  const respUser = { ...safeUser, permissions: groupKind === 'admin' ? '*' : effectiveScreens, groupKind, roles: effectiveRoles, defaultpage: user.defaultpage ?? '' };
  return { tokenPayload, respUser };
}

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
        // First: auto-clean stale sessions (no activity for > 30 minutes)
        // This handles browser-close without logout scenarios
        const staleCleanSql = {
          postgres: `DELETE FROM cssconnections WHERE username = $1 AND logintime < NOW() - INTERVAL '30 minutes'`,
          oracle:   `DELETE FROM cssconnections WHERE username = :b1 AND logintime < SYSDATE - 30/1440`,
          mssql:    `DELETE FROM cssconnections WHERE username = @p1 AND logintime < DATEADD(minute, -30, GETDATE())`,
          mysql:    `DELETE FROM cssconnections WHERE username = ? AND logintime < DATE_SUB(NOW(), INTERVAL 30 MINUTE)`,
        }[_dbt] || `DELETE FROM cssconnections WHERE username = $1 AND logintime < NOW() - INTERVAL '30 minutes'`
        try { await appQuery(app, staleCleanSql, [user.username]) } catch (_) {}

        const connRes = await appQuery(app, CSS_SQL.checkSession(_dbt), [user.username]);
        if ((connRes.rows[0]?.cnt ?? 0) > 0) {
          return res.status(409).json({
            message: 'This user is already logged in. Please log out from the other session before logging in again.',
          });
        }
      } catch (e) {
        console.error('[login] cssconnections check failed:', e.message);
      }
    }

    const { tokenPayload, respUser } = await buildLoginIdentity(app, user, _dbt);

    // ── css-dev: second factor (TOTP) ────────────────────────────────────────
    // Password is correct, but NO usable JWT is issued yet. The client gets a
    // 5-minute pending token (signed with a different secret, so authenticate()
    // rejects it) and must call /:app/mfa/setup + /:app/mfa/verify.
    // Disable with env CSS_DEV_MFA=off.
    if (isDevClient && mfa.isRequiredForDev()) {
      const lockUntil = mfa.lockState(app, user.username);
      if (lockUntil) {
        return res.status(429).json({
          message: `Too many wrong codes. Try again after ${new Date(lockUntil).toLocaleTimeString()}.`,
          code: 'MFA_LOCKED',
        });
      }
      const stage = mfa.isEnabled(app, user.username) ? 'verify' : 'setup';
      logger.security('LOGIN_MFA_PENDING', { username: user.username, app, stage, ip: req.clientIp || req.ip });
      return res.json({
        mfaRequired: true,
        mfaStage:    stage,
        mfaToken:    mfa.signPending({ app, username: user.username, stage, tokenPayload, respUser }),
        user:        { username: user.username },
        app,
      });
    }

    // ── css-app: second factor (TOTP) for users with "2FA for css-app" (css-admin → Users) ──
    // Same enrolment / codes as css-dev (one authenticator entry per user and app); the
    // pending token is marked client:'app' so the token issued after the code is a NORMAL
    // css-app token (not a css-dev one).
    if (!isDevClient && String(user.appmfa ?? 'F').trim().toUpperCase() === 'T') {
      const lockUntil = mfa.lockState(app, user.username);
      if (lockUntil) {
        return res.status(429).json({
          message: `Too many wrong codes. Try again after ${new Date(lockUntil).toLocaleTimeString()}.`,
          code: 'MFA_LOCKED',
        });
      }
      const stage = mfa.isEnabled(app, user.username) ? 'verify' : 'setup';
      logger.security('LOGIN_MFA_PENDING', { username: user.username, app, stage, client: 'app', ip: req.clientIp || req.ip });
      return res.json({
        mfaRequired: true,
        mfaStage:    stage,
        mfaToken:    mfa.signPending({ app, username: user.username, stage, tokenPayload, respUser, client: 'app', usergroup: user.usergroup ?? null }),
        user:        { username: user.username },
        app,
      });
    }

    const token = jwt.sign(tokenPayload, process.env.JWT_SECRET || 'css-secret', { expiresIn: '8h' });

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
      user: respUser,
      app,
    });

  } catch (err) { next(err); }
});

// ══════════════════════════════════════════════════════════════════════════════
// css-dev TWO-FACTOR (TOTP) — public: authorised by the pending mfaToken
// ══════════════════════════════════════════════════════════════════════════════
/** cssusers.appmfa ("2FA for css-app", css-admin → Users) — add the column once per app. */
const _appMfaColDone = new Set();
async function ensureAppMfaColumn(app) {
  if (_appMfaColDone.has(app)) return;
  const dbt = String(resolveDbType(app) || 'postgres');
  const sql = dbt === 'oracle' ? `ALTER TABLE cssusers ADD (appmfa VARCHAR2(1) DEFAULT 'F')`
            : dbt === 'mssql'  ? `IF COL_LENGTH('cssusers','appmfa') IS NULL ALTER TABLE cssusers ADD appmfa VARCHAR(1) DEFAULT 'F'`
            : dbt === 'mysql'  ? `ALTER TABLE cssusers ADD COLUMN appmfa VARCHAR(1) DEFAULT 'F'`
            : `ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS appmfa VARCHAR(1) DEFAULT 'F'`;
  await appQuery(app, sql).catch(() => {});   // Oracle / MySQL: "already exists" is fine
  _appMfaColDone.add(app);
}

function _mfaPending(req, res) {
  try {
    return mfa.verifyPending(req.body?.mfaToken, req.params.app);
  } catch (e) {
    res.status(401).json({ message: 'Verification session expired. Please sign in again.', code: 'MFA_TOKEN_INVALID' });
    return null;
  }
}
function _mfaLocked(app, username, res) {
  const until = mfa.lockState(app, username);
  if (!until) return false;
  res.status(429).json({ message: `Too many wrong codes. Try again after ${new Date(until).toLocaleTimeString()}.`, code: 'MFA_LOCKED' });
  return true;
}
async function _mfaIssue(req, res, pending, extra = {}) {
  // css-app → css-dev handoff: the 2FA step ends in a ONE-TIME code for the new css-dev tab —
  // css-app never holds a css-dev token
  if (pending.handoff) {
    logger.security('DEV_HANDOFF_MFA_OK', { username: pending.username, app: pending.app, ip: req.clientIp || req.ip });
    // first-time css-dev enrolment: its backup codes (css-dev uses them) are shown once, as on a css-dev login
    return res.json({ ...extra, handoffCode: _issueDevHandoff(pending), devUrl: process.env.CSS_DEV_URL || null });
  }
  const isApp = pending.client === 'app';
  // css-app: the normal css-app token (no client:'dev'); css-dev: the css-dev token as before
  const token = jwt.sign(
    isApp ? { ...pending.tokenPayload, amr: ['pwd', 'otp'] } : { ...pending.tokenPayload, client: 'dev', amr: ['pwd', 'otp'] },
    process.env.JWT_SECRET || 'css-secret',
    { expiresIn: '8h' }
  );
  if (isApp) {
    // same as a normal css-app login: record the session (non-blocking)
    try { await appQuery(pending.app, CSS_SQL.insertConnection(resolveDbType(pending.app)), [pending.username, pending.usergroup ?? null]); }
    catch (e) { console.error('[login] cssconnections insert failed:', e.message); }
  }
  logger.security('LOGIN_SUCCESS', { username: pending.username, app: pending.app, ip: req.clientIp || req.ip, mfa: true, client: isApp ? 'app' : 'dev' });
  res.json({ token, user: pending.respUser, app: pending.app, ...extra });
}

// ── POST /api/app-users/:app/mfa/setup — first-time enrolment: QR + key ──────
router.post('/:app/mfa/setup', async (req, res, next) => {
  try {
    const p = _mfaPending(req, res); if (!p) return;
    if (p.stage !== 'setup' || mfa.isEnabled(p.app, p.username))
      return res.status(409).json({ message: 'Two-factor authentication is already set up for this user.', code: 'MFA_ALREADY_ENABLED' });
    if (_mfaLocked(p.app, p.username, res)) return;
    const data = await mfa.startSetup(p.app, p.username);
    res.json(data);
  } catch (err) { next(err); }
});

// ── POST /api/app-users/:app/mfa/verify — { mfaToken, code } or { mfaToken, backupCode }
router.post('/:app/mfa/verify', async (req, res, next) => {
  try {
    const p = _mfaPending(req, res); if (!p) return;
    // css-app: backup codes are not accepted (authenticator code only)
    if (p.client === 'app' && req.body?.backupCode)
      return res.status(400).json({ message: 'Backup codes are not used for css-app sign-in. Enter the code from your authenticator app.', code: 'MFA_BACKUP_DISABLED' });
    if (_mfaLocked(p.app, p.username, res)) return;
    const { code, backupCode } = req.body || {};

    if (p.stage === 'setup') {
      const r = mfa.completeSetup(p.app, p.username, code);
      if (!r.ok) {
        logger.security('LOGIN_FAILED', { reason: `mfa_setup_${r.reason}`, username: p.username, app: p.app, ip: req.clientIp || req.ip });
        return res.status(401).json({ message: r.reason === 'no_pending_setup' ? 'Setup not started. Please sign in again.' : 'Invalid code. Check the time on your phone and try again.', code: 'MFA_INVALID' });
      }
      logger.security('MFA_ENABLED', { username: p.username, app: p.app, ip: req.clientIp || req.ip });
      // css-app sign-in uses no backup codes (css-dev shows them once at setup)
      return await _mfaIssue(req, res, p, p.client === 'app' ? {} : { backupCodes: r.backupCodes });
    }

    const r = mfa.verifyLogin(p.app, p.username, { code, backupCode });
    if (!r.ok) {
      logger.security('LOGIN_FAILED', { reason: `mfa_${r.reason}`, username: p.username, app: p.app, ip: req.clientIp || req.ip });
      if (r.reason === 'not_enrolled')
        return res.status(409).json({ message: 'Two-factor authentication was reset. Please sign in again to set it up.', code: 'MFA_NOT_ENROLLED' });
      return res.status(401).json({ message: 'Invalid code.', code: 'MFA_INVALID' });
    }
    if (r.usedBackup) logger.security('MFA_BACKUP_USED', { username: p.username, app: p.app, left: r.backupCodesLeft });
    return await _mfaIssue(req, res, p, { backupCodesLeft: r.backupCodesLeft, usedBackup: !!r.usedBackup });
  } catch (err) { next(err); }
});

// ── GET /api/app-users/:app/mfa/status — signed-in user's own 2FA status ─────
router.get('/:app/mfa/status', authenticate, (req, res, next) => {
  try {
    if (req.user?.app !== req.params.app) return res.status(403).json({ message: 'App mismatch.' });
    res.json(mfa.status(req.params.app, req.user.username));
  } catch (err) { next(err); }
});

// ── POST /api/app-users/:app/mfa/backup-codes — { code } → 10 new codes ──────
// Step-up: needs a current authenticator code. Old backup codes are revoked.
router.post('/:app/mfa/backup-codes', authenticate, (req, res, next) => {
  try {
    const { app } = req.params;
    const username = req.user?.username;
    if (!username || req.user?.app !== app) return res.status(403).json({ message: 'App mismatch.' });
    if (_mfaLocked(app, username, res)) return;
    const r = mfa.regenerateBackupCodes(app, username, req.body?.code);
    if (!r.ok) {
      logger.security('MFA_BACKUP_REGEN_FAILED', { username, app, reason: r.reason, ip: req.clientIp || req.ip });
      if (r.reason === 'not_enrolled')
        return res.status(409).json({ message: 'Two-factor authentication is not set up for this user.', code: 'MFA_NOT_ENROLLED' });
      return res.status(401).json({ message: 'Invalid code. Enter the current code from your authenticator app.', code: 'MFA_INVALID' });
    }
    logger.security('MFA_BACKUP_REGENERATED', { username, app, ip: req.clientIp || req.ip });
    res.json({ backupCodes: r.backupCodes });
  } catch (err) { next(err); }
});

// ── POST /api/app-users/:app/mfa/reset — admin only: { username } ─────────────
// Lost phone + no backup codes → admin resets; user enrols again on next login.
router.post('/:app/mfa/reset', authenticate, async (req, res, next) => {
  try {
    if (req.user?.groupKind !== 'admin' || req.user?.app !== req.params.app)
      return res.status(403).json({ message: 'Only an administrator of this app can reset two-factor authentication.' });
    const username = String(req.body?.username || '').trim();
    if (!username) return res.status(400).json({ message: 'username is required.' });
    mfa.resetUser(req.params.app, username);
    logger.security('MFA_RESET', { username, app: req.params.app, by: req.user.username, ip: req.clientIp || req.ip });
    res.json({ status: true });
  } catch (err) { next(err); }
});

// ── Beacon logout grace period ────────────────────────────────────────────────
// css-app sends a sendBeacon logout on beforeunload — that fires for a page
// REFRESH as well as for closing the tab. The beacon logout therefore waits a
// few seconds: a refresh comes straight back with the same session (any
// authenticated request cancels the pending logout); a real close lets it run.
const BEACON_LOGOUT_DELAY_MS = parseInt(process.env.BEACON_LOGOUT_DELAY_MS || '15000', 10)
const _pendingLogouts = new Map()   // `${app}|${username}` → timeout
function cancelPendingLogout(app, username) {
  if (!app || !username) return
  const k = `${String(app).toLowerCase()}|${username}`
  const t = _pendingLogouts.get(k)
  if (t) { clearTimeout(t); _pendingLogouts.delete(k) }
}

// ── POST /api/app-users/:app/logout ───────────────────────────────────────────
// Removes the logged-in user's cssconnections row(s). Authenticated so the
// username comes from the JWT (a user can only clear their own connection).
router.post('/:app/logout', async (req, res) => {
  try {
    const { app } = req.params
    let username = null
    // Try query token first (sendBeacon cannot set headers)
    const queryToken = req.query._t
    if (queryToken) {
      try {
        const jwt = require('jsonwebtoken')
        const secret = process.env.JWT_SECRET || 'css-secret'
        const decoded = jwt.verify(String(queryToken), secret)
        username = decoded?.username
      } catch { /* invalid token */ }
    }
    // Fallback: Authorization header (normal logout)
    if (!username) {
      const authHeader = req.headers['authorization'] || ''
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null
      if (bearer) {
        try {
          const jwt = require('jsonwebtoken')
          const secret = process.env.JWT_SECRET || 'css-secret'
          const decoded = jwt.verify(bearer, secret)
          username = decoded?.username
        } catch { /* invalid token */ }
      }
    }
    if (username) {
      const _dbtL = resolveDbType(app)
      const doLogout = () => appQuery(app, CSS_SQL.deleteOneConnection(_dbtL), [username])
        .catch(e => console.error('[logout] cssconnections delete failed:', e.message))
      cancelPendingLogout(app, username)
      if (queryToken && BEACON_LOGOUT_DELAY_MS > 0) {
        // beacon (tab closed or page refreshed) — wait; a refresh cancels it
        const k = `${String(app).toLowerCase()}|${username}`
        _pendingLogouts.set(k, setTimeout(() => { _pendingLogouts.delete(k); doLogout() }, BEACON_LOGOUT_DELAY_MS))
      } else {
        // one session only — see CSS_SQL.deleteOneConnection
        await doLogout()
      }
    }
    res.json({ status: true })
  } catch (err) {
    console.error('[logout] cssconnections delete failed:', err.message)
    res.status(200).json({ status: false, message: err.message })
  }
})

// ── GET /api/app-users/:app/session ───────────────────────────────────────────
// Lightweight session validity check — css-app polls this every 60s.
// Returns 403 if user is inactive or has no cssconnections row (was kicked).
router.get('/:app/session', authenticate, async (req, res) => {
  try {
    const { app } = req.params;
    const username = req.user?.username;
    if (!username) return res.status(401).json({ valid: false, reason: 'no_user' });
    cancelPendingLogout(app, username)   // page came back after a refresh

    // chat / chatbot: per-user flags returned with every poll, so a change made in
    // css-admin → Users takes effect without signing in again
    const { rows } = await appQuery(app,
      `SELECT isactive, chat, chatbot FROM cssusers WHERE username = $1`, [username])
      .catch(() => appQuery(app, `SELECT isactive FROM cssusers WHERE username = $1`, [username]));
    if (!rows[0]) return res.status(403).json({ valid: false, reason: 'user_not_found', code: 'USER_INACTIVE' });
    if (rows[0].isactive === 'F') return res.status(403).json({ valid: false, reason: 'inactive', code: 'USER_INACTIVE' });
    const _flags = {
      chat:    rows[0].chat    ?? rows[0].CHAT    ?? null,
      chatbot: rows[0].chatbot ?? rows[0].CHATBOT ?? null,
    };

    // Also check cssconnections (kicked users have no row)
    const conn = await appQuery(app,
      `SELECT COUNT(*) AS cnt FROM cssconnections WHERE username = $1`, [username]);
    const connCnt = parseInt(conn.rows[0]?.cnt ?? conn.rows[0]?.CNT ?? '0', 10)
    if (connCnt === 0) return res.status(403).json({ valid: false, reason: 'session_expired', code: 'USER_INACTIVE' });

    // Update logintime to track last activity (used for stale session cleanup)
    const _dbtS = resolveDbType(app)
    const updateActiveSql = {
      postgres: `UPDATE cssconnections SET logintime = NOW() WHERE username = $1`,
      oracle:   `UPDATE cssconnections SET logintime = SYSDATE WHERE username = :b1`,
      mssql:    `UPDATE cssconnections SET logintime = GETDATE() WHERE username = @p1`,
      mysql:    `UPDATE cssconnections SET logintime = NOW() WHERE username = ?`,
    }[_dbtS] || `UPDATE cssconnections SET logintime = NOW() WHERE username = $1`
    try { await appQuery(app, updateActiveSql, [username]) } catch (_) {}

    res.json({ valid: true, user: _flags });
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
    const prefix = `${app}/${name}/`.toLowerCase();
    // ReportServer on Windows may return "Garment\fplan\x.frx" — compare with "/" but
    // keep the ReportServer's own string as `path`, because that is what it prints.
    const norm = (r) => String(r).replace(/\\/g, '/');
    const byKey = new Map();   // lower-case "app/form/name" → { path, label }

    let serverOk = false;
    const useServer = String(process.env.REPORT_ENGINE || 'local').toLowerCase() === 'server';
    if (useServer) try {
      const response = await fetch(`${reportServer}/api/report`);
      if (response.ok) {
        const data = await response.json();
        serverOk = true;
        for (const r of (data?.reports ?? [])) {
          const n = norm(r);
          if (!n.toLowerCase().startsWith(prefix)) continue;
          const label = n.slice(prefix.length).replace(/\.frx$/i, '');
          if (!label || label.includes('/')) continue;           // skip _backup/ and sub-folders
          byKey.set(`${prefix}${label.toLowerCase()}`, { path: r, label });
        }
      }
    } catch (_) { /* ReportServer down — fall back to the folder listing below */ }

    // Also list REPORT_FRX_DIR directly, so a report uploaded from css-dev shows
    // even if the ReportServer caches its list or reports paths differently.
    const root = process.env.REPORT_FRX_DIR && process.env.REPORT_FRX_DIR.trim();
    if (root && /^[A-Za-z0-9_-]+$/.test(app) && /^[A-Za-z0-9_-]+$/.test(name)) {
      const dir = path.join(path.resolve(root), app, name);
      try {
        for (const f of fs.readdirSync(dir)) {
          if (!/\.frx$/i.test(f) || !fs.statSync(path.join(dir, f)).isFile()) continue;
          const label = f.replace(/\.frx$/i, '');
          const key = `${prefix}${label.toLowerCase()}`;
          if (!byKey.has(key)) byKey.set(key, { path: `${app}/${name}/${f}`, label });
        }
      } catch (_) { /* folder not created yet */ }
    }

    if (useServer && !serverOk && byKey.size === 0) {
      return res.status(502).json({ success: false, message: 'Report server unavailable.' });
    }
    const reports = [...byKey.values()].sort((a, b) => a.label.localeCompare(b.label));
    res.json({ success: true, reports });
  } catch (err) { next(err); }
});


// ── GET /api/app-users/:app/screen/:formname/image/:recid/:filename ───────────
// Serve saved image files. Public — no token needed (images embedded in forms).
router.get('/:app/screen/:formname/image/:recid/:filename', (req, res) => {
  const { app, formname, recid, filename } = req.params;
  const filePath = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'screen', formname, 'image', String(recid), filename);
  if (fs.existsSync(filePath)) return res.sendFile(filePath);
  // The record can name garimage.jpg while the upload was saved as garimage.png (re-uploaded in
  // another format) — serve the same base name with another image extension.
  try {
    const dir = path.dirname(filePath), base = path.parse(filename).name.toLowerCase();
    const alt = fs.readdirSync(dir).find(f => path.parse(f).name.toLowerCase() === base && /\.(jpe?g|png|gif|webp|bmp)$/i.test(f));
    if (alt) return res.sendFile(path.join(dir, alt));
  } catch { /* folder missing */ }
  res.status(404).json({ message: 'Image not found.' });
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

// ── GET  /api/app-users/:app/forms/:name/:recid/attachments ───────────────────
// List attachments for a record — declared before authenticate middleware.
// Auth: app JWT from Authorization header or ?token= query param.
router.get('/:app/forms/:name/:recid/attachments', (req, res) => {
  const jwt = require('jsonwebtoken');
  const authHeader = req.headers['authorization'];
  const token = (authHeader && authHeader.split(' ')[1]) || req.query.token;
  if (!token) return res.status(401).json({ message: 'Access token required.' });
  try { jwt.verify(token, process.env.JWT_SECRET); }
  catch (err) { return res.status(401).json({ message: err.name === 'TokenExpiredError' ? 'Token expired.' : 'Invalid token.' }); }
  const { app, name, recid } = req.params;
  const dir = path.join((process.env.APP_ROOT || process.cwd()), 'data', app, 'upload', name, String(recid));
  if (!fs.existsSync(dir)) return res.json({ success: true, files: [] });
  const files = fs.readdirSync(dir)
    .filter(f => !f.startsWith('.'))
    .map(f => {
      const stat = fs.statSync(path.join(dir, f));
      return { filename: f, size: stat.size, url: `/api/app-users/${app}/forms/${name}/${recid}/attachments/${encodeURIComponent(f)}` };
    });
  res.json({ success: true, files });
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
// ══════════════════════════════════════════════════════════════════════════════
// FastReport Designer helper (Windows "cssfrx://" protocol) — PUBLIC routes.
// The credential is a per-report edit ticket (not the user's login JWT), signed
// with its own secret so it can never be used as a normal API token.
// Issued by POST /:app/frx/:form/:file/ticket (Build Access required).
// ══════════════════════════════════════════════════════════════════════════════
const FRX_TICKET_TTL = process.env.FRX_TICKET_TTL || '4h';
function _frxTicketSecret() { return `${process.env.JWT_SECRET || 'css-secret'}:frx-ticket`; }
function _frxTicketVerify(req, res) {
  try {
    const d = jwt.verify(String(req.query.t || ''), _frxTicketSecret());
    if (d.purpose !== 'frx' || d.app !== req.params.app) throw new Error('scope');
    return d;
  } catch (e) {
    res.status(401).json({ message: 'Designer session expired. Click "Open in Designer" again in css-dev.' });
    return null;
  }
}
// GET /api/app-users/:app/frx-ticket/download?t=…
router.get('/:app/frx-ticket/download', (req, res, next) => {
  try {
    const t = _frxTicketVerify(req, res); if (!t) return;
    const dir = _frxDir(t.app, t.form);
    if (!dir) return res.status(501).json({ message: 'REPORT_FRX_DIR is not configured on the server.' });
    const { base, full } = _frxFile(dir, t.name);
    if (!fs.existsSync(full)) return res.status(404).json({ message: 'Report not found.' });
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('X-Frx-Name', encodeURIComponent(base));
    // Designer needs a connection: fill empty ones (converted .fr3 / blank reports)
    let appCfg = null; try { appCfg = resolveApp(t.app); } catch (_) { /* leave as is */ }
    res.send(frxRender.withDesignConnection(fs.readFileSync(full, 'utf8'), appCfg));
  } catch (err) { if (err.status) return res.status(err.status).json({ message: err.message }); next(err); }
});
// POST /api/app-users/:app/frx-ticket/upload?t=…   body: raw .frx XML
router.post('/:app/frx-ticket/upload', express.text({ type: () => true, limit: '20mb' }), (req, res, next) => {
  try {
    const t = _frxTicketVerify(req, res); if (!t) return;
    const body = typeof req.body === 'string' ? req.body : Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    if (!/<Report[\s>]/.test(body.slice(0, 4000))) return res.status(400).json({ message: 'Not a FastReport .frx file (no <Report> root).' });
    const dir = _frxDir(t.app, t.form);
    if (!dir) return res.status(501).json({ message: 'REPORT_FRX_DIR is not configured on the server.' });
    const { base, full } = _frxFile(dir, t.name);
    fs.mkdirSync(dir, { recursive: true });
    _frxBackup(dir, full, 'designer');
    fs.writeFileSync(full, body, 'utf8');
    logger.security('FRX_UPLOAD', { app: t.app, form: t.form, report: base, by: t.user, via: 'designer-helper', ip: req.clientIp || req.ip });
    res.json({ status: true, name: base, savedAt: new Date().toISOString() });
  } catch (err) { if (err.status) return res.status(err.status).json({ message: err.message }); next(err); }
});

router.use(authenticate);
// Any authenticated request means the page is alive again (e.g. after a refresh)
router.use('/:app', (req, res, next) => { cancelPendingLogout(req.params.app, req.user?.username); next() });

// ══════════════════════════════════════════════════════════════════════════════
// FastReport (.frx) file management for css-dev
// Files live in the ReportServer's reports folder:  <REPORT_FRX_DIR>/<app>/<form>/<name>.frx
// (the same "<app>/<form>/" layout the /forms/:name/prints listing filters on).
// Set REPORT_FRX_DIR in .env to that folder. Overwrite / delete keep a copy in _backup/.
// Only users with Build Access (cssusers.build = 'T') may use these routes.
// ══════════════════════════════════════════════════════════════════════════════
const FRX_NAME_RE = /^[A-Za-z0-9_\- ]{1,100}$/;
const frxUpload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 20 * 1024 * 1024, files: 1 },
});
function _frxRoot() {
  const d = process.env.REPORT_FRX_DIR;
  return d && d.trim() ? path.resolve(d.trim()) : null;
}
function _frxDir(app, form) {
  const root = _frxRoot();
  if (!root) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(app) || !/^[A-Za-z0-9_-]+$/.test(form)) throw Object.assign(new Error('Invalid app or form name.'), { status: 400 });
  const dir = path.resolve(root, app, form);
  if (!dir.startsWith(root + path.sep)) throw Object.assign(new Error('Invalid path.'), { status: 400 });
  return dir;
}
function _frxFile(dir, file) {
  const base = String(file || '').replace(/\.frx$/i, '');
  if (!FRX_NAME_RE.test(base)) throw Object.assign(new Error('Invalid report name. Use letters, numbers, space, _ or -.'), { status: 400 });
  return { base, full: path.join(dir, `${base}.frx`) };
}
function _frxBackup(dir, full, reason) {
  if (!fs.existsSync(full)) return;
  const bdir = path.join(dir, '_backup');
  fs.mkdirSync(bdir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  fs.copyFileSync(full, path.join(bdir, `${path.basename(full, '.frx')}.${reason}.${stamp}.frx`));
}
async function _frxGuard(req, res) {
  if (!_frxRoot()) {
    res.status(501).json({ message: 'REPORT_FRX_DIR is not configured on the server (.env). Set it to the ReportServer reports folder.', code: 'FRX_NOT_CONFIGURED' });
    return false;
  }
  if (req.user?.app !== req.params.app) { res.status(403).json({ message: 'App mismatch.' }); return false; }
  try {
    const { rows } = await appQuery(req.params.app, `SELECT build FROM cssusers WHERE username = $1`, [req.user.username]);
    const build = String(rows[0]?.build ?? rows[0]?.BUILD ?? '').trim();
    if (build !== 'T') { res.status(403).json({ message: 'Build Access required.' }); return false; }
  } catch (e) {
    res.status(500).json({ message: 'Could not verify Build Access.' }); return false;
  }
  return true;
}

// GET /api/app-users/:app/frx/:form — list .frx files of a form
router.get('/:app/frx/:form', async (req, res, next) => {
  try {
    if (!(await _frxGuard(req, res))) return;
    const dir = _frxDir(req.params.app, req.params.form);
    if (!fs.existsSync(dir)) return res.json({ files: [], dir: path.relative(_frxRoot(), dir), defaultOutput: frxRender.defaultOutput() });
    const files = fs.readdirSync(dir)
      .filter(f => /\.frx$/i.test(f) && fs.statSync(path.join(dir, f)).isFile())
      .map(f => {
        const st = fs.statSync(path.join(dir, f));
        const name = f.replace(/\.frx$/i, '');
        return { name, file: f, size: st.size, modified: st.mtime.toISOString(),
                 output: frxRender.reportSetting(dir, name).output || 'default' };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ files, dir: path.relative(_frxRoot(), dir), defaultOutput: frxRender.defaultOutput() });
  } catch (err) { if (err.status) return res.status(err.status).json({ message: err.message }); next(err); }
});

// GET /api/app-users/:app/frx/:form/:file — download one .frx
router.get('/:app/frx/:form/:file', async (req, res, next) => {
  try {
    if (!(await _frxGuard(req, res))) return;
    const dir = _frxDir(req.params.app, req.params.form);
    const { base, full } = _frxFile(dir, req.params.file);
    if (!fs.existsSync(full)) return res.status(404).json({ message: 'Report not found.' });
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(base)}.frx"`);
    let appCfg = null; try { appCfg = resolveApp(req.params.app); } catch (_) { /* leave as is */ }
    res.send(frxRender.withDesignConnection(fs.readFileSync(full, 'utf8'), appCfg));
  } catch (err) { if (err.status) return res.status(err.status).json({ message: err.message }); next(err); }
});

// POST /api/app-users/:app/frx/:form — upload (multipart: file, optional name). Overwrite keeps a backup.
router.post('/:app/frx/:form', frxUpload.single('file'), async (req, res, next) => {
  try {
    if (!(await _frxGuard(req, res))) return;
    if (!req.file) return res.status(400).json({ message: 'No file uploaded.' });
    const text = req.file.buffer.toString('utf8');
    if (!/<Report[\s>]/.test(text.slice(0, 4000))) return res.status(400).json({ message: 'Not a FastReport .frx file (no <Report> root).' });
    const dir = _frxDir(req.params.app, req.params.form);
    const { base, full } = _frxFile(dir, req.body?.name || req.file.originalname);
    fs.mkdirSync(dir, { recursive: true });
    const existed = fs.existsSync(full);
    _frxBackup(dir, full, 'replaced');
    fs.writeFileSync(full, req.file.buffer);
    logger.security('FRX_UPLOAD', { app: req.params.app, form: req.params.form, report: base, replaced: existed, by: req.user.username });
    res.json({ status: true, name: base, replaced: existed });
  } catch (err) { if (err.status) return res.status(err.status).json({ message: err.message }); next(err); }
});

// POST /api/app-users/:app/frx/:form/import-fr3 — multipart: file (.fr3), optional name
// Converts an old Axpert / FastReport VCL report to .frx, saves it, then lets the
// renderer fill the data-source columns from this app's database.
router.post('/:app/frx/:form/import-fr3', frxUpload.single('file'), async (req, res, next) => {
  try {
    if (!(await _frxGuard(req, res))) return;
    if (!req.file) return res.status(400).json({ message: 'No file uploaded.' });
    const text = req.file.buffer.toString('utf8').replace(/^\uFEFF/, '');
    const dir = _frxDir(req.params.app, req.params.form);
    const { base, full } = _frxFile(dir, (req.body?.name || req.file.originalname).replace(/\.fr3$/i, ''));
    let appCfg = null; try { appCfg = resolveApp(req.params.app); } catch (_) { /* default oracle */ }

    let conv;
    try { conv = convertFr3(text, { dbtype: appCfg?.dbtype || 'oracle', name: base }); }
    catch (e) { return res.status(e.status || 400).json({ message: e.message }); }

    fs.mkdirSync(dir, { recursive: true });
    const existed = fs.existsSync(full);
    _frxBackup(dir, full, 'replaced');
    fs.writeFileSync(full, conv.frx, 'utf8');

    // Columns from the database (needs the renderer; failures are reported, file still saved)
    const sch = await frxRender.refreshSchema({ reportFile: full, appCfg });
    const warnings = [...conv.warnings];
    if (!sch.ok) warnings.unshift(`Columns could not be read from the database: ${String(sch.error).split(/\r?\n/)[0]} — open the report in the Designer and fix the query.`);
    logger.security('FRX_IMPORT_FR3', { app: req.params.app, form: req.params.form, report: base, replaced: existed, by: req.user.username, warnings: warnings.length });
    res.json({ status: true, name: base, replaced: existed, stats: conv.stats, schema: sch.ok ? 'ok' : 'failed', warnings });
  } catch (err) { if (err.status) return res.status(err.status).json({ message: err.message }); next(err); }
});

// PUT /api/app-users/:app/frx/:form/:file/settings — { output: 'default' | 'pdf' | 'html' }
router.put('/:app/frx/:form/:file/settings', async (req, res, next) => {
  try {
    if (!(await _frxGuard(req, res))) return;
    const output = String(req.body?.output || 'default').toLowerCase();
    if (!['default', 'pdf', 'html'].includes(output)) return res.status(400).json({ message: 'output must be default, pdf or html.' });
    const dir = _frxDir(req.params.app, req.params.form);
    const { base, full } = _frxFile(dir, req.params.file);
    if (!fs.existsSync(full)) return res.status(404).json({ message: 'Report not found.' });
    frxRender.setReportOutput(dir, base, output);
    logger.security('FRX_SETTINGS', { app: req.params.app, form: req.params.form, report: base, output, by: req.user.username });
    res.json({ status: true, output });
  } catch (err) { if (err.status) return res.status(err.status).json({ message: err.message }); next(err); }
});

// POST /api/app-users/:app/frx/:form/:file/ticket — edit ticket for the Windows helper
// Returns the cssfrx:// link css-dev opens. body: { server } = css-dev's origin.
router.post('/:app/frx/:form/:file/ticket', async (req, res, next) => {
  try {
    if (!(await _frxGuard(req, res))) return;
    const dir = _frxDir(req.params.app, req.params.form);
    const { base, full } = _frxFile(dir, req.params.file);
    if (!fs.existsSync(full)) return res.status(404).json({ message: 'Report not found.' });
    const ticket = jwt.sign(
      { purpose: 'frx', app: req.params.app, form: req.params.form, name: base, user: req.user.username },
      _frxTicketSecret(), { expiresIn: FRX_TICKET_TTL });
    const server = String(req.body?.server || '').replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s/]+$/i.test(server)) return res.status(400).json({ message: 'Invalid server origin.' });
    const q = new URLSearchParams({ t: ticket, s: server, a: req.params.app, f: req.params.form, n: base });
    logger.security('FRX_TICKET', { app: req.params.app, form: req.params.form, report: base, by: req.user.username });
    res.json({ url: `cssfrx://open/?${q.toString()}`, expiresIn: FRX_TICKET_TTL });
  } catch (err) { if (err.status) return res.status(err.status).json({ message: err.message }); next(err); }
});

// DELETE /api/app-users/:app/frx/:form/:file — delete (a copy is kept in _backup/)
router.delete('/:app/frx/:form/:file', async (req, res, next) => {
  try {
    if (!(await _frxGuard(req, res))) return;
    const dir = _frxDir(req.params.app, req.params.form);
    const { base, full } = _frxFile(dir, req.params.file);
    if (!fs.existsSync(full)) return res.status(404).json({ message: 'Report not found.' });
    _frxBackup(dir, full, 'deleted');
    fs.unlinkSync(full);
    try { frxRender.setReportOutput(dir, base, 'default'); } catch (_) { /* no settings file */ }
    logger.security('FRX_DELETE', { app: req.params.app, form: req.params.form, report: base, by: req.user.username });
    res.json({ status: true });
  } catch (err) { if (err.status) return res.status(err.status).json({ message: err.message }); next(err); }
});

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

// ── GET /:app/tablenames — every data table in use, with its owning form ──────
// Used by the Form Designer to block duplicate table names across forms.
router.get('/:app/tablenames', async (req, res, next) => {
  try {
    const { rows } = await appQuery(req.params.app,
      `SELECT DISTINCT TRIM(tablename) AS tablename, TRIM(tscreen) AS tscreen
       FROM cssdocuments WHERE tablename IS NOT NULL`
    );
    const tables = rows.map(r => ({
      tablename: String(r.TABLENAME ?? r.tablename ?? '').trim().toLowerCase(),
      tscreen:   String(r.TSCREEN   ?? r.tscreen   ?? '').trim().toLowerCase(),
    })).filter(t => t.tablename);
    res.json({ status: true, tables });
  } catch (err) {
    // cssdocuments may not exist yet on a fresh app — return empty, don't block saving
    res.json({ status: true, tables: [] });
  }
});

// ── Composite Pages (csspages only; pagetype 'Composite', config in pagedata) ──
// A Page hosts one or more Screens/Reports. It does NOT create a cssforms row —
// the pane layout is stored as JSON in csspages.pagedata.
async function ensurePagedataColumn(app) {
  if (ensurePagedataColumn._done.has(app)) return;
  await appQuery(app, `ALTER TABLE csspages ADD COLUMN IF NOT EXISTS pagedata TEXT`);
  await appQuery(app, `ALTER TABLE csspages ADD COLUMN IF NOT EXISTS orientation VARCHAR(20)`).catch(() => {});
  await appQuery(app, `ALTER TABLE csspages ADD COLUMN IF NOT EXISTS icon VARCHAR(20)`).catch(() => {});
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
    // Check if page exists — only a COMPOSITE row with this name is "this page"; any other
    // row (a folder / screen / report menu row) is a clash — the UPDATE below used to take it
    // over and turn it into a page
    const _pgChk = await appQuery(app,
      _pgDbt === 'oracle'
        ? `SELECT id, pagetype FROM csspages WHERE LOWER(TRIM(name)) = LOWER(:b1)`
        : `SELECT id, pagetype FROM csspages WHERE LOWER(TRIM(name)) = LOWER($1)`, [name])
    const _pgRows = _pgChk.rows || []
    const _isComp = (r) => String(r.pagetype ?? r.PAGETYPE ?? '').trim() === 'Composite'
    if (_pgRows.some(r => !_isComp(r)))
      return res.status(409).json({ status: false, message: `"${name}" is already used by a menu item — choose another page name.` });
    if (b.isNew && _pgRows.length)
      return res.status(409).json({ status: false, message: `A page named "${name}" already exists.` });
    if (!_pgRows.length) {
      // a NEW page must not take a screen's name (Home keyed tabs by it, and the old delete
      // removed that screen) nor look like a screen / report menu row (page<x> / rpt<x>)
      if (/^(page|rpt)./i.test(name))
        return res.status(400).json({ status: false, message: `A page name cannot start with "page" or "rpt".` });
      const _clash = await appQuery(app,
        `SELECT name FROM cssforms WHERE LOWER(TRIM(name)) = LOWER($1)`, [name]).catch(() => ({ rows: [] }));
      if ((_clash.rows || []).length)
        return res.status(409).json({ status: false, message: `"${name}" is already a screen name — choose another page name.` });
    }
    if (_pgRows.length > 0) {
      // UPDATE existing
      if (_pgDbt === 'oracle') {
        await appQuery(app,
          `UPDATE csspages SET caption=:b1, pagetype='Composite', pagecat=:b2, pagedata=:b3, updateby=:b4, updateon=SYSDATE WHERE LOWER(TRIM(name))=LOWER(:b5) AND pagetype='Composite'`,
          [caption, name, pagedata, user, name])
      } else {
        await appQuery(app,
          `UPDATE csspages SET caption=$1, pagetype='Composite', pagecat=$2, pagedata=$3, updateby=$4, updateon=NOW() WHERE LOWER(TRIM(name))=LOWER($5) AND pagetype='Composite'`,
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
    // A page owns ONE csspages row (pagetype 'Composite') and nothing else. This route was a
    // copy of the form delete: it removed cssforms / cssdocuments / cssdcfields / csstrace
    // and DROPPED the data tables of a screen with the same name (it only failed because of
    // an undefined variable — so a page could never be deleted at all).
    await appQuery(app, `DELETE FROM csspages WHERE TRIM(name) = $1 AND pagetype = 'Composite'`, [name]);
    res.json({ status: true, deleted: 1 });
  } catch (err) { next(err); }
});

// ── DELETE /api/app-users/:app/forms/:name — delete a form: drop its tables + CSS records ──
// Drops the form's data tables (no CASCADE) and then removes the screen's CSS records. If a table cannot be
// dropped — another table's foreign key / a view depends on it, or another form uses it — NOTHING is deleted
// and the reason is returned (409), so the form and its data stay as they were.
const _FORM_DEL_META = [               // [table, column, value builder] — CSS records of one screen
  ['cssdcfields',     'tscreen',    n => n],
  ['cssdocuments',    'tscreen',    n => n],
  ['cssfilldatas',    'tscreen',    n => n],
  ['cssfilldatamaps', 'tscreen',    n => n],
  ['cssuseraccess',   'tscreen',    n => n],
  ['csstrace',        'screenname', n => n],
]
router.delete('/:app/forms/:name', authenticate, async (req, res, next) => {
  const { app } = req.params
  const name = String(req.params.name ?? '').trim()
  if (!name || !/^[A-Za-z0-9_]+$/.test(name)) return res.status(400).json({ status: false, message: 'A valid form name is required.' })
  const isOra = resolveApp(app).dbtype === 'oracle'
  const fail = (code, message, extra = {}) => res.status(code).json({ status: false, code: 'FORM_DELETE_FAILED', message, ...extra })
  try {
    const { rows: frm } = await appQuery(app, `SELECT TRIM(name) AS name FROM cssforms WHERE TRIM(name) = $1`, [name])
    if (!frm.length) return fail(404, `Form "${name}" not found.`)

    // the form's data tables (never a CSS system table)
    const { rows: docRows } = await appQuery(app, `SELECT TRIM(name) AS dc, TRIM(tablename) AS tablename FROM cssdocuments WHERE TRIM(tscreen) = $1`, [name])
    const tables = [...new Set(docRows.map(r => String(r.tablename ?? r.TABLENAME ?? '').trim().toLowerCase())
      .filter(t => t && /^[a-z0-9_]+$/.test(t) && !t.startsWith('css')))]
    // a table another form also uses is not this form's to drop
    if (tables.length) {
      const { rows: shared } = await appQuery(app,
        `SELECT DISTINCT TRIM(tscreen) AS tscreen, LOWER(TRIM(tablename)) AS tablename FROM cssdocuments WHERE TRIM(tscreen) <> $1`, [name])
      const hit = shared.filter(r => tables.includes(String(r.tablename ?? r.TABLENAME ?? '').trim()))
      if (hit.length) return fail(409, `Form not deleted — table "${String(hit[0].tablename ?? hit[0].TABLENAME).trim()}" is also used by form "${String(hit[0].tscreen ?? hit[0].TSCREEN).trim()}".`, { tables })
    }

    if (!isOra) {
      // ── PostgreSQL: one transaction — DROP is transactional, any error rolls everything back ──
      const client = await getClient(app)
      try {
        await client.query('BEGIN')
        const { rows: ex } = await client.query(`SELECT relname FROM pg_class WHERE relkind IN ('r','p') AND relnamespace = current_schema()::regnamespace AND relname = ANY($1)`, [tables])
        const existing = ex.map(r => r.relname)
        if (existing.length) {
          try {
            // one statement: FKs between the form's own tables do not block it; anything else does (no CASCADE)
            await client.query(`DROP TABLE ${existing.map(t => `"${t}"`).join(', ')}`)
          } catch (e) {
            await client.query('ROLLBACK').catch(() => {})
            return fail(409, `Form not deleted — table could not be dropped: ${e.detail ? `${e.message}. ${e.detail}` : e.message}`, { tables: existing })
          }
        }
        const { rows: metaEx } = await client.query(`SELECT relname FROM pg_class WHERE relkind IN ('r','p') AND relnamespace = current_schema()::regnamespace AND relname = ANY($1)`, [_FORM_DEL_META.map(m => m[0])])
        const have = new Set(metaEx.map(r => r.relname))
        const removed = {}
        for (const [tbl, col, val] of _FORM_DEL_META) {
          if (!have.has(tbl)) continue
          const r = await client.query(`DELETE FROM "${tbl}" WHERE TRIM(${col}) = $1`, [val(name)])
          removed[tbl] = r.rowCount
        }
        removed.csspages = (await client.query(`DELETE FROM csspages WHERE TRIM(pagecat) = $1 OR TRIM(name) = $2`, [name, `page${name}`])).rowCount
        removed.cssforms = (await client.query(`DELETE FROM cssforms WHERE TRIM(name) = $1`, [name])).rowCount
        await client.query('COMMIT')
        schemaCache.invalidateForm(app, name)
        _fieldSqlCache.delete(`${app}|${name}`)
        logger.security('FORM_DELETE', { username: req.user?.username, app, form: name, tables: existing, removed })
        console.log(`\x1b[33m🗑  Form "${name}" deleted in ${app} — dropped: ${existing.join(', ') || '(none)'}\x1b[0m`)
        return res.json({ status: true, form: name, droppedTables: existing, removed })
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {})
        throw e
      } finally { client.release() }
    }

    // ── Oracle: DDL commits at once — check foreign keys from OTHER tables first ──
    const up = tables.map(t => t.toUpperCase())
    if (up.length) {
      const bind = up.map((_, i) => `:b${i + 1}`).join(',')
      const { rows: refs } = await appQuery(app,
        `SELECT c.constraint_name, c.table_name, p.table_name AS parent FROM user_constraints c
           JOIN user_constraints p ON p.constraint_name = c.r_constraint_name
          WHERE c.constraint_type = 'R' AND p.table_name IN (${bind}) AND c.table_name NOT IN (${bind})`, up)
      if (refs.length) {
        const r = refs[0]
        return fail(409, `Form not deleted — table "${String(r.PARENT ?? r.parent).toLowerCase()}" is referenced by constraint ${r.CONSTRAINT_NAME ?? r.constraint_name} on table "${String(r.TABLE_NAME ?? r.table_name).toLowerCase()}".`, { tables })
      }
    }
    const dropped = []
    for (const t of [...up].reverse()) {          // grid tables first, the header table last
      try {
        await appQuery(app, `BEGIN EXECUTE IMMEDIATE 'DROP TABLE ${t} CASCADE CONSTRAINTS'; EXCEPTION WHEN OTHERS THEN IF SQLCODE = -942 THEN NULL; ELSE RAISE; END IF; END;`)
        dropped.push(t.toLowerCase())
      } catch (e) {
        return fail(409, `Form not deleted — table "${t.toLowerCase()}" could not be dropped: ${e.message}`
          + (dropped.length ? ` (already dropped: ${dropped.join(', ')})` : ''), { tables, dropped })
      }
    }
    const removed = {}
    for (const [tbl, col, val] of _FORM_DEL_META) {
      removed[tbl] = await appQuery(app, `DELETE FROM ${tbl} WHERE TRIM(${col}) = $1`, [val(name)]).then(r => r.rowCount ?? 0).catch(() => 0)
    }
    await appQuery(app, `DELETE FROM csspages WHERE TRIM(pagecat) = $1 OR TRIM(name) = $2`, [name, `page${name}`])
    await appQuery(app, `DELETE FROM cssforms WHERE TRIM(name) = $1`, [name])
    schemaCache.invalidateForm(app, name)
    _fieldSqlCache.delete(`${app}|${name}`)
    logger.security('FORM_DELETE', { username: req.user?.username, app, form: name, tables: dropped, removed })
    res.json({ status: true, form: name, droppedTables: dropped, removed })
  } catch (err) { next(err) }
})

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
    // Table Partition actually in place (tables really partitioned — not just switched on):
    // { field, cols: { table: partition column } } — css-app adds it to grid joins (Search)
    const _pi = await getFormPartition(req.params.app, String(form.name || '').trim()).catch(() => null);
    if (_pi) data.partitionActive = { field: _pi.field, cols: Object.fromEntries(_pi.cols) };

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


// ── Startup SQL — written in css-dev (Settings → Application Parameters → Startup SQL),
// saved in <App>_appprops.json, run by css-app after login BEFORE parameters / variables.
// The browser never sends SQL: this endpoint only runs the script saved on the server.
// Database-level operations are refused, statements run in order and every run is logged.

function splitSqlScript(text) {
  const src = String(text || '').replace(/\r\n/g, '\n')
  if (/^\s*\/\s*$/m.test(src)) {
    return src.split(/^\s*\/\s*$/m).map(x => x.trim()).filter(Boolean)
      .map(x => /^\s*(declare|begin|create\s+(or\s+replace\s+)?(procedure|function|trigger|package|type))\b/i.test(x) ? x : x.replace(/;\s*$/, ''))
  }
  const out = []; let cur = ''; let i = 0; const n = src.length
  while (i < n) {
    const c = src[i], d = src[i + 1]
    if (c === '-' && d === '-') { const e = src.indexOf('\n', i); const j = e < 0 ? n : e; cur += src.slice(i, j); i = j; continue }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); const j = e < 0 ? n : e + 2; cur += src.slice(i, j); i = j; continue }
    if (c === "'" || c === '"') {
      let j = i + 1
      while (j < n) { if (src[j] === c) { if (src[j + 1] === c) { j += 2; continue } break } j++ }
      cur += src.slice(i, j + 1); i = j + 1; continue
    }
    if (c === '$') {
      const m = src.slice(i).match(/^\$[A-Za-z_]*\$/)
      if (m) { const tag = m[0]; const e = src.indexOf(tag, i + tag.length); const j = e < 0 ? n : e + tag.length; cur += src.slice(i, j); i = j; continue }
    }
    if (c === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; i++; continue }
    cur += c; i++
  }
  if (cur.trim()) out.push(cur.trim())
  // drop statements that are only comments
  return out.filter(st => st.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim())
}

/** Replace {username}/{appname} in one statement: text inside '…', identifier-safe elsewhere. */
function fillTokens(st, vals) {
  let out = '', i = 0, inStr = false
  while (i < st.length) {
    const c = st[i]
    if (c === "'") { if (inStr && st[i + 1] === "'") { out += "''"; i += 2; continue } inStr = !inStr; out += c; i++; continue }
    const m = c === '{' ? st.slice(i).match(/^\{(username|appname)\}/i) : null
    if (m) {
      const v = String(vals[m[1].toLowerCase()] ?? '')
      out += inStr ? v.replace(/'/g, "''") : (v.replace(/[^A-Za-z0-9_]/g, '_') || '_')
      i += m[0].length; continue
    }
    out += c; i++
  }
  return out
}

/** {username}/{appname} in any SQL sent by css-app / css-dev: filled from the TOKEN (never from the
 *  request body), text inside '…', identifier-safe elsewhere — same rule as Startup SQL. */
function sqlTokens(sql, req) {
  if (!sql || !/\{(username|appname)\}/i.test(sql)) return sql
  return fillTokens(String(sql), { username: req.user?.username ?? '', appname: req.params?.app ?? req.user?.app ?? '' })
}

function sqlKind(st) {
  const t = st.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim()
  const m = t.match(/^(create\s+or\s+replace\s+\w+|create\s+\w+|alter\s+\w+|drop\s+\w+|truncate|insert|update|delete|merge|select|with|comment|begin|declare)/i)
  return m ? m[1].replace(/\s+/g, ' ').toUpperCase() : (t.split(/\s+/)[0] || '').toUpperCase()
}

/** Reason the statement is refused ('' = allowed). */
function sqlRefusal(st) {
  const t = st.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ')
  if (/^\s*(drop|create|alter)\s+(database|schema|user|role|tablespace|extension|server)\b/i.test(t)) return 'database-level objects are managed by the DBA'
  if (/^\s*alter\s+system\b|^\s*shutdown\b|^\s*(grant|revoke)\b/i.test(t)) return 'privileges / system settings are managed by the DBA'
  if (/\bcopy\b[\s\S]*\bprogram\b/i.test(t)) return 'COPY … PROGRAM runs server commands'
  if (/\b(pg_read_file|pg_read_binary_file|pg_ls_dir|lo_import|lo_export|dblink|utl_file|dbms_scheduler|xp_cmdshell)\b/i.test(t)) return 'server file / command functions are not allowed'
  if (/\bcssusers\b/i.test(t) && !/^\s*(select|with)\b/i.test(t)) return 'users are managed in css-admin'
  return ''
}

router.post('/:app/startup-sql', async (req, res, next) => {
  try {
    const app = req.params.app
    const username = req.user?.username
    if (!username || (req.user?.app && req.user.app !== app)) return res.status(403).json({ status: false, message: 'App mismatch.' })
    const propsPath = path.join(process.env.APP_ROOT || process.cwd(), 'Webservicefiles', `${app}_appprops.json`)
    let props = {}
    try { props = JSON.parse(fs.readFileSync(propsPath, 'utf8')) } catch { /* no props file */ }
    const script = String(props.startupSql || '')
    if (!script.trim() || props.startupSqlEnabled === false) return res.json({ status: true, ran: 0, total: 0 })

    // {username} / {appname} = the LOGGED-IN user (from the token) and this app. Filled in AFTER
    // splitting (a value can never create a new statement), and by where the token sits:
    //   inside '…'  → text, quotes doubled      e.g.  WHERE username = '{username}'
    //   anywhere else → a name: letters, digits, _ only (others → _)   e.g.  {username}_company_list
    const statements = splitSqlScript(script).map(st => fillTokens(st, { username, appname: app }))
    const refused = statements.map((st, i) => ({ i, reason: sqlRefusal(st) })).filter(x => x.reason)
    if (refused.length) {
      logger.security('STARTUP_SQL_REFUSED', { username, app, statements: refused.map(r => ({ n: r.i + 1, kind: sqlKind(statements[r.i]), reason: r.reason })) })
      return res.status(400).json({ status: false, ran: 0, total: statements.length,
        message: `Startup SQL statement ${refused[0].i + 1} is not allowed: ${refused[0].reason}. Nothing was run.` })
    }
    const results = []
    for (let i = 0; i < statements.length; i++) {
      const st = statements[i], kind = sqlKind(st), t0 = Date.now()
      try {
        const r = await appQuery(app, st, [])
        results.push({ n: i + 1, kind, ok: true, ms: Date.now() - t0, rows: r?.rowCount ?? r?.rowsAffected ?? null })
      } catch (e) {
        results.push({ n: i + 1, kind, ok: false, ms: Date.now() - t0, error: String(e?.message || e) })
        break                                   // later statements usually depend on earlier ones
      }
    }
    const failed = results.filter(r => !r.ok)
    ;(failed.length ? logger.security : logger.info).call(logger, 'STARTUP_SQL_RUN', { username, app, ran: results.length, of: statements.length, failed: failed.length, statements: results })
    res.json({ status: failed.length === 0, total: statements.length, ran: results.length,
      error: failed.length ? `Startup SQL statement ${failed[0].n} (${failed[0].kind}) failed: ${failed[0].error}` : undefined })
  } catch (err) { next(err) }
})

// ── POST /api/app-users/:app/execute-sql ─────────────────────────────────────
// Executes a SELECT query against the app schema and returns column metadata
// (mirrors Oracle's metaData response shape used by the form designer Run button)
router.post('/:app/execute-sql', async (req, res, next) => {
  try {
    const { sql: sqlRaw0, paramTypes = {} } = req.body;   // paramTypes: { paramName: 'date'|'numeric'|'character'|... }
    // {username} / {appname} → the logged-in user / this app (e.g. {username}_voucher_list)
    const sqlRaw = sqlTokens(sqlRaw0, req);
    // Strip optional-param marker (* suffix) from bind params before execution
    // :reqno* means optional (null allowed) — the * is a CSS Platform convention, not valid SQL
    const sql = sqlRaw ? sqlRaw.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)\*/g, ':$1') : sqlRaw;
    if (!sql || !sql.trim())
      return res.status(400).json({ status: false, error: { errCode: 400, errMessage: 'SQL is required.' } });

    // Only allow SELECT statements (including CTEs that start with WITH) — block any DDL/DML
    const normalized = sql.trim().toLowerCase();
    if (!normalized.startsWith('select') && !normalized.startsWith('with'))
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
      // node-pg gives the type modifier as dataTypeModifier (numeric(12,2) → decimals, varchar(n) → width);
      // columnLength never exists on a pg field, so decimals were always 0
      const _tm = f.dataTypeModifier ?? f.columnLength;
      if (_tm && _tm > 0) meta.byteSize = _tm;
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
    const { sql: _sqlIn, params = {} } = req.body
    const sql = sqlTokens(_sqlIn, req)   // {username} / {appname} from the token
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


// ── POST /api/app-users/:app/execute-batch ───────────────────────────────────
// Run several statements on ONE connection inside ONE transaction — this is what
// the SQL Editor's manual-commit mode uses.
//
// Why a batch and not BEGIN / COMMIT as separate calls: the API runs in cluster
// mode (src/cluster.js), so consecutive requests land on different workers and a
// connection checked out by one worker is unreachable from the next. Keeping the
// whole transaction inside a single request is the only correct option here.
//
// body: { statements: [{ sql, params? }], dryRun?: bool }
//   dryRun → always ROLLBACK at the end, so the caller can see what a script
//            WOULD do (row counts, and rows from any SELECT) without keeping it.
// Any failure rolls the whole batch back and reports the statement that broke.
router.post('/:app/execute-batch', async (req, res, next) => {
  const app = req.params.app
  const { statements = [], dryRun = false } = req.body || {}
  if (!Array.isArray(statements) || !statements.length)
    return res.status(400).json({ status: false, message: 'statements[] is required.' })
  if (statements.length > 200)
    return res.status(400).json({ status: false, message: 'Too many statements in one transaction (max 200).' })

  const MAX_ROWS = 500   // same cap as /selectparam, so a stray SELECT can't flood the response

  // BEGIN / COMMIT are sent as plain SQL. On PostgreSQL that is exact; the
  // Oracle/MySQL/MSSQL adapters rewrite statements before sending them, so a
  // COMMIT is not guaranteed to reach the database. Refuse rather than report a
  // commit that may not have happened.
  const _dbt = resolveDbType(app)
  if (_dbt && _dbt !== 'postgres' && _dbt !== 'pg')
    return res.status(400).json({ status: false, message: `Manual commit is only supported on PostgreSQL (this app runs ${_dbt}). Turn on Auto-commit.` })

  // :name → $1, $2 … (skips PostgreSQL ::casts, same rule as /execute)
  const bindParams = (rawSql, params = {}) => {
    const values = []; const map = {}; let idx = 1
    const sql = rawSql.trim().replace(/;+$/, '').replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
      if (!(name in map)) {
        map[name] = idx++
        const raw = resolveParamVal(name, params)
        values.push(raw !== null ? raw : null)
      }
      return `$${map[name]}`
    })
    return { sql, values }
  }

  let client
  try {
    client = await getClient(app)
  } catch (err) {
    console.error('[execute-batch:connect]', err.message)
    return res.status(500).json({ status: false, message: err.message })
  }

  const results = []
  try {
    await client.query('BEGIN')
    for (let i = 0; i < statements.length; i++) {
      const st = statements[i] || {}
      const text = sqlTokens(String(st.sql || ''), req)   // {username} / {appname}
      if (!text.trim()) { results.push({ ok: true, command: 'NOOP', rowCount: 0 }); continue }
      const { sql, values } = bindParams(text, st.params || {})
      try {
        const r = await client.query(sql, values)
        const rows = r.rows || []
        const isSel = rows.length > 0 || /^\s*(select|with|table|values|show)\b/i.test(sql)
        results.push(isSel
          ? {
              ok: true,
              command: r.command || 'SELECT',
              rowCount: rows.length,
              truncated: rows.length > MAX_ROWS,
              cols: (r.fields || r.metaData || []).map(f => String(f.name || f.NAME || '').toLowerCase()),
              rows: rows.slice(0, MAX_ROWS),
            }
          : { ok: true, command: r.command || 'OK', rowCount: r.rowCount ?? 0 })
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        results.push({ ok: false, error: err.message })
        return res.json({
          status: false, committed: false, rolledBack: true,
          failedAt: i, message: err.message, results,
        })
      }
    }
    // every statement passed — keep it, unless this was only a preview
    await client.query(dryRun ? 'ROLLBACK' : 'COMMIT')
    res.json({ status: true, committed: !dryRun, rolledBack: !!dryRun, results })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    console.error('[execute-batch]', err.message)
    res.status(500).json({ status: false, committed: false, rolledBack: true, message: err.message, results })
  } finally {
    try { client.release() } catch { /* adapter clients may not need it */ }
  }
})


// ── POST /api/app-users/:app/activepage — update current page for user ────────


// ── Select-field SQL from the saved form ─────────────────────────────────────
// css-app asks for a list field's options with formname + fieldname instead of the SQL text.
const _fieldSqlCache = new Map()   // `${app}|${form}` → { map: fieldname(lower) → sql, expires }
async function formFieldSql(app, formName, fieldName, fresh = false) {
  const form = String(formName ?? '').trim(), key = `${app}|${form}`
  let e = fresh ? null : _fieldSqlCache.get(key)
  if (!e || Date.now() > e.expires) {
    const isOra = resolveApp(app).dbtype === 'oracle'
    const { rows } = await appQuery(app, isOra ? 'SELECT datafile FROM cssforms WHERE TRIM(name) = :b1' : 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [form])
    let df = rows[0]?.datafile ?? rows[0]?.DATAFILE
    try { if (df && typeof df !== 'object') df = JSON.parse(String(df)) } catch { df = null }
    const map = new Map()
    for (const d of df?.documents ?? []) for (const f of d?.fields ?? []) {
      const s = typeof f?.sql === 'string' ? f.sql : f?.sql?.sql
      const k = String(f?.name ?? '').toLowerCase()
      if (k && s && String(s).trim() && !map.has(k)) map.set(k, String(s))
    }
    e = { map, expires: Date.now() + 60000 }
    _fieldSqlCache.set(key, e)
  }
  return e.map.get(String(fieldName ?? '').toLowerCase()) || ''
}
/** Same hash as css-app (api/index.ts sqlHash): FNV-1a of the trimmed SQL. */
const fieldSqlHash = (s) => { let h = 0x811c9dc5; for (const ch of String(s ?? '').trim()) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0 } return h.toString(16) }

router.post('/:app/query', async (req, res, next) => {
  try {
    const { sql: _sqlBody, params = {}, paramTypes = {}, search, searchCols, limit, fieldname, tsid, _svrQuery, formname, sqlhash } = req.body;
    // List field options: formname + fieldname (no SQL in the request) → the field's SQL from the saved form
    let _sqlRaw0 = _sqlBody;
    const _refField = fieldname || _svrQuery;   // SVR-expression query: the field is named by _svrQuery
    if ((!_sqlRaw0 || !String(_sqlRaw0).trim()) && formname && _refField) {
      // the saved SQL as it is, or trimmed without a trailing ";" (how SQL-expression fields send it)
      const _pick = (s) => !s ? '' : !sqlhash || fieldSqlHash(s) === sqlhash ? s
        : (() => { const c = String(s).trim().replace(/;+$/, ''); return fieldSqlHash(c) === sqlhash ? c : null })()
      let _fs = await formFieldSql(req.params.app, formname, _refField);
      if (_fs && _pick(_fs) === null) _fs = await formFieldSql(req.params.app, formname, _refField, true);  // saved just now?
      if (!_fs) return res.status(404).json({ status: false, code: 'FIELD_SQL_NOT_FOUND', message: `No SQL for field "${_refField}" in form "${formname}".` });
      const _use = _pick(_fs);
      if (_use === null) return res.status(409).json({ status: false, code: 'FIELD_SQL_CHANGED', message: 'This field\'s SQL differs from the saved form.' });
      _sqlRaw0 = _use;
    }
    // fieldname  = popup/options display query  → PII columns MASKED for display
    // _svrQuery  = SVR expr field query         → PII columns PLAIN (no mask), ENC-scan enabled
    //   cname exprMode='sql' uses _svrQuery so WHERE mobileno=:plain triggers ENC-column scan
    // Auto-detect SVR query: any param value contains masked pattern (digits***digits)
    // This handles browser-cache cases where old client sends fieldname instead of _svrQuery
    const _hasMaskedParam = Object.values(params).some(v =>
      v && typeof v === 'string' && /\d\*+\d/.test(v)
    );
    const _isSvrQuery = !!(_svrQuery) || _hasMaskedParam; // SVR expr: skip mask + enable ENC-scan
    // {username} / {appname} → the logged-in user / this app (e.g. {username}_voucher_list)
    const _sqlRaw = sqlTokens(_sqlRaw0, req);
    // Strip optional-param marker (* suffix) — :reqno* is CSS Platform convention, not valid SQL
    const sql = _sqlRaw ? _sqlRaw.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)\*/g, ':$1') : _sqlRaw;
    if (!sql || !sql.trim())
      return res.status(400).json({ status: false, message: 'SQL is required.' });

    const normalized = sql.trim().toLowerCase();
    if (!normalized.startsWith('select') && !normalized.startsWith('with'))
      return res.status(400).json({ status: false, message: 'Only SELECT statements are allowed.' });
    const _roErr = _readOnlySqlError(sql);
    if (_roErr) return res.status(400).json({ status: false, message: _roErr });

    // Server-side live search: wrap the user SELECT in a subquery and filter the
    // chosen columns with ILIKE, capped by LIMIT. Column names are sanitised to
    // identifier chars only; the search term binds as a normal param.
    let effSql = sql;
    // Auto-inject username/uname from JWT so :username/:uname always resolves
    const jwtUser = req.user?.username || ''

    // Build effective params — auto-inject JWT user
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
      if (cfg.dbtype === 'mssql')   // report server paging: LIMIT n OFFSET m is not T-SQL
        _preSql = _preSql.replace(/\bLIMIT\s+(\d+)\s+OFFSET\s+(\d+)\s*$/i, 'ORDER BY (SELECT NULL) OFFSET $2 ROWS FETCH NEXT $1 ROWS ONLY');
      let oraSQL = cfg.dbtype === 'oracle' ? rewriteSqlForOracle(_preSql) : _preSql;

      // Replace :PARAMNAME with :bN positional binds for Oracle
      // and build ordered params array
      const oraParamValues = [];
      let oraIdx = 1;
      // Each :param occurrence gets its OWN positional index + value.
      // Oracle counts each occurrence as a separate bind placeholder (NJS-098).
      // Do NOT deduplicate — push the value again for every occurrence.
      // For date params (paramTypes[name]==='date'|'datetime'), wrap with TO_DATE().
      oraSQL = _replaceInCode(oraSQL, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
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
        // read-only transaction: even a function / CTE that writes is refused by Postgres
        await client.query('BEGIN READ ONLY');
        try { result = await client.query(paramSQL, paramValues); }
        finally { await client.query('ROLLBACK').catch(() => {}); }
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

    // ── PII Encrypted-Column WHERE fix ────────────────────────────────────────
    // When a fill/SVR query returns 0 rows and params contain plain-text values,
    // the target table may store that column as ENC: (AES-256-GCM encrypted).
    // Direct WHERE col=:plain fails. We fetch all rows from the table (no WHERE on
    // encrypted params), decrypt each encrypted column, and filter in JS.
    // Only attempted when: _isSvrQuery=true AND result empty AND params not empty.
    let encScanRows = null; // will replace coercedRows if scan finds matches
    if (_isSvrQuery && coercedRows.length === 0 && Object.keys(params).length > 0) {
      try {
        // Extract primary table name from SQL (simple FROM <table> pattern)
        const tblMatch = sql.match(/FROM\s+"?([a-zA-Z0-9_]+)"?/i);
        const tblName = tblMatch ? tblMatch[1] : null;
        if (tblName) {
          // Fetch all columns from the table (no WHERE) — small lookup tables only
          const cfg2 = resolveApp(req.params.app);
          const isNonPg2 = cfg2.dbtype && cfg2.dbtype !== 'postgres' && cfg2.dbtype !== 'pg';
          // Build SELECT with same columns as original SQL but no WHERE
          // We use SELECT * FROM table to get all rows and filter in app
          const scanSql = `SELECT * FROM "${tblName}"`;
          let scanRows = [];
          if (!isNonPg2) {
            const pool2 = getPool(req.params.app);
            const cli2 = await pool2.connect();
            try {
              await cli2.query(`SET search_path TO "${cfg2.schemaName}", public`);
              const scanResult = await cli2.query(scanSql);
              scanRows = scanResult.rows || [];
            } finally { cli2.release(); }
          }
          if (scanRows.length > 0) {
            // Decrypt any ENC: column in each row, then filter against params
            const decryptedRows = scanRows.map(row => {
              const r = { ...row };
              for (const k of Object.keys(r)) {
                const v = r[k];
                if (v && String(v).startsWith('ENC:')) {
                  const plain = decryptPII(String(v));
                  if (plain) r[k] = plain; // replace with decrypted plain text
                }
              }
              return r;
            });
            // Filter rows where ALL plain-text params match decrypted column values
            const plainParams = Object.entries(params).filter(([, v]) =>
              v !== null && v !== undefined && String(v).trim() !== ''
            );
            const matched = decryptedRows.filter(row =>
              plainParams.every(([pName, pVal]) => {
                const colKey = Object.keys(row).find(k => k.toLowerCase() === pName.toLowerCase());
                if (!colKey) return true; // param not in this table — ignore
                const rowVal = String(row[colKey]).toLowerCase();
                const paramVal = String(pVal).toLowerCase();
                // Direct match (plain vs plain)
                if (rowVal === paramVal) return true;
                // Masked param match: "950*****08" → check prefix + suffix digits
                // Pattern: leading digits + asterisks + trailing digits
                const maskedMatch = paramVal.match(/^(\d+)\*+(\d+)$/);
                if (maskedMatch) {
                  const prefix = maskedMatch[1];
                  const suffix = maskedMatch[2];
                  return rowVal.startsWith(prefix) && rowVal.endsWith(suffix);
                }
                return false;
              })
            );
            if (matched.length > 0) {
              // Now re-run the original SQL but replace the encrypted WHERE column with matched PK
              // OR: just return the matched rows with original SELECT columns applied
              // Extract SELECT columns from SQL
              const selMatch = sql.match(/^SELECT\s+([\s\S]+?)\s+FROM\s+/i);
              if (selMatch) {
                const selPart = selMatch[1].trim();
                if (selPart === '*') {
                  encScanRows = matched;
                } else {
                  // Map selected column names
                  const cols = selPart.split(',').map(c => c.trim().replace(/^"(.+)"$/, '$1'));
                  encScanRows = matched.map(row => {
                    const out = {};
                    for (const col of cols) {
                      const k = Object.keys(row).find(r => r.toLowerCase() === col.toLowerCase()) ?? col;
                      out[col] = row[k] ?? null;
                    }
                    return out;
                  });
                }
              } else {
                encScanRows = matched;
              }
              console.log(`[query] ENC-scan: ${fieldname} → ${encScanRows.length} rows from ${tblName}`);
            }
          }
        }
      } catch (scanErr) {
        console.warn('[query] ENC-scan failed:', scanErr.message);
      }
    }
    // Use scan results if normal SQL returned 0 rows but scan found matches
    const effectiveRows = encScanRows ?? coercedRows;

    // ── PII Masking for /query results (DPDP Act) ──────────────────────────────
    // Detect form name from :tsid param (CSS Platform convention) or FROM clause
    let queryPiiNames = new Set();
    try {
      const formNameFromTsid = (params?.tsid || params?.TSID || '');

      // Extract ALL table names from FROM clause and JOINs — try each until schema found
      let formNamesFromSql = [];
      if (!formNameFromTsid && sql) {
        // Match FROM "tableName" or FROM tableName, also JOIN "tableName" etc.
        const tableRegex = /(?:FROM|JOIN)\s+"?([a-zA-Z0-9_]+)"?/gi;
        let m;
        while ((m = tableRegex.exec(sql)) !== null) {
          formNamesFromSql.push(m[1]);
        }
      }

      const candidates = formNameFromTsid
        ? [formNameFromTsid]
        : formNamesFromSql;

      for (const candidate of candidates) {
        if (!candidate) continue;
        const qSchema = await getSchemaFields(req.params.app, candidate).catch(() => []);
        const piiFields = qSchema.filter(f => f.isPII === true || f.isPII === 'true').map(f => f.name.toLowerCase());
        if (piiFields.length) {
          piiFields.forEach(n => queryPiiNames.add(n));
        }
      }
    } catch (_) { /* schema not found — skip masking */ }

    // Helper: mask a plain-text PII value
    const maskValue = (s) => {
      s = String(s);
      if (s.includes('@')) {
        const [local, domain] = s.split('@');
        return local.slice(0, 3) + '***@' + (domain || '');
      } else if (s.length <= 4) {
        return '****';
      } else {
        return s.slice(0, 3) + '*'.repeat(Math.min(s.length - 5, 5)) + s.slice(-2);
      }
    };

    const finalRows = effectiveRows.map(row => {
      const r = { ...row };
      for (const k of Object.keys(r)) {
        const val = r[k];
        if (val === null || val === undefined) continue;
        const strVal = String(val);

        // Fill/SVR queries (fieldname present): decrypt ENC: but DON'T mask
        // Result value used as fill target or as param for another SVR SQL — must be plain text
        if (_isSvrQuery) {
          if (strVal.startsWith('ENC:')) {
            const plain = decryptPII(strVal);
            if (plain) r[k] = plain;
          }
          continue;
        }

        // Schema-based masking (from tsid or FROM clause)
        if (queryPiiNames.size && queryPiiNames.has(k.toLowerCase())) {
          const plain = decryptPII(strVal);
          if (plain) {
            r[`_plain_${k}`] = plain; // hidden plain value for fill targets
            r[k] = maskValue(plain);  // display: masked
          }
          continue;
        }

        // Auto-detect: any ENC: value in result → decrypt + mask (covers reports/joins/popup)
        if (strVal.startsWith('ENC:')) {
          const plain = decryptPII(strVal);
          if (plain) {
            r[`_plain_${k}`] = plain; // hidden plain value for fill targets
            r[k] = maskValue(plain);  // display: masked
          }
        }
      }
      return r;
    });

    // column names too, so a SELECT that returns no rows still tells its columns (print designer SQL test)
    const fields = (result.fields || result.metaData || []).map(f => (f && (f.name ?? f.NAME)) ?? f).filter(n => typeof n === 'string');
    res.json({ status: true, rows: finalRows, rowCount: result.rowCount, fields });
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
router.post('/:app/reports', requireFormBuild, async (req, res, next) => {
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
      // Sub Report — the detail query shown under each row (css-app renders it)
      subReports:     b.subReports     ?? [],
      title1:         b.title1         ?? '',
      title2:         b.title2         ?? '',
      title3:         b.title3         ?? '',
      exportExcel:    toBool(b.exportExcel),
      showColumn:     toBool(b.showColumn),
      autoFitColumn:  b.autoFitColumn  === false ? false : true,
      filterButton:   b.filterButton   === false ? false : true,
      altRowColor:    toBool(b.altRowColor),
      // Where the Grand Total (Σ) row sits. 'footer' is how every report
      // behaved before the setting existed, so anything else falls back to it.
      grandTotalPos:  b.grandTotalPos === 'header' ? 'header' : 'footer',
      // Tree View: the depth column, and how deep the report opens
      treeLevelCol:   typeof b.treeLevelCol === 'string' ? b.treeLevelCol.trim() : '',
      treeDefaultLevel: Math.max(0, Number(b.treeDefaultLevel) || 0),
      exportMenu:     toBool(b.exportMenu),
      viewToggleHidden: b.viewToggleHidden === false || b.viewToggleHidden === 'false' ? false : true,
      tableCardView:  b.tableCardView === 'card' ? 'card' : 'table',
      cardsPerRow:    Math.max(1, Math.min(6, Number(b.cardsPerRow) || 1)),
      cardHideEmpty:  b.cardHideEmpty === false || b.cardHideEmpty === 'false' ? false : true,
      cardRowNo:      toBool(b.cardRowNo),
      cardCollapse:   ['expanded','collapsed'].includes(b.cardCollapse) ? b.cardCollapse : 'none',
      cardCollapseRow: toBool(b.cardCollapseRow),
      cardsPerRowExpr: typeof b.cardsPerRowExpr === 'string' ? b.cardsPerRowExpr.trim() : '',
      cardFullRowExpr: typeof b.cardFullRowExpr === 'string' ? b.cardFullRowExpr.trim() : '',
      cardMergeExpr:   typeof b.cardMergeExpr === 'string' ? b.cardMergeExpr.trim() : '',
      cardTableRowExpr: typeof b.cardTableRowExpr === 'string' ? b.cardTableRowExpr.trim() : '',
      freezeRowExpr: typeof b.freezeRowExpr === 'string' ? b.freezeRowExpr.trim() : '',
      cardTableCaptions: typeof b.cardTableCaptions === 'string' ? b.cardTableCaptions.trim() : '',
      cardMergeDir:    b.cardMergeDir === 'column' ? 'column' : 'row',
      cardIndicatorValue:   typeof b.cardIndicatorValue   === 'string' ? b.cardIndicatorValue.trim()   : '',
      cardIndicatorMax:     typeof b.cardIndicatorMax     === 'string' ? b.cardIndicatorMax.trim()     : '',
      cardIndicatorColor:   typeof b.cardIndicatorColor   === 'string' ? b.cardIndicatorColor.trim()   : '',
      cardIndicatorBgColor: typeof b.cardIndicatorBgColor === 'string' ? b.cardIndicatorBgColor.trim() : '',
      cardIndicatorWidth:   Math.max(2, Math.min(20, Number(b.cardIndicatorWidth) || 6)),
      rowColorRules:        Array.isArray(b.rowColorRules)
        ? b.rowColorRules.filter(r => typeof r?.condition === 'string' && typeof r?.color === 'string')
            .map(r => ({ condition: r.condition.trim(), color: r.color.trim() }))
        : [],
      paramColumn:    Number(b.paramColumn) || 0,
      paraminheader:     toBool(b.paraminheader),
      paramheaderlayout: b.paramheaderlayout === 'top' ? 'top' : 'left',
      paramApplyHidden:  toBool(b.paramApplyHidden),
      columnSearch:      b.columnSearch === false ? false : true,
      gridLine:          b.gridLine === false ? false : true,
      showPivotChart:    b.showPivotChart === false ? false : true,
      showPivot:         b.showPivot === undefined ? undefined : b.showPivot !== false,
      showChart:         b.showChart === undefined ? undefined : b.showChart !== false,
      pivotUserConfig:   b.pivotUserConfig === false ? false : true,
      chartUserConfig:   b.chartUserConfig === false ? false : true,
      defaultView:       ['table','pivot','chart'].includes(b.defaultView) ? b.defaultView : 'table',
      chartConfig:       b.chartConfig ?? {},
      pivotViews:        Array.isArray(b.pivotViews) && b.pivotViews.length ? b.pivotViews : undefined,   // named Pivot configs
      chartViews:        Array.isArray(b.chartViews) && b.chartViews.length ? b.chartViews : undefined,   // named Chart configs
      pivotViewsMode:    b.pivotViewsMode === 'tabs' ? 'tabs' : 'dropdown',
      chartViewsMode:    b.chartViewsMode === 'tabs' ? 'tabs' : 'dropdown',
      viewSwitch:        ['onebyone','tabs'].includes(b.viewSwitch) ? b.viewSwitch : 'default',
      pagination:        toBool(b.pagination),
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
router.put('/:app/reports/:iviewId', requireFormBuild, async (req, res, next) => {
  try {
    const app = req.params.app;
    const iviewId = req.params.iviewId;
    if (require('../services/editLocks').blockIfLocked(req, res, app, 'report', String(iviewId))) return;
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
      // Sub Report — the detail query shown under each row (css-app renders it)
      subReports:      b.subReports     ?? [],
      title1:          b.title1         ?? '',
      title2:          b.title2         ?? '',
      title3:          b.title3         ?? '',
      exportExcel:     toBool(b.exportExcel),
      showColumn:      toBool(b.showColumn),
      autoFitColumn:   b.autoFitColumn  === false ? false : true,
      filterButton:    b.filterButton   === false ? false : true,
      altRowColor:     toBool(b.altRowColor),
      // Where the Grand Total (Σ) row sits — 'footer' unless Header was picked.
      grandTotalPos:   b.grandTotalPos === 'header' ? 'header' : 'footer',
      treeLevelCol:    typeof b.treeLevelCol === 'string' ? b.treeLevelCol.trim() : '',
      treeDefaultLevel: Math.max(0, Number(b.treeDefaultLevel) || 0),
      exportMenu:      toBool(b.exportMenu),
      viewToggleHidden: b.viewToggleHidden === false || b.viewToggleHidden === 'false' ? false : true,
      tableCardView:   b.tableCardView === 'card' ? 'card' : 'table',
      cardsPerRow:     Math.max(1, Math.min(6, Number(b.cardsPerRow) || 1)),
      cardHideEmpty:   b.cardHideEmpty === false || b.cardHideEmpty === 'false' ? false : true,
      cardRowNo:       toBool(b.cardRowNo),
      cardCollapse:    ['expanded','collapsed'].includes(b.cardCollapse) ? b.cardCollapse : 'none',
      cardCollapseRow: toBool(b.cardCollapseRow),
      cardsPerRowExpr: typeof b.cardsPerRowExpr === 'string' ? b.cardsPerRowExpr.trim() : '',
      cardFullRowExpr: typeof b.cardFullRowExpr === 'string' ? b.cardFullRowExpr.trim() : '',
      cardMergeExpr:   typeof b.cardMergeExpr === 'string' ? b.cardMergeExpr.trim() : '',
      cardTableRowExpr: typeof b.cardTableRowExpr === 'string' ? b.cardTableRowExpr.trim() : '',
      freezeRowExpr: typeof b.freezeRowExpr === 'string' ? b.freezeRowExpr.trim() : '',
      cardTableCaptions: typeof b.cardTableCaptions === 'string' ? b.cardTableCaptions.trim() : '',
      cardMergeDir:    b.cardMergeDir === 'column' ? 'column' : 'row',
      cardIndicatorValue:   typeof b.cardIndicatorValue   === 'string' ? b.cardIndicatorValue.trim()   : '',
      cardIndicatorMax:     typeof b.cardIndicatorMax     === 'string' ? b.cardIndicatorMax.trim()     : '',
      cardIndicatorColor:   typeof b.cardIndicatorColor   === 'string' ? b.cardIndicatorColor.trim()   : '',
      cardIndicatorBgColor: typeof b.cardIndicatorBgColor === 'string' ? b.cardIndicatorBgColor.trim() : '',
      cardIndicatorWidth:   Math.max(2, Math.min(20, Number(b.cardIndicatorWidth) || 6)),
      rowColorRules:        Array.isArray(b.rowColorRules)
        ? b.rowColorRules.filter(r => typeof r?.condition === 'string' && typeof r?.color === 'string')
            .map(r => ({ condition: r.condition.trim(), color: r.color.trim() }))
        : [],
      paramColumn:     Number(b.paramColumn) || 0,
      paraminheader:      toBool(b.paraminheader),
      paramheaderlayout:  b.paramheaderlayout === 'top' ? 'top' : 'left',
      paramApplyHidden:   toBool(b.paramApplyHidden),
      columnSearch:       b.columnSearch === false ? false : true,
      gridLine:           b.gridLine === false ? false : true,
      showPivotChart:     b.showPivotChart === false ? false : true,
      showPivot:         b.showPivot === undefined ? undefined : b.showPivot !== false,
      showChart:         b.showChart === undefined ? undefined : b.showChart !== false,
      pivotUserConfig:   b.pivotUserConfig === false ? false : true,
      chartUserConfig:   b.chartUserConfig === false ? false : true,
      defaultView:        ['table','pivot','chart'].includes(b.defaultView) ? b.defaultView : 'table',
      chartConfig:        b.chartConfig ?? {},
      pivotViews:        Array.isArray(b.pivotViews) && b.pivotViews.length ? b.pivotViews : undefined,   // named Pivot configs
      chartViews:        Array.isArray(b.chartViews) && b.chartViews.length ? b.chartViews : undefined,   // named Chart configs
      pivotViewsMode:    b.pivotViewsMode === 'tabs' ? 'tabs' : 'dropdown',
      chartViewsMode:    b.chartViewsMode === 'tabs' ? 'tabs' : 'dropdown',
      viewSwitch:        ['onebyone','tabs'].includes(b.viewSwitch) ? b.viewSwitch : 'default',
      pagination:         toBool(b.pagination),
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
router.delete('/:app/reports/:iviewId', requireFormBuild, async (req, res, next) => {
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

// ── POST /api/app-users/:app/ai/report — AI Report Builder ────────────────────
// Claude builds a report for THIS app: it sees the app's tables (cssdocuments),
// asks for the columns it needs, tests its SQL with a read-only dry run, then
// hands back a report in the cssiviews shape. Nothing is saved here — the client
// shows a preview and saves through POST /:app/reports.
// Body: { prompt, previous? }  (previous = the report body from an earlier answer,
// so "add a narration column" changes that report instead of starting again).
// Spends the server's ANTHROPIC_API_KEY, so Build Access (or superadmin) is required.
const AI_REPORT_MODEL      = process.env.AI_REPORT_MODEL || 'claude-opus-5-5'
const AI_REPORT_MAX_ROUNDS = parseInt(process.env.AI_REPORT_MAX_ROUNDS || '10', 10) || 10

// Read-only dry run: one SELECT/WITH, first `limit` rows. PG runs inside a
// READ ONLY transaction with a statement timeout.
async function _aiReportDryRun(app, sql, params = {}, types = {}, limit = 10) {
  const raw = String(sql || '').replace(/:([a-zA-Z_][a-zA-Z0-9_]*)\*/g, ':$1').trim().replace(/;+\s*$/, '')
  const low = raw.toLowerCase()
  if (!low.startsWith('select') && !low.startsWith('with')) throw new Error('Only SELECT / WITH statements are allowed.')
  const roErr = _readOnlySqlError(raw)
  if (roErr) throw new Error(roErr)
  const refused = sqlRefusal(raw)
  if (refused) throw new Error('Not allowed: ' + refused)
  const cfg  = resolveApp(app)
  const isPg = !cfg.dbtype || cfg.dbtype === 'postgres' || cfg.dbtype === 'pg'
  if (!isPg) {
    const q = cfg.dbtype === 'oracle' ? rewriteSqlForOracle(raw) : raw
    const r = await appQuery(app, q, params)
    const rows = (r.rows || []).slice(0, limit)
    return { columns: rows[0] ? Object.keys(rows[0]).map(c => c.toLowerCase()) : [], rows }
  }
  const client = await getClient(app)
  try {
    await client.query('BEGIN READ ONLY')
    await client.query("SET LOCAL statement_timeout = '15s'")
    const { sql: q, values } = buildParamSQL(`SELECT * FROM (\n${raw}\n) __ai LIMIT ${limit}`, params, types)
    const r = await client.query(q, values)
    return { columns: (r.fields || []).map(f => f.name), rows: r.rows || [] }
  } finally {
    await client.query('ROLLBACK').catch(() => {})
    client.release()
  }
}

const _aiParamType = (t) => ['date', 'numeric', 'character'].includes(String(t).toLowerCase()) ? String(t).toLowerCase() : 'character'

// Claude's short report → the full body css-dev's Save Report sends.
// prev = the saved report being changed: its column / parameter settings and all its
// other options (cards, pivot, links, formats …) are kept; only what Claude changed is new.
function _aiReportBody(rep, resultCols, prev = null) {
  const cols = Array.isArray(rep.columns) ? rep.columns : []
  const byName = new Map(cols.map(c => [String(c.cname || '').toLowerCase(), c]))
  const names  = resultCols.length ? resultCols : cols.map(c => String(c.cname || '').toLowerCase())
  const column = names.map((cname, i) => {
    const c   = byName.get(cname) || {}
    const dt  = _aiParamType(c.dataType)
    const dec = dt === 'numeric' ? Math.max(0, Math.min(6, Number(c.decimals) || 0)) : 0
    return {
      cname, caption: String(c.caption || cname), dataType: dt,
      colWith: Math.max(40, Math.min(600, Number(c.width) || (dt === 'numeric' ? 120 : dt === 'date' ? 110 : 160))),
      colDecimal: dec, alignment: dt === 'numeric' ? 'right' : dt === 'date' ? 'center' : 'left',
      colorPick: '#000000', fontPick: null,
      colLink: { dymScrCol: null, isdynamic: false, dymValCol: null, lname: '', lcolName: cname, ltype: '', lstrName: '', lcate: 'open', popUp: false, refOnClose: false, mapFields: [] },
      mapFields: [], colConditional: null, expression: null, colexpression: '', isManual: false,
      runningTotal: false, displayToatl: dt === 'numeric' && !!c.total, hidden: !!c.hidden,
      allowSort: false, allowFilter: false, allowResize: true, cindex: i, condFormat: [],
      format: dt === 'numeric' ? { style: 'decimal', compactDisplay: 'short', currencySign: 'standard', notation: 'standard', signDisplay: 'auto', currency: 'INR', currencyDisplay: 'symbol', useGrouping: 'true', type: 'numeric', minimumFractionDigits: dec } : null,
      colGroup: '',
    }
  })
  const paramData = (Array.isArray(rep.params) ? rep.params : []).map((p, i) => {
    const list = Array.isArray(p.list) ? p.list.map(String) : []
    const isList = list.length > 0
    return {
      paramDecimal: 0, paramDefaultValue: String(p.defaultValue ?? ''), paramExpression: String(p.expression ?? ''),
      paramHidden: !!p.hidden, paramSql: isList ? list.map(v => `select '${v.replace(/'/g, "''")}' v`).join(' union all ') : String(p.sql ?? ''),
      parent: '', listType: isList ? 'list' : 'sql', paramList: list.join(','), paramType: isList ? 'list' : 'sql',
      liveSearch: !!p.liveSearch, paramName: String(p.name || '').toLowerCase(), paramCaption: String(p.caption || p.name || ''),
      paramDataType: _aiParamType(p.dataType), paramWith: Math.max(80, Math.min(300, Number(p.width) || 140)),
      paramModeOfEntry: (isList || p.sql) ? 'Select' : 'Input', pindex: i,
    }
  })
  if (prev && typeof prev === 'object') {
    const pc = new Map((Array.isArray(prev.column) ? prev.column : []).map(c => [String(c?.cname || '').toLowerCase(), c]))
    const pp = new Map((Array.isArray(prev.paramData) ? prev.paramData : []).map(p => [String(p?.paramName || '').toLowerCase(), p]))
    const mergedCols = column.map((c, i) => {
      const o = pc.get(c.cname); if (!o) return c
      const a = byName.get(c.cname) || {}
      return { ...o, caption: a.caption ? String(a.caption) : o.caption, hidden: a.hidden !== undefined ? !!a.hidden : !!o.hidden, displayToatl: a.total !== undefined ? (c.dataType === 'numeric' && !!a.total) : !!o.displayToatl, cindex: i }
    })
    // A saved parameter changes only where Claude gave a different value; the rest
    // (default value, fixed list, expression, width …) stays as saved.
    const ap = new Map((Array.isArray(rep.params) ? rep.params : []).map(p => [String(p?.name || '').toLowerCase(), p]))
    const norm = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
    const mergedParams = paramData.map((p, i) => {
      const o = pp.get(p.paramName); if (!o) return p
      const a = ap.get(p.paramName) || {}
      const m = { ...o, paramCaption: p.paramCaption, paramDataType: p.paramDataType, pindex: i }
      const srcChanged = Array.isArray(a.list) && a.list.length ? a.list.map(String).join(',') !== String(o.paramList || '')
        : (a.sql !== undefined && norm(a.sql) !== norm(o.paramSql))
      if (srcChanged) Object.assign(m, { paramSql: p.paramSql, listType: p.listType, paramList: p.paramList, paramType: p.paramType, paramModeOfEntry: p.paramModeOfEntry })
      if (String(a.defaultValue ?? '') !== '') m.paramDefaultValue = p.paramDefaultValue
      if (String(a.expression ?? '') !== '') m.paramExpression = p.paramExpression
      if (a.hidden !== undefined) m.paramHidden = p.paramHidden
      if (a.liveSearch !== undefined) m.liveSearch = p.liveSearch
      if (a.width !== undefined) m.paramWith = p.paramWith
      return m
    })
    const { iviewId, iviewid, ...rest } = prev
    return {
      ...rest,
      rname: String(rep.rname || prev.rname || '').trim().toLowerCase().slice(0, 20), rcaption: String(rep.rcaption || prev.rcaption || '').trim().slice(0, 100),
      sqlData: String(rep.sql || '').trim(), column: mergedCols, paramData: mergedParams,
      grandTotal: !!prev.grandTotal || mergedCols.some(c => c.displayToatl),
      ...(names.includes(String(rep.treeLevelCol || '').toLowerCase()) ? { treeLevelCol: String(rep.treeLevelCol).toLowerCase() } : {}),
    }
  }
  return {
    rname: String(rep.rname || '').trim().toLowerCase().slice(0, 20), rcaption: String(rep.rcaption || '').trim().slice(0, 100),
    sqlData: String(rep.sql || '').trim(), column, paramData, groups: [], actions: [], tasks: [], summary: [],
    grandTotal: column.some(c => c.displayToatl), hiddenCBox: true, rowHeight: 24, loadFormData: '',
    exportExcel: true, showColumn: true, autoFitColumn: true, filterButton: true, altRowColor: true, exportMenu: true,
    columnSearch: true, gridLine: true, print: true, defaultView: 'table', viewToggleHidden: false,
    treeLevelCol: names.includes(String(rep.treeLevelCol || '').toLowerCase()) ? String(rep.treeLevelCol).toLowerCase() : '', treeDefaultLevel: 0,
  }
}

const AI_REPORT_TOOLS = [
  {
    name: 'get_columns',
    description: 'Returns the real columns (name and data type) of the given tables of this application database. Call it before you use any table or column in SQL; never guess column names.',
    input_schema: { type: 'object', properties: { tables: { type: 'array', items: { type: 'string' }, description: 'Table names from the table list (at most 15).' } }, required: ['tables'] },
  },
  {
    name: 'run_sql',
    description: 'Runs one SELECT (or WITH ... SELECT) read-only and returns its output columns and the first 10 rows, or the database error. Use :name for parameters and give sample values in params (dates as YYYY-MM-DD).',
    input_schema: { type: 'object', properties: { sql: { type: 'string' }, params: { type: 'object', description: 'Sample value for every :param in the SQL.' } }, required: ['sql', 'params'] },
  },
  {
    name: 'submit_report',
    description: 'Hands the finished report to the user. Call it exactly once, after run_sql has succeeded with this exact SQL. The server runs the SQL again with sampleParams before showing it.',
    input_schema: {
      type: 'object',
      properties: {
        rname:    { type: 'string', description: 'Short unique code, lowercase letters/digits, max 10 characters, not one of the existing report codes.' },
        rcaption: { type: 'string', description: 'Report title shown to users.' },
        sql:      { type: 'string' },
        params: {
          type: 'array', description: 'One entry per :param used in the SQL, in the order users fill them.',
          items: { type: 'object', properties: {
            name: { type: 'string' }, caption: { type: 'string' }, dataType: { type: 'string', enum: ['character', 'numeric', 'date'] },
            sql: { type: 'string', description: 'Pick-list SQL returning one column (optional).' },
            list: { type: 'array', items: { type: 'string' }, description: 'Fixed choices instead of sql (optional); also give defaultValue.' },
            expression: { type: 'string', description: 'Default-value expression, e.g. login_company, login_branch, today(), or a JS date expression as in the examples.' },
            defaultValue: { type: 'string' }, liveSearch: { type: 'boolean' }, hidden: { type: 'boolean' }, width: { type: 'number' },
          }, required: ['name', 'caption', 'dataType'] },
        },
        columns: {
          type: 'array', description: 'Every output column of the SQL, in the same order.',
          items: { type: 'object', properties: {
            cname: { type: 'string', description: 'Output column name exactly as the SQL returns it (lowercase).' },
            caption: { type: 'string' }, dataType: { type: 'string', enum: ['character', 'numeric', 'date'] },
            decimals: { type: 'number' }, width: { type: 'number' },
            total: { type: 'boolean', description: 'Show the sum in the grand-total row (amount columns).' },
            hidden: { type: 'boolean', description: 'Helper columns (ids, sort keys) the user should not see.' },
          }, required: ['cname', 'caption', 'dataType'] },
        },
        treeLevelCol: { type: 'string', description: 'Optional: a numeric output column holding the row level (1 = main row, 2 = its detail rows) to show the report as an expandable tree, as the Ledger Report example does.' },
        sampleParams: { type: 'object', description: 'The values run_sql succeeded with.' },
        notes: { type: 'string', description: 'One or two sentences for the user: what the report shows and any assumption made.' },
      },
      required: ['rname', 'rcaption', 'sql', 'params', 'columns', 'sampleParams', 'notes'],
    },
  },
]

// ── AI Agent 📎: images / PDFs sent with a request (report, dashboard, form new / edit) ──
// files: [{ name, media_type, data (base64) }] → Claude content blocks. PNG / JPEG / GIF / WEBP or PDF,
// up to 5 files, about 18 MB together (the client checks the same). Throws a message for the user.
const AI_FILE_IMG = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
function _aiFileBlocks(files) {
  if (files == null) return []
  if (!Array.isArray(files)) throw new Error('files must be a list.')
  if (files.length > 5) throw new Error('Up to 5 files.')
  let total = 0
  return files.map(f => {
    const mt = String(f?.media_type || ''), data = typeof f?.data === 'string' ? f.data : ''
    if (!data || !/^[A-Za-z0-9+/=\r\n]+$/.test(data)) throw new Error(`${f?.name || 'file'}: not a base64 file.`)
    total += data.length
    if (total > 25 * 1024 * 1024) throw new Error('Files together must be under 18 MB.')
    if (AI_FILE_IMG.includes(mt)) return { type: 'image', source: { type: 'base64', media_type: mt, data } }
    if (mt === 'application/pdf') return { type: 'document', source: { type: 'base64', media_type: mt, data } }
    throw new Error(`${f?.name || 'file'}: only PNG, JPG, GIF, WEBP images or PDF.`)
  })
}
// the user turn: the files first, then the text (with a word on what the files are for)
function _aiUserContent(files, text, empty) {
  if (!files.length) return text
  return [...files, { type: 'text', text: `(Attached: ${files.length} file${files.length > 1 ? 's' : ''} showing what is wanted — follow its fields / columns / layout.)\n${text || empty}` }]
}

router.post('/:app/ai/report', requireFormBuild, async (req, res, next) => {
  try {
    const app = req.params.app
    const prompt = String(req.body?.prompt || '').trim()
    let files
    try { files = _aiFileBlocks(req.body?.files) } catch (e) { return res.status(400).json({ status: false, message: e.message }) }
    if (!prompt && !files.length) return res.status(400).json({ status: false, message: 'Describe the report you need.' })
    if (prompt.length > 4000) return res.status(400).json({ status: false, message: 'Description is too long (max 4000 characters).' })
    const KEY = process.env.ANTHROPIC_API_KEY || ''
    if (!KEY) return res.status(500).json({ status: false, message: 'ANTHROPIC_API_KEY not configured in server .env' })

    const cfg = resolveApp(app)
    const dbtype = (cfg.dbtype || 'postgres').toLowerCase()

    // Tables of this app (from its screens) and its existing reports
    const { rows: tblRows } = await appQuery(app,
      `SELECT DISTINCT TRIM(d.tablename) AS tablename, TRIM(d.tscreen) AS tscreen, TRIM(d.caption) AS dccaption, TRIM(f.caption) AS fcaption
         FROM cssdocuments d LEFT JOIN cssforms f ON TRIM(f.name) = TRIM(d.tscreen)
        WHERE d.tablename IS NOT NULL`).catch(() => ({ rows: [] }))
    const lc = (r, k) => r[k] ?? r[k.toUpperCase()]
    const tables = [...new Map(tblRows.map(r => {
      const t = String(lc(r, 'tablename') || '').toLowerCase()
      return [t, `${t} — ${lc(r, 'fcaption') || lc(r, 'tscreen') || ''}${lc(r, 'dccaption') ? ' / ' + lc(r, 'dccaption') : ''}`]
    }).filter(([t]) => t)).values()].sort()
    const known = new Set(tables.map(t => t.split(' ')[0]))

    const { rows: rptRows } = await appQuery(app, `SELECT rname, rcaption, sqldata, paramdata FROM cssiviews`).catch(() => ({ rows: [] }))
    const reports = rptRows.map(r => ({ rname: String(lc(r, 'rname') || '').trim(), rcaption: String(lc(r, 'rcaption') || '').trim(), sql: String(lc(r, 'sqldata') || ''), params: String(lc(r, 'paramdata') || '') }))
    // Two existing reports closest to the request, as style examples
    const words = new Set(prompt.toLowerCase().match(/[a-z]{3,}/g) || [])
    const score = (r) => (r.rcaption.toLowerCase().match(/[a-z]{3,}/g) || []).filter(w => words.has(w)).length + (/login_company/.test(r.params) ? 0.5 : 0)
    const examples = reports.filter(r => r.sql.trim()).sort((a, b) => score(b) - score(a)).slice(0, 2).map(r => {
      let ps = []
      try { ps = JSON.parse(r.params).map(p => ({ name: p.paramName, caption: p.paramCaption, dataType: p.paramDataType, sql: p.paramSql || undefined, list: p.paramList || undefined, expression: p.paramExpression || undefined })) } catch {}
      return `### ${r.rcaption} (${r.rname})\nParams: ${JSON.stringify(ps)}\nSQL:\n${r.sql.slice(0, 7000)}`
    })

    const system = [
      `You build reports for a business application (CSS Platform). Application: ${app}. Database: ${dbtype}.`,
      `A report is one SELECT statement with :name parameters, plus the parameter list and the column list. Users pick parameter values, the report shows the rows in a grid with a grand-total row for amount columns.`,
      `How to work:`,
      `1. Choose tables from the table list below. Call get_columns for them before writing SQL: use only columns it returns.`,
      `2. Write the SQL in the same style as the example reports: same joins to company/branch/master tables, the same company and branch parameters with expression login_company / login_branch, cancelled rows excluded the same way, the same date-parameter defaults.`,
      `3. Call run_sql with sample parameter values. If it fails or returns no rows when it should, read the error, fix the SQL and run it again.`,
      `4. Call submit_report once with the SQL that worked. Captions in plain English. Hide id and sort-key helper columns. Mark amount columns total: true.`,
      `If the request asks for a familiar report from another product (for example a Tally Day Book or Ledger), build the equivalent from this application's own tables. If the request cannot be met from these tables, still submit the closest useful report and say what is missing in notes.`,
      `Existing report codes (rname must be different): ${reports.map(r => r.rname).join(', ') || '(none)'}`,
      `\n## Tables (table — screen / section)\n${tables.join('\n') || '(none found)'}`,
      examples.length ? `\n## Example reports of this application\n${examples.join('\n\n')}` : '',
    ].join('\n')

    const prev = req.body?.previous && typeof req.body.previous === 'object' ? req.body.previous : null
    const userText = prev
      ? `Current report (change it as asked; keep its rname unless asked):\n${JSON.stringify({ rname: prev.rname, rcaption: prev.rcaption, sql: prev.sqlData, params: (prev.paramData || []).map(p => ({ name: p.paramName, caption: p.paramCaption, dataType: p.paramDataType, ...(p.paramList ? { list: String(p.paramList).split(',') } : { sql: p.paramSql }), expression: p.paramExpression || undefined, defaultValue: p.paramDefaultValue || undefined })), columns: (prev.column || []).map(c => ({ cname: c.cname, caption: c.caption, dataType: c.dataType, total: c.displayToatl, hidden: c.hidden })) }).slice(0, 20000)}\n\nChange request: ${prompt}`
      : prompt
    const messages = [{ role: 'user', content: _aiUserContent(files, userText, 'Build it from the attached file.') }]

    const callClaude = async () => {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
        body: JSON.stringify({ model: AI_REPORT_MODEL, max_tokens: 16000, cache_control: { type: 'ephemeral' }, output_config: { effort: 'medium' }, fallbacks: 'default', system, tools: AI_REPORT_TOOLS, tool_choice: { type: 'auto' }, messages }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) throw Object.assign(new Error(data?.error?.message || `Anthropic API error ${r.status}`), { status: 502 })
      return data
    }

    const usage = { input: 0, output: 0, rounds: 0 }
    let nudged = false
    for (let round = 0; round < AI_REPORT_MAX_ROUNDS; round++) {
      const resp = await callClaude()
      usage.rounds++; usage.input += resp.usage?.input_tokens || 0; usage.output += resp.usage?.output_tokens || 0
      if (resp.stop_reason === 'refusal') return res.status(422).json({ status: false, message: 'The AI declined this request. Try describing the report differently.' })
      messages.push({ role: 'assistant', content: resp.content })   // unchanged, thinking blocks included
      const uses = (resp.content || []).filter(b => b.type === 'tool_use')
      if (!uses.length) {
        if (nudged) break
        nudged = true
        messages.push({ role: 'user', content: 'Please finish by calling submit_report.' })
        continue
      }
      const results = []
      let done = null
      for (const u of uses) {
        const inp = u.input || {}
        try {
          if (u.name === 'get_columns') {
            const want = (Array.isArray(inp.tables) ? inp.tables : []).map(t => String(t).toLowerCase().trim()).filter(Boolean).slice(0, 15)
            const ad = require('../services/db').getAdapter(app)
            const out = {}
            for (const t of want) {
              if (!/^[a-z_][a-z0-9_]*$/.test(t)) { out[t] = 'invalid table name'; continue }
              const cols = await ad.getColumns(t).catch(() => [])
              out[t] = cols.length ? cols.map(c => `${String(c.column_name ?? c.COLUMN_NAME).toLowerCase()}:${String(c.data_type ?? c.DATA_TYPE ?? '').toLowerCase()}`).join(', ')
                : (known.has(t) ? 'no columns found' : 'table not found')
            }
            results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out) })
          } else if (u.name === 'run_sql') {
            const r = await _aiReportDryRun(app, inp.sql, inp.params || {})
            results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify({ columns: r.columns, rowCount: r.rows.length, rows: r.rows }).slice(0, 12000) })
          } else if (u.name === 'submit_report') {
            const types = Object.fromEntries((inp.params || []).map(p => [String(p.name || '').toLowerCase(), _aiParamType(p.dataType)]))
            const r = await _aiReportDryRun(app, inp.sql, inp.sampleParams || {}, types, 20)
            const body = _aiReportBody(inp, r.columns.map(c => String(c).toLowerCase()), prev)
            if (!body.rname || !body.rcaption) throw new Error('rname and rcaption are required.')
            if (reports.some(x => x.rname.toLowerCase() === body.rname) && body.rname !== String(prev?.rname || '').toLowerCase())
              throw new Error(`Report code "${body.rname}" already exists; choose another rname.`)
            done = { body, preview: r, sampleParams: inp.sampleParams || {}, notes: String(inp.notes || '') }
            results.push({ type: 'tool_result', tool_use_id: u.id, content: 'Report accepted.' })
          } else {
            results.push({ type: 'tool_result', tool_use_id: u.id, content: `Unknown tool ${u.name}`, is_error: true })
          }
        } catch (e) {
          results.push({ type: 'tool_result', tool_use_id: u.id, content: String(e.message || e).slice(0, 2000), is_error: true })
        }
      }
      if (done) {
        console.log(`[ai/report] ${app} ${req.user?.username || ''} model=${AI_REPORT_MODEL} rounds=${usage.rounds} in=${usage.input} out=${usage.output}`)
        return res.json({ status: true, report: done.body, preview: done.preview, sampleParams: done.sampleParams, notes: done.notes, usage })
      }
      messages.push({ role: 'user', content: results })
    }
    console.log(`[ai/report] ${app} gave up after ${usage.rounds} rounds in=${usage.input} out=${usage.output}`)
    res.status(422).json({ status: false, message: 'The AI could not finish a working report. Try a more specific description (tables, columns, filters).', usage })
  } catch (err) {
    if (err.status === 502) return res.status(502).json({ status: false, message: err.message })
    next(err)
  }
})

// ── POST /api/app-users/:app/ai/dashboard — AI Agent → AI (API) → Dashboard ──
// Claude builds a cView dashboard for THIS app: one dataset SQL (the cView script)
// plus KPI cards, charts, a table and filters that work on that dataset's rows —
// the same shape css-dev's cView designer saves, so the css-app cView viewer shows it.
// Nothing is saved here: the client shows a preview and saves through
// POST /:app/ai/dashboard/save. Body: { prompt, previous? } (previous = the spec from an
// earlier answer, so "add a pie by branch" changes that dashboard).
const AI_DASH_COLORS = ['#0747bd', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#f97316', '#ec4899', '#14b8a6', '#a3e635']
const AI_DASH_PANEL_TYPES = ['kpi', 'bar', 'hbar', 'line', 'area', 'pie', 'donut', 'table']
const AI_DASH_FILTER_TYPES = ['select', 'multiselect', 'daterange', 'text']
const AI_DASH_PRESETS = ['thisMonth', 'lastMonth', 'thisQuarter', 'thisYear', 'lastYear', 'last12Months', 'currentFY', 'lastFY']

// Login variables of the app (css-dev → Application Parameters): a cView script may use
// them as :name — the viewer fills them from the user's login values.
function _aiAppVars(app) {
  try {
    const p = path.join(process.env.APP_ROOT || process.cwd(), 'Webservicefiles', `${app}_appprops.json`)
    const j = JSON.parse(fs.readFileSync(p, 'utf8'))
    const v = j.parameters || j.Variable || []
    return (Array.isArray(v) ? v : []).map(x => ({ name: String(x.name || x.Name || '').toLowerCase(), caption: String(x.caption || x.Caption || x.name || ''), kind: String(x.type || x.Type || '') }))
      .filter(x => /^[a-z_][a-z0-9_]*$/.test(x.name))
  } catch { return [] }
}

// Panel values the viewer would show, from the dataset rows (preview only).
function _aiDashPanelData(p, rows) {
  const num = (v) => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return isNaN(n) ? NaN : n }
  const get = (r, c) => r[c] ?? r[String(c).toUpperCase()]
  const cond = String(p.filterExpr || '').trim()
  const m = cond.match(/^(\w+)\s*(=|!=)\s*'?([^']*)'?$/)
  const src = m ? rows.filter(r => (String(get(r, m[1].toLowerCase()) ?? '').toLowerCase() === m[3].toLowerCase()) === (m[2] === '=')) : rows
  if (p.type === 'kpi') return [{ value: src.reduce((s, r) => { const n = num(get(r, p.valueCol)); return s + (isNaN(n) ? 0 : n) }, 0) }]
  if (p.type === 'table') return src.slice(0, 8).map(r => Object.fromEntries((p.tableColumns?.length ? p.tableColumns : Object.keys(r)).map(c => [c, get(r, c)])))
  const agg = p.aggType || 'sum', g = new Map()
  for (const r of src) {
    const l = String(get(r, p.labelCol) ?? ''); if (!l) continue
    if (!g.has(l)) g.set(l, [])
    const n = agg === 'count' ? 1 : num(get(r, p.valueCol)); if (!isNaN(n)) g.get(l).push(n)
  }
  const calc = (a) => !a.length ? 0 : agg === 'count' ? a.length : agg === 'avg' ? a.reduce((x, y) => x + y, 0) / a.length
    : agg === 'min' ? Math.min(...a) : agg === 'max' ? Math.max(...a) : a.reduce((x, y) => x + y, 0)
  let out = [...g].map(([label, a]) => ({ label, value: calc(a) }))
  const isTime = out.slice(0, 5).every(o => /^\d{4}(-\d{2}){0,2}/.test(o.label))
  out = isTime ? out.sort((a, b) => a.label < b.label ? -1 : 1) : out.sort((a, b) => b.value - a.value)
  return out.slice(0, isTime ? 24 : 12)
}

// Claude's short spec → cView viewconfig (filters on top, KPI row, charts two per row, tables full width).
function _aiDashViewConfig(spec, cols) {
  const has = new Set(cols)
  const uid = () => Math.random().toString(36).slice(2, 10)
  const col = (c) => String(c || '').trim().toLowerCase()
  const filters = (Array.isArray(spec.filters) ? spec.filters : []).slice(0, 6).map(f => ({ ...f, column: col(f.column) }))
    .filter(f => has.has(f.column)).map((f, i) => {
      const type = AI_DASH_FILTER_TYPES.includes(f.type) ? f.type : 'select'
      return {
        id: uid(), label: String(f.label || f.column), type, sql: '', paramName: f.column, defaultAll: true, value: null, options: [],
        width: 2, listboxWidth: 180, listboxHeight: 200, x: (i * 2) % 12, y: Math.floor(i / 6), w: 2, h: 1,
        ...(type === 'daterange' ? { defaultPreset: AI_DASH_PRESETS.includes(f.defaultPreset) ? f.defaultPreset : 'currentFY' } : {}),
      }
    })
  let y = filters.length ? Math.ceil(filters.length / 6) : 0
  const panels = []
  const src = (Array.isArray(spec.panels) ? spec.panels : []).slice(0, 16).map(p => ({ ...p, labelCol: col(p.labelCol), valueCol: col(p.valueCol), seriesCol: col(p.seriesCol) }))
  const kpis = src.filter(p => p.type === 'kpi' && has.has(p.valueCol))
  const charts = src.filter(p => p.type !== 'kpi' && p.type !== 'table' && AI_DASH_PANEL_TYPES.includes(p.type) && has.has(p.labelCol) && (p.aggType === 'count' || has.has(p.valueCol)))
  const tables = src.filter(p => p.type === 'table')
  const base = (p, i, x, w, h) => ({
    id: uid(), title: String(p.title || ''), type: p.type, span: w, sql: '', dataSource: 'Dataset',
    labelCol: p.labelCol || p.valueCol || 'label', valueCol: p.valueCol || p.labelCol || 'value',
    color: AI_DASH_COLORS[i % AI_DASH_COLORS.length], x, y, w, h,
    ...(p.prefix ? { prefix: String(p.prefix) } : {}), ...(p.suffix ? { suffix: String(p.suffix) } : {}),
    ...(['auto', 'full', 'K', 'L', 'Cr'].includes(p.numFormat) ? { numFormat: p.numFormat } : {}),
    ...(Number.isFinite(p.decimals) ? { decimals: Math.max(0, Math.min(4, p.decimals)) } : {}),
    ...(p.filterExpr ? { filterExpr: String(p.filterExpr) } : {}),
  })
  if (kpis.length) {
    const w = Math.max(2, Math.floor(12 / Math.min(kpis.length, 6)))
    kpis.slice(0, 6).forEach((p, i) => panels.push(base(p, i, i * w, w, 2)))
    y += 2
  }
  charts.forEach((p, i) => {
    const w = charts.length % 2 === 1 && i === charts.length - 1 ? 12 : 6
    const pn = base(p, panels.length, (i % 2) * 6, w, 8)
    pn.aggType = ['sum', 'count', 'avg', 'min', 'max'].includes(p.aggType) ? p.aggType : 'sum'
    if (p.seriesCol && has.has(p.seriesCol) && ['bar', 'hbar', 'line', 'area'].includes(p.type)) pn.seriesCol = p.seriesCol
    if (['pie', 'donut', 'hbar'].includes(p.type) && Number(p.maxItems) > 0) pn.maxItems = Math.min(50, Number(p.maxItems))
    panels.push(pn)
    if (i % 2 === 1 || w === 12) y += 8
  })
  tables.forEach((p) => {
    const pn = base(p, panels.length, 0, 12, 9)
    const tc = (Array.isArray(p.tableColumns) ? p.tableColumns : []).map(col).filter(c => has.has(c))
    if (tc.length) pn.tableColumns = tc
    panels.push(pn); y += 9
  })
  return { filters, panels, cols: 12, gap: 16, containers: [], script: String(spec.sql || '').trim() }
}

// A saved cView → the short spec Claude works on, or why the AI cannot change it.
// Only views made of one dataset script and flat panels (one sheet, no containers,
// no per-panel SQL) can be changed here; the rest stay css-dev work.
function _aiDashSpecFromView(v) {
  const cfg = v.viewconfig || {}
  if (!String(cfg.script || '').trim()) return { error: 'This cView has no dataset SQL (script); change it in css-dev → cView.' }
  if ((cfg.sheets || []).length > 1) return { error: 'This cView has several sheets; change it in css-dev → cView.' }
  const ctPanels = [...(cfg.containers || []), ...((cfg.sheets || [])[0]?.containers || [])].some(c => (c.rows || []).some(r => (r.panels || []).length) || (c.tabs || []).length)
  if (ctPanels) return { error: 'This cView keeps panels inside containers; change it in css-dev → cView.' }
  const panels = cfg.panels || []
  if (panels.some(p => p.dataSource === 'SQL' || (p.metrics || []).length || p.expr)) return { error: 'This cView has panels with their own SQL, metrics or expressions; change it in css-dev → cView.' }
  return {
    spec: {
      viewname: v.viewname, viewcaption: v.viewcaption, sql: String(cfg.script).trim(),
      filters: (cfg.filters || []).map(f => ({ label: f.label, column: f.paramName, type: f.type, ...(f.defaultPreset ? { defaultPreset: f.defaultPreset } : {}) })),
      panels: panels.map(p => Object.fromEntries(Object.entries({
        title: p.title, type: p.type, valueCol: p.valueCol, labelCol: p.type === 'kpi' ? undefined : p.labelCol, aggType: p.aggType, seriesCol: p.seriesCol,
        filterExpr: p.filterExpr, tableColumns: p.tableColumns, prefix: p.prefix, suffix: p.suffix, numFormat: p.numFormat, decimals: p.decimals, maxItems: p.maxItems,
      }).filter(([, x]) => x !== undefined && x !== '' && !(Array.isArray(x) && !x.length)))),
    },
  }
}

async function _aiDashLoadView(app, viewid) {
  const isOra = resolveDbType(app) === 'oracle'
  const { rows } = await appQuery(app, isOra ? 'SELECT viewid, viewname, viewcaption, viewconfig FROM csscviews WHERE viewid = :b1' : 'SELECT viewid, viewname, viewcaption, viewconfig FROM csscviews WHERE viewid = $1', [viewid]).catch(() => ({ rows: [] }))
  const r = rows[0]; if (!r) return null
  const lc = (k) => r[k] ?? r[k.toUpperCase()]
  let viewconfig = lc('viewconfig'); if (typeof viewconfig === 'string') { try { viewconfig = JSON.parse(viewconfig) } catch { viewconfig = {} } }
  return { viewid: String(lc('viewid')), viewname: String(lc('viewname') || '').trim(), viewcaption: String(lc('viewcaption') || '').trim(), viewconfig: viewconfig || {} }
}

// New viewconfig from Claude merged into the saved one: a panel / filter that is still there
// (same title, or same column for filters) keeps its id, place, size, colours and every other
// css-dev setting; only what the spec carries changes; new ones go below; the view's other
// settings (sheet, cols, gap …) stay.
function _aiDashMerge(oldCfg, cfg) {
  const norm = (s) => String(s || '').trim().toLowerCase()
  const oldPanels = [...(oldCfg.panels || [])]
  const used = new Set()
  const take = (p) => {
    const i = oldPanels.findIndex((o, k) => !used.has(k) && norm(o.title) === norm(p.title))
    const j = i >= 0 ? i : oldPanels.findIndex((o, k) => !used.has(k) && o.type === p.type && norm(o.labelCol) === norm(p.labelCol) && norm(o.valueCol) === norm(p.valueCol))
    if (j < 0) return null
    used.add(j); return oldPanels[j]
  }
  const CORE = ['title', 'type', 'labelCol', 'valueCol', 'aggType', 'seriesCol', 'filterExpr', 'tableColumns', 'prefix', 'suffix', 'numFormat', 'decimals', 'maxItems']
  const kept = [], added = []
  for (const p of cfg.panels) {
    const o = take(p)
    if (!o) { added.push(p); continue }
    const m = { ...o }
    for (const k of CORE) if (p[k] !== undefined) m[k] = p[k]
    if (p.seriesCol === undefined && o.seriesCol) delete m.seriesCol       // series dropped by the change
    if (p.filterExpr === undefined && o.filterExpr) delete m.filterExpr
    kept.push(m)
  }
  // a new panel takes the place of a removed one of the same kind first
  const freed = oldPanels.filter((o, k) => !used.has(k))
  for (const p of [...added]) {
    const w = p.type === 'kpi' ? 3 : p.type === 'table' ? 12 : 6
    const k = freed.findIndex(o => (o.type === 'kpi') === (p.type === 'kpi') && (o.type === 'table') === (p.type === 'table') && Number.isFinite(o.x) && Number.isFinite(o.y))
    if (k < 0) continue
    const o = freed.splice(k, 1)[0]
    Object.assign(p, { x: o.x, y: o.y, w: o.w ?? w, h: o.h ?? p.h, span: o.w ?? w })
    kept.push(p); added.splice(added.indexOf(p), 1)
  }
  let y = Math.max(0, ...kept.map(p => (Number(p.y) || 0) + (Number(p.h) || 0)), ...(oldCfg.filters || []).map(f => (Number(f.y) || 0) + (Number(f.h) || 1)))
  let x = 0, rowH = 0
  for (const p of added) {
    const w = p.type === 'kpi' ? 3 : p.type === 'table' ? 12 : 6, h = p.type === 'kpi' ? 2 : p.type === 'table' ? 9 : 8
    if (x + w > 12) { y += rowH; x = 0; rowH = 0 }
    Object.assign(p, { x, y, w, h, span: w }); x += w; rowH = Math.max(rowH, h)
  }
  const oldF = new Map((oldCfg.filters || []).map(f => [norm(f.paramName), f]))
  const filters = cfg.filters.map(f => {
    const o = oldF.get(norm(f.paramName)); if (!o) return f
    return { ...o, label: f.label, type: f.type, ...(f.type === 'daterange' ? { defaultPreset: f.defaultPreset || o.defaultPreset } : {}) }
  })
  const panels = [...kept, ...added]
  const out = { ...oldCfg, script: cfg.script, filters, panels }
  if ((oldCfg.sheets || []).length === 1) out.sheets = [{ ...oldCfg.sheets[0], panels }]
  return out
}

const AI_DASH_TOOLS = [
  AI_REPORT_TOOLS[0],
  AI_REPORT_TOOLS[1],
  {
    name: 'submit_dashboard',
    description: 'Hands the finished dashboard to the user. Call it exactly once, after run_sql has succeeded with this exact dataset SQL. Every column a filter or panel names must be an output column of that SQL.',
    input_schema: {
      type: 'object',
      properties: {
        viewname:    { type: 'string', description: 'Short unique code, lowercase letters/digits/underscore, max 30 characters, not one of the existing dashboard codes.' },
        viewcaption: { type: 'string', description: 'Dashboard title shown to users.' },
        sql: { type: 'string', description: 'The dataset: ONE SELECT returning one row per transaction/line with lowercase output column names. It may use only the login variables listed (as :name); no other parameters. Dates as YYYY-MM-DD text.' },
        sampleParams: { type: 'object', description: 'The login-variable values run_sql succeeded with.' },
        filters: {
          type: 'array', description: 'Up to 6 filters at the top; each filters the dataset rows by one output column.',
          items: { type: 'object', properties: {
            label: { type: 'string' }, column: { type: 'string' },
            type: { type: 'string', enum: AI_DASH_FILTER_TYPES, description: 'select / multiselect: pick values of the column; daterange: from-to on a YYYY-MM-DD column; text: contains.' },
            defaultPreset: { type: 'string', enum: AI_DASH_PRESETS, description: 'daterange only: the range applied when the dashboard opens (it always applies one).' },
          }, required: ['label', 'column', 'type'] },
        },
        panels: {
          type: 'array', description: 'In display order: KPI cards first (2-6), then the charts (2-6 for a new dashboard), then optionally one detail table. When changing a dashboard, keep every existing panel (same title) unless the user asks to remove it.',
          items: { type: 'object', properties: {
            title: { type: 'string' },
            type: { type: 'string', enum: AI_DASH_PANEL_TYPES },
            valueCol: { type: 'string', description: 'Numeric column. kpi = SUM of it over the filtered rows (for a count, add a column 1 AS cnt to the dataset and sum it).' },
            labelCol: { type: 'string', description: 'Charts: the column to group by (x-axis / slices). For a trend use a YYYY-MM month column.' },
            aggType: { type: 'string', enum: ['sum', 'count', 'avg', 'min', 'max'], description: 'Charts: how valueCol is combined per label (default sum).' },
            seriesCol: { type: 'string', description: 'Optional (bar/hbar/line/area): a column whose values become separate series.' },
            filterExpr: { type: 'string', description: "Optional row condition for this panel only, e.g. drcr = 'Dr'." },
            tableColumns: { type: 'array', items: { type: 'string' }, description: 'table only: columns to show, in order.' },
            prefix: { type: 'string', description: 'e.g. ₹ for money.' }, suffix: { type: 'string' },
            numFormat: { type: 'string', enum: ['auto', 'full', 'K', 'L', 'Cr'], description: 'L = lakhs, Cr = crores.' },
            decimals: { type: 'number' }, maxItems: { type: 'number', description: 'pie/donut/hbar: top N labels.' },
          }, required: ['title', 'type'] },
        },
        notes: { type: 'string', description: 'One or two sentences for the user: what the dashboard shows and any assumption made.' },
      },
      required: ['viewname', 'viewcaption', 'sql', 'sampleParams', 'filters', 'panels', 'notes'],
    },
  },
]

router.post('/:app/ai/dashboard', requireFormBuild, async (req, res, next) => {
  try {
    const app = req.params.app
    const prompt = String(req.body?.prompt || '').trim()
    let files
    try { files = _aiFileBlocks(req.body?.files) } catch (e) { return res.status(400).json({ status: false, message: e.message }) }
    if (!prompt && !files.length) return res.status(400).json({ status: false, message: 'Describe the dashboard you need.' })
    if (prompt.length > 4000) return res.status(400).json({ status: false, message: 'Description is too long (max 4000 characters).' })
    const KEY = process.env.ANTHROPIC_API_KEY || ''
    if (!KEY) return res.status(500).json({ status: false, message: 'ANTHROPIC_API_KEY not configured in server .env' })

    const cfg = resolveApp(app)
    const dbtype = (cfg.dbtype || 'postgres').toLowerCase()
    const lc = (r, k) => r[k] ?? r[k.toUpperCase()]
    const { rows: tblRows } = await appQuery(app,
      `SELECT DISTINCT TRIM(d.tablename) AS tablename, TRIM(d.tscreen) AS tscreen, TRIM(d.caption) AS dccaption, TRIM(f.caption) AS fcaption
         FROM cssdocuments d LEFT JOIN cssforms f ON TRIM(f.name) = TRIM(d.tscreen)
        WHERE d.tablename IS NOT NULL`).catch(() => ({ rows: [] }))
    const tables = [...new Map(tblRows.map(r => {
      const t = String(lc(r, 'tablename') || '').toLowerCase()
      return [t, `${t} — ${lc(r, 'fcaption') || lc(r, 'tscreen') || ''}${lc(r, 'dccaption') ? ' / ' + lc(r, 'dccaption') : ''}`]
    }).filter(([t]) => t)).values()].sort()
    const known = new Set(tables.map(t => t.split(' ')[0]))
    const { rows: cvRows } = await appQuery(app, `SELECT viewid, viewname FROM csscviews`).catch(() => ({ rows: [] }))
    const views = cvRows.map(r => ({ viewid: String(lc(r, 'viewid') || ''), viewname: String(lc(r, 'viewname') || '').trim() }))
    // the reports' SQL shows how this app joins its tables, filters company/branch and drops cancelled rows
    const { rows: rptRows } = await appQuery(app, `SELECT rname, rcaption, sqldata, paramdata FROM cssiviews`).catch(() => ({ rows: [] }))
    const words = new Set(prompt.toLowerCase().match(/[a-z]{3,}/g) || [])
    const score = (r) => (String(lc(r, 'rcaption') || '').toLowerCase().match(/[a-z]{3,}/g) || []).filter(w => words.has(w)).length
    const examples = rptRows.filter(r => String(lc(r, 'sqldata') || '').trim()).sort((a, b) => score(b) - score(a)).slice(0, 2).map(r => {
      let ps = []
      try { ps = JSON.parse(lc(r, 'paramdata') || '[]').map(p => ({ name: p.paramName, expression: p.paramExpression || undefined })) } catch {}
      return `### ${String(lc(r, 'rcaption') || '').trim()}\nParams: ${JSON.stringify(ps)}\nSQL:\n${String(lc(r, 'sqldata')).slice(0, 6000)}`
    })
    const vars = _aiAppVars(app)

    const system = [
      `You build dashboards for a business application (CSS Platform). Application: ${app}. Database: ${dbtype}.`,
      `A dashboard is ONE dataset SQL plus panels and filters that work on its rows in the browser: a KPI card sums one numeric column, a chart groups the rows by labelCol and combines valueCol (sum/count/avg/min/max), a table lists rows, a filter narrows the rows by one column. So the dataset must be detailed (one row per transaction or line) and carry every column the panels group, sum or filter by — for example date (YYYY-MM-DD text), month (YYYY-MM text), party/ledger name, branch, type, amount columns.`,
      `How to work:`,
      `1. Choose tables from the table list. Call get_columns for them before writing SQL: use only columns it returns.`,
      `2. Join and filter the same way the example reports do (company / branch, cancelled rows excluded). Where they take the company or branch as a parameter whose expression is a login variable, use that login variable directly in the dataset SQL (:login_company etc.). No other parameters are allowed — date ranges are done with a daterange filter, not in SQL.`,
      `3. Call run_sql with sample values for the login variables you used (find real ones with run_sql, e.g. a company name). If it fails or returns no rows when it should, fix it and run again. Keep the dataset under about 50,000 rows.`,
      `4. Call submit_dashboard once with that SQL. A new dashboard has 2-6 KPI cards, 2-6 charts (a month trend, a breakdown by party/ledger/type …), optionally one detail table, and the filters a user would expect (a date range on the date column, a select on branch or type …). Titles in plain English. Use prefix ₹ and numFormat L for rupee amounts.`,
      `A daterange filter always applies its defaultPreset when the dashboard opens: check with run_sql which dates the data has, and pick a preset that shows data (or leave the date filter out).`,
      `If the request cannot be met from these tables, still submit the closest useful dashboard and say what is missing in notes.`,
      `Login variables (usable as :name in the dataset SQL): ${vars.map(v => v.name).join(', ') || '(none)'}`,
      `Existing dashboard codes (viewname must be different): ${views.map(v => v.viewname).join(', ') || '(none)'}`,
      `\n## Tables (table — screen / section)\n${tables.join('\n') || '(none found)'}`,
      examples.length ? `\n## Example reports of this application (for joins and filters)\n${examples.join('\n\n')}` : '',
    ].join('\n')

    // changing a saved cView: its stored config is the base the answer is merged into
    const editId = String(req.body?.viewid || '').trim()
    let base = null, prev = req.body?.previous && typeof req.body.previous === 'object' ? req.body.previous : null
    if (editId) {
      const v = await _aiDashLoadView(app, editId)
      if (!v) return res.status(404).json({ status: false, message: 'That cView no longer exists.' })
      const r = _aiDashSpecFromView(v)
      if (r.error) return res.status(400).json({ status: false, message: r.error })
      base = v; if (!prev) prev = r.spec
    }
    const userText = prev
      ? `Current dashboard (change it as asked; keep its viewname unless asked):\n${JSON.stringify(prev).slice(0, 20000)}\n\nChange request: ${prompt}`
      : prompt
    const messages = [{ role: 'user', content: _aiUserContent(files, userText, 'Build it from the attached file.') }]
    const callClaude = async () => {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
        body: JSON.stringify({ model: AI_REPORT_MODEL, max_tokens: 16000, cache_control: { type: 'ephemeral' }, output_config: { effort: 'medium' }, fallbacks: 'default', system, tools: AI_DASH_TOOLS, tool_choice: { type: 'auto' }, messages }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) throw Object.assign(new Error(data?.error?.message || `Anthropic API error ${r.status}`), { status: 502 })
      return data
    }

    const usage = { input: 0, output: 0, rounds: 0 }
    let nudged = false, colRejects = 0
    for (let round = 0; round < AI_REPORT_MAX_ROUNDS; round++) {
      const resp = await callClaude()
      usage.rounds++; usage.input += resp.usage?.input_tokens || 0; usage.output += resp.usage?.output_tokens || 0
      if (resp.stop_reason === 'refusal') return res.status(422).json({ status: false, message: 'The AI declined this request. Try describing the dashboard differently.' })
      messages.push({ role: 'assistant', content: resp.content })
      const uses = (resp.content || []).filter(b => b.type === 'tool_use')
      if (!uses.length) {
        if (nudged) break
        nudged = true
        messages.push({ role: 'user', content: 'Please finish by calling submit_dashboard.' })
        continue
      }
      const results = []
      let done = null
      for (const u of uses) {
        const inp = u.input || {}
        try {
          if (u.name === 'get_columns') {
            const want = (Array.isArray(inp.tables) ? inp.tables : []).map(t => String(t).toLowerCase().trim()).filter(Boolean).slice(0, 15)
            const ad = require('../services/db').getAdapter(app)
            const out = {}
            for (const t of want) {
              if (!/^[a-z_][a-z0-9_]*$/.test(t)) { out[t] = 'invalid table name'; continue }
              const cols = await ad.getColumns(t).catch(() => [])
              out[t] = cols.length ? cols.map(c => `${String(c.column_name ?? c.COLUMN_NAME).toLowerCase()}:${String(c.data_type ?? c.DATA_TYPE ?? '').toLowerCase()}`).join(', ')
                : (known.has(t) ? 'no columns found' : 'table not found')
            }
            results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out) })
          } else if (u.name === 'run_sql') {
            const r = await _aiReportDryRun(app, inp.sql, inp.params || {})
            results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify({ columns: r.columns, rowCount: r.rows.length, rows: r.rows }).slice(0, 12000) })
          } else if (u.name === 'submit_dashboard') {
            const viewname = String(inp.viewname || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30)
            const viewcaption = String(inp.viewcaption || '').trim().slice(0, 100)
            if (!viewname || !viewcaption) throw new Error('viewname and viewcaption are required.')
            const prevName = String(prev?.viewname || '').toLowerCase()
            if (views.some(v => v.viewname.toLowerCase() === viewname) && viewname !== prevName)
              throw new Error(`Dashboard code "${viewname}" already exists; choose another viewname.`)
            const used = [...String(inp.sql || '').matchAll(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1].toLowerCase())
            const bad = used.filter(n => !vars.some(v => v.name === n))
            if (bad.length) throw new Error(`Only login variables may be used in the dataset SQL; not allowed: ${[...new Set(bad)].join(', ')}`)
            const r = await _aiReportDryRun(app, inp.sql, inp.sampleParams || {}, {}, 5000)
            const cols = r.columns.map(c => String(c).toLowerCase())
            const rows = r.rows.map(x => Object.fromEntries(Object.entries(x).map(([k, v]) => [k.toLowerCase(), v instanceof Date ? v.toISOString().slice(0, 10) : v])))
            const built = _aiDashViewConfig(inp, cols)
            const missing = (inp.panels || []).length - built.panels.length
            if (!built.panels.length) throw new Error(`No panel matched the dataset columns (${cols.join(', ')}). Use those exact column names.`)
            if (missing > 0 && colRejects++ === 0) {
              throw new Error(`${missing} panel(s) name columns the dataset does not return (columns: ${cols.join(', ')}). Fix the column names and submit again.`)
            }
            const viewconfig = base ? _aiDashMerge(base.viewconfig || {}, built) : built
            const preview = viewconfig.panels.map(p => ({ id: p.id, title: p.title, type: p.type, prefix: p.prefix || '', numFormat: p.numFormat || 'auto', data: _aiDashPanelData(p, rows) }))
            const spec = { viewname, viewcaption, sql: viewconfig.script, filters: inp.filters || [], panels: inp.panels || [] }
            done = { view: { ...(base ? { viewid: base.viewid } : {}), viewname, viewcaption, viewconfig }, spec, preview, rowCount: rows.length, truncated: rows.length >= 5000, sampleParams: inp.sampleParams || {}, notes: String(inp.notes || '') }
            results.push({ type: 'tool_result', tool_use_id: u.id, content: 'Dashboard accepted.' })
          } else {
            results.push({ type: 'tool_result', tool_use_id: u.id, content: `Unknown tool ${u.name}`, is_error: true })
          }
        } catch (e) {
          results.push({ type: 'tool_result', tool_use_id: u.id, content: String(e.message || e).slice(0, 2000), is_error: true })
        }
      }
      if (done) {
        console.log(`[ai/dashboard] ${app} ${req.user?.username || ''} model=${AI_REPORT_MODEL} rounds=${usage.rounds} in=${usage.input} out=${usage.output}`)
        return res.json({ status: true, ...done, usage })
      }
      messages.push({ role: 'user', content: results })
    }
    console.log(`[ai/dashboard] ${app} gave up after ${usage.rounds} rounds in=${usage.input} out=${usage.output}`)
    res.status(422).json({ status: false, message: 'The AI could not finish a working dashboard. Try a more specific description (tables, amounts, groupings).', usage })
  } catch (err) {
    if (err.status === 502) return res.status(502).json({ status: false, message: err.message })
    next(err)
  }
})

// ── GET /api/app-users/:app/ai/dashboard/view/:viewid — open a saved cView for AI changes ──
// Returns the short spec Claude edits, or why this cView has to be changed in css-dev.
router.get('/:app/ai/dashboard/view/:viewid', requireFormBuild, async (req, res, next) => {
  try {
    const v = await _aiDashLoadView(req.params.app, String(req.params.viewid))
    if (!v) return res.status(404).json({ status: false, message: 'That cView no longer exists.' })
    const r = _aiDashSpecFromView(v)
    if (r.error) return res.status(400).json({ status: false, message: r.error })
    res.json({ status: true, viewid: v.viewid, spec: r.spec, view: v })
  } catch (err) { next(err) }
})

// ── POST /api/app-users/:app/ai/dashboard/save — save the AI dashboard as a cView ──
// Body: { viewid?, viewname, viewcaption, viewconfig }. Upserts csscviews (same helper as
// css-dev's PUT /api/dashboard/cviews) and adds a csspages menu item (pagetype 'cView',
// pagedata = viewid) so it shows in the css-app menu. Build Access, like the report save.
router.post('/:app/ai/dashboard/save', requireFormBuild, async (req, res, next) => {
  try {
    const app = req.params.app
    const b = req.body || {}
    const viewname = String(b.viewname || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30)
    const viewcaption = String(b.viewcaption || '').trim().slice(0, 100)
    const viewconfig = b.viewconfig && typeof b.viewconfig === 'object' ? b.viewconfig : null
    if (!viewname || !viewcaption || !viewconfig) return res.status(400).json({ status: false, message: 'viewname, viewcaption and viewconfig are required.' })
    const roErr = viewconfig.script ? _readOnlySqlError(String(viewconfig.script)) : 'The dashboard has no dataset SQL.'
    if (roErr) return res.status(400).json({ status: false, message: roErr })
    const viewid = String(b.viewid || '').trim() || `ai_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    if (require('../services/editLocks').blockIfLocked(req, res, app, 'cview', viewid)) return
    const dash = require('./dashboard')
    const isOra = resolveDbType(app) === 'oracle'
    const lc = (r, k) => r[k] ?? r[k.toUpperCase()]
    const { rows: same } = await appQuery(app, isOra ? `SELECT viewid FROM csscviews WHERE LOWER(TRIM(viewname)) = :b1` : `SELECT viewid FROM csscviews WHERE LOWER(TRIM(viewname)) = $1`, [viewname]).catch(() => ({ rows: [] }))
    if (same.some(r => String(lc(r, 'viewid')) !== viewid)) return res.status(409).json({ status: false, message: `A dashboard named "${viewname}" already exists.` })
    const user = req.user?.username || req.user?.email || 'admin'
    await dash.upsertCView(app, { viewid, viewname, viewcaption, viewconfig }, user)
    // menu item (a cView already in the menu keeps its own item)
    if (!isOra) await appQuery(app, `ALTER TABLE csspages ADD COLUMN IF NOT EXISTS pagedata TEXT`).catch(() => {})
    const { rows: inMenu } = await appQuery(app, `SELECT name, pagedata FROM csspages WHERE pagetype = 'cView'`).catch(() => ({ rows: [] }))
    const hit = inMenu.find(r => String(lc(r, 'pagedata') || '').split(',').map(x => x.trim()).includes(viewid))
    if (hit) return res.json({ status: true, viewid, page: String(lc(hit, 'name') || '').trim(), updated: true })
    const page = `cv${viewname}`.slice(0, 40)
    const { rows: cnt } = await appQuery(app, `SELECT COUNT(*) AS cnt FROM csspages`)
    await upsertCssPage(app, page, viewcaption, Number(lc(cnt[0] || {}, 'cnt')) || 0, user, viewname, 'cView')
    await appQuery(app, isOra ? `UPDATE csspages SET pagedata = :b1 WHERE TRIM(name) = :b2` : `UPDATE csspages SET pagedata = $1 WHERE TRIM(name) = $2`, [viewid, page])
    res.json({ status: true, viewid, page })
  } catch (err) { next(err) }
})

// ── AI Agent → AI (API) → Form: change a saved form, SAFE changes only ─────────
// Claude never returns a whole form: it returns a short list of changes (caption /
// hidden / read-only of a field, a new field, a field moved). The server applies them
// to the form JSON the client loaded (GET /:app/forms/:name, as css-dev does) and checks
// the result against the physical tables, because PUT /:app/form drops a column that is
// not in the form and drops + re-adds a column whose type changed. The client saves
// through PUT /:app/form only after POST /:app/form/ai-check says it is safe.
// Paths sit under /:app/form so the 4mb form body limit applies (app.js).
const AI_FORM_ITEM_TYPE = { character: 'text', numeric: 'number', date: 'date', datetime: 'date', binary: 'switch' }

function _aiFormCompact(form) {
  const lines = [`Form ${String(form.name || '').trim()} "${String(form.caption || '').trim()}"`]
  for (const doc of form.documents || []) {
    lines.push(`\n## ${doc.name} "${String(doc.caption || '').trim()}" — ${doc.asGrid ? 'grid (rows)' : 'form section'}, table ${doc.tableName}`)
    const byKey = new Map((doc.fields || []).map(f => [f.key, f]))
    const seen = new Set()
    const row = (f) => `  ${f.name} | ${String(f.caption || '').trim()} | ${f.fieldType}${f.fieldType === 'numeric' ? `(${f.fieldWidth || 18},${f.fieldDecimal || 0})` : f.fieldType === 'character' ? `(${f.fieldWidth || 50})` : ''} | ${f.modeOfEntry || 'Input'}${f.isReference ? ' ref' : ''}${f.hidden ? ' hidden' : ''}${f.readonly ? ' readonly' : ''}${f.allowEmpty === false ? ' mandatory' : ''}`
    for (const g of doc.groups || []) {
      lines.push(` group "${g.title || g.id}":`)
      for (const it of g.items || []) { const f = byKey.get(it.id) || (doc.fields || []).find(x => x.name === it.name); if (f) { seen.add(f.key); lines.push(row(f)) } }
    }
    const rest = (doc.fields || []).filter(f => !seen.has(f.key))
    if (rest.length) { lines.push(' not in a group:'); rest.forEach(f => lines.push(row(f))) }
  }
  return lines.join('\n')
}

// Applies Claude's changes to a copy of the form. Returns { form, summary } or throws
// a message Claude can act on.
function _aiFormApply(src, inp) {
  const form = JSON.parse(JSON.stringify(src))
  const summary = []
  const docOf = (dc) => {
    const d = (form.documents || []).find(x => String(x.name).toLowerCase() === String(dc || '').toLowerCase()) || (!dc && form.documents?.length === 1 ? form.documents[0] : null)
    if (!d) throw new Error(`Section "${dc}" not found; use one of ${(form.documents || []).map(x => x.name).join(', ')}.`)
    return d
  }
  const tblFields = (doc) => (form.tables || []).find(t => String(t.tableName).toLowerCase() === String(doc.tableName).toLowerCase())?.fields
  const fieldOf = (doc, name) => {
    const f = (doc.fields || []).find(x => x.name === String(name || '').toLowerCase())
    if (!f) throw new Error(`Field "${name}" not found in ${doc.name}.`)
    return f
  }
  const groupOf = (doc, title) => {
    const gs = doc.groups || []
    if (!title) return gs.find(g => (g.items || []).length) || gs[0] || null
    const g = gs.find(x => String(x.title || x.id).trim().toLowerCase() === String(title).trim().toLowerCase())
    if (!g) throw new Error(`Group "${title}" not found in ${doc.name}; groups: ${gs.map(x => x.title || x.id).join(', ')}.`)
    return g
  }
  const place = (doc, f, groupTitle, after) => {
    // doc.fields order (grid columns) and the group items (form layout) both follow `after`
    const arr = doc.fields
    arr.splice(arr.indexOf(f), 1)
    const ai = after ? arr.findIndex(x => x.name === String(after).toLowerCase()) : -1
    arr.splice(ai >= 0 ? ai + 1 : arr.length, 0, f)
    const g = groupOf(doc, groupTitle)
    if (!g) return
    for (const gg of doc.groups || []) gg.items = (gg.items || []).filter(it => it.id !== f.key)
    const item = { id: f.key, name: f.name, type: AI_FORM_ITEM_TYPE[f.fieldType] || 'text' }
    const gi = after ? g.items.findIndex(it => it.name === String(after).toLowerCase()) : -1
    g.items.splice(gi >= 0 ? gi + 1 : g.items.length, 0, item)
  }
  if (inp.formCaption && String(inp.formCaption).trim() !== String(form.caption || '').trim()) {
    form.caption = String(inp.formCaption).trim().slice(0, 100); summary.push(`Form caption → "${form.caption}"`)
  }
  for (const ch of Array.isArray(inp.changes) ? inp.changes : []) {
    const doc = docOf(ch.dc)
    if (ch.op === 'edit') {
      const f = fieldOf(doc, ch.field)
      const tf = (tblFields(doc) || []).find(x => x.name === f.name)
      const set = (k, v, label) => { if (v === undefined || f[k] === v) return; f[k] = v; if (tf) tf[k] = v; summary.push(`${doc.name}.${f.name}: ${label}`) }
      if (ch.caption !== undefined) set('caption', String(ch.caption).trim().slice(0, 100), `caption → "${String(ch.caption).trim()}"`)
      if (ch.hidden !== undefined) set('hidden', !!ch.hidden, ch.hidden ? 'hidden' : 'shown')
      if (ch.readonly !== undefined) set('readonly', !!ch.readonly, ch.readonly ? 'read-only' : 'editable')
    } else if (ch.op === 'move') {
      const f = fieldOf(doc, ch.field)
      place(doc, f, ch.group, ch.after)
      summary.push(`${doc.name}.${f.name}: moved${ch.after ? ` after ${ch.after}` : ''}${ch.group ? ` in "${ch.group}"` : ''}`)
    } else if (ch.op === 'add') {
      const name = String(ch.name || '').trim().toLowerCase()
      if (!/^[a-z][a-z0-9_]{1,29}$/.test(name)) throw new Error(`New field name "${ch.name}" must be lowercase letters, digits or _ (2-30 characters, starting with a letter).`)
      if ((doc.fields || []).some(x => x.name === name)) throw new Error(`Field "${name}" already exists in ${doc.name}.`)
      const type = ['character', 'numeric', 'date', 'datetime', 'binary'].includes(ch.type) ? ch.type : 'character'
      const tpl = (doc.fields || []).find(x => x.fieldType === 'character' && !x.isReference && (x.modeOfEntry || 'Input') === 'Input' && x.saveControl !== false) || (doc.fields || [])[0]
      if (!tpl) throw new Error(`${doc.name} has no field to copy settings from.`)
      const blank = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, typeof v === 'string' ? '' : Array.isArray(v) ? [] : v]))
      const allIds = (form.documents || []).flatMap(d => (d.fields || []).map(x => Number(x.id) || 0))
      const key = Math.random().toString(36).replace(/[^a-z]/g, '').padEnd(10, 'x').slice(0, 10)
      const width = type === 'character' ? Math.max(1, Math.min(4000, Number(ch.width) || 100)) : type === 'numeric' ? Math.max(1, Math.min(38, Number(ch.width) || 18)) : tpl.fieldWidth
      const f = {
        ...JSON.parse(JSON.stringify(tpl)),
        key, id: Math.max(0, ...allIds) + 1, name, caption: String(ch.caption || name).trim().slice(0, 100),
        fieldType: type, fieldWidth: width, fieldDecimal: type === 'numeric' ? Math.max(0, Math.min(6, Number(ch.decimals) || 0)) : 0,
        modeOfEntry: 'Input', defaultValue: '', hidden: !!ch.hidden, readonly: !!ch.readonly, allowEmpty: true, allowDuplicate: true,
        validation: '', isNew: true, status: 'new', saveControl: true, isReference: false, relations: [], relatedFields: [], listValue: '',
        exprMode: 'none', displayTotal: false, fillSource: '', fillTarget: '', setCarry: false, multiLine: false, radioGroupList: [],
        sql: { ...blank(tpl.sql), popUpheight: tpl.sql?.popUpheight ?? 400, popUpwidth: tpl.sql?.popUpwidth ?? 600, autoSelect: true, autoref: false, allowNull: true },
        events: blank(tpl.events), popevents: {}, textCase: type === 'character' ? (tpl.textCase || 'none') : tpl.textCase,
      }
      doc.fields.push(f)
      const tf = tblFields(doc); if (tf) tf.push(JSON.parse(JSON.stringify(f)))
      place(doc, f, ch.group, ch.after)
      summary.push(`${doc.name}: new ${type} field ${name} "${f.caption}"${ch.after ? ` after ${ch.after}` : ''}`)
    } else {
      throw new Error(`Unknown change "${ch.op}". Allowed: edit, add, move.`)
    }
  }
  return { form, summary }
}

// Would PUT /:app/form lose data with this form? Compares every table with its physical
// columns exactly as PUT does (system / partition columns skipped). PostgreSQL apps only.
async function _aiFormSafetyCheck(app, form) {
  const problems = []
  if (!['postgres', 'pg', 'postgresql'].includes(resolveDbType(app))) return ['AI form changes are only checked for PostgreSQL apps; change this form in css-dev.']
  // same master table and the same merge of table entries that share a table as PUT does
  const mDoc = (form.documents || []).find(d => !d.asGrid) || (form.documents || [])[0]
  const master = String(mDoc?.tableName || form.name || '').trim().toLowerCase()
  const merged = new Map()
  for (const t of form.tables || []) {
    const k = (t.tableName || form.name) + '|' + !!t.isGrid
    if (!merged.has(k)) { merged.set(k, { ...t, fields: [...(t.fields || [])] }); continue }
    const m = merged.get(k), fm = new Map(m.fields.map(x => [x.name, x])); for (const x of t.fields || []) fm.set(x.name, x); m.fields = [...fm.values()]
  }
  for (const t of merged.values()) {
    const tbl = String(t.tableName || '').toLowerCase(); if (!tbl) continue
    const { rows } = await appQuery(app, `SELECT column_name, data_type, character_maximum_length, numeric_precision, numeric_scale FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1`, [tbl])
    if (!rows.length) continue                      // table not created yet — PUT creates it, nothing to lose
    const phys = new Map(rows.map(r => [r.column_name, r]))
    const sys = new Set([`${tbl}id`, `${master}id`, 'sourcedetid', 'table_row', 'srcdc', ...(!t.isGrid ? ['tsid', 'cancel', 'sourceid', 'mapname', 'postname', 'username', 'createdby', 'createdon', 'updateby', 'updateon'] : [])])
    for (const c of await partitionKeyCols(app, tbl).catch(() => [])) sys.add(c)
    const fields = (t.fields || []).filter(f => f.saveControl !== false && f.name !== 'recid')
    const names = new Set(fields.map(f => f.name))
    const dropped = [...phys.keys()].filter(c => !sys.has(c) && !names.has(c))
    if (dropped.length) problems.push(`${tbl}: saving would DROP column(s) ${dropped.join(', ')} (in the table but not in this form).`)
    for (const f of fields) {
      const p = phys.get(f.name); if (!p) continue   // new column → ADD COLUMN only
      const fam = f.isReference && f.sql?.sourceField ? 'bigint' : f.fieldType === 'numeric' ? 'numeric' : f.fieldType === 'date' ? 'date'
        : f.fieldType === 'datetime' ? 'timestamp without time zone' : f.fieldType === 'binary' ? 'boolean' : 'character varying'
      if (fam !== p.data_type) { problems.push(`${tbl}.${f.name}: form type ${f.fieldType} ≠ column type ${p.data_type}; saving would drop and re-add the column.`); continue }
      const noLen = (f.isReference && f.sql?.sourceField) || ['binary', 'date', 'datetime'].includes(f.fieldType)
      if (noLen) continue
      const len = p.character_maximum_length || p.numeric_precision || 0, sc = p.numeric_scale || 0
      const cur = f.fieldWidth || (f.fieldType === 'numeric' ? 18 : 50), cs = f.fieldDecimal || 0
      if (len !== cur || sc !== cs) problems.push(`${tbl}.${f.name}: form size ${cur}${f.fieldType === 'numeric' ? ',' + cs : ''} ≠ column size ${len}${f.fieldType === 'numeric' ? ',' + sc : ''}; saving would re-size the column.`)
    }
  }
  return problems
}

const AI_FORM_TOOLS = [{
  name: 'submit_changes',
  description: 'Hands the list of form changes to the user. Call it exactly once.',
  input_schema: {
    type: 'object',
    properties: {
      formCaption: { type: 'string', description: 'Only to rename the form title.' },
      changes: {
        type: 'array',
        items: { type: 'object', properties: {
          op: { type: 'string', enum: ['edit', 'add', 'move'] },
          dc: { type: 'string', description: 'Section name, e.g. dc1.' },
          field: { type: 'string', description: 'edit / move: existing field name.' },
          caption: { type: 'string' }, hidden: { type: 'boolean' }, readonly: { type: 'boolean' },
          name: { type: 'string', description: 'add: new field (column) name, lowercase, not used in the section.' },
          type: { type: 'string', enum: ['character', 'numeric', 'date', 'datetime', 'binary'], description: 'add: binary = yes/no switch.' },
          width: { type: 'number', description: 'add: characters (character) or total digits (numeric).' },
          decimals: { type: 'number', description: 'add: numeric only.' },
          group: { type: 'string', description: 'add / move: group title to put the field in (default: the first group).' },
          after: { type: 'string', description: 'add / move: put it after this field (default: at the end).' },
        }, required: ['op', 'dc'] },
      },
      notes: { type: 'string', description: 'One or two sentences for the user: what changes, and anything asked for that is not allowed here (to be done in css-dev).' },
    },
    required: ['changes', 'notes'],
  },
}]

router.post('/:app/form/ai-edit', requireFormBuild, async (req, res, next) => {
  try {
    const app = req.params.app
    const prompt = String(req.body?.prompt || '').trim()
    const base = req.body?.form
    let files
    try { files = _aiFileBlocks(req.body?.files) } catch (e) { return res.status(400).json({ status: false, message: e.message }) }
    if (!prompt && !files.length) return res.status(400).json({ status: false, message: 'Describe the change.' })
    if (prompt.length > 4000) return res.status(400).json({ status: false, message: 'Description is too long (max 4000 characters).' })
    if (!base || typeof base !== 'object' || !Array.isArray(base.documents) || !base.tscId) return res.status(400).json({ status: false, message: 'Open a saved form first.' })
    const KEY = process.env.ANTHROPIC_API_KEY || ''
    if (!KEY) return res.status(500).json({ status: false, message: 'ANTHROPIC_API_KEY not configured in server .env' })
    const system = [
      `You change a saved data-entry form of a business application (CSS Platform), application ${app}. The form's sections, groups and fields are below.`,
      `Allowed changes ONLY: change a field's caption, hide / show it, make it read-only / editable, add a NEW input field (character, numeric, date, datetime or binary yes/no) to a section, move a field (another group or after another field), rename the form title.`,
      `NOT allowed here (the database column would be dropped or re-built): removing a field, renaming a field name, changing a field type or size, making a field mandatory, pick-lists / references / calculations / fill rules / events. If the user asks for those, do the allowed part and say in notes that the rest must be done in css-dev → Forms.`,
      `Call submit_changes once with the changes. Field and section names exactly as listed.`,
      `\n${_aiFormCompact(base).slice(0, 60000)}`,
    ].join('\n')
    const messages = [{ role: 'user', content: _aiUserContent(files, prompt, 'Change the form as the attached file shows.') }]
    const usage = { input: 0, output: 0, rounds: 0 }
    for (let round = 0; round < 4; round++) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
        body: JSON.stringify({ model: AI_REPORT_MODEL, max_tokens: 8000, cache_control: { type: 'ephemeral' }, output_config: { effort: 'medium' }, fallbacks: 'default', system, tools: AI_FORM_TOOLS, tool_choice: { type: 'auto' }, messages }),
      })
      const resp = await r.json().catch(() => ({}))
      if (!r.ok) return res.status(502).json({ status: false, message: resp?.error?.message || `Anthropic API error ${r.status}` })
      usage.rounds++; usage.input += resp.usage?.input_tokens || 0; usage.output += resp.usage?.output_tokens || 0
      if (resp.stop_reason === 'refusal') return res.status(422).json({ status: false, message: 'The AI declined this request. Try describing the change differently.' })
      messages.push({ role: 'assistant', content: resp.content })
      const u = (resp.content || []).find(b => b.type === 'tool_use' && b.name === 'submit_changes')
      if (!u) { messages.push({ role: 'user', content: 'Please answer by calling submit_changes.' }); continue }
      try {
        const { form, summary } = _aiFormApply(base, u.input || {})
        const problems = await _aiFormSafetyCheck(app, form)
        console.log(`[ai/form-edit] ${app} ${String(base.name).trim()} ${req.user?.username || ''} rounds=${usage.rounds} in=${usage.input} out=${usage.output} changes=${summary.length} problems=${problems.length}`)
        return res.json({ status: true, form, summary, problems, notes: String(u.input?.notes || ''), usage })
      } catch (e) {
        messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: u.id, content: String(e.message || e).slice(0, 1500), is_error: true }] })
      }
    }
    res.status(422).json({ status: false, message: 'The AI could not produce valid changes. Try a more specific description (field names, section).', usage })
  } catch (err) { next(err) }
})

// Last check right before the client saves the changed form with PUT /:app/form.
router.post('/:app/form/ai-check', requireFormBuild, async (req, res, next) => {
  try {
    const form = req.body?.form
    if (!form || !Array.isArray(form.tables)) return res.status(400).json({ status: false, message: 'form is required.' })
    const problems = await _aiFormSafetyCheck(req.params.app, form)
    res.json({ status: !problems.length, problems })
  } catch (err) { next(err) }
})

// ── AI Agent → AI (API) → Form: a NEW form ──────────────────────────────────────
// Claude returns a short spec (sections and fields); the server builds the form JSON the way
// the css-dev designer does (types/form.ts defaults, table names: header = form code, other
// sections = code + section index) and checks the code and table names are free. The client
// previews it and saves it with POST /:app/form after POST /:app/form/ai-new-check.
const AI_NEW_TYPES = ['text', 'number', 'date', 'yesno', 'list', 'textarea']
const AI_NEW_RESERVED = new Set(('id recid tsid cancel sourceid mapname postname username createdby createdon updateby updateon sourcedetid table_row srcdc ' +
  'all and any array as asc between both case cast check collate column constraint create current_date current_time current_timestamp current_user ' +
  'default desc distinct do else end except false fetch for foreign from grant group having in index inner into is join key leading left like limit ' +
  'natural not null offset on only or order outer primary references returning right select session_user some table then to trailing true union ' +
  'unique user using when where window with level number size comment uid rowid rownum mode file access audit date').split(' '))
const AI_FORM_NEW_TOOLS = [{
  name: 'submit_form',
  description: 'Hands the new form to the user. Call it exactly once.',
  input_schema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Form code: 2-6 lowercase letters or digits, starting with a letter, not an existing code. It is also the main table name.' },
      caption: { type: 'string', description: 'Form title.' },
      sections: {
        type: 'array',
        items: { type: 'object', properties: {
          caption: { type: 'string' },
          grid: { type: 'boolean', description: 'true = rows of line items. The first section is the header (false).' },
          fields: { type: 'array', items: { type: 'object', properties: {
            name: { type: 'string', description: 'Column name: lowercase letters, digits or _, unique in the whole form.' },
            caption: { type: 'string' },
            type: { type: 'string', enum: AI_NEW_TYPES },
            width: { type: 'number', description: 'text / list / textarea: max characters; number: total digits.' },
            decimals: { type: 'number', description: 'number only, e.g. 2 for money.' },
            mandatory: { type: 'boolean' },
            options: { type: 'array', items: { type: 'string' }, description: 'list only: the choices.' },
            total: { type: 'boolean', description: 'grid number column: show its total.' },
          }, required: ['name', 'caption', 'type'] } },
        }, required: ['caption', 'grid', 'fields'] },
      },
      notes: { type: 'string', description: 'One or two sentences for the user: what the form has, and what to finish in css-dev (lookups to masters, calculations, numbering).' },
    },
    required: ['name', 'caption', 'sections', 'notes'],
  },
}]

// spec → form JSON (same shape as a css-dev designer save). Throws a message Claude can act on.
function _aiFormNewBuild(inp) {
  const name = String(inp.name || '').trim().toLowerCase()
  if (!/^[a-z][a-z0-9]{1,5}$/.test(name)) throw new Error(`Form code "${inp.name}" must be 2-6 lowercase letters or digits, starting with a letter.`)
  const caption = String(inp.caption || '').trim().slice(0, 100)
  if (!caption) throw new Error('caption is required.')
  const secs = Array.isArray(inp.sections) ? inp.sections : []
  if (!secs.length) throw new Error('Give at least one section.')
  if (secs.length > 4) throw new Error('At most 4 sections.')
  if (secs[0]?.grid) throw new Error('The first section must be the header (grid: false).')
  const rnd = () => Math.random().toString(36).replace(/[^a-z0-9]/g, '').padEnd(10, 'x').slice(0, 10)
  const num = (v, def, min, max) => Math.max(min, Math.min(max, Math.round(Number(v) || def)))
  const seen = new Set(), summary = []
  let fid = 0
  const itemType = f => f.modeOfEntry === 'Select' ? 'select' : f.fieldType === 'date' ? 'date' : f.fieldType === 'numeric' ? 'number' : f.fieldType === 'binary' ? 'switch' : f.multiLine ? 'textarea' : 'text'
  const documents = secs.map((s, i) => {
    const dc = 'dc' + (i + 1), grid = !!s.grid, tableName = i === 0 ? name : `${name}${i}`
    const list = Array.isArray(s.fields) ? s.fields : []
    const sc = String(s.caption || '').trim().slice(0, 100) || (grid ? 'Details' : caption)
    if (!list.length) throw new Error(`Section "${sc}" has no fields.`)
    if (list.length > 60) throw new Error(`Section "${sc}" has more than 60 fields.`)
    const fields = list.map(x => {
      const fn = String(x?.name || '').trim().toLowerCase()
      if (!/^[a-z][a-z0-9_]{1,29}$/.test(fn)) throw new Error(`Field name "${x?.name}" must be lowercase letters, digits or _ (2-30 characters, starting with a letter).`)
      if (AI_NEW_RESERVED.has(fn) || fn === `${tableName}id` || fn === `${name}id`) throw new Error(`Field name "${fn}" is reserved; use another, e.g. ${fn}_${grid ? 'line' : 'no'}.`)
      if (seen.has(fn)) throw new Error(`Field name "${fn}" is used twice; names must be unique in the whole form.`)
      seen.add(fn)
      const t = AI_NEW_TYPES.includes(x.type) ? x.type : 'text'
      const opts = t === 'list' ? (Array.isArray(x.options) ? x.options : []).map(o => String(o).replace(/,/g, ' ').trim()).filter(Boolean).slice(0, 50) : []
      if (t === 'list' && !opts.length) throw new Error(`List field "${fn}" needs options.`)
      fid++
      return {
        key: 'f_' + rnd(), id: fid, name: fn, caption: String(x.caption || fn).trim().slice(0, 100),
        fieldType: t === 'number' ? 'numeric' : t === 'date' ? 'date' : t === 'yesno' ? 'binary' : 'character',
        fieldWidth: t === 'number' ? num(x.width, 14, 1, 38) : t === 'date' ? 10 : t === 'yesno' ? 3 : t === 'textarea' ? num(x.width, 250, 1, 4000) : num(x.width, t === 'list' ? 30 : 50, 1, 4000),
        fieldDecimal: t === 'number' ? num(x.decimals, 0, 0, 6) : 0,
        modeOfEntry: t === 'list' ? 'Select' : 'Input',
        defaultValue: t === 'number' ? 0 : '', hidden: false, readonly: false,
        allowEmpty: !x.mandatory, allowDuplicate: true, allowPos: false, validation: '', isNew: true,
        multiLine: t === 'textarea', wrap: t === 'textarea', camera: false, imgUpload: false, liveDate: false, liveSearch: false,
        radioGroupList: [], tableName, dcname: dc, tScreen: name, saveControl: true, selectMode: 'list',
        relations: [], relatedFields: [],
        sql: { sql: '', sourceField: '', sourceFieldTSID: '', dispalyCaption: '', popUpheight: 400, popUpwidth: 600, sourceTable: '', searchFields: [], displayField: [], fields: [], autoSelect: false, params: [], autoref: false, allowNull: true },
        events: {}, popevents: {}, status: 'new', colWith: grid ? 10 : 1,
        ...(t === 'list' ? { listValue: opts.join(',') } : {}),
        ...(t === 'yesno' ? { trueCaption: 'Yes', falseCaption: 'No' } : {}),
        ...(t === 'date' ? { dateMode: 'date' } : {}),
        ...(grid && t === 'number' && x.total ? { displayTotal: true } : {}),
      }
    })
    summary.push(`${sc}${grid ? ' (rows)' : ''}: ${fields.map(f => f.caption).join(', ')}`)
    return {
      id: i + 1, rowControl: '', deleteControl: '', popOpenControl: '', popOkControl: '', popFooter: '',
      name: dc, caption: sc, tScreen: name, tableName, dcNo: i + 1,
      allowChanges: true, allowDelRow: true, allowEmpty: i > 0, allowNewRow: true, asGrid: grid, asPopGrid: false, asAutoOpen: false, popSRCDC: '',
      fields, noofCol: 2, readonly: false, hidden: false, height: 400, showTitle: true, showTotal: grid && fields.some(f => f.displayTotal),
      groups: [{ id: `g_${Date.now().toString(36)}${i}`, title: sc, showTitle: true, collapsible: true, type: 'group', cols: grid ? 2 : fields.length > 6 ? 3 : 2,
        items: fields.map(f => ({ id: f.key, name: f.name, type: itemType(f) })) }],
      dbTriggers: [],
    }
  })
  const form = {
    name, caption, version: '1.7.0', layout: 'default', viewMode: 'page', filterData: '', mparent: '', isSaveAs: false, advancedMode: false,
    documents, tables: documents.map(d => ({ tableName: d.tableName, fields: d.fields.map(f => ({ ...f })), isGrid: d.asGrid })),
    relations: [], action: [], sdPost: [], sdMap: [], fillData: [], dcfillData: [],
    buttons: { showNew: true, showSave: true, showPrint: false, showDelete: true, showAttachment: false, showTask: false, showSearch: true, showListView: true },
    variables: [], prints: [], events: {},
  }
  return { form, summary }
}

// Is the form code free, and are its tables not in the database yet? (POST /:app/form overwrites a form with the same code.)
async function _aiFormNewTaken(app, form) {
  const out = []
  const name = String(form?.name || '').trim().toLowerCase()
  if (!/^[a-z][a-z0-9]{1,5}$/.test(name)) return [`Form code "${form?.name}" is not valid.`]
  const ora = resolveDbType(app) === 'oracle'
  const { rows } = await appQuery(app, `SELECT 1 FROM cssforms WHERE LOWER(TRIM(name)) = ${ora ? ':b1' : '$1'}`, [name])
  if (rows.length) out.push(`Form code "${name}" is already used by another form.`)
  for (const t of (form.tables || []).map(x => String(x.tableName || '').toLowerCase())) {
    if (!/^[a-z][a-z0-9_]{1,29}$/.test(t)) { out.push(`Table name "${t}" is not valid.`); continue }
    const exists = await appQuery(app, `SELECT 1 FROM ${t} WHERE 1 = 0`).then(() => true, () => false)
    if (exists) out.push(`Table "${t}" already exists in the database.`)
  }
  return out
}

router.post('/:app/form/ai-new', requireFormBuild, async (req, res, next) => {
  try {
    const app = req.params.app
    const prompt = String(req.body?.prompt || '').trim()
    let files
    try { files = _aiFileBlocks(req.body?.files) } catch (e) { return res.status(400).json({ status: false, message: e.message }) }
    if (!prompt && !files.length) return res.status(400).json({ status: false, message: 'Describe the form you need, or attach a picture / PDF of it.' })
    if (prompt.length > 4000) return res.status(400).json({ status: false, message: 'Description is too long (max 4000 characters).' })
    const KEY = process.env.ANTHROPIC_API_KEY || ''
    if (!KEY) return res.status(500).json({ status: false, message: 'ANTHROPIC_API_KEY not configured in server .env' })
    const lc = (r, k) => r[k] ?? r[k.toUpperCase()]
    const { rows: fr } = await appQuery(app, `SELECT TRIM(name) AS name FROM cssforms`).catch(() => ({ rows: [] }))
    const codes = fr.map(r => String(lc(r, 'name') || '').trim().toLowerCase()).filter(Boolean)
    const prev = req.body?.previous && typeof req.body.previous === 'object' ? req.body.previous : null
    const system = [
      `You design a NEW data-entry form for a business application (CSS Platform), application ${app}.`,
      `A form has a header section (one record; its fields are laid out in a few columns) and, when needed, grid sections (rows of line items, e.g. the items of an invoice). Keep it practical: the fields a user really fills, in a sensible order, captions in plain English.`,
      `Field types: text, number (amounts, quantities; decimals 2 for money), date, yesno (a switch), list (a fixed list of choices: give options), textarea (long notes).`,
      `Lookups to other masters (picking a party or an item from another screen), calculations, auto-numbering and events are set later in css-dev → Forms: use a text field for them and say so in notes.`,
      `When a picture or PDF is attached (a paper form, a printed voucher, a screenshot), take the sections, fields, captions and their order from it.`,
      `Call submit_form once. Existing form codes (name must be different): ${codes.join(', ') || '(none)'}`,
    ].join('\n')
    const text = prev
      ? `Current form (change it as asked; keep its name unless asked):\n${JSON.stringify(prev).slice(0, 20000)}\n\nChange request: ${prompt || '(see the attached file)'}`
      : prompt
    const messages = [{ role: 'user', content: _aiUserContent(files, text, 'Make a form from the attached file.') }]
    const usage = { input: 0, output: 0, rounds: 0 }
    for (let round = 0; round < 4; round++) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
        body: JSON.stringify({ model: AI_REPORT_MODEL, max_tokens: 8000, cache_control: { type: 'ephemeral' }, output_config: { effort: 'medium' }, fallbacks: 'default', system, tools: AI_FORM_NEW_TOOLS, tool_choice: { type: 'auto' }, messages }),
      })
      const resp = await r.json().catch(() => ({}))
      if (!r.ok) return res.status(502).json({ status: false, message: resp?.error?.message || `Anthropic API error ${r.status}` })
      usage.rounds++; usage.input += resp.usage?.input_tokens || 0; usage.output += resp.usage?.output_tokens || 0
      if (resp.stop_reason === 'refusal') return res.status(422).json({ status: false, message: 'The AI declined this request. Try describing the form differently.' })
      messages.push({ role: 'assistant', content: resp.content })
      const u = (resp.content || []).find(b => b.type === 'tool_use' && b.name === 'submit_form')
      if (!u) { messages.push({ role: 'user', content: 'Please answer by calling submit_form.' }); continue }
      try {
        const { form, summary } = _aiFormNewBuild(u.input || {})
        const taken = await _aiFormNewTaken(app, form)
        if (taken.length) throw new Error(taken.join(' ') + ' Choose another form code.')
        console.log(`[ai/form-new] ${app} ${form.name} ${req.user?.username || ''} rounds=${usage.rounds} in=${usage.input} out=${usage.output} files=${files.length}`)
        return res.json({ status: true, form, spec: u.input, summary, notes: String(u.input?.notes || ''), usage })
      } catch (e) {
        messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: u.id, content: String(e.message || e).slice(0, 1500), is_error: true }] })
      }
    }
    res.status(422).json({ status: false, message: 'The AI could not produce a valid form. Try a more specific description.', usage })
  } catch (err) { next(err) }
})

// Last check right before the client creates the form with POST /:app/form.
router.post('/:app/form/ai-new-check', requireFormBuild, async (req, res, next) => {
  try {
    const form = req.body?.form
    if (!form || !Array.isArray(form.tables) || !Array.isArray(form.documents)) return res.status(400).json({ status: false, message: 'form is required.' })
    const problems = await _aiFormNewTaken(req.params.app, form)
    res.json({ status: !problems.length, problems })
  } catch (err) { next(err) }
})

// ── Form screens (css-app): 📄 Fill from invoice — Claude reads a bill / invoice PDF or photo ──
// The client sends the screen's editable header fields (name, caption, type, the choices of short lists) and
// the file. Claude finds each value wherever this supplier's format prints it and returns a value per field,
// plus the issuing party (name, GSTIN) and the bill's numbers, which the client uses to pick the party from a
// long dropdown (by GSTIN) and to check the total. Nothing is saved here: the user checks the entry and saves.
// Any logged-in user of the app (no Build Access); the screen shows the button when its Form Properties have
// "Fill from invoice (AI)" on.
router.post('/:app/ai/extract', async (req, res, next) => {
  try {
    const app = req.params.app
    if (!isSuperAdminReq(req) && req.user?.app !== app) return res.status(403).json({ status: false, message: 'App mismatch.' })
    let files
    try { files = _aiFileBlocks(req.body?.files) } catch (e) { return res.status(400).json({ status: false, message: e.message }) }
    if (!files.length) return res.status(400).json({ status: false, message: 'Attach the bill / invoice (PDF or photo).' })
    const fields = (Array.isArray(req.body?.fields) ? req.body.fields.slice(0, 80) : []).map(f => ({
      name: String(f?.name || '').trim(),
      caption: String(f?.caption || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      type: ['text', 'number', 'date'].includes(f?.type) ? f.type : 'text',
      options: Array.isArray(f?.options) && f.options.length ? f.options.slice(0, 60).map(o => String(o).slice(0, 80)) : undefined,
      party: !!f?.party,
    })).filter(f => /^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(f.name))
    if (!fields.length) return res.status(400).json({ status: false, message: 'This screen has no fields to fill.' })
    const KEY = process.env.ANTHROPIC_API_KEY || ''
    if (!KEY) return res.status(500).json({ status: false, message: 'ANTHROPIC_API_KEY not configured in server .env' })
    const screen = String(req.body?.caption || '').trim().slice(0, 100)
    const company = String(req.body?.company || '').trim().slice(0, 150)
    const hint = String(req.body?.hint || '').trim().slice(0, 2000)
    const props = {}
    for (const f of fields) {
      props[f.name] = f.type === 'number' && !f.options ? { type: 'number', description: f.caption } : { type: 'string', description: f.caption + (f.type === 'date' ? ' (YYYY-MM-DD)' : '') }
    }
    const tools = [{
      name: 'submit_values',
      description: 'Hands the values read from the document to the screen. Call it exactly once.',
      input_schema: {
        type: 'object',
        properties: {
          party: { type: 'object', description: 'The party that issued the document (the supplier), not the buyer — as printed, for creating it in the party master when it is new.', properties: {
            name: { type: 'string' }, gstin: { type: 'string' }, pan: { type: 'string' },
            address1: { type: 'string', description: 'door no / street' }, address2: { type: 'string', description: 'area / locality' }, address3: { type: 'string', description: 'rest of the address, if any' },
            city: { type: 'string' }, state: { type: 'string' }, pincode: { type: 'string' },
            mobile: { type: 'string' }, phone: { type: 'string' }, email: { type: 'string' }, contact: { type: 'string', description: 'contact person' },
          } },
          document: { type: 'object', properties: {
            number: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' },
            taxable: { type: 'number', description: 'taxable value (before GST)' }, cgst: { type: 'number' }, sgst: { type: 'number' }, igst: { type: 'number' }, tcs: { type: 'number' },
            other: { type: 'number', description: 'round off, freight and other charges' }, total: { type: 'number', description: 'grand total payable' },
            summary: { type: 'string', description: 'what was billed, in a few words (e.g. "Cotton yarn 40s, 500 kg")' },
          } },
          values: { type: 'object', description: 'A value for each screen field the document shows. Leave out fields it does not show.', properties: props },
          notes: { type: 'string', description: 'Anything unclear or missing, in one sentence.' },
        },
        required: ['party', 'document', 'values'],
      },
    }]
    const system = [
      `You read a bill / invoice (a PDF or a photo) and fill a data-entry screen of a business application (CSS Platform), application ${app}${screen ? `, screen "${screen}"` : ''}.`,
      `Every supplier prints its bill differently: find each value wherever it is on the page.`,
      `The party is the supplier who issued the bill, not the buyer${company ? ` (the buyer is the user's own company, ${company})` : ''}.`,
      `Today is ${new Date().toISOString().slice(0, 10)}. Dates as YYYY-MM-DD. Amounts as plain numbers, no commas or currency. For a field with choices, give one of the choices exactly, or leave it out.`,
      `A plain "Amount" / "Bill Amount" / "Invoice Amount" field is the bill's grand total, unless the screen's calculations or the notes below say otherwise.`,
      `Leave out what the document does not show; never invent numbers. Call submit_values once.`,
      hint ? `\nNotes for this screen:\n${hint}` : '',
    ].join('\n')
    const list = fields.map(f => `${f.name} | ${f.caption} | ${f.type}${f.party ? ' | the party (supplier)' : ''}${f.options ? ` | choices: ${f.options.join(' / ')}` : ''}`).join('\n')
    // the screen's calculated fields show what the fields mean (Total = accvalue + cgst + … → accvalue is the taxable value)
    const calc = (Array.isArray(req.body?.calc) ? req.body.calc.slice(0, 30) : [])
      .map(c => `${String(c?.caption || '').trim().slice(0, 80)} (${String(c?.name || '').trim().slice(0, 40)}) = ${String(c?.expression || '').replace(/\s+/g, ' ').trim().slice(0, 300)}`)
    const text = `Fill these fields from the attached document (name | caption | type):\n${list}` +
      (calc.length ? `\n\nCalculated on the screen from those fields (do not fill these; they show what each field means, e.g. a total that adds the taxes to a field makes that field the taxable value):\n${calc.join('\n')}` : '')
    const messages = [{ role: 'user', content: [...files, { type: 'text', text }] }]
    const usage = { input: 0, output: 0, rounds: 0 }
    for (let round = 0; round < 2; round++) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
        body: JSON.stringify({ model: AI_REPORT_MODEL, max_tokens: 4000, output_config: { effort: 'low' }, fallbacks: 'default', system, tools, tool_choice: { type: 'auto' }, messages }),
      })
      const resp = await r.json().catch(() => ({}))
      if (!r.ok) return res.status(502).json({ status: false, message: resp?.error?.message || `Anthropic API error ${r.status}` })
      usage.rounds++; usage.input += resp.usage?.input_tokens || 0; usage.output += resp.usage?.output_tokens || 0
      if (resp.stop_reason === 'refusal') return res.status(422).json({ status: false, message: 'The AI could not read this document.' })
      const u = (resp.content || []).find(b => b.type === 'tool_use' && b.name === 'submit_values')
      if (!u) { messages.push({ role: 'assistant', content: resp.content }, { role: 'user', content: 'Please answer by calling submit_values.' }); continue }
      const inp = u.input || {}
      const known = new Set(fields.map(f => f.name))
      const values = Object.fromEntries(Object.entries(inp.values || {}).filter(([k, v]) => known.has(k) && v !== null && v !== ''))
      console.log(`[ai/extract] ${app} ${screen} ${req.user?.username || ''} files=${files.length} in=${usage.input} out=${usage.output} values=${Object.keys(values).length}`)
      return res.json({ status: true, party: inp.party || {}, document: inp.document || {}, values, notes: String(inp.notes || ''), usage })
    }
    res.status(422).json({ status: false, message: 'The AI could not read values from this document.', usage })
  } catch (err) { next(err) }
})

// ── css-dev Form Properties: 📄 Fill from invoice — write the "notes for the AI" from sample bills ──
// The designer attaches one or more sample bills (PDF / photo) of this screen's suppliers; Claude reads them with
// the screen's fields and calculations and writes general notes (where each value is on such bills, what a field
// means, which choice to pick), plus the values it read from the samples, as a preview of the mapping. The
// designer edits the notes and saves the form as usual (form.aiFillHint); css-app Fill from invoice sends them.
router.post('/:app/ai/extract-notes', requireFormBuild, async (req, res, next) => {
  try {
    const app = req.params.app
    let files
    try { files = _aiFileBlocks(req.body?.files) } catch (e) { return res.status(400).json({ status: false, message: e.message }) }
    if (!files.length) return res.status(400).json({ status: false, message: 'Attach one or more sample bills (PDF or photo).' })
    const fields = (Array.isArray(req.body?.fields) ? req.body.fields.slice(0, 80) : []).map(f => ({
      name: String(f?.name || '').trim(),
      caption: String(f?.caption || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      type: ['text', 'number', 'date', 'select'].includes(f?.type) ? f.type : 'text',
      options: Array.isArray(f?.options) && f.options.length ? f.options.slice(0, 60).map(o => String(o).slice(0, 80)) : undefined,
      source: String(f?.source || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    })).filter(f => /^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(f.name))
    if (!fields.length) return res.status(400).json({ status: false, message: 'This form has no header fields to fill.' })
    const KEY = process.env.ANTHROPIC_API_KEY || ''
    if (!KEY) return res.status(500).json({ status: false, message: 'ANTHROPIC_API_KEY not configured in server .env' })
    const screen = String(req.body?.caption || '').trim().slice(0, 100)
    const current = String(req.body?.hint || '').trim().slice(0, 4000)
    const calc = (Array.isArray(req.body?.calc) ? req.body.calc.slice(0, 30) : [])
      .map(c => `${String(c?.caption || '').trim().slice(0, 80)} (${String(c?.name || '').trim().slice(0, 40)}) = ${String(c?.expression || '').replace(/\s+/g, ' ').trim().slice(0, 300)}`)
    const props = {}
    for (const f of fields) props[f.name] = { type: 'string', description: f.caption }
    const tools = [{
      name: 'submit_notes',
      description: 'Hands the notes and the values read from the samples to the form designer. Call it exactly once.',
      input_schema: {
        type: 'object',
        properties: {
          notes: { type: 'string', description: 'The notes for the AI that fills this screen from a bill: one short line per field that needs one, as "Caption = …".' },
          values: { type: 'object', description: 'What the notes would fill from the first sample bill, per field (as text). Leave out fields it does not show.', properties: props },
          unclear: { type: 'string', description: 'Fields the samples do not show or that stay ambiguous, in one or two sentences.' },
        },
        required: ['notes', 'values'],
      },
    }]
    const system = [
      `You set up "Fill from invoice" for a data-entry screen of a business application (CSS Platform), application ${app}${screen ? `, screen "${screen}"` : ''}.`,
      `On that screen a user picks a supplier's bill (PDF or photo); another AI reads it and fills the screen's header fields. It gets each field's caption and the notes you write now.`,
      `Read the attached sample bills and the screen's fields, then write the notes: what each field means and where its value is found on bills like these, with the words bills use for it (e.g. "Acc Values = taxable value (Taxable Value / Assessable Value / Sub Total before GST); freight and transport charges are included").`,
      `Notes must hold for any supplier's layout, not only these samples: never write a sample's own numbers, names or dates as the rule. Give a rule for a choice list (which choice for which kind of bill), the sign of a round off, what to do when the bill does not show a value, and how totals relate when the calculations show it.`,
      `Skip fields whose caption already says everything (a plain "Invoice No"), fields the user fills (Prepared By, Remarks unless the bill gives them), and the supplier party, which the screen picks by GSTIN.`,
      `Keep the notes short: one line per field, at most about 20 lines, in plain English, "Caption = …".`,
      current ? `Current notes (keep what still holds, correct what the samples contradict):\n${current}` : '',
      `Call submit_notes once.`,
    ].filter(Boolean).join('\n')
    const list = fields.map(f => `${f.name} | ${f.caption} | ${f.type}${f.options ? ` | choices: ${f.options.join(' / ')}` : ''}${f.source ? ` | ${f.source}` : ''}`).join('\n')
    const text = `Screen fields (name | caption | type):\n${list}` +
      (calc.length ? `\n\nCalculated on the screen from those fields:\n${calc.join('\n')}` : '') +
      `\n\n${files.length} sample bill${files.length > 1 ? 's' : ''} attached.`
    const messages = [{ role: 'user', content: [...files, { type: 'text', text }] }]
    const usage = { input: 0, output: 0, rounds: 0 }
    for (let round = 0; round < 2; round++) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
        body: JSON.stringify({ model: AI_REPORT_MODEL, max_tokens: 6000, output_config: { effort: 'medium' }, fallbacks: 'default', system, tools, tool_choice: { type: 'auto' }, messages }),
      })
      const resp = await r.json().catch(() => ({}))
      if (!r.ok) return res.status(502).json({ status: false, message: resp?.error?.message || `Anthropic API error ${r.status}` })
      usage.rounds++; usage.input += resp.usage?.input_tokens || 0; usage.output += resp.usage?.output_tokens || 0
      if (resp.stop_reason === 'refusal') return res.status(422).json({ status: false, message: 'The AI could not read these documents.' })
      const u = (resp.content || []).find(b => b.type === 'tool_use' && b.name === 'submit_notes')
      if (!u) { messages.push({ role: 'assistant', content: resp.content }, { role: 'user', content: 'Please answer by calling submit_notes.' }); continue }
      const inp = u.input || {}
      const known = new Set(fields.map(f => f.name))
      const values = Object.fromEntries(Object.entries(inp.values || {}).filter(([k, v]) => known.has(k) && v !== null && v !== '').map(([k, v]) => [k, String(v).slice(0, 300)]))
      console.log(`[ai/extract-notes] ${app} ${screen} ${req.user?.username || ''} files=${files.length} in=${usage.input} out=${usage.output}`)
      return res.json({ status: true, notes: String(inp.notes || '').trim().slice(0, 4000), values, unclear: String(inp.unclear || ''), usage })
    }
    res.status(422).json({ status: false, message: 'The AI could not write notes from these documents.', usage })
  } catch (err) { next(err) }
})

// ── POST /api/app-users/:app/selectparam — execute SELECT with :named params ──
// Response shape: { Data: [ rows[], metaData[] ] }
// Multi-DB: uses appQuery so Oracle/MSSQL/MySQL all work correctly.
router.post('/:app/selectparam', async (req, res, next) => {
  try {
    const app = req.params.app;
    const { sql: _sqlIn, params = {}, paramTypes = {}, limit: _reqLimit } = req.body;
    const sql = sqlTokens(_sqlIn, req);   // {username}_company_list → ravi_company_list
    if (!sql || !sql.trim())
      return res.status(400).json({ status: false, message: 'SQL is required.' });
    if (!sql.trim().toLowerCase().startsWith('select') && !sql.trim().toLowerCase().startsWith('with'))
      return res.status(400).json({ status: false, message: 'Only SELECT statements are allowed.' });
    const _roErr = _readOnlySqlError(sql);
    if (_roErr) return res.status(400).json({ status: false, message: _roErr });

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
      _replaceInCode(s, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) => {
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
    // 500 for dropdown lists; report sub reports ask for more (they load all detail rows at once)
    const safeLimit = Math.min(Math.max(parseInt(_reqLimit, 10) || 500, 1), 100000);

    let finalSQL, finalParams;
    if (dt === 'oracle') {
      resolved = resolved.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => `:b${seen[k] + 1}`);
      resolved = _replaceInCode(resolved, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) => `:b${seen[k] + 1}`);
      finalSQL    = `SELECT * FROM (${resolved.trim().replace(/;+$/, '')}) WHERE ROWNUM <= ${safeLimit}`;
      finalParams = positional;
    } else if (dt === 'mssql') {
      resolved = stripDual(resolved);
      resolved = resolved.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => `@p${seen[k] + 1}`);
      resolved = _replaceInCode(resolved, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) => `@p${seen[k] + 1}`);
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
      resolved = _replaceInCode(resolved, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) => `$${seen[k] + 1}`);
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
        const body    = safeTriggerBody((t.body || '  RETURN NEW;').trimEnd(), ops);   // DELETE: RETURN NEW → COALESCE(NEW, OLD)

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

/** Trigger bodies: in a DELETE trigger NEW is NULL, so "RETURN NEW" from a BEFORE row trigger
 *  silently cancels the delete. RETURN COALESCE(NEW, OLD) is the same for INSERT / UPDATE and
 *  correct for DELETE. */
function safeTriggerBody(body, ops) {
  if (!/DELETE/i.test(String(ops || ''))) return body;
  return String(body).replace(/RETURN\s+NEW\s*;/gi, 'RETURN COALESCE(NEW, OLD);');
}

// Form definition save (css-dev designer, css-app AI Agent): only a user with Build Access in THIS app
// (cssusers.build = 'T'), or a css-admin superadmin. Creates tables / triggers, so a plain login is not enough.
async function requireFormBuild(req, res, next) {
  const deny = (message) => res.status(403).json({ status: false, message, error: { message, errMessage: message } });
  if (isSuperAdminReq(req)) return next();
  if (req.user?.role != null) return deny('Only a superadmin can change form or report designs.');
  if (!req.user?.username || req.user.app !== req.params.app) return deny('App mismatch.');
  if (!(await userHasBuild(req.params.app, req.user.username))) return deny('Build Access required to change form or report designs.');
  next();
}

router.post('/:app/form', requireFormBuild, async (req, res, next) => {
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
    // debug: log cindex values in incoming payload
    console.log('[form-save] cindex fields:', (tables || []).flatMap(t => (t.fields || []).filter(f => f.cindex).map(f => `${t.tableName||rawName}.${f.name}=>${f.cindex}`)));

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
                  savecontrol, formid, documenttsdocid, tablename, cindex)
               VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10,:b11,:b12,:b13,:b14,:b15)`,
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
                _bPost(!!f.cindex),
              ]
            );
          } else {
            await _txClient.query(
              `INSERT INTO cssdcfields
                 (name, caption, tscreen, dcname, modeofentry, fieldtype,
                  fieldwidth, fielddecimal, allowduplicate, allowempty,
                  savecontrol, formid, documenttsdocid, tablename, cindex)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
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
                !!f.cindex,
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

      // ── Table partition (Form Properties → Table Partition) — PostgreSQL only, new tables only ──
      // dc1 (master) is partitioned by the chosen field; every grid table gets "<field><dcName>"
      // (copied from the header on save), is partitioned the same way and linked to the header by
      // a composite FK (id, field) ON UPDATE CASCADE.
      const _part = (() => {
        const p = frmData.partition || {};
        if (!p.enabled || !p.field || !['postgres', 'postgresql'].includes(String(_fsDbt || 'postgres'))) return null;
        const mf = ((masterDoc?.fields) || []).find(f => f.name === p.field);
        if (!mf) return null;
        const method = p.method === 'range' ? 'range' : 'list';
        if (method === 'range' && !['date', 'datetime'].includes(String(mf.fieldType))) return null;
        return { field: p.field, method, interval: p.interval === 'year' ? 'year' : 'month', type: pgType(mf) };
      })();
      const _docNameOfTable = new Map((documents || []).map(d => [d.tableName, d.name]));
      const _partColOf = (tblName, isGrid) => !_part ? null
        : tblName === masterTable ? _part.field
        : isGrid ? `${_part.field}${_docNameOfTable.get(tblName) || ''}` : null;
      if (frmData.partition?.enabled && !_part)
        console.warn(`\x1b[33m  ⚠ Table partition ignored for "${name}" (PostgreSQL only; field must exist in the master DC; Range needs a date field)\x1b[0m`);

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
          } else if (_partColOf(tblName, isGrid)) {
            // ── PostgreSQL partitioned table (Form Properties → Table Partition) ──
            const pcol = _partColOf(tblName, isGrid);
            const isMaster = tblName === masterTable;
            const cols = [
              `${tblName}id BIGINT DEFAULT nextval('css_recid_seq')`,
              ...dbFields.map(f => f.name === pcol ? `"${f.name}" ${pgType(f)} NOT NULL` : colDef(f)),
              ...(isMaster ? [] : [`"${pcol}" ${_part.type} NOT NULL`]),
              ...gridCols,
              ...auditCols,
              `PRIMARY KEY (${tblName}id, "${pcol}")`,
            ].join(', ');
            await appQuery(app, `CREATE TABLE IF NOT EXISTS "${tblName}" (${cols}) PARTITION BY ${_part.method === 'range' ? 'RANGE' : 'LIST'} ("${pcol}")`);
            await appQuery(app, `CREATE TABLE IF NOT EXISTS "${(tblName + '_pdefault').substring(0, 63)}" PARTITION OF "${tblName}" DEFAULT`);
            console.log(`\x1b[32m  ➕ PARTITION BY ${_part.method.toUpperCase()} ("${pcol}") on "${tblName}" + DEFAULT partition\x1b[0m`);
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
            const _pc = _partColOf(tblName, isGrid);
            await appQuery(app, _pc
              // partitioned: the header key is (id, field) — link both; a changed field moves the rows
              ? `ALTER TABLE ${_fkTbl}
                   ADD CONSTRAINT ${_fkCon}
                   FOREIGN KEY (${_fkCol}, "${_pc}")
                   REFERENCES ${_fkRef} (${_fkCol}, "${_part.field}") ON UPDATE CASCADE`
              : `ALTER TABLE ${_fkTbl}
                 ADD CONSTRAINT ${_fkCon}
                 FOREIGN KEY (${_fkCol})
                 REFERENCES ${_fkRef} (${_fkCol})`
            ).catch(err => console.warn(`  ⚠ grid FK skipped: ${err.message}`));
            console.log(`\x1b[32m    + grid FK "${tblName}"."${masterTable}id" → "${masterTable}"\x1b[0m`);
          }

          // Add UNIQUE + FK constraints + indexes for user-defined fields
          for (const f of dbFields) {
            if (f.allowDuplicate === false && !isGrid) {
              const uqName = `CSS_U_${f.tScreen || name}_${f.name.substring(0, 15)}`;
              const _uqTbl = _fsDbt === 'oracle' ? tblName.toUpperCase() : `"${tblName}"`;
              const _uqCol = _fsDbt === 'oracle' ? f.name.toUpperCase() : `"${f.name}"`;
              const _uqCon = _fsDbt === 'oracle' ? uqName.toUpperCase().substring(0,30) : `"${uqName}"`;
              const _upc = _partColOf(tblName, isGrid);
              await appQuery(app, _upc && _upc !== f.name
                ? `ALTER TABLE ${_uqTbl} ADD CONSTRAINT ${_uqCon} UNIQUE (${_uqCol}, "${_upc}")`
                : `ALTER TABLE ${_uqTbl} ADD CONSTRAINT ${_uqCon} UNIQUE (${_uqCol})`
              ).catch(() => {});
              console.log(`\x1b[32m    + UNIQUE "${uqName}" on "${tblName}"."${f.name}"\x1b[0m`);
            }
            await addFK(tblName, f, app);
            // cindex: create a non-unique index on this column (PostgreSQL only)
            if (f.cindex && _fsDbt !== 'oracle') {
              const idxName = `CSS_I_${(f.tScreen || name).substring(0, 15)}_${f.name.substring(0, 15)}`;
              const _upc = _partColOf(tblName, isGrid);
              // For partitioned tables include the partition column in the index
              const idxCols = _upc && _upc !== f.name ? `"${f.name}", "${_upc}"` : `"${f.name}"`;
              await appQuery(app,
                `CREATE INDEX IF NOT EXISTS "${idxName}" ON "${tblName}" (${idxCols})`
              ).catch(e => console.warn(`  ⚠ index skipped: ${e.message}`));
              console.log(`\x1b[32m    + INDEX "${idxName}" on "${tblName}"."${f.name}"\x1b[0m`);
            }
          }
          // finyeardc2 index — always create on grid tables (partition key, heavily filtered)
          if (isGrid && _fsDbt !== 'oracle') {
            const fyIdxName = `CSS_I_${tblName.substring(0, 20)}_finyeardc2`;
            await appQuery(app,
              `CREATE INDEX IF NOT EXISTS "${fyIdxName}" ON "${tblName}" ("finyeardc2")`
            ).catch(() => {});
            console.log(`\x1b[32m    + INDEX "${fyIdxName}" on "${tblName}"."finyeardc2"\x1b[0m`);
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
              // cindex — CREATE INDEX IF NOT EXISTS is idempotent; safe on every save
              console.log(`  [cindex] field="${f.name}" cindex=${f.cindex} db=${_fsDbt}`);
              if (f.cindex && _fsDbt !== 'oracle') {
                const idxName = `CSS_I_${(f.tScreen || name).substring(0, 15)}_${f.name.substring(0, 15)}`;
                const _upc = _partColOf(tblName, isGrid);
                const idxCols = _upc && _upc !== f.name ? `"${f.name}", "${_upc}"` : `"${f.name}"`;
                console.log(`  [cindex] CREATE INDEX "${idxName}" ON "${tblName}" (${idxCols})`);
                await appQuery(app,
                  `CREATE INDEX IF NOT EXISTS "${idxName}" ON "${tblName}" (${idxCols})`
                ).catch(e => console.warn(`  ⚠ index skipped: ${e.message}`));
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
            // cindex on new column in existing table (PostgreSQL only)
            if (f.cindex && _fsDbt !== 'oracle') {
              const idxName = `CSS_I_${(f.tScreen || name).substring(0, 15)}_${f.name.substring(0, 15)}`;
              const _upc = _partColOf(tblName, isGrid);
              const idxCols = _upc && _upc !== f.name ? `"${f.name}", "${_upc}"` : `"${f.name}"`;
              await appQuery(app,
                `CREATE INDEX IF NOT EXISTS "${idxName}" ON "${tblName}" (${idxCols})`
              ).catch(e => console.warn(`  ⚠ index skipped: ${e.message}`));
            }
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

    await syncCssTrace(app, frmData);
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
router.put('/:app/form', requireFormBuild, async (req, res, next) => {
  try {
    const frmData = req.body;
    if (!frmData || Object.keys(frmData).length === 0)
      return res.status(400).json({ status: false, error: { message: 'Form data is empty.' } });
    // another developer has this form open in css-dev → do not overwrite their work
    if (require('../services/editLocks').blockIfLocked(req, res, req.params.app, 'form', String(frmData.name || '').trim())) return;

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
          // partitioned table: unique within each partition value (e.g. docid per finyear)
          const pk = [...await partitionKeyCols(app, tblName)].filter(c => c !== String(f.name).toLowerCase());
          await appQuery(app,
            `ALTER TABLE "${tblName}" ADD CONSTRAINT "${cName}" UNIQUE ("${f.name}"${pk.map(c => `, "${c}"`).join('')})`);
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

    // Table Partition — used only when a table has to be created now (e.g. a grid DC added later)
    // and only if the master table really is partitioned
    const _putPart = await (async () => {
      const p = frmData.partition || {};
      if (!p.enabled || !p.field || _appDbtype === 'oracle' || _appDbtype === 'mssql' || _appDbtype === 'mysql') return null;
      const mf = ((masterDoc?.fields) || []).find(f => f.name === p.field);
      if (!mf) return null;
      const mk = await partitionKeyCols(app, masterTable);
      if (!mk.has(String(p.field).toLowerCase())) return null;
      return { field: p.field, method: p.method === 'range' ? 'RANGE' : 'LIST', type: pgType(mf) };
    })();
    const _putDocName = new Map((documents || []).map(d => [d.tableName, d.name]));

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
        } else if (_putPart && isGrid && tblName !== masterTable) {
          // grid DC added to a partitioned form: partition it like the others
          const pcol = `${_putPart.field}${_putDocName.get(tblName) || ''}`;
          const cols = [
            `${tblName}id BIGINT DEFAULT nextval('css_recid_seq')`,
            ...dbFields.map(f => colDef(f)),
            `"${pcol}" ${_putPart.type} NOT NULL`,
            ...gridCols, ...auditCols,
            `PRIMARY KEY (${tblName}id, "${pcol}")`,
          ].join(', ');
          await appQuery(app, `CREATE TABLE IF NOT EXISTS "${tblName}" (${cols}) PARTITION BY ${_putPart.method} ("${pcol}")`);
          await appQuery(app, `CREATE TABLE IF NOT EXISTS "${(tblName + '_pdefault').substring(0, 63)}" PARTITION OF "${tblName}" DEFAULT`);
          console.log(`\x1b[36m  ➕ PARTITION BY ${_putPart.method} ("${pcol}") on "${tblName}" + DEFAULT partition\x1b[0m`);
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
          } else if (_putPart) {
            const pcol = `${_putPart.field}${_putDocName.get(tblName) || ''}`;
            await appQuery(app,
              `ALTER TABLE "${tblName}" ADD CONSTRAINT "${gridFkName}" FOREIGN KEY ("${masterTable}id", "${pcol}") REFERENCES "${masterTable}" ("${masterTable}id", "${_putPart.field}") ON UPDATE CASCADE`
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
      // partition key columns (e.g. finyear, finyeardc2) are managed by the platform, not the designer:
      // never dropped, never re-typed (PostgreSQL refuses both)
      const partKeys = await partitionKeyCols(app, tblName);
      for (const c of partKeys) systemCols.add(c);
      const origFields = Object.keys(physMap)
        .filter(col => !systemCols.has(col))
        .map(col => ({ name: col, ...(metaMap[col] || {}) }));

      // ── Shrink guard (PostgreSQL) — before any change to this table ──────
      // A smaller numeric width than the saved values need fails mid-save with
      // "numeric field overflow"; a shorter varchar would silently cut text
      // (USING col::text::varchar(n) truncates). Refuse with a clear reason.
      if (_appDbtype !== 'oracle') {
        const tooSmall = [];
        for (const f of dbFields) {
          const phys = physMap[f.name];
          if (!phys || partKeys.has(String(f.name).toLowerCase())) continue;
          if (f.isReference && f.sql?.sourceField) continue;
          const w = f.fieldWidth || (f.fieldType === 'numeric' ? 18 : 50);
          const d = f.fieldDecimal || 0;
          const label = `${f.caption || f.name} (${tblName}.${f.name})`;
          if (f.fieldType === 'numeric' && phys.data_type === 'numeric') {
            const pw = phys.numeric_precision || 0, pd = phys.numeric_scale || 0;
            if (!pw || w - d >= pw - pd) continue;          // integer digits not reduced
            const { rows } = await appQuery(app, `SELECT max(abs("${f.name}")) AS m FROM "${tblName}"`);
            const m = rows[0]?.m;
            if (m != null && Number(m) >= 10 ** (w - d) - 0.5 * 10 ** -d) {
              tooSmall.push(`${label}: width ${w}, decimals ${d} cannot hold the saved value ${m} (column is ${pw},${pd})`);
            }
          } else if ((!f.fieldType || f.fieldType === 'character') && phys.data_type === 'character varying') {
            const pl = phys.character_maximum_length || 0;
            if (!pl || w >= pl) continue;
            const { rows } = await appQuery(app, `SELECT max(length("${f.name}")) AS m FROM "${tblName}"`);
            const m = Number(rows[0]?.m || 0);
            if (m > w) tooSmall.push(`${label}: width ${w} is shorter than saved text of ${m} characters (column is ${pl})`);
          }
        }
        if (tooSmall.length) {
          throw new Error(`Form not saved — field width is smaller than the data already saved:\n• ${tooSmall.join('\n• ')}\nIncrease the width in the field's properties and save again.`);
        }
      }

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
        if (partKeys.has(String(f.name).toLowerCase())) continue;   // partition key — left as created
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
            // cindex: CREATE INDEX for newly added field
            if (f.cindex && _appDbtype !== 'oracle') {
              const idxName = `CSS_I_${(f.tScreen || name).substring(0, 15)}_${f.name.substring(0, 15)}`;
              const _upc = partKeys.size > 0 ? [...partKeys].find(k => k !== f.name) || null : null;
              const idxCols = _upc ? `"${f.name}", "${_upc}"` : `"${f.name}"`;
              console.log(`  [cindex] CREATE INDEX "${idxName}" ON "${tblName}" (${idxCols})`);
              await appQuery(app,
                `CREATE INDEX IF NOT EXISTS "${idxName}" ON "${tblName}" (${idxCols})`
              ).catch(e => console.warn(`  ⚠ index skipped: ${e.message}`));
            }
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

          // ── cindex: CREATE INDEX for existing field ──────────────────────
          if (f.cindex && _appDbtype !== 'oracle') {
            const idxName = `CSS_I_${(f.tScreen || name).substring(0, 15)}_${f.name.substring(0, 15)}`;
            const _upc = partKeys.size > 0 ? [...partKeys].find(k => k !== f.name) || null : null;
            const idxCols = _upc ? `"${f.name}", "${_upc}"` : `"${f.name}"`;
            console.log(`  [cindex] CREATE INDEX "${idxName}" ON "${tblName}" (${idxCols})`);
            await appQuery(app,
              `CREATE INDEX IF NOT EXISTS "${idxName}" ON "${tblName}" (${idxCols})`
            ).catch(e => console.warn(`  ⚠ index skipped: ${e.message}`));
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
               formid=:b9,documenttsdocid=:b10,tablename=:b11,cindex=:b12
               WHERE tscid=:b13`,
              [
                f.caption, f.modeOfEntry, f.fieldType,
                f.fieldWidth || 0, f.fieldDecimal || 0,
                _b6(f.allowDuplicate !== false, true),
                _b6(f.allowEmpty     !== false, true),
                _b6(f.saveControl    !== false, true),
                String(tscId), tsdocId,
                f.tableName || doc.tableName || name,
                _b6(!!f.cindex, true),
                existingTscid,
              ]
            );
          } else {
            await appQuery(app,
              `UPDATE cssdcfields SET caption=$1,modeofentry=$2,fieldtype=$3,fieldwidth=$4,
               fielddecimal=$5,allowduplicate=$6,allowempty=$7,savecontrol=$8,
               formid=$9,documenttsdocid=$10,tablename=$11,cindex=$12
               WHERE tscid=$13`,
              [
                f.caption, f.modeOfEntry, f.fieldType,
                f.fieldWidth || 0, f.fieldDecimal || 0,
                _b6(f.allowDuplicate !== false, false),
                _b6(f.allowEmpty     !== false, false),
                _b6(f.saveControl    !== false, false),
                String(tscId), tsdocId,
                f.tableName || doc.tableName || name,
                _b6(!!f.cindex, false),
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
                  allowduplicate,allowempty,savecontrol,formid,documenttsdocid,tablename,cindex)
               VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10,:b11,:b12,:b13,:b14,:b15)`,
              [
                f.name, f.caption, name, doc.name,
                f.modeOfEntry, f.fieldType,
                f.fieldWidth || 0, f.fieldDecimal || 0,
                _b6(f.allowDuplicate !== false, true),
                _b6(f.allowEmpty     !== false, true),
                _b6(f.saveControl    !== false, true),
                String(tscId), tsdocId,
                f.tableName || doc.tableName || name,
                _b6(!!f.cindex, true),
              ]
            );
          } else {
            await appQuery(app,
              `INSERT INTO cssdcfields
                 (name,caption,tscreen,dcname,modeofentry,fieldtype,fieldwidth,fielddecimal,
                  allowduplicate,allowempty,savecontrol,formid,documenttsdocid,tablename,cindex)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
              [
                f.name, f.caption, name, doc.name,
                f.modeOfEntry, f.fieldType,
                f.fieldWidth || 0, f.fieldDecimal || 0,
                _b6(f.allowDuplicate !== false, false),
                _b6(f.allowEmpty     !== false, false),
                _b6(f.saveControl    !== false, false),
                String(tscId), tsdocId,
                f.tableName || doc.tableName || name,
                _b6(!!f.cindex, false),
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

    await syncCssTrace(req.params.app, frmData);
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

// ── describeTooLongField — which field caused "value too long" (PG 22001)? ───
// Postgres' message has no column name. Checks header values (any scalar — a
// boolean false is stored as the text "false") and every grid table's rows.
// Returns e.g. 'Field "jobclosure": value "false" is 5 chars, column allows 1.' or null.
async function describeTooLongField(app, physCols, data) {
  try {
    if (!physCols?.types || !data || typeof data !== 'object') return null
    const varcharRe = /^(?:character varying|varchar|character|char|varchar2|nvarchar2?)\((\d+)\)$/i
    const tooLong = (types, rowObj) => {
      for (const col of Object.keys(rowObj)) {
        const val = rowObj[col]
        if (val === null || val === undefined || typeof val === 'object') continue
        const m = varcharRe.exec(types.get(col.toLowerCase()) || '')
        if (m && String(val).length > parseInt(m[1], 10)) return { col, val: String(val), max: parseInt(m[1], 10) }
      }
      return null
    }
    let hit = tooLong(physCols.types, data)
    let where = ''
    if (!hit) {
      for (const k of Object.keys(data)) {
        if (!Array.isArray(data[k]) || !data[k].length) continue
        const gc = await getPhysicalColumns(app, k).catch(() => null)
        if (!gc?.types) continue
        for (let i = 0; i < data[k].length && !hit; i++) {
          const r = data[k][i]
          if (r && typeof r === 'object') { hit = tooLong(gc.types, r); if (hit) where = ` (grid ${k}, row ${i + 1})` }
        }
        if (hit) break
      }
    }
    if (!hit) return null
    const shown = hit.val.length > 40 ? hit.val.slice(0, 40) + '…' : hit.val
    return `Field "${hit.col}"${where}: value "${shown}" is ${hit.val.length} chars, column allows ${hit.max}.`
  } catch (_) { return null }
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

  // ── 1-char text columns on other DBs (Postgres varchar(1) / char(1), MySQL, MSSQL) ──
  // Same idea as Oracle above, but only for real boolean values: a field whose
  // expression is `false` sent "false" into varchar(1) → "value too long for type
  // character varying(1)" (Garment aprde.jobclosure). Single characters pass through.
  if (/^(character varying|varchar|character|char|nvarchar|nchar)\(1\)$/.test(dt)) {
    const s = String(value).trim().toLowerCase();
    if (value === true || s === 'true')  return 'T';
    if (value === false || s === 'false') return 'F';
    return value;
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
    // A time-only value ("09:30", "09:30:15") from a time control — new Date("09:30") is
    // Invalid, so it was saved as NULL (KGPayroll Test Time → stime). A TIME column takes it
    // as it is; a DATE-TIME / TIMESTAMP column gets today's date with that time.
    const _tm = typeof value === 'string' ? value.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/) : null
    if (_tm) {
      const hh = _tm[1].padStart(2, '0'), mi = _tm[2], ss = _tm[3] || '00'
      if (dt.startsWith('time') && !dt.includes('timestamp')) return `${hh}:${mi}:${ss}`
      const now = new Date()
      return new Date(now.getFullYear(), now.getMonth(), now.getDate(), +hh, +mi, +ss)
    }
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
/** Columns of a table's partition key (PostgreSQL) — never dropped / re-typed by the designer sync. */
async function partitionKeyCols(app, table) {
  const r = await appQuery(app,
    `SELECT a.attname FROM pg_partitioned_table p
       JOIN pg_class c ON c.oid = p.partrelid JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (p.partattrs::int2[])
      WHERE n.nspname = current_schema() AND c.relname = $1`, [table]).catch(() => ({ rows: [] }))
  return new Set((r.rows || []).map(x => String(x.attname).toLowerCase()))
}

// ── Table partition (Form Properties → Table Partition) ─────────────────────────
// Partition info for a form: only when the form enables it AND its master table really is a
// partitioned table (tables created before the option was switched on are left alone).
const _formPartCache = new Map()   // "app|form" → { at, info }
const _relkindCache = new Map()    // "app|table" → relkind
async function _relkind(app, table) {
  const k = `${app}|${table}`
  if (_relkindCache.has(k)) return _relkindCache.get(k)
  const r = await appQuery(app, `SELECT c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                                  WHERE n.nspname = current_schema() AND c.relname = $1`, [table]).catch(() => ({ rows: [] }))
  const v = r.rows?.[0]?.relkind ?? null
  if (v) _relkindCache.set(k, v)
  return v
}
async function getFormPartition(app, formName) {
  const key = `${app}|${String(formName || '').trim()}`
  const hit = _formPartCache.get(key)
  if (hit && Date.now() - hit.at < 60000) return hit.info
  let info = null
  try {
    const dbt = String(resolveDbType(app) || 'postgres')
    if (['postgres', 'postgresql'].includes(dbt)) {
      const r = await appQuery(app, 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [String(formName).trim()])
      const df = JSON.parse(r.rows?.[0]?.datafile || '{}')
      const p = df.partition || {}
      const docs = df.documents || []
      const master = docs.find(d => !d.asGrid) || docs[0]
      if (p.enabled && p.field && master?.tableName && await _relkind(app, master.tableName) === 'p') {
        const cols = new Map([[master.tableName, p.field]])
        for (const d of docs) if (d !== master && d.asGrid && d.tableName && await _relkind(app, d.tableName) === 'p') cols.set(d.tableName, `${p.field}${d.name}`)
        info = { field: p.field, method: p.method === 'range' ? 'range' : 'list', interval: p.interval === 'year' ? 'year' : 'month', masterTable: master.tableName, cols }
      }
    }
  } catch (e) { console.warn('[partition] form info:', e.message) }
  _formPartCache.set(key, { at: Date.now(), info })
  return info
}
/** Name + bound of the partition that holds `value` (same naming everywhere). null = no value. */
function partitionSpec(table, info, value) {
  if (value === null || value === undefined || value === '') return null
  let pname, bound
  if (info.method === 'range') {
    const s = String(value); const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + 'T00:00:00Z' : s)
    if (isNaN(d.getTime())) return
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, mm = String(m).padStart(2, '0')
    if (info.interval === 'year') { pname = `${table}_p_${y}`; bound = `FROM ('${y}-01-01') TO ('${y + 1}-01-01')` }
    else {
      const ny = m === 12 ? y + 1 : y, nm = String(m === 12 ? 1 : m + 1).padStart(2, '0')
      pname = `${table}_p_${y}_${mm}`; bound = `FROM ('${y}-${mm}-01') TO ('${ny}-${nm}-01')`
    }
  } else {
    const v = String(value)
    const slug = v.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'v'
    pname = `${table}_p_${slug}`
    bound = `IN ('${v.replace(/'/g, "''")}')`
  }
  if (pname.length > 63) {   // PostgreSQL identifier limit — keep it unique with a short hash
    const h = require('crypto').createHash('md5').update(pname).digest('hex').slice(0, 8)
    pname = pname.slice(0, 54) + '_' + h
  }
  return { pname, bound }
}

/** Create the partition that will hold `value` (if missing). Run OUTSIDE a save transaction. */
const _partDone = new Set()
async function ensurePartition(app, table, info, value) {
  const spec = partitionSpec(table, info, value)
  if (!spec) return
  const { pname, bound } = spec
  const key = `${app}|${pname}`
  if (_partDone.has(key)) return
  if (await _relkind(app, pname)) { _partDone.add(key); return }
  try {
    await appQuery(app, `CREATE TABLE IF NOT EXISTS "${pname}" PARTITION OF "${table}" FOR VALUES ${bound}`)
    _partDone.add(key)
    console.log(`\x1b[32m  ➕ partition "${pname}" of "${table}" FOR VALUES ${bound}\x1b[0m`)
  } catch (e) {
    // e.g. the DEFAULT partition already holds rows for this value — they stay there (still correct)
    console.warn(`\x1b[33m  ⚠ partition "${pname}" not created: ${e.message}\x1b[0m`)
    _partDone.add(key)
  }
}
/** Before a save transaction: create the partitions the header value needs (master + grids). */
async function preparePartitions(app, formName, data, recid) {
  const info = await getFormPartition(app, formName)
  if (!info) return
  const unwrap = v => (v && typeof v === 'object' && 'value' in v) ? v.value : v
  let value = unwrap(data?.[info.field])
  recid = recid ?? data?.recid ?? data?.[`${info.masterTable}id`]
  if ((value === undefined || value === null || value === '') && recid) {   // update without the field → current value
    const r = await appQuery(app, `SELECT "${info.field}" AS v FROM "${info.masterTable}" WHERE "${info.masterTable}id" = $1`, [recid]).catch(() => ({ rows: [] }))
    value = r.rows?.[0]?.v
  }
  if (value instanceof Date) value = value.toISOString().slice(0, 10)
  for (const table of info.cols.keys()) await ensurePartition(app, table, info, value)
}

async function saveGridRows(app, gridTableName, masterPkCol, masterId, rows, client, screenName, partitionForm) {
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

  // Partitioned form: "<field><dcName>" in every grid row = the header's value, read from the
  // header row in this same transaction (never trusted from the browser)
  const _pinfo = (screenName || partitionForm) ? await getFormPartition(app, screenName || partitionForm) : null
  const _pcol = _pinfo?.cols?.get(gridTableName)
  if (_pcol && Array.isArray(rows) && rows.length) {
    const hv = await run(`SELECT "${_pinfo.field}" AS v FROM "${_pinfo.masterTable}" WHERE "${masterPkCol}" = $1`, [masterId])
    const val = hv?.rows?.[0]?.v
    if (val !== undefined) for (const r of rows) if (r && typeof r === 'object') r[_pcol] = val
  }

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
/**
 * sdMap: add / subtract a record's values into other tables' fields.
 * rows / oldRows — either PER MAP (rows[i] = the rows of map i's source DC: all its grid rows,
 * or [header]) or the legacy flat list (every map sees every row; older css-app).
 * Per map is the correct form: a header map never sees grid rows and two maps on the same
 * grid DC each see its rows once.
 */
/**
 * SD Map → Condition (`mapControl`).
 *
 * The designer offers a JS expression ("empty = always apply", "you can use
 * form variables"), but this used to be compared to the literal string 'false'
 * — so anything that was actually an expression, "otype == 'EXPORT ORDER'" or
 * "qty > 0", was simply a non-empty string that is not 'false', and the map ran
 * every time. It is evaluated per row now, so a row that fails the condition
 * contributes nothing to the delta; a header map has one row, which is the same
 * as skipping the whole map.
 *
 * Returns a function (row) => boolean. An empty condition, or one that cannot
 * be compiled, returns a function that always allows the row: a map silently
 * doing nothing is harder to notice than one that still runs.
 */
/**
 * Oracle-style `if(cond, trueVal, falseVal)` → `(cond ? trueVal : falseVal)`.
 *
 * The same rewrite css-app applies to a form's expressions and to a pop grid's
 * Ok / Open validation, so a condition written the way the rest of the designer
 * accepts it also works here. Nesting and quoted strings are handled, so a
 * comma or a bracket inside '...' is not read as an argument separator.
 */
function rewriteIfExpr(expr) {
  if (!expr || !/\bif\s*\(/.test(expr)) return expr;
  const parseAt = (s, parenStart) => {
    let depth = 0, i = parenStart;
    const args = [];
    let buf = '';
    for (; i < s.length; i++) {
      const ch = s[i];
      if (ch === "'" || ch === '"') {              // copy a string literal verbatim
        const q = ch; buf += ch; i++;
        while (i < s.length && s[i] !== q) { buf += s[i]; i++; }
        buf += s[i] ?? '';
      } else if (ch === '(') { depth++; if (depth > 1) buf += ch; }
      else if (ch === ')') { depth--; if (depth === 0) { args.push(buf); i++; break; } else buf += ch; }
      else if (ch === ',' && depth === 1) { args.push(buf); buf = ''; }
      else buf += ch;
    }
    const parts = args.map(a => rewriteIfExpr(a.trim()));
    if (parts.length >= 3) return { text: `(${parts[0]} ? ${parts[1]} : ${parts[2]})`, end: i };
    if (parts.length === 2) return { text: `(${parts[0]} ? ${parts[1]} : undefined)`, end: i };
    return { text: `(${parts.join(',')})`, end: i };
  };
  let out = '', i = 0;
  while (i < expr.length) {
    const m = expr.slice(i).match(/^if\s*\(/);
    const prevOk = i === 0 || !/[a-zA-Z0-9_$]/.test(expr[i - 1]);
    if (m && prevOk) {
      const { text, end } = parseAt(expr, i + m[0].length - 1);
      out += text; i = end;
    } else { out += expr[i]; i++; }
  }
  return out;
}

function makeMapControl(mapControl, mapName) {
  const raw = String(mapControl ?? '').trim();
  // if(a, b, c) is rewritten to a ternary before anything else looks at it
  const expr = rewriteIfExpr(raw);
  if (!expr || expr === 'true') return () => true;
  if (expr === 'false') return () => false;

  const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
  // the message quotes what the designer actually typed, not the rewrite
  const warn = (what, msg) =>
    console.warn(`[sdMap] ${mapName || ''} condition "${raw}" ${what} — running the map:`, msg);

  // The condition arrives in the request body, so it is NEVER handed to new Function / eval
  // (that allowed any logged-in user to run OS commands). It is parsed into a tree by
  // parseCondExpr and evaluated against the row only: field names, literals, operators,
  // ?: and a whitelist of string methods.
  let ast;
  try { ast = parseCondExpr(expr); }
  catch (e) { warn('could not be compiled', e.message); return () => true; }

  let warned = false;
  return row => {
    try {
      const src = row || {};
      const scope = Object.create(null);
      const put = (o, onlyNew) => {
        for (const k of Object.keys(o)) {
          if (!IDENT.test(k) || k === '__hdr') continue;
          if (onlyNew && k in scope) continue;
          const v = o[k];
          if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) {
            // a Reference field reads as what the screen shows; "_name" keeps the id
            scope[k] = v.label ?? v.value ?? null;
            if (!(`_${k}` in o) && !(`_${k}` in scope)) scope[`_${k}`] = v.value;
          } else {
            scope[k] = v;
          }
        }
      };
      put(src, false);
      // a grid row carries its record's header as __hdr, so a grid map's condition can test
      // a header field (potype, stktype…); the row's own field always wins
      if (src.__hdr && typeof src.__hdr === 'object' && !Array.isArray(src.__hdr)) put(src.__hdr, true);
      return !!evalCondExpr(ast, scope);
    } catch (e) {
      if (!warned) { warned = true; warn('failed', e.message); }
      return true;
    }
  };
}

/**
 * Safe expression parser for sdMap conditions — no access to JS globals or prototypes.
 * Grammar: ternary → or → and → equality → relational → additive → multiplicative → unary → postfix → primary
 * Postfix allows `.length` and calls to the string methods in COND_METHODS only.
 */
const COND_METHODS = new Set(['toUpperCase', 'toLowerCase', 'trim', 'includes', 'startsWith', 'endsWith', 'indexOf', 'substring', 'slice']);
function parseCondExpr(src) {
  const toks = [];
  const re = /\s*(?:(\d+(?:\.\d+)?)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|([A-Za-z_$][A-Za-z0-9_$]*)|(===|!==|==|!=|<=|>=|&&|\|\||[-+*/%<>!?:().,]))/y;
  let pos = 0;
  while (pos < src.length) {
    if (/^\s*$/.test(src.slice(pos))) break;
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) throw new Error(`unexpected character at ${pos}: "${src.slice(pos, pos + 10)}"`);
    pos = re.lastIndex;
    if (m[1] !== undefined) toks.push({ t: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) toks.push({ t: 'str', v: m[2].slice(1, -1).replace(/\\(.)/g, '$1') });
    else if (m[3] !== undefined) toks.push({ t: 'id', v: m[3] });
    else toks.push({ t: 'op', v: m[4] });
  }
  let i = 0;
  const peek = () => toks[i];
  const isOp = (...ops) => toks[i] && toks[i].t === 'op' && ops.includes(toks[i].v);
  const expect = (op) => { if (!isOp(op)) throw new Error(`expected "${op}"`); i++; };
  const bin = (next, ops) => () => {
    let left = next();
    while (isOp(...ops)) { const op = toks[i++].v; left = { k: 'bin', op, left, right: next() }; }
    return left;
  };
  const primary = () => {
    const tk = toks[i++];
    if (!tk) throw new Error('unexpected end of expression');
    if (tk.t === 'num' || tk.t === 'str') return { k: 'lit', v: tk.v };
    if (tk.t === 'id') {
      if (tk.v === 'true') return { k: 'lit', v: true };
      if (tk.v === 'false') return { k: 'lit', v: false };
      if (tk.v === 'null') return { k: 'lit', v: null };
      if (tk.v === 'undefined') return { k: 'lit', v: undefined };
      return { k: 'var', name: tk.v };
    }
    if (tk.t === 'op' && tk.v === '(') { const e = ternary(); expect(')'); return e; }
    throw new Error(`unexpected "${tk.v}"`);
  };
  const postfix = () => {
    let node = primary();
    while (isOp('.')) {
      i++;
      const name = toks[i++];
      if (!name || name.t !== 'id') throw new Error('expected a property name after "."');
      if (isOp('(')) {
        if (!COND_METHODS.has(name.v)) throw new Error(`method "${name.v}" is not allowed`);
        i++;
        const args = [];
        if (!isOp(')')) { do { args.push(ternary()); } while (isOp(',') && ++i); }
        expect(')');
        node = { k: 'call', obj: node, name: name.v, args };
      } else {
        if (name.v !== 'length') throw new Error(`property "${name.v}" is not allowed`);
        node = { k: 'len', obj: node };
      }
    }
    return node;
  };
  const unary = () => {
    if (isOp('!', '-', '+')) { const op = toks[i++].v; return { k: 'un', op, arg: unary() }; }
    return postfix();
  };
  const mul = bin(unary, ['*', '/', '%']);
  const add = bin(mul, ['+', '-']);
  const rel = bin(add, ['<', '<=', '>', '>=']);
  const eq  = bin(rel, ['==', '!=', '===', '!==']);
  const and = bin(eq, ['&&']);
  const or  = bin(and, ['||']);
  function ternary() {
    const cond = or();
    if (!isOp('?')) return cond;
    i++;
    const a = ternary(); expect(':');
    return { k: 'tern', cond, a, b: ternary() };
  }
  const ast = ternary();
  if (i < toks.length) throw new Error(`unexpected "${peek().v}"`);
  return ast;
}

function evalCondExpr(n, scope) {
  switch (n.k) {
    case 'lit': return n.v;
    case 'var': return Object.prototype.hasOwnProperty.call(scope, n.name) ? scope[n.name] : undefined;
    case 'tern': return evalCondExpr(n.cond, scope) ? evalCondExpr(n.a, scope) : evalCondExpr(n.b, scope);
    case 'un': {
      const v = evalCondExpr(n.arg, scope);
      return n.op === '!' ? !v : n.op === '-' ? -v : +v;
    }
    case 'len': { const o = evalCondExpr(n.obj, scope); return (typeof o === 'string' || Array.isArray(o)) ? o.length : undefined; }
    case 'call': {
      const o = evalCondExpr(n.obj, scope);
      if (o == null) return undefined;
      const s = String(o);
      return String.prototype[n.name].apply(s, n.args.map(a => evalCondExpr(a, scope)));
    }
    case 'bin': {
      if (n.op === '&&') return evalCondExpr(n.left, scope) && evalCondExpr(n.right, scope);
      if (n.op === '||') return evalCondExpr(n.left, scope) || evalCondExpr(n.right, scope);
      const l = evalCondExpr(n.left, scope), r = evalCondExpr(n.right, scope);
      switch (n.op) {
        /* eslint-disable eqeqeq */
        case '==': return l == r;   case '!=': return l != r;
        case '===': return l === r; case '!==': return l !== r;
        case '<': return l < r;     case '<=': return l <= r;
        case '>': return l > r;     case '>=': return l >= r;
        case '+': return l + r;     case '-': return l - r;
        case '*': return l * r;     case '/': return l / r;   case '%': return l % r;
      }
    }
  }
  throw new Error('bad expression node');
}

async function executeSDMapInTx(sourceApp, maps, rows, oldRows, operation, extClient = null) {
  if (!Array.isArray(maps) || !maps.length) return;

  const unwrap = v => (v && typeof v === 'object' && 'value' in v) ? v.value : v;
  const perMap = a => Array.isArray(a) && a.length === maps.length && a.every(x => x == null || Array.isArray(x));
  const rowsPM = perMap(rows), oldPM = perMap(oldRows);

  for (let mapIndex = 0; mapIndex < maps.length; mapIndex++) {
    const map = maps[mapIndex];
    const mapRows    = ((rowsPM ? rows[mapIndex]    : rows)    || []).filter(r => r && typeof r === 'object');
    const mapOldRows = ((oldPM  ? oldRows[mapIndex] : oldRows) || []).filter(r => r && typeof r === 'object');
    if (!mapRows.length && !mapOldRows.length) continue;
    const { targetTableName, targetMapField, sourceMapField, mapControl, fields = [] } = map;
    const targetApp = (map.appName || '').trim() || sourceApp;

    if (!targetApp || !targetTableName || !targetMapField || !sourceMapField || !fields.length) continue;
    const allow = makeMapControl(mapControl, map.name);

    // Build deltas: { fkValue: { targetField: { type, newSum, oldSum } } }
    const deltas = {};
    for (const row of mapRows) {
      if (!allow(row)) continue;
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
    if (operation === 'update' || operation === 'delete') {
      for (const row of mapOldRows) {
        // the OLD row is tested with its own values, so a row that used to pass
        // the condition still has its old contribution taken back out
        if (!allow(row)) continue;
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

    // Connect to target (may differ from source for cross-app maps).
    // extClient (same app only): run inside the caller's transaction (cancel / delete) —
    // no own BEGIN / COMMIT, so a failure rolls the whole cancel / delete back.
    const useExt = !!extClient && targetApp === sourceApp;
    const cfg    = resolveApp(targetApp);
    const txClient = useExt ? extClient : await getPool(targetApp).connect();
    try {
      if (!useExt) {
        await txClient.query('SET search_path TO "' + cfg.schemaName + '", public');
        await txClient.query('BEGIN');
      }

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

      if (!useExt) await txClient.query('COMMIT');
      console.log('[sdMap] map "' + map.name + '" ' + (useExt ? 'applied' : 'committed') + ' (' + operation + ')');

    } catch (err) {
      if (!useExt) await txClient.query('ROLLBACK').catch(() => {});
      // Re-throw so the calling form save transaction also rolls back
      throw new Error('[sdMap:' + map.name + '] ' + err.message);
    } finally {
      if (!useExt) txClient.release();
    }
  }
}

/**
 * Cancel / Delete: take back what this record's maps (sdMap) added — reads the record's SAVED
 * header + grid rows and runs every map as 'delete' (add → minus, less → plus, replace → 0),
 * the same arithmetic a map uses on update. Same-app maps run inside `client`'s transaction.
 */
async function reverseMapsForRecord(app, formName, id, client) {
  const df = JSON.parse((await client.query('SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [String(formName).trim()])).rows[0]?.datafile || '{}');
  const maps = Array.isArray(df.sdMap) ? df.sdMap : [];
  if (!maps.length) return 0;
  const docs = df.documents || [];
  const { tableName, pkCol } = await getMasterTablePK(app, formName);
  // per map: ALL rows of its source DC (grid) or [header] — same grouping as a save
  const gridCache = new Map();
  let header;                                   // undefined = not read yet
  const oldRows = [];
  for (const map of maps) {
    const doc = docs.find(d => d.name === map.sourceDcName);
    if (!doc) { oldRows.push([]); continue; }
    if (doc.asGrid) {
      if (!gridCache.has(doc.tableName)) {
        const g = (await client.query(`SELECT * FROM "${doc.tableName}" WHERE "${tableName}id" = $1`, [id])).rows;
        // header for the map Condition (see makeMapControl) — read only when a map has one
        if (header === undefined && maps.some(m => String(m.mapControl ?? '').trim() && String(m.mapControl).trim() !== 'true'))
          header = (await client.query(`SELECT * FROM "${tableName}" WHERE "${pkCol}" = $1`, [id])).rows[0] || null;
        gridCache.set(doc.tableName, header ? g.map(r => ({ ...r, __hdr: header })) : g);
      }
      oldRows.push(gridCache.get(doc.tableName));
    } else {
      if (header === undefined) header = (await client.query(`SELECT * FROM "${tableName}" WHERE "${pkCol}" = $1`, [id])).rows[0] || null;
      oldRows.push(header ? [header] : []);
    }
  }
  if (!oldRows.some(r => r.length)) return 0;
  await executeSDMapInTx(app, maps, maps.map(() => []), oldRows, 'delete', client);
  return maps.length;
}

/** Record who created / last changed a record (master table's createdby/createdon,
 *  updateby/updateon), inside the save transaction. A table without these columns is skipped. */
async function stampRecord(client, app, tableName, pkCol, id, username, isNew) {
  if (!username || id === undefined || id === null) return
  const ora = resolveDbType(app) === 'oracle'
  const sql = ora
    ? (isNew ? `UPDATE "${tableName}" SET createdby = :b1, createdon = SYSDATE, updateby = :b2, updateon = SYSDATE WHERE "${pkCol}" = :b3`
             : `UPDATE "${tableName}" SET updateby = :b1, updateon = SYSDATE WHERE "${pkCol}" = :b2`)
    : (isNew ? `UPDATE "${tableName}" SET createdby = $1, createdon = NOW(), updateby = $1, updateon = NOW() WHERE "${pkCol}" = $2`
             : `UPDATE "${tableName}" SET updateby = $1, updateon = NOW() WHERE "${pkCol}" = $2`)
  const u = String(username).slice(0, 60)
  if (ora) { await client.query(sql, isNew ? [u, u, id] : [u, id]).catch(() => {}); return }
  await client.query('SAVEPOINT css_stamp')
  try { await client.query(sql, [u, id]); await client.query('RELEASE SAVEPOINT css_stamp') }
  catch { await client.query('ROLLBACK TO SAVEPOINT css_stamp') }
}

// ── Extra header tables ──────────────────────────────────────────────────────
// A header DC (asGrid false) may keep its fields in a table other than the master's
// (einve: dc1/dc6/dc9 → invmas, dc4 → shipdet). That table is a 1:1 extension of the
// master row: its own PK column (<table>id) holds the MASTER record id, so no extra
// link column is needed. Returns [{ table, fields:Set(lowercase names) }].
async function extraHeaderTables(app, formName, masterTable, q) {
  let df = {};
  try {
    const r = await (q || ((s, p) => appQuery(app, s, p)))('SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [String(formName).trim()]);
    const raw = r.rows[0]?.datafile ?? r.rows[0]?.DATAFILE;
    df = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
  } catch (e) { console.warn('[extraHeader] scheme read:', e.message); return []; }
  const byTable = new Map();
  for (const d of df.documents || []) {
    if (!d || d.asGrid || d.asPopGrid) continue;
    const t = String(d.tableName || '').trim();
    if (!t || t.toLowerCase() === String(masterTable).toLowerCase()) continue;
    if (!byTable.has(t)) byTable.set(t, new Set());
    for (const f of d.fields || []) {
      if (f?.name && f.saveControl !== false && f.name !== 'recid') byTable.get(t).add(String(f.name).toLowerCase());
    }
  }
  return [...byTable].filter(([, f]) => f.size).map(([table, fields]) => ({ table, fields }));
}

/** Insert / update the extra header tables of a record (inside the save transaction). */
async function saveExtraHeaderTables(app, client, formName, masterTable, id, data, isNew, schemaFields, user) {
  const extras = await extraHeaderTables(app, formName, masterTable, (s, p) => client.query(s, p));
  if (!extras.length) return;
  const dbt = (resolveApp(app).dbtype || 'postgres').toLowerCase();
  const now = dbt === 'oracle' ? 'SYSDATE' : 'NOW()';
  const pii = new Set((schemaFields || []).filter(f => (f.isPII === true || f.isPII === 'true') && !(f.isReference && f.sql?.sourceTable)).map(f => String(f.name).toLowerCase()));
  const img = new Set((schemaFields || []).filter(f => f.modeOfEntry === 'Image').map(f => String(f.name).toLowerCase()));
  const dataKey = new Map(Object.keys(data).filter(k => !Array.isArray(data[k])).map(k => [k.toLowerCase(), k]));
  for (const { table, fields } of extras) {
    const phys = await getPhysicalColumns(app, table);
    if (!phys.size) { console.warn(`[extraHeader] table "${table}" does not exist — save the form in css-dev first`); continue; }
    const pk = `${table}id`;
    const SKIP = new Set([pk, 'recid', 'tsid', 'createdon', 'updateon', 'createdby', 'updateby', 'username']);
    const cols = [...fields].filter(c => dataKey.has(c) && phys.has(c) && !SKIP.has(c) && !img.has(c));
    const vals = cols.map(c => {
      const raw = data[dataKey.get(c)] ?? null;
      if (pii.has(c) && raw !== null && raw !== '') return encryptPII(String(raw));
      const t = phys.types?.get(c);
      return t ? coerceForColumn(raw, t, dbt) : raw;
    });
    const exists = !isNew && (await client.query(`SELECT 1 FROM "${table}" WHERE "${pk}" = $1`, [id])).rows.length > 0;
    if (exists) {
      const set = cols.map((c, i) => `"${c}" = $${i + 2}`);
      const p = [id, ...vals];
      if (phys.has('updateby')) { p.push(String(user || '').slice(0, 60)); set.push(`updateby = $${p.length}`); }
      if (phys.has('updateon')) set.push(`updateon = ${now}`);
      if (!set.length) continue;
      await client.query(`UPDATE "${table}" SET ${set.join(', ')} WHERE "${pk}" = $1`, p);
      console.log(`[extraHeader] UPDATE ${table} ${pk}=${id} (${cols.length} field(s))`);
    } else {
      // nothing entered in this DC (e.g. it is hidden) → no row; it is created on the first save with values
      if (!vals.some(v => v !== null && v !== undefined && v !== '')) continue;
      const names = [`"${pk}"`, ...cols.map(c => `"${c}"`)], p = [id, ...vals];
      const ph = p.map((_, i) => `$${i + 1}`);
      if (phys.has('tsid')) { p.push(String(formName).trim().slice(0, 6)); names.push('"tsid"'); ph.push(`$${p.length}`); }
      const u = String(user || '').slice(0, 60);
      for (const c of ['username', 'createdby', 'updateby']) if (phys.has(c)) { p.push(c === 'username' ? u.slice(0, 25) : u); names.push(c); ph.push(`$${p.length}`); }
      for (const c of ['createdon', 'updateon']) if (phys.has(c)) { names.push(c); ph.push(now); }
      await client.query(`INSERT INTO "${table}" (${names.join(', ')}) VALUES (${ph.join(', ')})`, p);
      console.log(`[extraHeader] INSERT ${table} ${pk}=${id} (${cols.length} field(s))`);
    }
  }
}

// ── POST /api/app-users/:app/form/:name — create master + grid rows ───────────
router.post('/:app/form/:name', async (req, res, next) => {
  const { app, name } = req.params;
  const { data = {} } = req.body;
  // partitioned form: create the partition for a new value BEFORE the transaction (DDL locks the parent)
  await preparePartitions(app, name, data).catch(e => console.warn('[partition]', e.message));
  const client = await getClient(app);
  // Declare physCols outside try so the catch block can access it for error enrichment
  let physCols;
  try {
    await client.query('BEGIN');

    const { tableName, pkCol } = await getMasterTablePK(app, name);
    physCols = await getPhysicalColumns(app, tableName);
    physCols.dbtype = (resolveApp(app).dbtype || 'postgres').toLowerCase();

    // tsid is always set server-side to the form name — never trust the client value
    // Image-mode fields (base64 data-URLs) go into the INSERT as a short placeholder — varchar(255) would
    // overflow, and leaving the column out breaks a required (NOT NULL) image column. The file is saved to
    // disk after the INSERT and its path written back via a separate UPDATE.
    const schemaFields = await getSchemaFields(app, name);
    const imageFieldNames = new Set(
      schemaFields.filter(f => f.modeOfEntry === 'Image').map(f => f.name.toLowerCase())
    );
    // Build PII field name set for encryption
    // Reference (Select) fields hold a BIGINT FK id — never widen/encrypt them (breaks the FK constraint)
    const piiFieldNames = new Set(
      schemaFields.filter(f => (f.isPII === true || f.isPII === 'true') && !(f.isReference && f.sql?.sourceTable)).map(f => f.name.toLowerCase())
    );

    // Auto-widen PII columns to VARCHAR(100) so encrypted strings (56-80 chars) can be stored.
    // Applies to ALL PII fields whose current column is narrower than 100 chars
    // (numeric columns are also converted to VARCHAR since ENC:... is a string).
    if (piiFieldNames.size && process.env.DB_ENCRYPT_KEY && process.env.DB_ENCRYPT_KEY.length >= 64) {
      for (const piiCol of piiFieldNames) {
        const colType = (physCols.types?.get(piiCol) || '').toLowerCase()
        // Skip if already wide enough varchar/text
        const isWideEnough = /^(text|clob|nclob)$/.test(colType) ||
          (/^(varchar|character varying|nvarchar|varchar2|char)/.test(colType) &&
           parseInt((colType.match(/\d+/) || ['0'])[0], 10) >= 100)
        if (isWideEnough) continue
        try {
          const dbt = physCols.dbtype
          let alterSql
          if (dbt === 'oracle') {
            alterSql = `ALTER TABLE "${tableName}" MODIFY "${piiCol}" VARCHAR2(100)`
          } else if (dbt === 'mssql') {
            alterSql = `ALTER TABLE "${tableName}" ALTER COLUMN "${piiCol}" NVARCHAR(100)`
          } else {
            alterSql = `ALTER TABLE "${tableName}" ALTER COLUMN "${piiCol}" TYPE VARCHAR(100) USING "${piiCol}"::TEXT`
          }
          const _sp = dbt !== 'oracle' && dbt !== 'mssql'
          if (_sp) await client.query('SAVEPOINT css_pii_widen')
          try { await client.query(alterSql); if (_sp) await client.query('RELEASE SAVEPOINT css_pii_widen') }
          catch (e) { if (_sp) await client.query('ROLLBACK TO SAVEPOINT css_pii_widen'); throw e }
          physCols.types?.set(piiCol, 'varchar(100)')
          console.log(`[PII] Auto-widened ${tableName}.${piiCol} (was ${colType || 'unknown'}) → VARCHAR(100)`)
        } catch (alterErr) {
          console.warn(`[PII] Could not widen ${tableName}.${piiCol}:`, alterErr.message)
        }
      }
    }

    const SKIP = new Set([pkCol, 'recid', 'tsid', 'createdon', 'updateon', 'createdby', 'updateby', 'username']);
    const scalarCols = Object.keys(data).filter(k =>
      !Array.isArray(data[k]) &&
      physCols.has(k.toLowerCase()) &&
      !SKIP.has(k.toLowerCase()) &&
      data[k] !== undefined
    );

    if (!scalarCols.length && imageFieldNames.size === 0) {
      await client.query('ROLLBACK');
      // released in finally (a second release crashes the pool)
      return res.status(400).json({ status: false, error: { errMessage: 'No saveable fields found in payload.' } });
    }

    const colValues = scalarCols.map(c => {
      // new image (base64): placeholder until processImageFields below writes its file path
      if (imageFieldNames.has(c.toLowerCase()) && getImageInfo(data[c]).sourceType === 'data-url') return '_pending_';
      const raw      = data[c] ?? null;
      const dataType = physCols.types?.get(c.toLowerCase());
      // For PII fields: encrypt as string (column already widened to VARCHAR above if needed)
      if (piiFieldNames.has(c.toLowerCase())) return encryptPII(String(raw ?? ''))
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
    // header DCs kept in another table (1:1 with the master row)
    await saveExtraHeaderTables(app, client, name, tableName, id, data, true, schemaFields, user);

    // ── sdPost: all posts run atomically — any failure rolls back EVERYTHING ────
    // executeSDPostsInTx manages cross-app clients; same-app posts reuse `client`
    // (the source transaction) so a trigger RAISE EXCEPTION in ANY post rolls back
    // the main record, all previous posts, and all cross-app posts together.
    const schema = JSON.parse((await appQuery(app, 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [name.trim()])
      .then(r => r.rows[0]?.datafile)) || '{}');
    const sdPosts = _trimSdPost(schema.sdPost);
    if (sdPosts.length) {
      // Re-fetch saved grid rows with their REAL PKs using the SAME transaction client.
      const savedData = { ...data, recid: id, id };
      const { rows: gridDocRows } = await client.query(
        'SELECT name, tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true', [name.trim()]
      );
      const gridDocsList = _gridDocsOf(schema, gridDocRows);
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

    await stampRecord(client, app, tableName, pkCol, id, req.user?.username, true);
    await client.query('COMMIT');
    res.status(201).json({ status: true, data: { id, recid: id }, error: null });
  } catch (err) {
    await client.query('ROLLBACK');

    // For error code 22001 (string_data_right_truncation), PostgreSQL does not
    // populate err.column. Identify the offending field by checking each column
    // value length against the DB column's character varying limit.
    let enrichedMessage = err.message;
    if (err.code === '25P02' && client.__firstErr) {
      const fe = client.__firstErr;
      enrichedMessage = `${fe.message} [earlier failed statement: ${fe.sql}]`;
      console.error('[form save] first error in the aborted transaction:', fe);
    }
    if (err.code === '22001') {
      const which = await describeTooLongField(app, physCols, data)
      if (which) enrichedMessage = `${which} ${err.message}`
    }

    console.error('[POST form/:name]', enrichedMessage, { detail: err.detail, hint: err.hint, where: err.where, column: err.column, table: err.table, code: err.code });
    if (err && err.stack) console.error(err.stack.split('\n').slice(0,6).join('\n'));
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
      // released in finally (a second release crashes the pool)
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
  // partitioned form: create the partition for a (possibly changed) value BEFORE the transaction
  await preparePartitions(app, name, data).catch(e => console.warn('[partition]', e.message));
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
      // released in finally (a second release crashes the pool)
      return res.status(400).json({ status: false, error: { errMessage: 'recid is required for update.' } });
    }

    // Process Image-mode fields: base64 data-URL → save to disk → replace with path
    const putSchemaFields = await getSchemaFields(app, name);
    processImageFields(data, putSchemaFields, app, name, recid);
    // Build PII field name set for encryption on update
    const putPiiFieldNames = new Set(
      putSchemaFields.filter(f => (f.isPII === true || f.isPII === 'true') && !(f.isReference && f.sql?.sourceTable)).map(f => f.name.toLowerCase())
    );

    // Auto-widen PII columns to VARCHAR(100) so encrypted strings can be stored
    if (putPiiFieldNames.size && process.env.DB_ENCRYPT_KEY && process.env.DB_ENCRYPT_KEY.length >= 64) {
      for (const piiCol of putPiiFieldNames) {
        const colType = (physCols.types?.get(piiCol) || '').toLowerCase()
        const isWideEnough = /^(text|clob|nclob)$/.test(colType) ||
          (/^(varchar|character varying|nvarchar|varchar2|char)/.test(colType) &&
           parseInt((colType.match(/\d+/) || ['0'])[0], 10) >= 100)
        if (isWideEnough) continue
        try {
          const dbt = physCols.dbtype
          let alterSql
          if (dbt === 'oracle') {
            alterSql = `ALTER TABLE "${tableName}" MODIFY "${piiCol}" VARCHAR2(100)`
          } else if (dbt === 'mssql') {
            alterSql = `ALTER TABLE "${tableName}" ALTER COLUMN "${piiCol}" NVARCHAR(100)`
          } else {
            alterSql = `ALTER TABLE "${tableName}" ALTER COLUMN "${piiCol}" TYPE VARCHAR(100) USING "${piiCol}"::TEXT`
          }
          const _sp = dbt !== 'oracle' && dbt !== 'mssql'
          if (_sp) await client.query('SAVEPOINT css_pii_widen')
          try { await client.query(alterSql); if (_sp) await client.query('RELEASE SAVEPOINT css_pii_widen') }
          catch (e) { if (_sp) await client.query('ROLLBACK TO SAVEPOINT css_pii_widen'); throw e }
          physCols.types?.set(piiCol, 'varchar(100)')
          console.log(`[PII] Auto-widened ${tableName}.${piiCol} (was ${colType || 'unknown'}) → VARCHAR(100)`)
        } catch (alterErr) {
          console.warn(`[PII] Could not widen ${tableName}.${piiCol}:`, alterErr.message)
        }
      }
    }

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
      // released in finally (a second release crashes the pool)
      return res.status(400).json({ status: false, error: { errMessage: 'No saveable fields found in payload.' } });
    }

    const user       = req.user?.username || req.user?.email || 'user';
    const setClauses = scalarCols.map((c, i) => '"' + c + '" = $' + (i + 1)).join(', ');
    const colValues  = scalarCols.map(c => {
      const raw      = data[c] ?? null;
      const dataType = physCols.types?.get(c.toLowerCase());
      // For PII fields: encrypt as string (column already widened to VARCHAR above if needed)
      if (putPiiFieldNames.has(c.toLowerCase())) return encryptPII(String(raw ?? ''))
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
      // released in finally (a second release crashes the pool)
      return res.status(404).json({ status: false, error: { errMessage: 'Record not found.' } });
    }

    // ── Fetch original record BEFORE grid update (needed for sdPost deletedList) ─
    const schemaPut = JSON.parse((await appQuery(app, 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [name.trim()])
      .then(r => r.rows[0]?.datafile)) || '{}');
    const sdPostsPut = _trimSdPost(schemaPut.sdPost);

    // Fetch original grid rows for each grid DC (to compute deleted rows after update)
    let originalGridData = {};
    if (sdPostsPut.length) {
      const { rows: gridDocRowsPut } = await appQuery(app,
        'SELECT name, tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true', [name.trim()]
      );
      const gridDocsPut = _gridDocsOf(schemaPut, gridDocRowsPut);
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
    // header DCs kept in another table (1:1 with the master row) — row is created if missing
    await saveExtraHeaderTables(app, client, name, tableName, recid, data, false, putSchemaFields, req.user?.username || req.user?.email || 'user');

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

    await stampRecord(client, app, tableName, pkCol, recid, req.user?.username, false);
    await client.query('COMMIT');
    res.json({ status: true, data: { id: recid, recid }, error: null });
  } catch (err) {
    await client.query('ROLLBACK');

    let enrichedMessage = err.message;
    if (err.code === '25P02' && client.__firstErr) {
      const fe = client.__firstErr;
      enrichedMessage = `${fe.message} [earlier failed statement: ${fe.sql}]`;
      console.error('[form save] first error in the aborted transaction:', fe);
    }
    if (err.code === '22001') {
      const which = await describeTooLongField(app, physCols, data)
      if (which) enrichedMessage = `${which} ${err.message}`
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
    if (err && err.stack) console.error(err.stack.split('\n').slice(0,6).join('\n'));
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
// ── Convert an existing form's tables to partitioned tables (css-dev → Table Partition) ──
// GET  /:app/form/:name/partition-status   — what a conversion would do / what blocks it
// POST /:app/form/:name/partition-convert  { mode: 'drop' | 'rename' }
//   drop   : only when every form table is empty — old tables dropped, new partitioned tables created
//   rename : old tables kept as <table>_bak_<stamp>, new partitioned tables created, rows copied
// Everything runs in ONE transaction (PostgreSQL DDL is transactional): all or nothing.
// Defined before GET /:app/form/:name/:id so "partition-status" is not taken as an :id.
async function _partitionPlan(app, name) {
  const r = await appQuery(app, 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [name])
  if (!r.rows?.length) return { error: `Form "${name}" not found.` }
  const df = JSON.parse(r.rows[0].datafile || '{}')
  const p = df.partition || {}
  const docs = df.documents || []
  const master = docs.find(d => !d.asGrid) || docs[0]
  if (!p.enabled || !p.field) return { error: 'Switch on Table Partition, choose the partition field and SAVE the form first.' }
  const mf = (master?.fields || []).find(f => f.name === p.field)
  if (!mf) return { error: `Partition field "${p.field}" is not a field of ${master?.name || 'dc1'}.` }
  const method = p.method === 'range' ? 'range' : 'list'
  if (method === 'range' && !['date', 'datetime'].includes(String(mf.fieldType))) return { error: 'Range partition needs a date field.' }
  const tables = [], seen = new Set()
  for (const d of [master, ...docs.filter(x => x !== master)]) {
    if (!d?.tableName || seen.has(d.tableName)) continue
    if (d !== master && !d.asGrid) continue
    seen.add(d.tableName)
    tables.push({ table: d.tableName, dc: d.name, isMaster: d === master, pcol: d === master ? p.field : `${p.field}${d.name}` })
  }
  return { info: { field: p.field, method, interval: p.interval === 'year' ? 'year' : 'month' }, masterTable: master.tableName, tables }
}
async function _partitionStatus(app, name) {
  if (!['postgres', 'postgresql'].includes(String(resolveDbType(app) || 'postgres'))) return { error: 'Table partition is available for PostgreSQL applications only.' }
  const plan = await _partitionPlan(app, name)
  if (plan.error) return plan
  const { info, masterTable, tables } = plan
  const formTables = new Set(tables.map(t => t.table))
  const out = []
  for (const t of tables) {
    const kind = await appQuery(app, `SELECT c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relname = $1`, [t.table]).then(r => r.rows?.[0]?.relkind ?? null)
    const row = { ...t, exists: !!kind, partitioned: kind === 'p', rows: 0, views: [], externalFks: [] }
    if (kind) {
      row.rows = Number((await appQuery(app, `SELECT count(*) AS n FROM "${t.table}"`)).rows[0].n)
      row.views = (await appQuery(app,
        `SELECT DISTINCT v.relname FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid JOIN pg_class v ON v.oid = rw.ev_class
           JOIN pg_class tb ON tb.oid = d.refobjid JOIN pg_namespace n ON n.oid = tb.relnamespace
          WHERE n.nspname = current_schema() AND tb.relname = $1 AND v.relname <> tb.relname ORDER BY 1`, [t.table])).rows.map(r => r.relname)
      row.externalFks = (await appQuery(app,
        `SELECT c.conrelid::regclass::text AS from_table, c.conname FROM pg_constraint c
           JOIN pg_class tb ON tb.oid = c.confrelid JOIN pg_namespace n ON n.oid = tb.relnamespace
          WHERE c.contype = 'f' AND c.conparentid = 0 AND n.nspname = current_schema() AND tb.relname = $1`, [t.table])).rows
        .filter(r => !formTables.has(String(r.from_table).replace(/"/g, '')))
      if (t.isMaster) row.emptyPartitionValues = Number((await appQuery(app, `SELECT count(*) AS n FROM "${t.table}" WHERE "${info.field}" IS NULL`)).rows[0].n)
      else if (tables[0].exists !== false) {
        row.orphanRows = Number((await appQuery(app,
          `SELECT count(*) AS n FROM "${t.table}" g WHERE NOT EXISTS (SELECT 1 FROM "${masterTable}" m WHERE m."${masterTable}id" = g."${masterTable}id")`)
          .catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n)
      }
    }
    out.push(row)
  }
  const master = out[0]
  const totalRows = out.reduce((a, t) => a + t.rows, 0)
  const blockers = []
  if (!master?.exists) blockers.push('The form tables do not exist yet — just save the form (new tables are created partitioned).')
  if (master?.partitioned) blockers.push('The tables are already partitioned.')
  for (const t of out) if (t.exists && !t.partitioned && t.views.length) blockers.push(`${t.table} is used by view(s) ${t.views.join(', ')} — drop them first and re-create them after the conversion.`)
  if (master?.emptyPartitionValues) blockers.push(`${master.emptyPartitionValues} record(s) of ${master.table} have an empty "${info.field}" — fill it first.`)
  return { info, masterTable, tables: out, totalRows, blockers, canDrop: !blockers.length && totalRows === 0, canRename: !blockers.length }
}

router.get('/:app/form/:name/partition-status', async (req, res, next) => {
  try {
    const st = await _partitionStatus(req.params.app, req.params.name.trim())
    if (st.error) return res.status(400).json({ status: false, message: st.error })
    res.json({ status: true, ...st })
  } catch (err) { next(err) }
})

router.post('/:app/form/:name/partition-convert', async (req, res, next) => {
  const { app } = req.params; const name = req.params.name.trim()
  const mode = req.body?.mode === 'drop' ? 'drop' : req.body?.mode === 'rename' ? 'rename' : null
  if (!mode) return res.status(400).json({ status: false, message: 'mode must be "drop" or "rename".' })
  // Build users only (checked on the server)
  const u = await appQuery(app, CSS_SQL.selectUser(resolveDbType(app)), [req.user?.username]).catch(() => null)
  if (String(u?.rows?.[0]?.build ?? u?.rows?.[0]?.BUILD ?? 'F').toUpperCase() !== 'T')
    return res.status(403).json({ status: false, message: 'Converting tables needs Build access.' })
  let client
  try {
    const st = await _partitionStatus(app, name)
    if (st.error) return res.status(400).json({ status: false, message: st.error })
    if (st.blockers.length) return res.status(400).json({ status: false, message: st.blockers.join(' '), blockers: st.blockers })
    if (mode === 'drop' && st.totalRows > 0)
      return res.status(400).json({ status: false, message: `Drop & recreate needs empty tables — the form tables hold ${st.totalRows} row(s). Use Rename & copy.` })

    const { info, masterTable, tables } = st
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12)   // yyyymmddhhmm
    const cut = (s, n = 63) => s.length <= n ? s : s.slice(0, n - 9) + '_' + require('crypto').createHash('md5').update(s).digest('hex').slice(0, 8)
    client = await getClient(app)
    const q = (sql, params) => client.query(sql, params)
    await q('BEGIN')

    // 0. FKs from OTHER tables into these tables: they cannot point at a partitioned table by id
    //    alone — removed (listed in the result)
    const removedFks = []
    for (const t of tables) for (const fk of t.externalFks) {
      await q(`ALTER TABLE ${fk.from_table} DROP CONSTRAINT "${fk.conname}"`); removedFks.push(`${fk.from_table}.${fk.conname}`)
    }

    // 1. old → backup name; its constraints / indexes renamed too (index names are schema-wide)
    const bak = new Map()
    const oldDefs = new Map()   // table → { uniques, fks, indexes } of the original
    for (const t of tables) {
      const b = cut(`${t.table}_bak_${stamp}`)
      const cons = (await q(`SELECT conname, contype, pg_get_constraintdef(oid) AS def, confrelid::regclass::text AS ref
                               FROM pg_constraint WHERE conrelid = $1::regclass`, [`"${t.table}"`])).rows
      const idx = (await q(`SELECT i.relname AS name, pg_get_indexdef(i.oid) AS def, x.indisunique AS uniq
                              FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
                             WHERE x.indrelid = $1::regclass AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = x.indexrelid)`, [`"${t.table}"`])).rows
      oldDefs.set(t.table, { cons, idx })
      await q(`ALTER TABLE "${t.table}" RENAME TO "${b}"`)
      for (const c of cons) await q(`ALTER TABLE "${b}" RENAME CONSTRAINT "${c.conname}" TO "${cut(c.conname + '_bak_' + stamp)}"`)
      for (const i of idx) await q(`ALTER INDEX "${i.name}" RENAME TO "${cut(i.name + '_bak_' + stamp)}"`)
      bak.set(t.table, b)
    }

    // 2. new partitioned tables — same columns / defaults as the original (+ <field><dc> on grids)
    const ptype = (await q(`SELECT format_type(a.atttypid, a.atttypmod) AS t FROM pg_attribute a
                              WHERE a.attrelid = $1::regclass AND a.attname = $2`, [`"${bak.get(masterTable)}"`, info.field])).rows[0]?.t || 'varchar(30)'
    const by = info.method === 'range' ? 'RANGE' : 'LIST'
    for (const t of tables) {
      const extra = t.isMaster ? '' : `, "${t.pcol}" ${ptype} NOT NULL`
      await q(`CREATE TABLE "${t.table}" (LIKE "${bak.get(t.table)}" INCLUDING DEFAULTS${extra}, PRIMARY KEY ("${t.table}id", "${t.pcol}")) PARTITION BY ${by} ("${t.pcol}")`)
      await q(`CREATE TABLE "${cut(t.table + '_pdefault')}" PARTITION OF "${t.table}" DEFAULT`)
    }

    // 3. partitions for the values already in the data (rename) — before copying, so rows land there
    const values = mode === 'rename'
      ? (await q(`SELECT DISTINCT "${info.field}" AS v FROM "${bak.get(masterTable)}" WHERE "${info.field}" IS NOT NULL`)).rows.map(r => r.v instanceof Date ? r.v.toISOString().slice(0, 10) : r.v)
      : []
    const made = new Set()
    for (const t of tables) for (const v of values) {
      const spec = partitionSpec(t.table, info, v)
      if (!spec || made.has(spec.pname)) continue
      made.add(spec.pname)
      await q(`CREATE TABLE "${spec.pname}" PARTITION OF "${t.table}" FOR VALUES ${spec.bound}`)
    }

    // 4. copy the rows (rename) — grid rows take the partition value from their header
    const copied = {}
    if (mode === 'rename') {
      for (const t of tables) {
        const cols = (await q(`SELECT a.attname FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [`"${bak.get(t.table)}"`])).rows.map(r => r.attname)
        const list = cols.map(c => `"${c}"`).join(', ')
        const r = t.isMaster
          ? await q(`INSERT INTO "${t.table}" (${list}) SELECT ${list} FROM "${bak.get(t.table)}"`)
          : await q(`INSERT INTO "${t.table}" (${list}, "${t.pcol}")
                     SELECT ${cols.map(c => `g."${c}"`).join(', ')}, m."${info.field}"
                       FROM "${bak.get(t.table)}" g JOIN "${bak.get(masterTable)}" m ON m."${masterTable}id" = g."${masterTable}id"`)
        copied[t.table] = { copied: r.rowCount, original: t.rows, skippedOrphans: t.isMaster ? 0 : (t.orphanRows || 0) }
      }
    }

    // 5. constraints / indexes of the original, adapted to the partition key
    const notes = []
    for (const t of tables) {
      const { cons, idx } = oldDefs.get(t.table)
      for (const c of cons.filter(c => c.contype === 'u')) {
        const cols = (c.def.match(/UNIQUE \((.*)\)/) || [])[1] || ''
        const withKey = cols.split(',').map(x => x.trim().replace(/"/g, '')).includes(t.pcol) ? cols : `${cols}, "${t.pcol}"`
        await q(`ALTER TABLE "${t.table}" ADD CONSTRAINT "${c.conname}" UNIQUE (${withKey})`)
      }
      for (const c of cons.filter(c => c.contype === 'f')) {
        const refTbl = String(c.ref).replace(/"/g, '')
        if ([...bak.values()].includes(refTbl) || bak.has(refTbl)) continue          // old grid → master link: re-made below
        await q(`ALTER TABLE "${t.table}" ADD CONSTRAINT "${c.conname}" ${c.def}`)
      }
      for (const i of idx) {
        if (i.uniq) { notes.push(`unique index ${i.name} on ${t.table} not re-created (must include "${t.pcol}")`); continue }
        const def = i.def.replace(/^CREATE INDEX \S+ ON (\S+\.)?"?[^"\s]+"? /, `CREATE INDEX "${i.name}" ON "${t.table}" `)
        await q(def).catch(e => notes.push(`index ${i.name}: ${e.message}`))
      }
      if (!t.isMaster) {
        const fkName = `CSS_FK_${t.table}_${masterTable}`.substring(0, 63)
        await q(`ALTER TABLE "${t.table}" ADD CONSTRAINT "${fkName}" FOREIGN KEY ("${masterTable}id", "${t.pcol}")
                   REFERENCES "${masterTable}" ("${masterTable}id", "${info.field}") ON UPDATE CASCADE`)
      }
    }

    // 6. drop mode: the (empty) originals go
    if (mode === 'drop') for (const t of [...tables].reverse()) await q(`DROP TABLE "${bak.get(t.table)}"`)

    await q('COMMIT')
    schemaCache.invalidateForm(app, name)
    for (const k of [..._relkindCache.keys()]) if (k.startsWith(`${app}|`)) _relkindCache.delete(k)
    for (const k of [..._formPartCache.keys()]) if (k.startsWith(`${app}|`)) _formPartCache.delete(k)
    for (const k of [..._partDone]) if (k.startsWith(`${app}|`)) _partDone.delete(k)
    logger.security('PARTITION_CONVERT', { username: req.user?.username, app, form: name, mode, tables: tables.map(t => t.table), copied, removedFks })
    res.json({ status: true, mode, tables: tables.map(t => t.table), backups: mode === 'rename' ? Object.fromEntries(bak) : {},
      partitions: [...made], copied, removedFks, notes })
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {})
    res.status(500).json({ status: false, message: `Conversion failed — nothing was changed: ${err.message}` })
  } finally {
    if (client) client.release()
  }
})

router.get('/:app/form/:name/:id', async (req, res, next) => {
  try {
    const { app, name, id } = req.params;
    const { tableName, pkCol } = await getMasterTablePK(app, name);

    const { rows } = await appQuery(app,
      `SELECT * FROM "${tableName}" WHERE "${pkCol}" = $1 LIMIT 1`,
      [id]
    );
    if (!rows[0]) return res.status(404).json({ status: false, error: { errMessage: 'Record not found.' } });

    // Decrypt PII fields before returning to client
    const getSchemaFieldsForGet = await getSchemaFields(app, name);
    const getPiiNames = new Set(
      getSchemaFieldsForGet.filter(f => f.isPII === true || f.isPII === 'true').map(f => f.name.toLowerCase())
    );

    // Also fetch related grid document rows
    const { rows: gridDocs } = await appQuery(app,
      `SELECT name, tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true`,
      [name.trim()]
    );
    const record = { ...rows[0] };
    // Apply decryption to PII fields
    for (const k of Object.keys(record)) {
      if (getPiiNames.has(k.toLowerCase())) record[k] = decryptPII(record[k])
    }
    for (const gd of gridDocs) {
      const gridTable = gd.tablename.trim();
      const fkCol     = `${tableName}id`;
      const { rows: gridRows } = await appQuery(app,
        `SELECT * FROM "${gridTable}" WHERE "${fkCol}" = $1 ORDER BY table_row NULLS LAST`,
        [id]
      ).catch(() => ({ rows: [] }));
      record[gridTable] = gridRows;
    }
    // header DCs kept in another table: its row shares the master id as its PK
    for (const { table, fields } of await extraHeaderTables(app, name, tableName)) {
      const { rows: xr } = await appQuery(app, `SELECT * FROM "${table}" WHERE "${table}id" = $1`, [id]).catch(() => ({ rows: [] }));
      const x = xr[0];
      for (const k of Object.keys(x || {})) {
        if (!fields.has(k.toLowerCase())) continue;
        record[k.toLowerCase()] = getPiiNames.has(k.toLowerCase()) ? decryptPII(x[k]) : x[k];
      }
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
        // Resolve all Select fields with SQL + sourceField (covers isReference=true/false)
        const selectFields = allFields.filter(f =>
          f.modeOfEntry === 'Select' && f.sql?.sql?.trim() && f.sql?.sourceField
        )
        console.log('[FK selectFields]', selectFields.map(f => f.name + '/' + (f.sql?.sourceField||'?')))
        // Helper to resolve a single FK value
        const resolveFK = async (sql, sourceField, raw, fd) => {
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
              // "select distinct * from (select id, name …)" leaves no column name in the outer
              // list — then the field's own column list (sql.fields: [id, label]) names the label
              const fdCols = (Array.isArray(fd?.sql?.fields) ? fd.sql.fields : []).map(c => String(c || '').trim()).filter(c => /^\w+$/.test(c))
              const labelCol = selCols.find(c => c.toUpperCase() !== sourceField.toUpperCase())
                ?? fdCols.find(c => c.toUpperCase() !== sourceField.toUpperCase())
                ?? selCols[0] ?? sourceField
              console.log('[FK param SQL labelCol]', sourceField, 'srcTbl=', srcTbl, 'labelCol=', labelCol)

              const inlineVal = typeof raw === 'number' || (typeof raw === 'string' && /^\d+$/.test(raw))
                ? Number(raw) : `'${String(raw).replace(/'/g, "''")}'`
              const lim2 = isOracle ? 'AND ROWNUM<=1' : 'LIMIT 1'
              // Prefer sourceTable from field schema — avoids wrong table from UNION ALL / subquery parsing
              const srcTblFinal = (fd.sql?.sourceTable?.trim()) || srcTbl
              if (!srcTblFinal) return null
              lookupSql = `SELECT ${sourceField},${labelCol} FROM ${srcTblFinal} WHERE ${sourceField}=${inlineVal} ${lim2}`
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

        // isRawFK: numeric value (any size) for isReference fields
        const isRawFK = (v, fd) => {
          if (v === null || v === undefined || v === '' || typeof v === 'object') return false
          if (typeof v === 'number') return true
          if (typeof v === 'string') {
            // 8+ digit = always FK (BigInt ID)
            if (/^\d{8,}$/.test(v.trim())) return true
            // Short numeric = only for isReference fields
            if (/^\d+$/.test(v.trim()) && fd?.isReference) return true
          }
          return false
        }

        // Resolve header fields
        for (const fd of selectFields) {
          const fieldName = String(fd.name || '').trim().toLowerCase()
          const sql = sqlTokens(String(fd.sql.sql || '').trim(), req)   // {username}_voucher_list → ravi_voucher_list
          const sourceField = String(fd.sql.sourceField || '').trim().toUpperCase()
          if (!fieldName || !sql || !sourceField) continue
          const raw = record[fieldName]
          const _isRaw = isRawFK(raw, fd)
          if (!_isRaw) continue
          try {
            const opt = await resolveFK(sql, sourceField, raw, fd)
            if (opt) record[fieldName] = opt
          } catch (e2) { console.warn('[FK resolve header]', fieldName, e2.message) }
        }

        // Resolve grid rows for all asGrid documents
        const gridDocs2 = (schema.documents || []).filter(d => d.asGrid)
        for (const gd of gridDocs2) {
          const gridFields = (gd.fields || []).filter(f =>
            f.modeOfEntry === 'Select' && f.sql?.sql?.trim() && f.sql?.sourceField
          )
          const gridTable = (gd.tableName || gd.name || '').trim().toLowerCase()
          const gridRows = record[gridTable]
          if (!gridFields.length) continue
          if (!Array.isArray(gridRows)) continue
          for (let ri = 0; ri < gridRows.length; ri++) {
            const row = { ...gridRows[ri] }
            for (const fd of gridFields) {
              const fieldName = String(fd.name || '').trim().toLowerCase()
              const sql = sqlTokens(String(fd.sql.sql || '').trim(), req)
              const sourceField = String(fd.sql.sourceField || '').trim().toUpperCase()
              if (!fieldName || !sql || !sourceField) continue
              const raw = row[fieldName]
              if (!isRawFK(raw, fd)) continue
              try {
                const opt = await resolveFK(sql, sourceField, raw, fd)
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

    // Table Partition filter (Form Properties → ListView / Search filter, e.g. login_finyear):
    // only when the field really is this form's partition field → PostgreSQL reads one partition
    const _pf = req.body?.partition;
    if (_pf && _pf.field && _pf.value !== undefined && _pf.value !== null && _pf.value !== '') {
      const _pi = await getFormPartition(app, name);
      if (_pi && _pi.field === _pf.field) {
        conditions.push(`"${_pi.field}" = $${idx++}`);
        values.push(_pf.value);
      }
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await appQuery(app,
      `SELECT * FROM "${tableName}" ${where} ORDER BY 1 DESC LIMIT 200`,
      values
    );

    // Mask PII fields in list results (DPDP Act — partial mask in list view)
    const findSchemaFields = await getSchemaFields(app, name);
    const findPiiNames = new Set(
      findSchemaFields.filter(f => f.isPII === true || f.isPII === 'true').map(f => f.name.toLowerCase())
    );
    const maskedRows = findPiiNames.size
      ? rows.map(row => {
          const r = { ...row }
          for (const k of Object.keys(r)) {
            if (!findPiiNames.has(k.toLowerCase())) continue
            const plain = decryptPII(r[k])          // decrypt first
            if (!plain) continue
            const s = String(plain)
            // Mask: show first 3 chars + stars + last 2 chars
            if (s.includes('@')) {
              // email: show first 3 of local part + *** + domain
              const [local, domain] = s.split('@')
              r[k] = local.slice(0, 3) + '***@' + (domain || '')
            } else if (s.length <= 4) {
              r[k] = '****'
            } else {
              r[k] = s.slice(0, 3) + '*'.repeat(Math.min(s.length - 5, 5)) + s.slice(-2)
            }
          }
          return r
        })
      : rows;

    res.json({ status: true, data: maskedRows });
  } catch (err) {
    console.error('[POST form/:name/find]', err.message);
    res.status(500).json({ status: false, error: { errMessage: err.message } });
  }
});

// ── DELETE /api/app-users/:app/form/:name/:id — delete record ─────────────────
// Deletes child grid rows first (FK constraint), then master — all in one transaction.
// ── POST /:app/form/:name/:id/cancel — Form Properties → Cancel ─────────────────
// Marks the record cancelled (cancel = 'T') instead of deleting it: header + grid rows, and every
// record it POSTED (found exactly like DELETE finds them, cascading through the targets' own posts).
// Same-app targets are cancelled in the same transaction; other apps right after it.
async function _postTargetIds(app, srcPage, id, tableName, post) {
  const targetApp = (post.appName || '').trim() || app, targetPage = post.targetPage
  if (!targetPage) return null
  const { tableName: tTbl, pkCol: tPk } = await getMasterTablePK(targetApp, targetPage)
  const tPhysCols = await getPhysicalColumns(targetApp, tTbl)
  const page = (post.sourcePage || srcPage).trim()
  let sourceIds = []
  if (post.basedOn && post.basedOn !== 'dc1') {
    const { rows } = await appQuery(app, 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [page])
    const basedOnDoc = (JSON.parse(rows[0]?.datafile || '{}').documents || []).find(d => d.name === post.basedOn)
    if (basedOnDoc) {
      const gridPk = basedOnDoc.tableName + 'id'
      const { rows: g } = await appQuery(app, `SELECT "${gridPk}" FROM "${basedOnDoc.tableName}" WHERE "${tableName}id" = $1`, [id])
      sourceIds = g.map(r => String(r[gridPk]))
    }
  } else sourceIds = [String(id)]
  const ids = []
  for (const sid of sourceIds) {
    let sql = `SELECT "${tPk}" FROM "${tTbl}" WHERE sourceid = $1`, vals = [sid]
    if (tPhysCols.has('sourcepage')) { sql += ' AND TRIM(sourcepage) = $2'; vals.push(page) }
    const { rows } = await appQuery(targetApp, sql, vals)
    for (const r of rows) ids.push(r[tPk])
  }
  return { targetApp, targetPage, ids }
}
async function cancelRecordTree(app, formName, id, client, user, out, later, depth = 0) {
  if (depth > 6) return
  const { tableName, pkCol } = await getMasterTablePK(app, formName)
  const r = await client.query(`UPDATE "${tableName}" SET cancel = 'T', updateby = $2, updateon = NOW()
                                 WHERE "${pkCol}" = $1 AND COALESCE(cancel, 'F') <> 'T'`, [id, user])
  if (!r.rowCount) return
  const { rows: gridDocs } = await client.query(`SELECT tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true`, [formName.trim()])
  // grid tables normally have no cancel column — mark their rows only where it exists
  for (const gd of gridDocs) {
    const gt = gd.tablename.trim()
    if ((await getPhysicalColumns(app, gt)).has('cancel')) await client.query(`UPDATE "${gt}" SET cancel = 'T' WHERE "${tableName}id" = $1`, [id])
  }
  out.push({ app, form: formName, id: String(id) })
  const df = JSON.parse((await appQuery(app, 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [formName.trim()]).then(x => x.rows[0]?.datafile)) || '{}')
  const _cPosts = _trimSdPost(df.sdPost)
  await _applyDynamicPostAppsFromDb(app, _cPosts, tableName, pkCol, id, client)
  for (const post of _cPosts) {
    try {
      const t = await _postTargetIds(app, formName, id, tableName, post)
      if (!t) continue
      for (const tId of t.ids) {
        if (t.targetApp === app) await cancelRecordTree(app, t.targetPage, tId, client, user, out, later, depth + 1)
        else later.push(t.targetApp, t.targetPage, tId)
      }
    } catch (e) { console.error(`[cancel post ${post.postName}]`, e.message) }
  }
}

router.post('/:app/form/:name/:id/cancel', async (req, res, next) => {
  const { app, name, id } = req.params
  const user = req.user?.username || req.user?.email || 'user'
  let client
  try {
    const df = JSON.parse((await appQuery(app, 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [name.trim()]).then(x => x.rows[0]?.datafile)) || '{}')
    if (!df.allowCancel) return res.status(403).json({ status: false, error: { errMessage: 'Cancel is not enabled for this form.' } })
    const { tableName, pkCol } = await getMasterTablePK(app, name)
    const cur = await appQuery(app, `SELECT cancel FROM "${tableName}" WHERE "${pkCol}" = $1`, [id])
    if (!cur.rows.length) return res.status(404).json({ status: false, error: { errMessage: 'Record not found.' } })
    if (String(cur.rows[0].cancel ?? 'F').toUpperCase() === 'T') return res.status(409).json({ status: false, error: { errMessage: 'This record is already cancelled.' } })
    client = await getClient(app)
    await client.query('BEGIN')
    const out = [], later = []
    await cancelRecordTree(app, name.trim(), id, client, user, out, later)
    // what this record's maps added to other tables is taken back, in the same transaction
    await reverseMapsForRecord(app, name.trim(), id, client)
    await client.query('COMMIT')
    // posts into OTHER apps: their own transaction each (like DELETE) — logged, never undo the cancel
    for (let i = 0; i < later.length; i += 3) {
      const [tApp, tPage, tId] = later.slice(i, i + 3)
      const tc = await getClient(tApp)
      try { await tc.query('BEGIN'); const o2 = []; await cancelRecordTree(tApp, tPage, tId, tc, user, o2, []); await tc.query('COMMIT'); out.push(...o2) }
      catch (e) { await tc.query('ROLLBACK').catch(() => {}); console.error('[cancel cross-app]', e.message) }
      finally { tc.release() }
    }
    logger.security('RECORD_CANCEL', { username: user, app, form: name, id, cancelled: out })
    res.json({ status: true, cancelled: out })
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {})
    res.status(500).json({ status: false, error: { errMessage: err.message } })
  } finally {
    if (client) client.release()
  }
})

// A child grid table that does not exist, or has no link column to the master, simply has nothing
// to delete. Only those two cases may be skipped: the same SQLSTATEs raised from inside a trigger on
// the child table (e.g. a trigger using a column that is not there) are real failures.
function _missingChild(e, childTable, masterTable) {
  const msg = String(e?.message || '')
  if (e?.code === '42P01') return msg.includes(`"${childTable}"`) && !e.where
  if (e?.code === '42703') return msg.includes(`"${masterTable}id"`) && !e.where
  return false
}

router.delete('/:app/form/:name/:id', async (req, res, next) => {
  const { app, name, id } = req.params;
  const client = await getClient(app);
  try {
    await client.query('BEGIN');

    const { tableName, pkCol } = await getMasterTablePK(app, name);

    // A cancelled record is the audit trail of a cancelled transaction — it cannot be deleted
    // (its maps were already taken back when it was cancelled)
    const _cur = await client.query(`SELECT * FROM "${tableName}" WHERE "${pkCol}" = $1`, [id]).catch(() => ({ rows: [] }));
    if (_cur.rows?.[0] && String(_cur.rows[0].cancel ?? '').toUpperCase() === 'T') {
      await client.query('ROLLBACK');
      return res.status(409).json({ status: false, error: { errMessage: 'This record is cancelled — cancelled records cannot be deleted.' } });
    }
    // what this record's maps added to other tables is taken back before the rows go
    if (_cur.rows?.[0]) await reverseMapsForRecord(app, name.trim(), id, client);

    // Child tables of THIS form, in a fixed order: popup (sub) grids first, then grids — last
    // DC first within each — and the master (asgrid = false) last. Taken from the form's current
    // scheme (cssforms.datafile) AND cssdocuments, so a stale cssdocuments (e.g. a popup DC
    // added later) cannot leave child rows behind. Tables of OTHER forms are never touched.
    const _children = [];                       // { table, popup, dcno }
    try {
      const _df = JSON.parse((await client.query('SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [name.trim()])).rows[0]?.datafile || '{}');
      (_df.documents || []).forEach((d, i) => {
        if (d?.tableName && (d.asGrid || d.asPopGrid)) _children.push({ table: String(d.tableName).trim(), popup: !!d.asPopGrid, dcno: i, src: 'scheme', dc: d.name });
      });
    } catch (e) { console.warn('[delete] scheme read:', e.message); }
    await client.query('SAVEPOINT css_delorder');
    try {
      const { rows } = await client.query(
        `SELECT tablename, COALESCE(popup, false) AS popup, dcno FROM cssdocuments
          WHERE TRIM(tscreen) = $1 AND asgrid = true`, [name.trim()]);
      await client.query('RELEASE SAVEPOINT css_delorder');
      for (const r of rows) _children.push({ table: String(r.tablename).trim(), popup: !!r.popup, dcno: Number(r.dcno) || 0, src: 'cssdocuments' });
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT css_delorder');
      const { rows } = await client.query(`SELECT tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true`, [name.trim()]);
      for (const r of rows) _children.push({ table: String(r.tablename).trim(), popup: false, dcno: 0, src: 'cssdocuments' });
    }
    // one entry per table (popup wins if either source says popup), then order
    const _byTable = new Map();
    for (const c of _children) {
      if (!c.table || c.table === tableName) continue;
      const prev = _byTable.get(c.table);
      _byTable.set(c.table, prev ? { ...prev, popup: prev.popup || c.popup, dcno: Math.max(prev.dcno, c.dcno), srcs: [...new Set([...(prev.srcs || [prev.src]), c.src])] } : { ...c, srcs: [c.src] });
    }
    const _ordered = [..._byTable.values()].sort((a, b) => (Number(b.popup) - Number(a.popup)) || (b.dcno - a.dcno));
    const _tag = `\x1b[36m[delete ${name.trim()} #${id}]\x1b[0m`;
    console.log(`${_tag} order: ${[..._ordered.map(c => `${c.table}${c.popup ? ' (popup)' : ''}`), `${tableName} (master)`].join(' → ')}`);
    for (const c of _ordered) console.log(`${_tag}   ${c.table.padEnd(18)} ${c.popup ? 'popup grid' : 'grid      '}  dc#${c.dcno}${c.dc ? ' ' + c.dc : ''}  from: ${(c.srcs || [c.src]).join(' + ')}`);
    for (const c of _ordered) {
      await client.query('SAVEPOINT css_delchild');
      try {
        const { rowCount: n } = await client.query(`DELETE FROM "${c.table}" WHERE "${tableName}id" = $1`, [id]);
        await client.query('RELEASE SAVEPOINT css_delchild');
        console.log(`${_tag}   DELETE FROM ${c.table} WHERE ${tableName}id = ${id} → ${n} row(s)`);
      } catch (e) {
        await client.query('ROLLBACK TO SAVEPOINT css_delchild');
        if (_missingChild(e, c.table, tableName)) {   // table / link column not there (DC never saved) — nothing to delete
          console.warn(`\x1b[33m${_tag}   SKIP ${c.table}: ${e.message}\x1b[0m`);
          continue;
        }
        // anything else (e.g. a trigger on the child table failing) is the real reason — say so
        console.error(`\x1b[31m${_tag}   FAILED ${c.table}: ${e.message}\x1b[0m`);
        e.message = `Cannot delete rows of "${c.table}": ${e.message}`;
        throw e;
      }
    }
    // Clean-up passes: rows of THIS form's child tables that appeared DURING the delete (a
    // database trigger on another child table inserting / re-pointing rows to this record)
    // would block the master — remove them too (same transaction, at most 3 passes).
    for (let pass = 2; pass <= 4; pass++) {
      let found = 0;
      for (const c of _ordered) {
        await client.query('SAVEPOINT css_delchild');
        try {
          const { rowCount: n } = await client.query(`DELETE FROM "${c.table}" WHERE "${tableName}id" = $1`, [id]);
          await client.query('RELEASE SAVEPOINT css_delchild');
          if (n) { found += n; console.log(`\x1b[33m${_tag}   pass ${pass}: DELETE FROM ${c.table} → ${n} row(s) created during the delete (trigger?)\x1b[0m`); }
        } catch (e) {
          await client.query('ROLLBACK TO SAVEPOINT css_delchild');
          if (_missingChild(e, c.table, tableName)) continue;
          e.message = `Cannot delete rows of "${c.table}": ${e.message}`;
          throw e;
        }
      }
      if (!found) break;
    }

    // header DCs kept in another table: its row shares the master id as its PK
    for (const { table } of await extraHeaderTables(app, name, tableName, (s, p) => client.query(s, p))) {
      await client.query('SAVEPOINT css_delextra');
      try {
        const { rowCount: n } = await client.query(`DELETE FROM "${table}" WHERE "${table}id" = $1`, [id]);
        await client.query('RELEASE SAVEPOINT css_delextra');
        console.log(`${_tag}   DELETE FROM ${table} (header DC) WHERE ${table}id = ${id} → ${n} row(s)`);
      } catch (e) {
        await client.query('ROLLBACK TO SAVEPOINT css_delextra');
        if (_missingChild(e, table, table)) { console.warn(`\x1b[33m${_tag}   SKIP ${table}: ${e.message}\x1b[0m`); continue; }
        e.message = `Cannot delete row of "${table}": ${e.message}`;
        throw e;
      }
    }

    // Now delete the master record
    let rowCount;
    try {
      ({ rowCount } = await client.query(`DELETE FROM "${tableName}" WHERE "${pkCol}" = $1`, [id]));
      console.log(`${_tag}   DELETE FROM ${tableName} (master) WHERE ${pkCol} = ${id} → ${rowCount} row(s)`);
    } catch (e) {
      if (e.code === '23503') {   // still referenced by another form's record (its FK) — not deleted
        // diagnosis: which constraint / column still links to this record
        const _fk = await appQuery(app, `SELECT conrelid::regclass::text AS tbl, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`, [e.constraint]).catch(() => ({ rows: [] }));   // own connection: this transaction is aborted
        console.error(`\x1b[31m${_tag}   master BLOCKED by ${e.constraint}: ${_fk.rows.map(r => `${r.tbl} ${r.def}`).join(' | ') || e.detail || e.message}\x1b[0m`);
        // more diagnosis (own connection — sees the data as it was before this delete)
        try {
          const _ref = _fk.rows[0];
          const _col = String(_ref?.def || '').match(/FOREIGN KEY \(([^)]+)\)/)?.[1]?.split(',')[0]?.replace(/"/g, '').trim();
          if (_ref && _col) {
            const _cnt = await appQuery(app, `SELECT count(*)::int AS n FROM ${_ref.tbl} WHERE "${_col}" = $1`, [id]);
            console.error(`\x1b[31m${_tag}   ${_ref.tbl} rows with ${_col} = ${id} BEFORE the delete: ${_cnt.rows[0]?.n} (0 here + blocked = rows were created DURING the delete, e.g. by a trigger)\x1b[0m`);
          }
          const _tbls = [..._ordered.map(c => c.table), tableName];
          const _trg = await appQuery(app,
            `SELECT c.relname AS tbl, t.tgname, pg_get_triggerdef(t.oid) AS def
               FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE NOT t.tgisinternal AND n.nspname = current_schema() AND c.relname = ANY($1::text[])
              ORDER BY c.relname, t.tgname`, [_tbls]);
          if (_trg.rows.length) for (const t of _trg.rows) console.error(`\x1b[31m${_tag}   TRIGGER on ${t.tbl}: ${t.def}\x1b[0m`);
          else console.error(`${_tag}   no user triggers on this form's tables`);
        } catch (de) { console.error(`${_tag}   (diagnosis failed: ${de.message})`); }
        await client.query('ROLLBACK');
        const _tbls = [...String(e.message).matchAll(/on table "([^"]+)"/g)].map(m => m[1]);
        const usedIn = _tbls[_tbls.length - 1] || 'another table';   // the referencing table (last one named)
        return res.status(409).json({ status: false, error: { errMessage: `This record is used in "${usedIn}" — delete or change those records first.` } });
      }
      throw e;
    }
    if (!rowCount) {
      await client.query('ROLLBACK');
      // released in finally (a second release crashes the pool)
      return res.status(404).json({ status: false, error: { errMessage: 'Record not found.' } });
    }

    // ── sdPost: delete linked records in target apps ──────────────────────────
    const schemaDel = JSON.parse((await appQuery(app, 'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [name.trim()])
      .then(r => r.rows[0]?.datafile)) || '{}');
    const sdPostsDel = _trimSdPost(schemaDel.sdPost);
    if (_cur.rows?.[0]) sdPostsDel.forEach(p => _applyDynamicPostApp(p, _cur.rows[0]));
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
        _applyDynamicPostApp(post, savedData);
        if (!(post.appName || '').trim()) post.appName = sourceApp;
        const targetApp = post.appName.trim() || sourceApp;
        const postResults = await parsePost(post, savedData, user, sourceApp);

        // Resolve basedOn → sourceIdList + deletedList
        const { rows: srcDocRows } = await appQuery(sourceApp,
          'SELECT name, tablename, asgrid FROM cssdocuments WHERE TRIM(tscreen) = $1 AND TRIM(name) = $2 LIMIT 1',
          [String(srcPage ?? '').trim(), String(post.basedOn ?? '').trim()]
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
              await ensureTargetPartitions(tc, targetApp, post.targetPage, targetData);   // value may be a new year
              await tc.query(
                'UPDATE "' + tTbl + '" SET ' + setClauses + ', updateby = $' + (updCols.length + 1) + ', updateon = NOW() WHERE "' + tPk + '" = $' + (updCols.length + 2),
                [...updVals, user, existId]
              );
              for (const gt of Object.keys(targetData).filter(k => Array.isArray(targetData[k]))) {
                await saveGridRows(targetApp, gt, tPk, existId, targetData[gt], tc, null, post.targetPage);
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
        _applyDynamicPostApp(post, savedData);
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
  const _nm = v => String(v ?? '').trim().toLowerCase();   // CHAR columns / designer values may carry trailing spaces
  let srcFormDocs = [];                                     // source form documents (name / tableName / asGrid)
  let basedOnTableName = null;
  if (sourcePage) {
    const { rows: srcSchemaRows } = await appQuery(sourceApp,
      'SELECT datafile FROM cssforms WHERE TRIM(name) = $1', [sourcePage]
    );
    if (srcSchemaRows.length) {
      const srcForm = JSON.parse(srcSchemaRows[0].datafile || '{}');
      srcFormDocs = srcForm.documents || [];
      const basedOnDoc = srcFormDocs.find(
        d => _nm(d.name) === _nm(post.basedOn) || _nm(d.tableName) === _nm(post.basedOn)
      );
      if (basedOnDoc) basedOnTableName = basedOnDoc.tableName;
    }
  }

  // Resolve a source DC name (dc1/dc2 …) → { tableName, asGrid }.
  // The form schema (cssforms.datafile) is the primary source; cssdocuments is only a fallback,
  // because an imported application may not have its cssdocuments rows in step with the schema.
  const resolveSrcDoc = async (dcName) => {
    const key = _nm(dcName);
    const fromSchema = srcFormDocs.find(d => _nm(d.name) === key || _nm(d.tableName) === key);
    if (fromSchema) return { tableName: String(fromSchema.tableName || '').trim(), asGrid: !!fromSchema.asGrid };
    const { rows } = await appQuery(sourceApp,
      'SELECT tablename, asgrid FROM cssdocuments WHERE TRIM(tscreen) = $1 AND TRIM(name) = $2 LIMIT 1',
      [sourcePage, String(dcName ?? '').trim()]
    ).catch(() => ({ rows: [] }));
    if (!rows.length) return null;
    return { tableName: String(rows[0].tablename || '').trim(), asGrid: !!rows[0].asgrid };
  };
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
      const tarDC = tDocs.find(d => _nm(d.name) === _nm(dcname)) || tDocs.find(d => _nm(d.tableName) === _nm(dcname));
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
            const sdcName = String(sdcEntry.sdcname ?? '').trim();  // source form DC name e.g. "dc1", "dc2"
            const rowFields = sdcEntry.fields || [];
            const rControl  = sdcEntry.rowControl;

            // Resolve source data for this sdcname
            // sdcname refers to a DC name → find its tableName from the source form schema
            let srcRows = null;
            // 1) sourceData may already carry the sdcname itself as a key
            for (const [key, val] of Object.entries(sourceData)) {
              if (!Array.isArray(val)) continue;
              if (_nm(key) === _nm(sdcName)) { srcRows = val; break; }
            }
            // 2) DC name (dc1/dc2 …) → tableName from the schema (cssdocuments as fallback)
            if (!srcRows) {
              const sdcDoc = await resolveSrcDoc(sdcName);
              if (!sdcDoc) {
                console.warn('[parsePost]', post.postName, '| source DC "' + sdcName + '" not found in form', sourcePage,
                  '| schema DCs:', srcFormDocs.map(d => d.name));
              } else if (sdcDoc.asGrid) {
                // Grid DC — match the table key case-insensitively
                const gKey = Object.keys(sourceData).find(k => _nm(k) === _nm(sdcDoc.tableName) && Array.isArray(sourceData[k]));
                // No rows saved for this grid → no target rows (never fall back to the header row,
                // that would post one empty row into the target grid)
                srcRows = gKey ? sourceData[gKey] : [];
                console.log('[parsePost]', post.postName, '| sdc', sdcName, '→', sdcDoc.tableName, '| rows:', srcRows.length);
              } else {
                // Header DC — treat sourceData itself as single row
                srcRows = [sourceData];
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
    const tSdPosts = _trimSdPost(tSchema.sdPost);
    if (!tSdPosts.length) return;
    if (tSdPosts.some(_isDynPost)) {
      const { tableName: _dTbl, pkCol: _dPk } = await getMasterTablePK(targetApp, targetPage).catch(() => ({}));
      if (_dTbl) await _applyDynamicPostAppsFromDb(targetApp, tSdPosts, _dTbl, _dPk, recordId, client);
    }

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
    const tSdPosts = _trimSdPost(tSchema.sdPost);
    console.log('[cascadeSDPost]', operation, targetPage.trim(), '| sdPost count:', tSdPosts.length);
    if (!tSdPosts.length) return;

    // Build savedData with real PKs
    const savedData = { ...targetData, recid: id, id };
    const { rows: gridDocRowsC } = await appQuery(targetApp,
      'SELECT name, tablename FROM cssdocuments WHERE TRIM(tscreen) = $1 AND asgrid = true',
      [targetPage.trim()]
    ).catch(() => ({ rows: [] }));
    const gridDocsList = _gridDocsOf(tSchema, gridDocRowsC);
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
    tSdPosts.forEach(p => { if (!(p.sourcePage || '').trim()) p.sourcePage = targetPage.trim(); });
    console.log('[cascadeSDPost] savedData keys:', Object.keys(savedData), '| vapproval:', savedData.vapproval);

    // Execute each sdPost directly using parsePost + saveFormData within the SAME client transaction
    // Do NOT use executeSDPostsInTx/UpdateInTx — those manage their own transaction lifecycle
    // and would conflict with the outer transaction already in progress on `client`.
    for (const post of tSdPosts) {
      _applyDynamicPostApp(post, savedData);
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
                await ensureTargetPartitions(client, targetApp, post.targetPage, td);   // value may be a new year
                await client.query('UPDATE "' + tTbl + '" SET ' + setClauses + ', updateby = $' + (updCols.length + 1) + ', updateon = NOW() WHERE "' + tPk + '" = $' + (updCols.length + 2), [...updVals, user, existId]);
              }
              for (const gt of Object.keys(td).filter(k => Array.isArray(td[k]))) {
                await saveGridRows(targetApp, gt, tPk, existId, td[gt], client, null, post.targetPage);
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

/**
 * Posting into a partitioned target form: create the partitions its value needs — on the posting
 * transaction's own connection (another connection would wait for this transaction's locks),
 * inside a savepoint so a failure cannot abort the posting transaction.
 */
async function ensureTargetPartitions(client, targetApp, targetPage, targetData) {
  const _tp = await getFormPartition(targetApp, String(targetPage || '').trim()).catch(() => null);
  if (!_tp) return;
  let pv = targetData?.[_tp.field];
  if (pv && typeof pv === 'object' && 'value' in pv) pv = pv.value;
  if (pv instanceof Date) pv = pv.toISOString().slice(0, 10);
  for (const table of _tp.cols.keys()) {
    const spec = partitionSpec(table, _tp, pv);
    if (!spec || await _relkind(targetApp, spec.pname)) continue;
    await client.query('SAVEPOINT css_part');
    try {
      await client.query(`CREATE TABLE IF NOT EXISTS "${spec.pname}" PARTITION OF "${table}" FOR VALUES ${spec.bound}`);
      await client.query('RELEASE SAVEPOINT css_part');
    } catch (e) {
      await client.query('ROLLBACK TO SAVEPOINT css_part');
      console.warn(`  ⚠ [post] partition "${spec.pname}" not created: ${e.message}`);
    }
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

  // Partitioned target form: create the partitions for its value first
  await ensureTargetPartitions(client, targetApp, targetPage, targetData);

  // Use INSERT ... ON CONFLICT DO UPDATE to handle re-imports without duplicate key errors.
  // Uses ALL columns of the target's first unique constraint — on a partitioned table that is
  // e.g. (docid, finyear); ON CONFLICT ("docid") alone matches no constraint there.
  let upsertClause = '';
  try {
    const { rows: uqRows } = await client.query(
      `SELECT array_agg(a.attname::text ORDER BY k.ord) AS cols
         FROM (SELECT c.oid, c.conrelid, c.conkey FROM pg_constraint c
                WHERE c.contype = 'u' AND c.conrelid = '"${tableName}"'::regclass
                ORDER BY c.conname LIMIT 1) c
         CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
        GROUP BY c.oid`
    );
    const uqCols = uqRows[0]?.cols || [];
    const have = new Set(scalarCols.map(c => c.toLowerCase()));
    // only when every column of the constraint is being inserted (else it can never conflict)
    if (uqCols.length && uqCols.every(c => have.has(String(c).toLowerCase()))) {
      // Build SET clause for all non-pk, non-readonly cols
      const updateCols = scalarCols.filter(c => c.toLowerCase() !== pkCol.toLowerCase());
      if (updateCols.length) {
        const setClause = updateCols.map((c, i) => '"' + c + '" = EXCLUDED."' + c + '"').join(', ');
        upsertClause = ' ON CONFLICT (' + uqCols.map(c => '"' + c + '"').join(', ') + ') DO UPDATE SET ' + setClause + ', "updateby" = EXCLUDED."username", "updateon" = NOW()';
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
    // targetPage: lets a partitioned target fill "<field><dc>" in its grid rows from the header
    await saveGridRows(targetApp, gridTable, pkCol, id, targetData[gridTable], client, null, targetPage);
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
      // mapControl: empty = always run; otherwise a JS expression per row
      const allow = makeMapControl(mapControl, map.name);
      if (String(mapControl ?? '').trim() === 'false') {
        results.push({ map: map.name, status: 'skipped', reason: 'mapControl=false' });
        continue;
      }

      // Unwrap Reference field option objects  { value, label } → primitive
      const unwrap = v => (v && typeof v === 'object' && 'value' in v) ? v.value : v;

      // Build deltas: { fkValue: { targetField: { type, newSum, oldSum } } }
      const deltas = {};

      for (const row of rows) {
        if (!allow(row)) continue;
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
          if (!allow(row)) continue;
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
              pagetype, pagecat, url, pagedata, orientation, icon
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
                  icon     = CASE WHEN :b13 = 'T' THEN :b10 ELSE icon END,
                  updateby = :b11,
                  updateon = SYSDATE
            WHERE TRIM(name) = :b12`,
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
            item.icon     ?? null,
            user,
            item.name,
            item.icon === undefined ? 'F' : 'T',   // an item sent without icon keeps its icon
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
                  icon     = CASE WHEN $13 THEN $10 ELSE icon END,
                  updateby = $11,
                  updateon = NOW()
            WHERE name = $12`,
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
            item.icon     ?? null,
            user,
            item.name,
            item.icon !== undefined,   // an item sent without icon keeps its icon (it was wiped)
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
    await ensurePagedataColumn(app);
    const user = req.user?.username || req.user?.email || 'admin';
    const fields = [], values = [];
    let idx = 1;
    const { caption, visible, pagecat, pagetype, pagedata, url, type, orientation, icon } = req.body;
    if (caption     !== undefined) { fields.push(`caption     = $${idx++}`); values.push(caption); }
    if (visible     !== undefined) { fields.push(`visible     = $${idx++}`); values.push(visible); }
    if (pagecat     !== undefined) { fields.push(`pagecat     = $${idx++}`); values.push(pagecat); }
    if (pagetype    !== undefined) { fields.push(`pagetype    = $${idx++}`); values.push(pagetype); }
    if (pagedata    !== undefined) { fields.push(`pagedata    = $${idx++}`); values.push(pagedata); }
    if (url         !== undefined) { fields.push(`url         = $${idx++}`); values.push(url); }
    if (type        !== undefined) { fields.push(`type        = $${idx++}`); values.push(type); }
    if (orientation !== undefined) { fields.push(`orientation = $${idx++}`); values.push(orientation); }
    if (icon        !== undefined) { fields.push(`icon        = $${idx++}`); values.push(icon); }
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
    const r = await appQuery(req.params.app,
      `DELETE FROM csspages WHERE TRIM(name) = $1`, [req.params.name]
    );
    // Oracle reports the count as rowsAffected — "rowCount undefined" turned a delete into a 404
    const n = r?.rowCount ?? r?.rowsAffected ?? r?.rows?.rowsAffected
    if (n === 0) return res.status(404).json({ message: 'Menu item not found.' });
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
    const { appname, screen, report, param, recordid } = req.body;

    // Default: render inside this project with the bundled FastReport renderer
    // (Server/tools/frx-render). REPORT_ENGINE=server keeps the old external ReportServer.
    if (String(process.env.REPORT_ENGINE || 'local').toLowerCase() !== 'server') {
      try {
        let appCfg = null;
        try { appCfg = resolveApp(req.params.app); } catch (_) { /* no DB override */ }
        const out = await frxRender.renderFrx({ app: req.params.app, report, recordid, screen, param, appCfg });
        res.setHeader('Content-Type', out.contentType);
        res.setHeader('Content-Length', out.buffer.length);
        return res.send(out.buffer);
      } catch (e) {
        if (e.detail) console.error('[report/print] FrxRender:', e.detail);
        return res.status(e.status || 500).json({ message: e.message, code: e.code });
      }
    }

    const reportServer = process.env.REPORT_SERVER || 'http://127.0.0.1:5000';

    // param must be a JSON string for ReportServer
    const paramStr = typeof param === 'string' ? param : JSON.stringify(param ?? {});

    let response;
    try {
      response = await fetch(`${reportServer}/api/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ report: report.replace(/\.frx$/i, ''), appname, screen, recordid: String(recordid ?? ''), param: paramStr }),
      });
    } catch (e) {
      // Network-level failure (ReportServer not running / wrong REPORT_SERVER) — say so plainly
      const code = e?.cause?.code || e?.code || e?.message;
      console.error(`[report/print] ReportServer ${reportServer} unreachable:`, code);
      return res.status(502).json({
        message: `Report server not reachable at ${reportServer} (${code}). Start the ReportServer or set REPORT_SERVER in the server .env.`,
        code: 'REPORT_SERVER_DOWN',
      });
    }

    let json;
    try { json = await response.json(); }
    catch (_) {
      return res.status(502).json({ message: `Report server returned HTTP ${response.status} (not JSON).`, code: 'REPORT_SERVER_BAD_RESPONSE' });
    }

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


// (attachment list route moved before authenticate middleware above — line ~1325)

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
  if (!existing) return res.json({ locked: false, mine: false });
  // `mine` — the caller already holds this lock (same user, e.g. the record is open
  // in their own other tab). Scripts should treat that as "not blocked by someone else".
  const me = String(req.appUser?.username || '').trim().toLowerCase();
  const mine = String(existing.username || '').trim().toLowerCase() === me;
  res.json({ locked: true, mine, lockedBy: existing.username, lockedAt: existing.lockedAt });
});

// ══════════════════════════════════════════════════════════════════════════════
// ADMIN-ONLY ROUTES — app-user tokens are blocked below this line
// ══════════════════════════════════════════════════════════════════════════════

// isSuperAdminReq comes from middleware/auth (shared with requireSuperAdmin)
async function userHasBuild(app, username) {
  try {
    const r = await appQuery(app, CSS_SQL.selectUser(resolveDbType(app)), [username]);
    return String(r.rows?.[0]?.build ?? r.rows?.[0]?.BUILD ?? 'F').toUpperCase() === 'T';
  } catch { return false; }
}

// ── POST /api/app-users/:app/html-pdf — print HTML → real PDF (headless Chrome / Edge) ──────────
// body: { html, filename? } → application/pdf. 503 { code:'NO_BROWSER' } when the server has no
// Chrome / Edge (the client then falls back to its image-based PDF).
// GET  /api/app-users/:app/html-pdf/status → { available }
router.get('/:app/html-pdf/status', appUserAuth, (req, res) => {
  const { pdfAvailable } = require('../services/htmlPdf');
  res.json({ status: true, available: pdfAvailable() });
});
router.post('/:app/html-pdf', appUserAuth, async (req, res) => {
  const html = req.body && req.body.html;
  if (typeof html !== 'string' || !html.trim()) return res.status(400).json({ status: false, message: 'html required' });
  try {
    const { htmlToPdfBuffer } = require('../services/htmlPdf');
    const baseUrl = `${req.protocol}://${req.get('host')}/`;
    const pdf = await htmlToPdfBuffer(html, { baseUrl });
    const fname = String((req.body && req.body.filename) || 'print.pdf').replace(/[^\w.\- ]+/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fname}"`);
    res.setHeader('Content-Length', pdf.length);
    res.end(pdf);
  } catch (e) {
    // no Chrome / Edge, or puppeteer-core not installed next to the server → 503: the client uses its image PDF
    const noBrowser = e && (e.code === 'NO_BROWSER' || e.code === 'NO_PUPPETEER');
    console.error('[html-pdf]', e && e.message);
    res.status(noBrowser ? 503 : 500).json({ status: false, code: noBrowser ? e.code : 'PDF_FAILED', message: e && e.message });
  }
});


// Admin guard — app-user tokens carry 'username'+'app', admin tokens carry 'id'+'email'
router.use((req, res, next) => {
  if (!req.user?.id && !req.user?.email) {
    return res.status(403).json({ message: 'Admin token required.' });
  }
  next();
});

// ══ css-admin: two-factor (TOTP) management per app ══════════════════════════
// Admin tokens only (guard above). Never returns secrets or backup codes,
// except the freshly generated set from /backup-codes (shown once).
router.get('/:app/mfa/users', (req, res, next) => {
  try {
    res.json({ required: mfa.isRequiredForDev(), users: mfa.listUsers(req.params.app) });
  } catch (err) { next(err); }
});
router.post('/:app/mfa/users/:username/reset', (req, res, next) => {
  try {
    const { app, username } = req.params;
    mfa.resetUser(app, username);
    logger.security('MFA_RESET', { username, app, by: req.user?.email || req.user?.id, ip: req.clientIp || req.ip });
    res.json({ status: true });
  } catch (err) { next(err); }
});
router.post('/:app/mfa/users/:username/unlock', (req, res, next) => {
  try {
    const { app, username } = req.params;
    const ok = mfa.unlockUser(app, username);
    logger.security('MFA_UNLOCK', { username, app, by: req.user?.email || req.user?.id, ip: req.clientIp || req.ip });
    res.json({ status: ok });
  } catch (err) { next(err); }
});
router.post('/:app/mfa/users/:username/backup-codes', (req, res, next) => {
  try {
    const { app, username } = req.params;
    const r = mfa.adminRegenerateBackupCodes(app, username);
    if (!r.ok) return res.status(409).json({ message: 'Two-factor authentication is not set up for this user.', code: 'MFA_NOT_ENROLLED' });
    logger.security('MFA_BACKUP_REGENERATED', { username, app, by: req.user?.email || req.user?.id, admin: true, ip: req.clientIp || req.ip });
    res.json({ backupCodes: r.backupCodes });
  } catch (err) { next(err); }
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
    await ensureAppMfaColumn(req.params.app);
    const { rows } = await appQuery(req.params.app,
      `SELECT username, userrole, rollno, build, email, reportingto, usergroup, sms, captcha, application, loginsession, skiplogincontrol, isactive, chat, COALESCE(chatbot,'F') as chatbot, COALESCE(debug,'F') as debug, COALESCE(appmfa,'F') as appmfa, COALESCE(defaultpage,'') as defaultpage FROM cssusers ORDER BY username`
    );
    // Admin (not Super Admin) sees only users without Build access
    const list = isSuperAdminReq(req) ? rows : rows.filter(r => String(r.build ?? 'F').toUpperCase() !== 'T');
    res.json({ users: list, app: req.params.app });
  } catch (err) { next(err); }
});

// ── POST /api/app-users/:app  — create user ──────────────────────────────────
router.post('/:app', async (req, res, next) => {
  try {
    let { username, password, userrole = 'default', rollno = 1,
            build = 'F', email = '', reportingto = '', usergroup = 'default',
            sms = 'F', captcha = 'F', application = 'F', loginsession = 'F', skiplogincontrol = 'F',
            isactive = 'T', chat = 'F', chatbot = 'F', debug = 'F', appmfa = 'F' } = req.body;
    // Only Super Admin may give Build / Debug access
    if (!isSuperAdminReq(req)) { build = 'F'; debug = 'F'; }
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
        `INSERT INTO cssusers (username, password, userrole, rollno, build, email, reportingto, usergroup, sms, captcha, application, loginsession, skiplogincontrol, isactive, chat, chatbot, debug)
         VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10,:b11,:b12,:b13,:b14,:b15,:b16,:b17)`,
        [username, hashed, userrole, rollno, build, email, reportingto, usergroup, sms, captcha, application, loginsession, skiplogincontrol, isactive, chat, chatbot, debug ?? 'F']
      );
    } else {
      await appQuery(req.params.app,
        `INSERT INTO cssusers (username, password, userrole, rollno, build, email, reportingto, usergroup, sms, captcha, application, loginsession, skiplogincontrol, isactive, chat, chatbot, debug)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [username, hashed, userrole, rollno, build, email, reportingto, usergroup, sms, captcha, application, loginsession, skiplogincontrol, isactive, chat, chatbot, debug ?? 'F']
      );
    }
    // "2FA for css-app" (css-admin → Users)
    await ensureAppMfaColumn(req.params.app);
    if (String(appmfa).toUpperCase() === 'T')
      await appQuery(req.params.app, _dbt === 'oracle' ? `UPDATE cssusers SET appmfa = 'T' WHERE username = :b1` : `UPDATE cssusers SET appmfa = 'T' WHERE username = $1`, [username]);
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
    let { password, userrole, rollno, build, email, reportingto, usergroup, sms, captcha, application, loginsession, skiplogincontrol, isactive, chat, chatbot, debug, defaultpage, appmfa } = req.body;
    // Admin (not Super Admin): cannot change Build / Debug, and cannot edit a user who has Build access
    if (!isSuperAdminReq(req)) {
      build = undefined; debug = undefined;
      if (await userHasBuild(app, username)) return res.status(403).json({ message: 'Only Super Admin can edit a user with Build access.' });
    }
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
    // "2FA for css-app" (css-admin → Users) — Admin and Super Admin may both set it
    if (appmfa !== undefined) { await ensureAppMfaColumn(app); fields.push(`appmfa      = $${idx++}`); values.push(String(appmfa).toUpperCase() === 'T' ? 'T' : 'F'); }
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
    if (!isSuperAdminReq(req) && await userHasBuild(app, username))
      return res.status(403).json({ message: 'Only Super Admin can delete a user with Build access.' });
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
module.exports.userHasBuild = userHasBuild;
module.exports.resolveDbType = resolveDbType;
module.exports._readOnlySqlError = _readOnlySqlError;
module.exports._replaceInCode = _replaceInCode;