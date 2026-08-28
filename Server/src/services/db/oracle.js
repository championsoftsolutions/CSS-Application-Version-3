/**
 * oracle.js — Oracle Database Adapter
 * =====================================
 * Requires: npm install oracledb
 * Also requires Oracle Instant Client installed on the server machine.
 * See: https://node-oracledb.readthedocs.io/en/latest/user_guide/installation.html
 *
 * Key Oracle differences vs PostgreSQL:
 *   • Schema isolation: ALTER SESSION SET CURRENT_SCHEMA (not search_path)
 *   • Sequences: css_recid_seq.NEXTVAL (separate object, not nextval())
 *   • RETURNING: RETURNING id INTO :out_id (bind variable, not inline)
 *   • Upsert: MERGE INTO ... USING DUAL
 *   • No ILIKE: use UPPER(col) LIKE UPPER(:param)
 *   • Timestamps: SYSDATE (not NOW())
 *   • Type cast: TO_NUMBER(), TO_DATE(), TO_CHAR() (not :: syntax)
 *   • Trigger language: PL/SQL (no separate function, logic in trigger body)
 *   • Boolean: Oracle has no boolean column — use VARCHAR2(1) 'T'/'F'
 *   • ADD COLUMN IF NOT EXISTS: doesn't exist — must check ALL_TAB_COLUMNS first
 *   • Constraint introspection: ALL_CONSTRAINTS / ALL_CONS_COLUMNS (not pg_constraint)
 *   • Param placeholders: :name or :1 (not $1)
 */

'use strict';

const BaseAdapter = require('./adapter');

// Lazy-load oracledb so the server starts even if it's not installed
let oracledb;
function getOracleDB() {
  if (!oracledb) {
    try {
      oracledb = require('oracledb');
      oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
      oracledb.fetchTypeHandler = (metaData) => {
        // Auto-convert CLOB → string (avoids Lob streaming)
        if (metaData.dbType === oracledb.DB_TYPE_CLOB) return { type: oracledb.STRING };
        // Keep DATE as JS Date — normRows() converts to 'YYYY-MM-DD' using local date parts.
        // Do NOT use converter: oracledb 7 passes the value as a JS Date.toString() string
        // to converter which loses local timezone info.
      };
    } catch {
      throw new Error(
        'oracledb is not installed. Run: npm install oracledb\n' +
        'Also install Oracle Instant Client: https://oracle.github.io/node-oracledb/INSTALL.html'
      );
    }
  }
  return oracledb;
}


/**
 * Build Oracle Easy Connect Plus string from whatever format databases.json stores.
 *
 * Handles three input formats:
 *   1. PG key=value: "host=localhost port=1521 dbname=XE"
 *      → //127.0.0.1:1521/XE
 *   2. Bare Oracle:  "192.168.0.10:1521/ORCL"
 *      → //192.168.0.10:1521/ORCL
 *   3. Already good: "//192.168.0.10:1521/ORCL"
 *      → unchanged
 *   4. TNS alias only: "XE"
 *      → uses fallback host/port from cfg
 */
function buildOracleConnStr(rawConnStr, fallbackHost, fallbackPort, fallbackService) {
  const raw = (rawConnStr || '').trim();

  // Format 3: already Easy Connect Plus
  if (raw.startsWith('//')) return raw.replace(/^\/\/localhost:/i, '//127.0.0.1:');

  // Format 1: PG key=value "host=X port=Y dbname=Z"
  if (raw.includes('host=') || raw.includes('port=') || raw.includes('dbname=')) {
    const parts = {};
    raw.split(/\s+/).forEach(pair => {
      const [k, v] = pair.split('=');
      if (k && v) parts[k] = v;
    });
    const h = (parts.host   || fallbackHost    || 'localhost').replace(/^localhost$/i, '127.0.0.1');
    const p = parts.port    || fallbackPort     || 1521;
    const s = parts.dbname  || fallbackService  || 'XE';
    return `//${h}:${p}/${s}`;
  }

  // Format 2: "host:port/service" without //
  if (raw.includes(':') && raw.includes('/')) {
    return '//' + raw.replace(/^localhost:/i, '127.0.0.1:');
  }

  // Format 4: bare service name or TNS alias — use fallback host/port
  const h = (fallbackHost || 'localhost').replace(/^localhost$/i, '127.0.0.1');
  const p = fallbackPort  || 1521;
  const s = raw           || fallbackService || 'XE';
  return `//${h}:${p}/${s}`;
}


/**
 * Normalise Oracle result rows — oracledb returns column names in UPPERCASE
 * even when aliased as lowercase in SQL. Convert all keys to lowercase so
 * the rest of the app (which expects lowercase keys like PostgreSQL) works.
 */
function normRows(rows) {
  if (!rows || !rows.length) return rows;
  return rows.map(r => {
    const out = {};
    for (const k of Object.keys(r)) {
      let v = r[k];
      // Convert JS Date objects to 'YYYY-MM-DD' using LOCAL date parts.
      // JSON.stringify(new Date()) uses UTC which shifts dates in IST (UTC+5:30):
      //   April 1 00:00 IST → "2026-03-31T18:30:00.000Z" → frontend gets March 31.
      // Using local getFullYear/Month/Date preserves the correct calendar date.
      if (v instanceof Date && !isNaN(v.getTime())) {
        const yyyy = v.getFullYear();
        const mm   = String(v.getMonth() + 1).padStart(2, '0');
        const dd   = String(v.getDate()).padStart(2, '0');
        v = `${yyyy}-${mm}-${dd}`;
      }
      out[k.toLowerCase()] = v;
    }
    return out;
  });
}

class OracleAdapter extends BaseAdapter {
  constructor(cfg) {
    super(cfg);
    this._pool = null;
  }

  // ── Pool ────────────────────────────────────────────────────────────────────

  async createPool(poolOpts = {}) {
    const ora = getOracleDB();
    // Build Oracle Easy Connect Plus string from cfg.
    // databases.json may store connectString in PG key=value format:
    //   "host=localhost port=1521 dbname=XE"
    // OR in Oracle/direct format:
    //   "192.168.0.10:1521/ORCL"  or  "//192.168.0.10:1521/ORCL"
    // We normalise all formats to: //host:port/service
    const connStr = buildOracleConnStr(
      this.cfg.connectString,
      this.cfg.host,
      this.cfg.port,
      this.cfg.database   // database field = service name from resolveConfig
    );
    // Pool created — connStr logged at debug level only
    // console.log('[oracle:pool] connectString:', connStr);
    this._pool = await ora.createPool({
      user:             this.cfg.user,
      password:         this.cfg.password,
      connectString:    connStr,
      poolMax:          poolOpts.max            ?? 50,   // increased from 25
      poolMin:          2,
      poolIncrement:    5,                               // grow faster
      poolTimeout:      poolOpts.idleTimeoutMillis ? poolOpts.idleTimeoutMillis / 1000 : 60,
      queueTimeout:     poolOpts.connectionTimeoutMillis ?? 60000,  // 60s from 10s
      queueMax:         500,                             // max queued requests
      stmtCacheSize:    20,
    });
    return this._pool;
  }

  async closePool() {
    if (this._pool) { await this._pool.close(0); this._pool = null; }
  }

  // ── Core query ──────────────────────────────────────────────────────────────

  // Convert $1 $2 ... placeholders → Oracle :1 :2 ... placeholders
  _toOraclePlaceholders(sql) {
    return sql.replace(/\$(\d+)/g, (_, n) => `:${n}`);
  }

  async query(sql, params = []) {
    const ora    = getOracleDB();
    if (!this._pool) {
      // Pool not yet created — lazy init using stored pool opts
      await this.createPool(this._poolOpts || {});
    }
    // Retry once on queueTimeout (pool temporarily exhausted)
    let conn;
    try {
      conn = await this._pool.getConnection();
    } catch (e) {
      if (e.message?.includes('queueTimeout') || e.errorNum === 40) {
        // Wait 2s and retry once
        await new Promise(r => setTimeout(r, 2000));
        conn = await this._pool.getConnection();
      } else { throw e; }
    }
    try {
      await conn.execute(`ALTER SESSION SET CURRENT_SCHEMA = ${this.cfg.schemaName.toUpperCase()}`);
      let oraSql = this._toOraclePlaceholders(sql);
      // ── Rewrite params: handle __oraDate markers + repeated :N positional binds ──
      // Oracle counts each :N occurrence as a separate bind slot.
      // When the same :N appears multiple times, we must duplicate the value.
      // Strategy: scan SQL for all :N occurrences in order → build flat params array.
      const finalParams = [];
      if (params?.length) {
        // Find all :N occurrences in SQL (after _toOraclePlaceholders)
        const bindRefs = [];  // [{n, isDate, pos}]
        const dateMap = {};   // origIdx → isDate
        params.forEach((p, i) => { dateMap[i+1] = p && typeof p === 'object' && p.__oraDate; });

        const ISO_DATE_RE2 = /^(\d{4}-\d{2}-\d{2})(T.*)?$/;
        const toOraDate2 = (v) => {
          if (!v) return null;
          if (v instanceof Date && !isNaN(v.getTime())) {
            const yyyy = v.getFullYear();
            const mm   = String(v.getMonth() + 1).padStart(2, '0');
            const dd   = String(v.getDate()).padStart(2, '0');
            return `${yyyy}-${mm}-${dd}`;
          }
          if (typeof v === 'string') {
            const m = v.trim().match(ISO_DATE_RE2);
            return m ? m[1] : null;
          }
          return null;
        };
        const _aColNames = [];
        const _aInsertColMatch = oraSql.match(/INSERT\s+INTO\s+\S+\s*\(([^)]+)\)/i);
        if (_aInsertColMatch) {
          _aInsertColMatch[1].split(',').forEach(c => _aColNames.push(c.trim().replace(/["]/g, '').toLowerCase()));
        }

        let bindIdx = 1;
        oraSql = oraSql.replace(/:(\d+)/g, (m, n) => {
          const origIdx = parseInt(n);
          const p = params[origIdx - 1];

          // Case 0: __oraClob marker — bind large string as CLOB to avoid ORA-03146
          if (p && typeof p === 'object' && p.__oraClob !== undefined) {
            finalParams.push({ val: p.__oraClob, type: ora.DB_TYPE_CLOB });
            return `:b${bindIdx++}`;
          }

          // Case 0b: auto-detect large strings (>32KB) — bind as CLOB automatically
          if (typeof p === 'string' && p.length > 32000) {
            finalParams.push({ val: p, type: ora.DB_TYPE_CLOB });
            return `:b${bindIdx++}`;
          }

          // Case 1: __oraDate marker
          if (p && typeof p === 'object' && p.__oraDate) {
            finalParams.push(p.__oraDate);
            return `TO_DATE(:b${bindIdx++},'YYYY-MM-DD')`;
          }

          // Case 2: JS Date object — use LOCAL date parts (not UTC/toISOString)
          if (p instanceof Date && !isNaN(p.getTime())) {
            const dateStr = toOraDate2(p);
            if (dateStr) { finalParams.push(dateStr); return `TO_DATE(:b${bindIdx++},'YYYY-MM-DD')`; }
          }

          // Case 3: ISO date string — '2026-04-01' OR '2026-04-01T00:00:00.000Z'
          if (typeof p === 'string') {
            const dateStr = toOraDate2(p);
            if (dateStr) { finalParams.push(dateStr); return `TO_DATE(:b${bindIdx++},'YYYY-MM-DD')`; }
          }



          finalParams.push(p ?? null);
          return `:b${bindIdx++}`;
        });
        // Also rewrite :name params (named binds from buildParamSQL)
        // These are already named — keep them but add to finalParams by name
      } else {
        finalParams.push(...(params || []));
      }
      // ── DEBUG ─────────────────────────────────────────────────────────────
      // [ORA SQL] debug log removed
      // [ORA PRM] debug log removed
      // ─────────────────────────────────────────────────────────────────────
      // Resolve final params: handle :bN named binds and __oraClob markers
      const isQuery = /^\s*SELECT/i.test(oraSql);
      const execParams = finalParams.length ? finalParams : params;
      const namedBinds = [...oraSql.matchAll(/:b(\d+)/g)].map(m => parseInt(m[1]));

      let bindParams;
      if (namedBinds.length > 0) {
        // Named bind style (:b1..:bN) - build object map
        bindParams = {};
        for (const n of namedBinds) {
          const p = (Array.isArray(execParams) ? execParams : params)[n - 1];
          if (p && typeof p === 'object' && p.__oraClob !== undefined) {
            bindParams['b' + n] = { val: p.__oraClob, type: ora.DB_TYPE_CLOB, dir: ora.BIND_IN };
          } else if (typeof p === 'string' && p.length > 32000) {
            bindParams['b' + n] = { val: p, type: ora.DB_TYPE_CLOB, dir: ora.BIND_IN };
          } else {
            bindParams['b' + n] = p ?? null;
          }
        }
      } else {
        // Positional array style - unwrap __oraClob markers
        bindParams = (Array.isArray(execParams) ? execParams : []).map(p => {
          if (p && typeof p === 'object' && p.__oraClob !== undefined) {
            return { val: p.__oraClob, type: ora.DB_TYPE_CLOB, dir: ora.BIND_IN };
          }
          if (typeof p === 'string' && p.length > 32000) {
            return { val: p, type: ora.DB_TYPE_CLOB, dir: ora.BIND_IN };
          }
          return p;
        });
        if (!bindParams.length) bindParams = execParams;
      }

      const result    = await conn.execute(oraSql, bindParams, {
        outFormat:  ora.OUT_FORMAT_OBJECT,
        autoCommit: !isQuery,   // commit DML; don't commit SELECT
      });
      const rows      = normRows(result.rows ?? []);
      const rowCount  = result.rowsAffected ?? rows.length;
      const fields    = (result.metaData ?? []).map(m => ({ name: m.name?.toLowerCase(), dataTypeID: m.dbType }));
      return { rows, rowCount, fields };
    } finally {
      await conn.close();
    }
  }

  async getClient() {
    const ora  = getOracleDB();
    if (!this._pool) await this.createPool(this._poolOpts || {});
    const conn = await this._pool.getConnection();
    await conn.execute(`ALTER SESSION SET CURRENT_SCHEMA = ${this.cfg.schemaName.toUpperCase()}`);
    let _inTxn = false;
    return {
      query: async (sql, params = []) => {
        const trimmed = (sql || '').trim().toUpperCase();
        // Skip empty SQL and SQL comment no-ops (e.g. rewriteSqlForOracle returns
        // '' or '-- skip: ...' for SET search_path which Oracle doesn't need)
        if (!trimmed || trimmed.startsWith('--')) return { rows: [], rowCount: 0, fields: [] };
        // Oracle: BEGIN is implicit, intercept transaction control statements
        if (trimmed === 'BEGIN')    { _inTxn = true;  await conn.rollback(); return { rows: [], rowCount: 0, fields: [] }; }
        if (trimmed === 'COMMIT')   { _inTxn = false; await conn.commit();   return { rows: [], rowCount: 0, fields: [] }; }
        if (trimmed === 'ROLLBACK') { _inTxn = false; await conn.rollback(); return { rows: [], rowCount: 0, fields: [] }; }
        let oraSql2 = this._toOraclePlaceholders(sql);
        // Rewrite: handle __oraDate markers + repeated :N positional binds
        const fp2 = [];
        let bIdx2 = 1;
        // Rewrite placeholders: handle __oraDate markers AND plain ISO date strings.
        // coerceForColumn should produce { __oraDate } markers, but if it runs
        // without dbtype (stale cache) it falls back to a plain string like '2026-04-01'.
        // This layer catches BOTH cases so date binding always works regardless.
        // Helper: extract YYYY-MM-DD from any date value using LOCAL date parts.
        // CRITICAL: do NOT use toISOString() for JS Date objects — it converts to UTC
        // which gives the wrong date for IST (UTC+5:30) at midnight local time.
        // e.g. April 1 00:00 IST → toISOString() = "2026-03-31T18:30:00Z" → extracts March 31 ❌
        //      April 1 00:00 IST → getFullYear/Month/Date = 2026/4/1 → "2026-04-01" ✅
        const ISO_DATE_RE = /^(\d{4}-\d{2}-\d{2})(T.*)?$/;
        const toOraDate = (v) => {
          if (!v) return null;
          // JS Date object — use LOCAL date parts (not UTC/ISO)
          if (v instanceof Date && !isNaN(v.getTime())) {
            const yyyy = v.getFullYear();
            const mm   = String(v.getMonth() + 1).padStart(2, '0');
            const dd   = String(v.getDate()).padStart(2, '0');
            return `${yyyy}-${mm}-${dd}`;
          }
          // String — regex extracts YYYY-MM-DD prefix
          if (typeof v === 'string') {
            const m = v.trim().match(ISO_DATE_RE);
            return m ? m[1] : null;
          }
          return null;
        };

        // First pass: identify which column name each positional param maps to,
        // by scanning the SQL for column names in INSERT ... (col1, col2...) form.
        const _colNames = [];
        const _insertColMatch = sql.match(/INSERT\s+INTO\s+\S+\s*\(([^)]+)\)/i);
        if (_insertColMatch) {
          _insertColMatch[1].split(',').forEach(c => _colNames.push(c.trim().replace(/["]/g, '').toLowerCase()));
        }

        oraSql2 = oraSql2.replace(/:(\d+)/g, (m, n) => {
          const idx = parseInt(n) - 1;
          const p   = (params || [])[idx];

          // Case 0: __oraClob marker — explicit CLOB bind
          if (p && typeof p === 'object' && p.__oraClob !== undefined) {
            fp2.push({ val: p.__oraClob, type: ora.DB_TYPE_CLOB });
            return `:b${bIdx2++}`;
          }

          // Case 0b: auto-detect large strings (>32KB) — bind as CLOB
          if (typeof p === 'string' && p.length > 32000) {
            fp2.push({ val: p, type: ora.DB_TYPE_CLOB });
            return `:b${bIdx2++}`;
          }

          // Case 1: explicit __oraDate marker from coerceForColumn
          if (p && typeof p === 'object' && p.__oraDate) {
            fp2.push(p.__oraDate);
            return `TO_DATE(:b${bIdx2++},'YYYY-MM-DD')`;
          }

          // Case 2: JS Date object (returned by oracledb for DATE columns on read)
          // Use LOCAL date parts — toISOString() gives wrong date in IST timezone.
          if (p instanceof Date && !isNaN(p.getTime())) {
            const dateStr = toOraDate(p);
            if (dateStr) { fp2.push(dateStr); return `TO_DATE(:b${bIdx2++},'YYYY-MM-DD')`; }
          }

          // Case 3: ISO date string — '2026-04-01' OR '2026-04-01T00:00:00.000Z'
          if (typeof p === 'string') {
            const dateStr = toOraDate(p);
            if (dateStr) { fp2.push(dateStr); return `TO_DATE(:b${bIdx2++},'YYYY-MM-DD')`; }
          }



          fp2.push(p ?? null);
          return `:b${bIdx2++}`;
        });
        const oraSql = oraSql2;
        const _isQ   = /^\s*SELECT/i.test(oraSql);
        // Resolve :bN named binds + __oraClob / large-string CLOB markers
        const _rawParams = fp2.length ? fp2 : (params || []);
        const _namedBinds = [...oraSql.matchAll(/:b(\d+)/g)].map(m => parseInt(m[1]));
        let txnParams;
        if (_namedBinds.length > 0) {
          txnParams = {};
          for (const n of _namedBinds) {
            const p = _rawParams[n - 1];
            if (p && typeof p === 'object' && p.__oraClob !== undefined) {
              txnParams['b' + n] = { val: p.__oraClob, type: ora.DB_TYPE_CLOB, dir: ora.BIND_IN };
            } else if (typeof p === 'string' && p.length > 32000) {
              txnParams['b' + n] = { val: p, type: ora.DB_TYPE_CLOB, dir: ora.BIND_IN };
            } else {
              txnParams['b' + n] = (p === true ? 'T' : p === false ? 'F' : p) ?? null;
            }
          }
        } else {
          txnParams = _rawParams.map(p => {
            if (p && typeof p === 'object' && p.__oraClob !== undefined) {
              return { val: p.__oraClob, type: ora.DB_TYPE_CLOB, dir: ora.BIND_IN };
            }
            if (typeof p === 'string' && p.length > 32000) {
              return { val: p, type: ora.DB_TYPE_CLOB, dir: ora.BIND_IN };
            }
            return p === true ? 'T' : p === false ? 'F' : p;
          });
        }
        // [ORA TXN] debug log removed
        // [ORA PRM] debug log removed
        let result;
        try {
          result = await conn.execute(oraSql, txnParams, {
            outFormat:  ora.OUT_FORMAT_OBJECT,
            autoCommit: !_inTxn && !_isQ,
          });
        } catch (execErr) {
          const _errMsg = (execErr.message||'').split('\n')[0];
          // Suppress noisy expected errors: ORA-00955 (already exists), ORA-01031 (insufficient privileges)
          const _suppress = ['ORA-00955','ORA-01031','ORA-02261','ORA-02264','ORA-02275'];
          if (!_suppress.some(c => _errMsg.includes(c))) {
            console.error(`[ORA ERR] ${_errMsg}`);
            console.error(`[ORA SQL] ${oraSql.replace(/\s+/g,' ').substring(0,3000)}`);
          }
          throw execErr;
        }
        return {
          rows:     normRows(result.rows ?? []),
          rowCount: result.rowsAffected ?? (result.rows?.length ?? 0),
          fields:   (result.metaData ?? []).map(m => ({ name: m.name?.toLowerCase(), dataTypeID: m.dbType })),
        };
      },
      release: async () => {
        if (_inTxn) try { await conn.rollback(); } catch {}
        await conn.close();
      },
      _raw: conn,
    };
  }

  setSchemaSQL() {
    return `ALTER SESSION SET CURRENT_SCHEMA = ${this.cfg.schemaName.toUpperCase()}`;
  }

  // ── DDL helpers ─────────────────────────────────────────────────────────────

  columnType(field) {
    if (field.isReference && field.sql?.sourceField) return 'NUMBER(19)';
    switch (field.fieldType) {
      case 'numeric':  return `NUMBER(${field.fieldWidth || 18}, ${field.fieldDecimal || 0})`;
      case 'date':     return 'DATE';
      case 'datetime': return 'TIMESTAMP';
      // Oracle has no BOOLEAN column type — use VARCHAR2(1) with 'T'/'F'
      case 'binary':   return 'VARCHAR2(1)';
      default:         return `VARCHAR2(${field.fieldWidth || 50})`;
    }
  }

  createTableSQL(tableName, fields, opts = {}) {
    const { isGrid = false, masterTable = tableName } = opts;
    // Oracle: ALL identifiers UNQUOTED UPPERCASE — quoted lowercase causes ORA-00942
    const U = (s) => String(s).toUpperCase();

    const colDef = f => {
      const type    = this.columnType(f);
      const notNull = f.allowEmpty === false ? ' NOT NULL' : '';
      return `${U(f.name)} ${type}${notNull}`;
    };

    const gridCols = isGrid ? [
      `${U(masterTable)}ID  NUMBER(19)`,
      `SOURCEDETID          NUMBER(19)`,
      `TABLE_ROW            NUMBER(10)`,
      `SRCDC                VARCHAR2(6)`,
    ] : [];

    const auditCols = isGrid ? [] : [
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

    const cols = [
      `${U(tableName)}ID NUMBER(19) DEFAULT CSS_RECID_SEQ.NEXTVAL PRIMARY KEY`,
      ...fields.map(f => colDef(f)),
      ...gridCols,
      ...auditCols,
    ].join(', ');

    // Oracle: no IF NOT EXISTS — appQuery checks tableExists() before calling this
    return `CREATE TABLE ${U(tableName)} (${cols})`;
  }

  addColumnSQL(tableName, field) {
    const type    = this.columnType(field);
    const notNull = field.allowEmpty === false ? ' NOT NULL' : '';
    return `ALTER TABLE ${String(tableName).toUpperCase()} ADD ${String(field.name).toUpperCase()} ${type}${notNull}`;
  }

  dropColumnSQL(tableName, columnName) {
    return `ALTER TABLE ${String(tableName).toUpperCase()} DROP COLUMN ${String(columnName).toUpperCase()}`;
  }

  alterColumnTypeSQL(tableName, field) {
    const type = this.columnType(field);
    return `ALTER TABLE ${String(tableName).toUpperCase()} MODIFY ${String(field.name).toUpperCase()} ${type}`;
  }

  alterColumnNullSQL(tableName, columnName, notNull) {
    const T = String(tableName).toUpperCase();
    const C = String(columnName).toUpperCase();
    return notNull
      ? `ALTER TABLE ${T} MODIFY ${C} NOT NULL`
      : `ALTER TABLE ${T} MODIFY ${C} NULL`;
  }

  // ── Introspection ───────────────────────────────────────────────────────────

  async tableExists(tableName) {
    const { rows } = await this.query(
      `SELECT 1 FROM ALL_TABLES
        WHERE OWNER = UPPER(:1) AND TABLE_NAME = UPPER(:2)`,
      [this.cfg.schemaName, tableName]
    );
    return rows.length > 0;
  }

  async getColumns(tableName) {
    const { rows } = await this.query(
      `SELECT COLUMN_NAME      AS column_name,
              DATA_TYPE        AS data_type,
              CHAR_LENGTH      AS character_maximum_length,
              DATA_PRECISION   AS numeric_precision,
              DATA_SCALE       AS numeric_scale,
              NULLABLE         AS is_nullable
         FROM ALL_TAB_COLUMNS
        WHERE OWNER = UPPER(:1) AND TABLE_NAME = UPPER(:2)`,
      [this.cfg.schemaName, tableName]
    );
    // Normalise is_nullable to 'YES'/'NO' like information_schema
    return rows.map(r => {
      // oracledb returns column aliases in UPPERCASE even with AS lowercase alias
      // Normalise all possible key cases defensively
      const colName   = (r.column_name   ?? r.COLUMN_NAME   ?? '').toLowerCase();
      const dataType  = (r.data_type     ?? r.DATA_TYPE     ?? '').toLowerCase();
      const charLen   = r.character_maximum_length ?? r.CHARACTER_MAXIMUM_LENGTH ?? null;
      const numPrec   = r.numeric_precision        ?? r.NUMERIC_PRECISION        ?? null;
      const numScale  = r.numeric_scale            ?? r.NUMERIC_SCALE            ?? null;
      const nullable  = (r.is_nullable ?? r.IS_NULLABLE ?? 'Y');
      return {
        column_name:              colName,
        data_type:                dataType,
        character_maximum_length: charLen,
        numeric_precision:        numPrec,
        numeric_scale:            numScale,
        is_nullable:              (nullable === 'Y' || nullable === 'YES') ? 'YES' : 'NO',
      };
    });
  }

  async constraintExists(tableName, constraintName) {
    const { rows } = await this.query(
      `SELECT 1 FROM ALL_CONSTRAINTS
        WHERE OWNER = UPPER(:1) AND TABLE_NAME = UPPER(:2)
          AND CONSTRAINT_NAME = UPPER(:3)`,
      [this.cfg.schemaName, tableName, constraintName]
    );
    return rows.length > 0;
  }

  async getUniqueColumn(tableName) {
    const { rows } = await this.query(
      `SELECT cc.COLUMN_NAME
         FROM ALL_CONSTRAINTS c
         JOIN ALL_CONS_COLUMNS cc
           ON cc.OWNER = c.OWNER AND cc.CONSTRAINT_NAME = c.CONSTRAINT_NAME
        WHERE c.OWNER       = UPPER(:1)
          AND c.TABLE_NAME  = UPPER(:2)
          AND c.CONSTRAINT_TYPE = 'U'
          AND ROWNUM = 1`,
      [this.cfg.schemaName, tableName]
    );
    return rows[0]?.column_name?.toLowerCase() ?? null;
  }

  async getUserTables() {
    const { rows } = await this.query(
      `SELECT TABLE_NAME AS table_name
         FROM ALL_TABLES
        WHERE OWNER = UPPER(:1)
        ORDER BY TABLE_NAME`,
      [this.cfg.schemaName]
    );
    return rows.map(r => ({ table_name: r.table_name?.toLowerCase() }));
  }

  // ── DML builders ────────────────────────────────────────────────────────────

  buildInsertSQL(tableName, cols, extraCols = [], pkCol, opts = {}) {
    const { hasTsid = false } = opts;
    const allCols   = [...cols, ...(hasTsid ? ['"tsid"'] : []), ...extraCols];
    const allParams = allCols.map((_, i) => `:${i + 1}`);
    // Oracle RETURNING ... INTO requires an OUT bind — handled in the route layer
    return {
      sql: `INSERT INTO "${tableName}" (${allCols.join(', ')})
            VALUES (${allParams.join(', ')})
            RETURNING "${pkCol}" INTO :out_id`,
      paramOffset: allCols.length,
      hasOutBind:  true,    // signal to caller to add { dir: BIND_OUT } bind
    };
  }

  buildUpsertSQL(tableName, cols, pkCol, uqCol, opts = {}) {
    // Oracle MERGE INTO ... USING DUAL
    const srcCols   = cols.map((c, i) => `:${i + 1} AS "${c}"`).join(', ');
    const updateSet = cols.filter(c => c !== pkCol)
                         .map(c => `t."${c}" = s."${c}"`).join(', ');
    const insCols   = cols.map(c => `"${c}"`).join(', ');
    const insVals   = cols.map(c => `s."${c}"`).join(', ');
    return (
      `MERGE INTO "${tableName}" t` +
      ` USING (SELECT ${srcCols} FROM DUAL) s` +
      ` ON (t."${uqCol}" = s."${uqCol}")` +
      ` WHEN MATCHED THEN UPDATE SET ${updateSet}` +
      ` WHEN NOT MATCHED THEN INSERT (${insCols}) VALUES (${insVals})`
    );
  }

  buildUpdateSQL(tableName, cols, pkCol, paramOffset) {
    const setClauses = cols.map((c, i) => `"${c}" = :${i + 1}`).join(', ');
    const len = cols.length;
    return (
      `UPDATE "${tableName}"` +
      ` SET ${setClauses}, "updateby" = :${len + 1}, "updateon" = SYSDATE` +
      ` WHERE "${pkCol}" = :${len + 2}`
    );
  }

  // ── Type coercion ────────────────────────────────────────────────────────────

  /**
   * Oracle-specific coerce: strings that look like dates MUST be converted to
   * JS Date objects before binding — oracledb thin mode does NOT accept ISO
   * strings for DATE/TIMESTAMP columns (ORA-01861 literal does not match format).
   */
  coerce(value, dataType) {
    if (value === null || value === undefined) return null;
    const dt = (dataType || '').toLowerCase();
    // Oracle DATE stores date+time. To store DATE-only (no time):
    // Return a special marker object { __oraDate: 'YYYY-MM-DD' } that the
    // query() method rewrites to TO_DATE(:N,'YYYY-MM-DD') in the SQL.
    // For TIMESTAMP, pass a JS Date normally.
    if (dt === 'date' || dt.includes('timestamp')) {
      const parseDate = (v) => {
        if (v instanceof Date) return v;
        if (typeof v !== 'string' || !v.trim()) return null;
        const s = v.trim();
        const m1 = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (m1) return new Date(+m1[1], +m1[2]-1, +m1[3]);
        const m2 = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        if (m2) return new Date(+m2[3], +m2[2]-1, +m2[1]);
        const d = new Date(s);
        return isNaN(d.getTime()) ? null : d;
      };
      const d = parseDate(value);
      if (!d) return null;
      if (dt === 'date') {
        // Return special marker — query() will rewrite to TO_DATE(:N,'YYYY-MM-DD')
        const yyyy = d.getFullYear();
        const mm   = String(d.getMonth()+1).padStart(2,'0');
        const dd   = String(d.getDate()).padStart(2,'0');
        return { __oraDate: `${yyyy}-${mm}-${dd}` };
      }
      return d; // TIMESTAMP — bind as JS Date
    }
    // NUMBER, FLOAT
    if (dt === 'number' || dt.includes('numeric') || dt.includes('decimal') || dt.includes('float')) {
      if (typeof value === 'number') return value;
      const n = Number(value);
      return isNaN(n) ? null : n;
    }
    // VARCHAR2, CHAR — boolean string values ('true'/'false') keep as 'T'/'F'
    if (typeof value === 'boolean') return value ? 'T' : 'F';
    if (value === 'true')  return 'T';
    if (value === 'false') return 'F';
    // Everything else: string
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }

  resultTypeFamily(field) {
    // oracledb DB_TYPE constants (2010=NUMBER, 2003=DATE, 2012=TIMESTAMP, 2007=BOOLEAN equiv)
    if ([2010, 2011].includes(field.dataTypeID)) return 'numeric';
    if (field.dataTypeID === 2007)               return 'boolean';
    return 'string';
  }

  // ── Expressions ─────────────────────────────────────────────────────────────

  nowExpr()  { return 'SYSDATE'; }

  ilikeExpr(column, placeholder) {
    // Oracle: unquoted = uppercase. Use UPPER() on both sides for case-insensitive match.
    return `UPPER(${column.toUpperCase()}) LIKE UPPER(${placeholder})`;
  }

  pkDefaultExpr()    { return `CSS_RECID_SEQ.NEXTVAL`; }

  createSequenceSQL() {
    const schema = this.cfg.schemaName.toUpperCase();
    return `
      DECLARE v NUMBER;
      BEGIN
        SELECT COUNT(*) INTO v FROM ALL_SEQUENCES
         WHERE SEQUENCE_OWNER = '${schema}'
           AND SEQUENCE_NAME  = 'CSS_RECID_SEQ';
        IF v = 0 THEN
          EXECUTE IMMEDIATE 'CREATE SEQUENCE CSS_RECID_SEQ START WITH 10000000000001 INCREMENT BY 1';
        END IF;
      END;`;
  }

  // ── Trigger DDL ─────────────────────────────────────────────────────────────

  buildTriggerDDL(tableName, trigger) {
    const name    = trigger.name.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const event   = (trigger.triggerEvent || 'BEFORE').toUpperCase();
    const ops     = (trigger.triggerOps   || 'UPDATE').toUpperCase();
    const rowStmt = trigger.timing === 'STATEMENT' ? '' : 'FOR EACH ROW';
    const body    = (trigger.body || '  NULL;').trimEnd();

    // Oracle: no separate function — logic is inline in the trigger body
    const triggerDDL = [
      `CREATE OR REPLACE TRIGGER "${name}"`,
      `  ${event} ${ops}`,
      `  ON "${tableName}"`,
      `  ${rowStmt}`,
      `BEGIN`,
      body,
      `END;`,
    ].join('\n');

    return { fnDDL: null, triggerDDL };
  }

  dropTriggerSQL(tableName, triggerName) {
    const name = triggerName.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    return [`DROP TRIGGER ${name}`];   // Oracle: unquoted uppercase, no IF EXISTS
  }

  // ── Param SQL builder ────────────────────────────────────────────────────────

  buildParamSQL(sql, params, paramTypes = {}) {
    // Oracle requires each bind placeholder occurrence to have its own positional index.
    // Unlike PostgreSQL, Oracle counts :1 appearing twice as 2 separate bindings.
    // So we assign a NEW index for every occurrence, pushing the same value each time.
    const paramValues = [];
    let idx = 1;

    // IN (:param) → Oracle REGEXP_SUBSTR expansion
    let processed = sql.trim().replace(/;+$/, '').replace(
      /\bIN\s*\(\s*:([a-zA-Z_][a-zA-Z0-9_]*)\s*\)/gi,
      (_, name) => {
        const raw = params[name] !== undefined ? params[name] : null;
        const val = raw !== null ? String(raw) : null;
        const i1  = idx++;   // first use  (REGEXP_SUBSTR arg)
        const i2  = idx++;   // second use (REGEXP_COUNT arg)
        paramValues.push(val, val);
        return `IN (SELECT TRIM(REGEXP_SUBSTR(:${i1},'[^,]+',1,LEVEL)) FROM DUAL CONNECT BY LEVEL <= REGEXP_COUNT(:${i2},',')+1)`;
      }
    );

    // :param → :N  — each occurrence gets its OWN index + value
    // This satisfies Oracle NJS-098: bind count must equal placeholder occurrence count
    processed = processed.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
      const raw = params[name] !== undefined ? params[name] : null;
      paramValues.push(raw ?? null);
      return `:${idx++}`;
    });

    return { sql: processed, values: paramValues };
  }
}

module.exports = OracleAdapter;