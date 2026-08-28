/**
 * mssql.js — Microsoft SQL Server Adapter
 * ==========================================
 * Requires: npm install mssql
 *
 * Key SQL Server differences vs PostgreSQL:
 *   • Schema isolation: USE [schema] or prefix all tables with [schema].
 *   • Sequences: Use IDENTITY(1,1) on PK OR a shared SEQUENCE object (SQL Server 2012+)
 *   • RETURNING: OUTPUT INSERTED.pkid  (inline in INSERT/UPDATE)
 *   • Upsert: MERGE INTO ... USING (VALUES ...) AS src
 *   • No ILIKE: LIKE is case-insensitive by default (depends on collation)
 *   • Timestamps: GETDATE() (not NOW())
 *   • Type cast: CAST(x AS type) or CONVERT(type, x)
 *   • Trigger language: T-SQL (inline, similar structure to PL/SQL)
 *   • Boolean: BIT (not BOOLEAN)
 *   • ADD COLUMN IF NOT EXISTS: must check sys.columns first
 *   • Param placeholders: @p1 @p2 ... (mssql driver uses named params)
 *   • Constraint introspection: INFORMATION_SCHEMA (same as PG — easy!)
 */

'use strict';

const BaseAdapter = require('./adapter');

let mssqlLib;
function getMssql() {
  if (!mssqlLib) {
    try {
      mssqlLib = require('mssql');
    } catch {
      throw new Error('mssql is not installed. Run: npm install mssql');
    }
  }
  return mssqlLib;
}

class MssqlAdapter extends BaseAdapter {
  constructor(cfg) {
    super(cfg);
    this._pool = null;
  }

  // ── Pool ────────────────────────────────────────────────────────────────────

  async createPool(poolOpts = {}) {
    const sql = getMssql();
    this._pool = await sql.connect({
      server:   this.cfg.host,
      port:     this.cfg.port ?? 1433,
      database: this.cfg.database,
      user:     this.cfg.user,
      password: this.cfg.password,
      options: {
        encrypt:              this.cfg.encrypt ?? false,
        trustServerCertificate: true,
        enableArithAbort:     true,
      },
      pool: {
        max:             poolOpts.max                     ?? 25,
        min:             2,
        idleTimeoutMillis: poolOpts.idleTimeoutMillis     ?? 30000,
        acquireTimeoutMillis: poolOpts.connectionTimeoutMillis ?? 10000,
      },
    });
    return this._pool;
  }

  async closePool() {
    if (this._pool) { await this._pool.close(); this._pool = null; }
  }

  // ── Core query ──────────────────────────────────────────────────────────────

  // Convert $1 $2 → @p1 @p2 for mssql
  _toMssqlSQL(sql, params) {
    const converted = sql.replace(/\$(\d+)/g, (_, n) => `@p${n}`);
    return converted;
  }

  async query(sql, params = []) {
    const msql    = getMssql();
    if (!this._pool) await this.createPool(this._poolOpts || {});
    const request = this._pool.request();
    // Set schema context via USE — actually mssql uses schema prefix
    // For SQL Server we prefix with schema name in all queries
    params.forEach((p, i) => request.input(`p${i + 1}`, p));
    const mSql   = this._toMssqlSQL(sql, params);
    const result = await request.query(mSql);
    return {
      rows:     result.recordset ?? [],
      rowCount: result.rowsAffected?.[0] ?? (result.recordset?.length ?? 0),
      fields:   result.recordset?.columns
                  ? Object.entries(result.recordset.columns).map(([name, meta]) => ({ name, dataTypeID: meta.type?.id }))
                  : [],
    };
  }

  async getClient() {
    const msql      = getMssql();
    if (!this._pool) await this.createPool(this._poolOpts || {});
    const request   = this._pool.request();
    let   paramIdx  = 0;
    return {
      query: async (sql, params = []) => {
        const req = this._pool.request();
        params.forEach((p, i) => req.input(`p${i + 1}`, p));
        const mSql   = this._toMssqlSQL(sql, params);
        const result = await req.query(mSql);
        return {
          rows:     result.recordset ?? [],
          rowCount: result.rowsAffected?.[0] ?? 0,
          fields:   [],
        };
      },
      release: () => {},   // mssql uses pooled requests, no explicit release
      _raw:    request,
    };
  }

  setSchemaSQL() {
    // SQL Server uses schema prefix on all objects — no SET schema command.
    // We prepend the schema name on table references in DDL/DML.
    // This method returns empty string — schema is handled via _schemaPrefix().
    return '';
  }

  _schemaPrefix() {
    return this.cfg.schemaName ? `[${this.cfg.schemaName}].` : '';
  }

  // ── DDL helpers ─────────────────────────────────────────────────────────────

  columnType(field) {
    if (field.isReference && field.sql?.sourceField) return 'BIGINT';
    switch (field.fieldType) {
      case 'numeric':  return `DECIMAL(${field.fieldWidth || 18}, ${field.fieldDecimal || 0})`;
      case 'date':     return 'DATE';
      case 'datetime': return 'DATETIME2';
      case 'binary':   return 'BIT';
      default:         return `NVARCHAR(${field.fieldWidth || 50})`;
    }
  }

  createTableSQL(tableName, fields, opts = {}) {
    const { isGrid = false, masterTable = tableName } = opts;
    const prefix = this._schemaPrefix();

    const colDef = f => {
      const type    = this.columnType(f);
      const notNull = f.allowEmpty === false ? ' NOT NULL' : ' NULL';
      return `[${f.name}] ${type}${notNull}`;
    };

    const gridCols = isGrid ? [
      `[${masterTable}id] BIGINT NULL`,
      `[sourcedetid]      BIGINT NULL`,
      `[table_row]        INT NULL`,
      `[srcdc]            NVARCHAR(6) NULL`,
    ] : [];

    const auditCols = isGrid ? [] : [
      `[tsid]      NVARCHAR(6)  NULL`,
      `[cancel]    NVARCHAR(1)  NULL`,
      `[sourceid]  BIGINT       NULL`,
      `[mapname]   NVARCHAR(25) NULL`,
      `[postname]  NVARCHAR(25) NULL`,
      `[username]  NVARCHAR(25) NULL`,
      `[createdby] NVARCHAR(60) NULL`,
      `[createdon] DATETIME2    DEFAULT GETDATE()`,
      `[updateby]  NVARCHAR(60) NULL`,
      `[updateon]  DATETIME2    DEFAULT GETDATE()`,
    ];

    const cols = [
      // SQL Server 2012+ SEQUENCE for shared PK (mirrors css_recid_seq)
      `[${tableName}id] BIGINT DEFAULT (NEXT VALUE FOR [css_recid_seq]) PRIMARY KEY`,
      ...fields.map(f => colDef(f)),
      ...gridCols,
      ...auditCols,
    ].join(', ');

    // SQL Server: no IF NOT EXISTS — caller checks tableExists() first
    return `CREATE TABLE ${prefix}[${tableName}] (${cols})`;
  }

  addColumnSQL(tableName, field) {
    const prefix  = this._schemaPrefix();
    const type    = this.columnType(field);
    const notNull = field.allowEmpty === false ? ' NOT NULL' : ' NULL';
    // No IF NOT EXISTS in SQL Server — caller must check column existence
    return `ALTER TABLE ${prefix}[${tableName}] ADD [${field.name}] ${type}${notNull}`;
  }

  dropColumnSQL(tableName, columnName) {
    const prefix = this._schemaPrefix();
    return `ALTER TABLE ${prefix}[${tableName}] DROP COLUMN [${columnName}]`;
  }

  alterColumnTypeSQL(tableName, field) {
    const prefix  = this._schemaPrefix();
    const type    = this.columnType(field);
    return `ALTER TABLE ${prefix}[${tableName}] ALTER COLUMN [${field.name}] ${type}`;
  }

  alterColumnNullSQL(tableName, columnName, notNull) {
    // SQL Server needs the type repeated in ALTER COLUMN — requires knowing current type.
    // Returned as a template; caller must substitute {TYPE}
    const prefix = this._schemaPrefix();
    return notNull
      ? `ALTER TABLE ${prefix}[${tableName}] ALTER COLUMN [${columnName}] {TYPE} NOT NULL`
      : `ALTER TABLE ${prefix}[${tableName}] ALTER COLUMN [${columnName}] {TYPE} NULL`;
  }

  // ── Introspection ───────────────────────────────────────────────────────────

  async tableExists(tableName) {
    const { rows } = await this.query(
      `SELECT 1 FROM INFORMATION_SCHEMA.TABLES
        WHERE TABLE_SCHEMA = @p1 AND TABLE_NAME = @p2`,
      [this.cfg.schemaName, tableName]
    );
    return rows.length > 0;
  }

  async getColumns(tableName) {
    const { rows } = await this.query(
      `SELECT COLUMN_NAME               AS column_name,
              DATA_TYPE                 AS data_type,
              CHARACTER_MAXIMUM_LENGTH  AS character_maximum_length,
              NUMERIC_PRECISION         AS numeric_precision,
              NUMERIC_SCALE             AS numeric_scale,
              IS_NULLABLE               AS is_nullable
         FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = @p1 AND TABLE_NAME = @p2`,
      [this.cfg.schemaName, tableName]
    );
    return rows.map(r => ({
      ...r,
      column_name: r.column_name?.toLowerCase(),
      data_type:   r.data_type?.toLowerCase(),
    }));
  }

  async constraintExists(tableName, constraintName) {
    const { rows } = await this.query(
      `SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
        WHERE TABLE_SCHEMA = @p1 AND TABLE_NAME = @p2
          AND CONSTRAINT_NAME = @p3`,
      [this.cfg.schemaName, tableName, constraintName]
    );
    return rows.length > 0;
  }

  async getUniqueColumn(tableName) {
    const { rows } = await this.query(
      `SELECT TOP 1 kcu.COLUMN_NAME
         FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
         JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
           ON kcu.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
          AND kcu.TABLE_SCHEMA    = tc.TABLE_SCHEMA
        WHERE tc.CONSTRAINT_TYPE = 'UNIQUE'
          AND tc.TABLE_SCHEMA    = @p1
          AND tc.TABLE_NAME      = @p2`,
      [this.cfg.schemaName, tableName]
    );
    return rows[0]?.column_name?.toLowerCase() ?? null;
  }

  async getUserTables() {
    const { rows } = await this.query(
      `SELECT TABLE_NAME AS table_name
         FROM INFORMATION_SCHEMA.TABLES
        WHERE TABLE_SCHEMA = @p1 AND TABLE_TYPE = 'BASE TABLE'
        ORDER BY TABLE_NAME`,
      [this.cfg.schemaName]
    );
    return rows.map(r => ({ table_name: r.table_name?.toLowerCase() }));
  }

  // ── DML builders ────────────────────────────────────────────────────────────

  buildInsertSQL(tableName, cols, extraCols = [], pkCol, opts = {}) {
    const { hasTsid = false } = opts;
    const prefix  = this._schemaPrefix();
    const allCols = [...cols, ...(hasTsid ? ['tsid'] : []), ...extraCols];
    const allPH   = allCols.map((_, i) => `@p${i + 1}`);
    return {
      sql: `INSERT INTO ${prefix}[${tableName}] (${allCols.map(c => `[${c}]`).join(', ')})
            OUTPUT INSERTED.[${pkCol}] AS id
            VALUES (${allPH.join(', ')})`,
      paramOffset: allCols.length,
    };
  }

  buildUpsertSQL(tableName, cols, pkCol, uqCol, opts = {}) {
    const prefix    = this._schemaPrefix();
    const srcCols   = cols.map((c, i) => `@p${i + 1} AS [${c}]`).join(', ');
    const updateSet = cols.filter(c => c !== pkCol)
                         .map(c => `t.[${c}] = s.[${c}]`).join(', ');
    const insCols   = cols.map(c => `[${c}]`).join(', ');
    const insVals   = cols.map(c => `s.[${c}]`).join(', ');
    return (
      `MERGE ${prefix}[${tableName}] AS t` +
      ` USING (SELECT ${srcCols}) AS s` +
      ` ON t.[${uqCol}] = s.[${uqCol}]` +
      ` WHEN MATCHED THEN UPDATE SET ${updateSet}` +
      ` WHEN NOT MATCHED THEN INSERT (${insCols}) VALUES (${insVals});`
    );
  }

  buildUpdateSQL(tableName, cols, pkCol, paramOffset) {
    const prefix     = this._schemaPrefix();
    const setClauses = cols.map((c, i) => `[${c}] = @p${i + 1}`).join(', ');
    const len = cols.length;
    return (
      `UPDATE ${prefix}[${tableName}]` +
      ` SET ${setClauses}, [updateby] = @p${len + 1}, [updateon] = GETDATE()` +
      ` WHERE [${pkCol}] = @p${len + 2}`
    );
  }

  // ── Type coercion ────────────────────────────────────────────────────────────

  resultTypeFamily(field) {
    // mssql type IDs: 48=tinyint, 52=smallint, 56=int, 127=bigint, 60=money, 108=numeric, 62=float
    const numericTypes = new Set([48, 52, 56, 127, 60, 108, 62, 106]);
    const boolTypes    = new Set([104]);   // BIT
    if (numericTypes.has(field.dataTypeID)) return 'numeric';
    if (boolTypes.has(field.dataTypeID))    return 'boolean';
    return 'string';
  }

  // ── Expressions ─────────────────────────────────────────────────────────────

  nowExpr()  { return 'GETDATE()'; }

  ilikeExpr(column, placeholder) {
    // SQL Server LIKE is case-insensitive by default (CI collation)
    return `[${column}] LIKE ${placeholder}`;
  }

  pkDefaultExpr()    { return `NEXT VALUE FOR [css_recid_seq]`; }

  createSequenceSQL() {
    const prefix = this._schemaPrefix();
    return (
      `IF NOT EXISTS (SELECT 1 FROM sys.sequences WHERE name = 'css_recid_seq' AND schema_id = SCHEMA_ID('${this.cfg.schemaName}'))` +
      ` CREATE SEQUENCE ${prefix}[css_recid_seq] AS BIGINT START WITH 10000000000001 INCREMENT BY 1`
    );
  }

  // ── Trigger DDL ─────────────────────────────────────────────────────────────

  buildTriggerDDL(tableName, trigger) {
    const prefix  = this._schemaPrefix();
    const name    = trigger.name.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const event   = (trigger.triggerEvent || 'AFTER').toUpperCase()
                      .replace('BEFORE', 'INSTEAD OF');   // SQL Server: no BEFORE → INSTEAD OF
    const ops     = (trigger.triggerOps || 'UPDATE').toUpperCase();
    const body    = (trigger.body || '  RETURN;').trimEnd();

    // T-SQL: logic inline, no separate function
    const triggerDDL = [
      `CREATE OR ALTER TRIGGER [${name}]`,
      `  ON ${prefix}[${tableName}]`,
      `  ${event} ${ops}`,
      `AS BEGIN`,
      `  SET NOCOUNT ON;`,
      body,
      `END;`,
    ].join('\n');

    return { fnDDL: null, triggerDDL };
  }

  dropTriggerSQL(tableName, triggerName) {
    const name = triggerName.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    return [`DROP TRIGGER IF EXISTS [${name}]`];
  }

  // ── Param SQL builder ────────────────────────────────────────────────────────

  buildParamSQL(sql, params, paramTypes = {}) {
    const paramValues = [];
    const paramMap    = {};
    let idx = 1;

    // IN (:param) → IN (SELECT value FROM STRING_SPLIT(@pN, ','))
    let processed = sql.trim().replace(/;+$/, '').replace(
      /\bIN\s*\(\s*:([a-zA-Z_][a-zA-Z0-9_]*)\s*\)/gi,
      (_, name) => {
        if (!(name in paramMap)) {
          paramMap[name] = idx++;
          const raw = params[name] !== undefined ? params[name] : null;
          paramValues.push(raw !== null ? String(raw) : null);
        }
        return `IN (SELECT value FROM STRING_SPLIT(@p${paramMap[name]}, ','))`;
      }
    );

    // :param → @pN
    processed = processed.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
      if (!(name in paramMap)) {
        paramMap[name] = idx++;
        const raw = params[name] !== undefined ? params[name] : null;
        paramValues.push(raw ?? null);
      }
      return `@p${paramMap[name]}`;
    });

    return { sql: processed, values: paramValues };
  }
}

module.exports = MssqlAdapter;