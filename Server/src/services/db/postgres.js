/**
 * postgres.js — PostgreSQL Adapter
 * ==================================
 * Wraps the existing `pg` Pool. All PostgreSQL-specific SQL lives here.
 * Routes import only the adapter interface — never `pg` directly.
 */

'use strict';

const { Pool }  = require('pg');
const BaseAdapter = require('./adapter');

// Safe large-int coercion: pg driver infers OID 23 (integer) for JS numbers.
// Bigint PKs like 10000000000050 overflow int4 → send as string.
const PG_INT_MAX = 2147483647;
function pgSafe(v) {
  if (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) > PG_INT_MAX)
    return String(v);
  return v;
}

// PostgreSQL OID → type family
const PG_NUMERIC_OIDS = new Set([20, 21, 23, 700, 701, 1700]);
const PG_BOOL_OIDS    = new Set([16]);

class PostgresAdapter extends BaseAdapter {
  constructor(cfg) {
    super(cfg);
    this._pool = null;
  }

  // ── Pool ────────────────────────────────────────────────────────────────────

  createPool(poolOpts = {}) {
    const { cfg } = this;
    this._pool = new Pool({
      host:     cfg.host,
      port:     cfg.port,
      database: cfg.database,
      user:     cfg.user,
      password: cfg.password,
      max:                     poolOpts.max                     ?? 25,
      idleTimeoutMillis:       poolOpts.idleTimeoutMillis       ?? 30000,
      connectionTimeoutMillis: poolOpts.connectionTimeoutMillis ?? 10000,
      statement_timeout:       poolOpts.statementTimeout        ?? 30000,
    });
    this._pool.on('error', err =>
      console.error(`[pg:${cfg.schemaName}]`, err.message));
    return this._pool;
  }

  async closePool() {
    if (this._pool) { await this._pool.end(); this._pool = null; }
  }

  // ── Core query ──────────────────────────────────────────────────────────────

  async query(sql, params = []) {
    const client = await this._pool.connect();
    try {
      await client.query(`SET search_path TO "${this.cfg.schemaName}", public`);
      const result = await client.query(sql, params);
      return { rows: result.rows, rowCount: result.rowCount, fields: result.fields };
    } finally {
      client.release();
    }
  }

  async getClient() {
    const client = await this._pool.connect();
    await client.query(`SET search_path TO "${this.cfg.schemaName}", public`);
    // Wrap to add a uniform release() and query() surface
    return {
      query:   (sql, params) => client.query(sql, params),
      release: ()            => client.release(),
      _raw:    client,
    };
  }

  // ── Schema isolation ────────────────────────────────────────────────────────

  setSchemaSQL() {
    return `SET search_path TO "${this.cfg.schemaName}", public`;
  }

  // ── DDL helpers ─────────────────────────────────────────────────────────────

  columnType(field) {
    if (field.isReference && field.sql?.sourceField) return 'BIGINT';
    switch (field.fieldType) {
      case 'numeric':  return `NUMERIC(${field.fieldWidth || 18}, ${field.fieldDecimal || 0})`;
      case 'date':     return 'DATE';
      case 'datetime': return 'TIMESTAMP';
      case 'binary':   return 'BOOLEAN';
      default:         return `VARCHAR(${field.fieldWidth || 50})`;
    }
  }

  createTableSQL(tableName, fields, opts = {}) {
    const { isGrid = false, masterTable = tableName } = opts;

    const colDef = f => {
      const type    = this.columnType(f);
      const notNull = f.allowEmpty === false ? ' NOT NULL' : '';
      return `"${f.name}" ${type}${notNull}`;
    };

    const gridCols = isGrid ? [
      `"${masterTable}id" BIGINT`,
      `"sourcedetid"      BIGINT`,
      `"table_row"        INTEGER`,
      `"srcdc"            VARCHAR(6)`,
    ] : [];

    const auditCols = isGrid ? [] : [
      `"tsid"      VARCHAR(6)`,
      `"cancel"    VARCHAR(1)`,
      `"sourceid"  BIGINT`,
      `"mapname"   VARCHAR(25)`,
      `"postname"  VARCHAR(25)`,
      `"username"  VARCHAR(25)`,
      `"createdby" VARCHAR(60)`,
      `"createdon" TIMESTAMP DEFAULT NOW()`,
      `"updateby"  VARCHAR(60)`,
      `"updateon"  TIMESTAMP DEFAULT NOW()`,
    ];

    const cols = [
      `"${tableName}id" BIGINT DEFAULT nextval('css_recid_seq') PRIMARY KEY`,
      ...fields.map(f => colDef(f)),
      ...gridCols,
      ...auditCols,
    ].join(', ');

    return `CREATE TABLE IF NOT EXISTS "${tableName}" (${cols})`;
  }

  addColumnSQL(tableName, field) {
    const type    = this.columnType(field);
    const notNull = field.allowEmpty === false ? ' NOT NULL' : '';
    return `ALTER TABLE "${tableName}" ADD COLUMN IF NOT EXISTS "${field.name}" ${type}${notNull}`;
  }

  dropColumnSQL(tableName, columnName) {
    return `ALTER TABLE "${tableName}" DROP COLUMN IF EXISTS "${columnName}"`;
  }

  alterColumnTypeSQL(tableName, field) {
    const type = this.columnType(field);
    return `ALTER TABLE "${tableName}" ALTER COLUMN "${field.name}" TYPE ${type} USING "${field.name}"::text::${type}`;
  }

  alterColumnNullSQL(tableName, columnName, notNull) {
    return notNull
      ? `ALTER TABLE "${tableName}" ALTER COLUMN "${columnName}" SET NOT NULL`
      : `ALTER TABLE "${tableName}" ALTER COLUMN "${columnName}" DROP NOT NULL`;
  }

  // ── Introspection ───────────────────────────────────────────────────────────

  async tableExists(tableName) {
    const { rows } = await this.query(
      `SELECT 1 FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_name = $1`,
      [tableName]
    );
    return rows.length > 0;
  }

  async getColumns(tableName) {
    const { rows } = await this.query(
      `SELECT column_name, data_type, character_maximum_length,
              numeric_precision, numeric_scale, is_nullable
         FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = $1`,
      [tableName]
    );
    return rows;
  }

  async constraintExists(tableName, constraintName) {
    const { rows } = await this.query(
      `SELECT 1 FROM information_schema.table_constraints
        WHERE table_schema = current_schema()
          AND table_name      = $1
          AND constraint_name = $2`,
      [tableName, constraintName]
    );
    return rows.length > 0;
  }

  async getUniqueColumn(tableName) {
    const { rows } = await this.query(
      `SELECT a.attname
         FROM pg_constraint c
         JOIN pg_attribute  a ON a.attrelid = c.conrelid
                              AND a.attnum   = ANY(c.conkey)
        WHERE c.contype    = 'u'
          AND c.conrelid   = '"${tableName}"'::regclass
        LIMIT 1`
    );
    return rows[0]?.attname ?? null;
  }

  async getUserTables() {
    const { rows } = await this.query(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = current_schema()
          AND table_type   = 'BASE TABLE'
        ORDER BY table_name`
    );
    return rows;
  }

  // ── DML builders ────────────────────────────────────────────────────────────

  buildInsertSQL(tableName, cols, extraCols = [], pkCol, opts = {}) {
    const { hasTsid = false } = opts;
    const allCols   = [...cols, ...(hasTsid ? ['"tsid"'] : []), ...extraCols];
    const allParams = allCols.map((_, i) => `$${i + 1}`);
    return {
      sql: `INSERT INTO "${tableName}" (${allCols.join(', ')})
            VALUES (${allParams.join(', ')})
            RETURNING "${pkCol}" AS id`,
      paramOffset: allCols.length,
    };
  }

  buildUpsertSQL(tableName, cols, pkCol, uqCol, opts = {}) {
    const colNames   = cols.map(c => `"${c}"`).join(', ');
    const colParams  = cols.map((_, i) => `$${i + 1}`).join(', ');
    const updateCols = cols.filter(c => c !== pkCol);
    const setClause  = updateCols.map(c => `"${c}" = EXCLUDED."${c}"`).join(', ');
    return (
      `INSERT INTO "${tableName}" (${colNames}) VALUES (${colParams})` +
      ` ON CONFLICT ("${uqCol}") DO UPDATE SET ${setClause}, "updateby" = EXCLUDED."username", "updateon" = NOW()` +
      ` RETURNING "${pkCol}" AS id`
    );
  }

  buildUpdateSQL(tableName, cols, pkCol, paramOffset) {
    const setClauses = cols.map((c, i) => `"${c}" = $${i + 1}`).join(', ');
    return (
      `UPDATE "${tableName}"` +
      ` SET ${setClauses}, updateby = $${cols.length + 1}, updateon = NOW()` +
      ` WHERE "${pkCol}" = $${cols.length + 2}`
    );
  }

  // ── Type coercion ────────────────────────────────────────────────────────────

  resultTypeFamily(field) {
    if (PG_NUMERIC_OIDS.has(field.dataTypeID)) return 'numeric';
    if (PG_BOOL_OIDS.has(field.dataTypeID))    return 'boolean';
    return 'string';
  }

  // ── Expressions ─────────────────────────────────────────────────────────────

  nowExpr()  { return 'NOW()'; }

  ilikeExpr(column, placeholder) {
    return `"${column}" ILIKE ${placeholder}`;
  }

  pkDefaultExpr()    { return `nextval('css_recid_seq')`; }

  createSequenceSQL() {
    return `CREATE SEQUENCE IF NOT EXISTS css_recid_seq START 10000000000001`;
  }

  // ── Trigger DDL ─────────────────────────────────────────────────────────────

  buildTriggerDDL(tableName, trigger) {
    const name    = trigger.name.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const fnName  = `${name}_fn`;
    const event   = (trigger.triggerEvent || 'BEFORE').toUpperCase();
    const ops     = (trigger.triggerOps   || 'UPDATE').toUpperCase();
    const rowStmt = trigger.timing === 'STATEMENT' ? 'FOR EACH STATEMENT' : 'FOR EACH ROW';
    // DELETE trigger: NEW is NULL — RETURN NEW would silently cancel the delete
    const body    = /DELETE/i.test(ops) ? (trigger.body || '  RETURN NEW;').trimEnd().replace(/RETURN\s+NEW\s*;/gi, 'RETURN COALESCE(NEW, OLD);') : (trigger.body || '  RETURN NEW;').trimEnd();

    const fnDDL = [
      `CREATE OR REPLACE FUNCTION "${fnName}"()`,
      `RETURNS TRIGGER LANGUAGE plpgsql AS $$`,
      `BEGIN`,
      body,
      `END;`,
      `$$;`,
    ].join('\n');

    const triggerDDL = [
      `CREATE OR REPLACE TRIGGER "${name}"`,
      `  ${event} ${ops}`,
      `  ON "${tableName}"`,
      `  ${rowStmt}`,
      `  EXECUTE FUNCTION "${fnName}"();`,
    ].join('\n');

    return { fnDDL, triggerDDL };
  }

  dropTriggerSQL(tableName, triggerName) {
    const name   = triggerName.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const fnName = `${name}_fn`;
    return [
      `DROP TRIGGER IF EXISTS "${name}" ON "${tableName}"`,
      `DROP FUNCTION IF EXISTS "${fnName}"()`,
    ];
  }

  // ── Param SQL builder ────────────────────────────────────────────────────────

  buildParamSQL(sql, params, paramTypes = {}) {
    const paramValues = [];
    const paramMap    = {};
    const paramCasts  = {};
    let idx = 1;

    const inferCast = (name, value) => {
      const fieldType = paramTypes[name];
      if (fieldType) {
        const ft = String(fieldType).toLowerCase();
        if (ft === 'date')                                       return '::date';
        if (ft === 'datetime')                                   return '::timestamp';
        if (ft === 'numeric')                                    return '::numeric';
        if (ft === 'binary' || ft === 'boolean')                return '::boolean';
        if (ft === 'character' || ft === 'char' || ft === 'varchar') return '::varchar';
      }
      if (value === null || value === undefined) return '::varchar';
      if (typeof value === 'string') {
        if (/^\d{4}-\d{2}-\d{2}$/.test(value) || /^\d{2}\/\d{2}\/\d{4}$/.test(value))
          return '::date';
        return '::varchar';
      }
      if (typeof value === 'number')  return '::numeric';
      if (typeof value === 'boolean') return '::boolean';
      const lp = name.toLowerCase();
      if (lp.includes('date') || lp.endsWith('_dt')) return '::date';
      return '::varchar';
    };

    // IN (:param) → = ANY(string_to_array($N, ','))
    let processed = sql.trim().replace(/;+$/, '').replace(
      /\bIN\s*\(\s*:([a-zA-Z_][a-zA-Z0-9_]*)\s*\)/gi,
      (_, name) => {
        if (!(name in paramMap)) {
          paramMap[name] = idx++;
          const raw = params[name] !== undefined ? params[name] : null;
          paramValues.push(raw !== null ? String(raw) : null);
          paramCasts[name] = '';
        }
        return `= ANY(string_to_array($${paramMap[name]}, ','))`;
      }
    );

    // :param → $N::cast
    processed = processed.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
      if (!(name in paramMap)) {
        paramMap[name] = idx++;
        const raw = pgSafe(params[name] !== undefined ? params[name] : null);
        paramValues.push(raw);
        paramCasts[name] = inferCast(name, params[name] !== undefined ? params[name] : null);
      }
      return `$${paramMap[name]}${paramCasts[name] ?? '::varchar'}`;
    });

    return { sql: processed, values: paramValues };
  }
}

module.exports = PostgresAdapter;