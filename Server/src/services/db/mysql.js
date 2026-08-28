/**
 * mysql.js — MySQL / MariaDB Adapter
 * =====================================
 * Requires: npm install mysql2
 *
 * Key MySQL differences vs PostgreSQL:
 *   • Schema isolation: USE `schema` (or prefix tables with `schema`.`table`)
 *   • Auto PK: AUTO_INCREMENT (no sequences natively in MySQL < 8; MariaDB has sequences)
 *     → For shared sequence: use a dedicated css_recid table + UPDATE + LAST_INSERT_ID()
 *   • RETURNING: not supported in MySQL < 8.0.21 for INSERT.
 *     → Use INSERT then SELECT LAST_INSERT_ID()
 *   • Upsert: INSERT ... ON DUPLICATE KEY UPDATE
 *   • ILIKE: not supported → LIKE is case-insensitive by default (utf8_general_ci)
 *   • Timestamps: NOW() ✓ (same as PG)
 *   • Type cast: CAST(x AS type) or CONVERT(x, type)
 *   • Trigger language: MySQL trigger syntax (no separate function)
 *   • Boolean: TINYINT(1) (not BOOLEAN, though BOOLEAN is an alias)
 *   • ADD COLUMN IF NOT EXISTS: MySQL 8.0+ supports it; older → must check first
 *   • Param placeholders: ? (positional, anonymous)
 *   • Constraint introspection: INFORMATION_SCHEMA (same as PG ✓)
 *   • Backtick quoting for identifiers (not double-quotes)
 */

'use strict';

const BaseAdapter = require('./adapter');

let mysql2;
function getMySQL() {
  if (!mysql2) {
    try {
      mysql2 = require('mysql2/promise');
    } catch {
      throw new Error('mysql2 is not installed. Run: npm install mysql2');
    }
  }
  return mysql2;
}

class MysqlAdapter extends BaseAdapter {
  constructor(cfg) {
    super(cfg);
    this._pool = null;
  }

  // ── Pool ────────────────────────────────────────────────────────────────────

  async createPool(poolOpts = {}) {
    const mysql = getMySQL();
    this._pool  = mysql.createPool({
      host:               this.cfg.host,
      port:               this.cfg.port ?? 3306,
      database:           this.cfg.database,
      user:               this.cfg.user,
      password:           this.cfg.password,
      waitForConnections: true,
      connectionLimit:    poolOpts.max ?? 25,
      queueLimit:         0,
      connectTimeout:     poolOpts.connectionTimeoutMillis ?? 10000,
      charset:            'utf8mb4',
    });
    return this._pool;
  }

  async closePool() {
    if (this._pool) { await this._pool.end(); this._pool = null; }
  }

  // ── Core query ──────────────────────────────────────────────────────────────

  // Convert $1 $2 → ? for mysql2
  _toMysqlSQL(sql) {
    return sql.replace(/\$\d+/g, '?');
  }

  async query(sql, params = []) {
    if (!this._pool) await this.createPool(this._poolOpts || {});
    const conn = await this._pool.getConnection();
    try {
      await conn.query(`USE \`${this.cfg.schemaName}\``);
      const mSql             = this._toMysqlSQL(sql);
      const [rows, fields]   = await conn.query(mSql, params);
      return {
        rows:     Array.isArray(rows) ? rows : [],
        rowCount: rows.affectedRows ?? (Array.isArray(rows) ? rows.length : 0),
        fields:   (fields || []).map(f => ({ name: f.name, dataTypeID: f.type })),
      };
    } finally {
      conn.release();
    }
  }

  async getClient() {
    if (!this._pool) await this.createPool(this._poolOpts || {});
    const conn = await this._pool.getConnection();
    await conn.query(`USE \`${this.cfg.schemaName}\``);
    return {
      query: async (sql, params = []) => {
        const mSql           = this._toMysqlSQL(sql);
        const [rows, fields] = await conn.query(mSql, params);
        return {
          rows:     Array.isArray(rows) ? rows : [],
          rowCount: rows.affectedRows ?? 0,
          fields:   (fields || []).map(f => ({ name: f.name, dataTypeID: f.type })),
        };
      },
      release: () => conn.release(),
      _raw:    conn,
    };
  }

  setSchemaSQL() {
    return `USE \`${this.cfg.schemaName}\``;
  }

  // ── DDL helpers ─────────────────────────────────────────────────────────────

  columnType(field) {
    if (field.isReference && field.sql?.sourceField) return 'BIGINT';
    switch (field.fieldType) {
      case 'numeric':  return `DECIMAL(${field.fieldWidth || 18}, ${field.fieldDecimal || 0})`;
      case 'date':     return 'DATE';
      case 'datetime': return 'DATETIME';
      case 'binary':   return 'TINYINT(1)';
      default:         return `VARCHAR(${field.fieldWidth || 50})`;
    }
  }

  createTableSQL(tableName, fields, opts = {}) {
    const { isGrid = false, masterTable = tableName } = opts;

    const colDef = f => {
      const type    = this.columnType(f);
      const notNull = f.allowEmpty === false ? ' NOT NULL' : '';
      return `\`${f.name}\` ${type}${notNull}`;
    };

    const gridCols = isGrid ? [
      `\`${masterTable}id\` BIGINT NULL`,
      `\`sourcedetid\`      BIGINT NULL`,
      `\`table_row\`        INT NULL`,
      `\`srcdc\`            VARCHAR(6) NULL`,
    ] : [];

    const auditCols = isGrid ? [] : [
      `\`tsid\`      VARCHAR(6)   NULL`,
      `\`cancel\`    VARCHAR(1)   NULL`,
      `\`sourceid\`  BIGINT       NULL`,
      `\`mapname\`   VARCHAR(25)  NULL`,
      `\`postname\`  VARCHAR(25)  NULL`,
      `\`username\`  VARCHAR(25)  NULL`,
      `\`createdby\` VARCHAR(60)  NULL`,
      `\`createdon\` DATETIME     DEFAULT NOW()`,
      `\`updateby\`  VARCHAR(60)  NULL`,
      `\`updateon\`  DATETIME     DEFAULT NOW() ON UPDATE NOW()`,
    ];

    // MySQL: PK uses css_recid emulation table (see pkDefaultExpr note)
    // For simplicity we use AUTO_INCREMENT on the individual table PK and a
    // separate migration step converts it to the shared sequence table approach.
    const cols = [
      `\`${tableName}id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY`,
      ...fields.map(f => colDef(f)),
      ...gridCols,
      ...auditCols,
    ].join(', ');

    return `CREATE TABLE IF NOT EXISTS \`${tableName}\` (${cols}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;
  }

  addColumnSQL(tableName, field) {
    const type    = this.columnType(field);
    const notNull = field.allowEmpty === false ? ' NOT NULL' : '';
    // MySQL 8.0.29+: IF NOT EXISTS supported; safe to use
    return `ALTER TABLE \`${tableName}\` ADD COLUMN IF NOT EXISTS \`${field.name}\` ${type}${notNull}`;
  }

  dropColumnSQL(tableName, columnName) {
    return `ALTER TABLE \`${tableName}\` DROP COLUMN \`${columnName}\``;
  }

  alterColumnTypeSQL(tableName, field) {
    const type    = this.columnType(field);
    const notNull = field.allowEmpty === false ? ' NOT NULL' : '';
    return `ALTER TABLE \`${tableName}\` MODIFY COLUMN \`${field.name}\` ${type}${notNull}`;
  }

  alterColumnNullSQL(tableName, columnName, notNull) {
    // MySQL MODIFY COLUMN requires the type — returned as template
    return notNull
      ? `ALTER TABLE \`${tableName}\` MODIFY COLUMN \`${columnName}\` {TYPE} NOT NULL`
      : `ALTER TABLE \`${tableName}\` MODIFY COLUMN \`${columnName}\` {TYPE} NULL`;
  }

  // ── Introspection ───────────────────────────────────────────────────────────

  async tableExists(tableName) {
    const { rows } = await this.query(
      `SELECT 1 FROM INFORMATION_SCHEMA.TABLES
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
      [this.cfg.schemaName, tableName]
    );
    return rows.length > 0;
  }

  async getColumns(tableName) {
    const { rows } = await this.query(
      `SELECT COLUMN_NAME              AS column_name,
              DATA_TYPE                AS data_type,
              CHARACTER_MAXIMUM_LENGTH AS character_maximum_length,
              NUMERIC_PRECISION        AS numeric_precision,
              NUMERIC_SCALE            AS numeric_scale,
              IS_NULLABLE              AS is_nullable
         FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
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
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
          AND CONSTRAINT_NAME = ?`,
      [this.cfg.schemaName, tableName, constraintName]
    );
    return rows.length > 0;
  }

  async getUniqueColumn(tableName) {
    const { rows } = await this.query(
      `SELECT COLUMN_NAME AS column_name
         FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
         JOIN INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
           ON tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
          AND tc.TABLE_SCHEMA    = kcu.TABLE_SCHEMA
        WHERE tc.CONSTRAINT_TYPE = 'UNIQUE'
          AND kcu.TABLE_SCHEMA   = ?
          AND kcu.TABLE_NAME     = ?
        LIMIT 1`,
      [this.cfg.schemaName, tableName]
    );
    return rows[0]?.column_name?.toLowerCase() ?? null;
  }

  async getUserTables() {
    const { rows } = await this.query(
      `SELECT TABLE_NAME AS table_name
         FROM INFORMATION_SCHEMA.TABLES
        WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'
        ORDER BY TABLE_NAME`,
      [this.cfg.schemaName]
    );
    return rows.map(r => ({ table_name: r.table_name?.toLowerCase() }));
  }

  // ── DML builders ────────────────────────────────────────────────────────────

  buildInsertSQL(tableName, cols, extraCols = [], pkCol, opts = {}) {
    const { hasTsid = false } = opts;
    const allCols  = [...cols, ...(hasTsid ? ['tsid'] : []), ...extraCols];
    const allPH    = allCols.map(() => '?');
    // MySQL: no RETURNING — caller uses LAST_INSERT_ID() query after INSERT
    return {
      sql: `INSERT INTO \`${tableName}\` (${allCols.map(c => `\`${c}\``).join(', ')})
            VALUES (${allPH.join(', ')})`,
      paramOffset:    allCols.length,
      needsLastInsertId: true,   // signal: run SELECT LAST_INSERT_ID() after
    };
  }

  buildUpsertSQL(tableName, cols, pkCol, uqCol, opts = {}) {
    const colNames  = cols.map(c => `\`${c}\``).join(', ');
    const colPH     = cols.map(() => '?').join(', ');
    const updateSet = cols.filter(c => c !== pkCol)
                         .map(c => `\`${c}\` = VALUES(\`${c}\`)`).join(', ');
    return (
      `INSERT INTO \`${tableName}\` (${colNames}) VALUES (${colPH})` +
      ` ON DUPLICATE KEY UPDATE ${updateSet}`
    );
  }

  buildUpdateSQL(tableName, cols, pkCol, paramOffset) {
    const setClauses = cols.map(c => `\`${c}\` = ?`).join(', ');
    return (
      `UPDATE \`${tableName}\`` +
      ` SET ${setClauses}, \`updateby\` = ?, \`updateon\` = NOW()` +
      ` WHERE \`${pkCol}\` = ?`
    );
  }

  // ── Type coercion ────────────────────────────────────────────────────────────

  resultTypeFamily(field) {
    // mysql2 field types: 1=TINYINT, 2=SMALLINT, 3=INT, 8=BIGINT, 4=FLOAT, 5=DOUBLE, 246=DECIMAL
    const numericTypes = new Set([1, 2, 3, 8, 4, 5, 246]);
    if (numericTypes.has(field.dataTypeID)) return 'numeric';
    return 'string';
  }

  // ── Expressions ─────────────────────────────────────────────────────────────

  nowExpr()  { return 'NOW()'; }  // MySQL supports NOW() ✓

  ilikeExpr(column, placeholder) {
    // MySQL LIKE is case-insensitive by default with utf8_general_ci
    return `\`${column}\` LIKE ${placeholder}`;
  }

  pkDefaultExpr()    { return `AUTO_INCREMENT`; }  // embedded in column def, not a separate expr

  createSequenceSQL() {
    // MySQL doesn't have SEQUENCE natively (MySQL 8 doesn't either without MariaDB).
    // We emulate with a single-row table. css_recid_seq table holds the last value;
    // each INSERT does: UPDATE css_recid_seq SET val=LAST_INSERT_ID(val+1); then uses LAST_INSERT_ID().
    return `
      CREATE TABLE IF NOT EXISTS css_recid_seq (
        val BIGINT NOT NULL DEFAULT 10000000000001
      ) ENGINE=InnoDB;
      INSERT INTO css_recid_seq (val) SELECT 10000000000001 FROM DUAL
        WHERE NOT EXISTS (SELECT 1 FROM css_recid_seq);`;
  }

  // ── Trigger DDL ─────────────────────────────────────────────────────────────

  buildTriggerDDL(tableName, trigger) {
    const name    = trigger.name.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const event   = (trigger.triggerEvent || 'BEFORE').toUpperCase();
    const ops     = (trigger.triggerOps   || 'UPDATE').toUpperCase();
    const body    = (trigger.body || '  -- trigger body').trimEnd();

    // MySQL: no CREATE OR REPLACE TRIGGER — must DROP first
    const triggerDDL = [
      `CREATE TRIGGER \`${name}\``,
      `  ${event} ${ops} ON \`${tableName}\``,
      `  FOR EACH ROW`,
      `BEGIN`,
      body,
      `END`,
    ].join('\n');

    return { fnDDL: null, triggerDDL };
  }

  dropTriggerSQL(tableName, triggerName) {
    const name = triggerName.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    return [`DROP TRIGGER IF EXISTS \`${name}\``];
  }

  // ── Param SQL builder ────────────────────────────────────────────────────────

  buildParamSQL(sql, params, paramTypes = {}) {
    const paramValues = [];
    const paramMap    = {};
    let idx = 1;

    // IN (:param) → IN (?) with comma-joined value (mysql FIND_IN_SET approach)
    // Better: use multiple ? or JSON_CONTAINS — using simple multi-? expansion here
    let processed = sql.trim().replace(/;+$/, '').replace(
      /\bIN\s*\(\s*:([a-zA-Z_][a-zA-Z0-9_]*)\s*\)/gi,
      (_, name) => {
        if (!(name in paramMap)) {
          paramMap[name] = idx++;
          const raw = params[name] !== undefined ? params[name] : null;
          // Expand CSV into individual ? placeholders
          const values = raw ? String(raw).split(',').map(v => v.trim()) : [];
          paramValues.push(...values);
          const phs = values.map(() => '?').join(', ');
          return `IN (${phs || 'NULL'})`;
        }
        return `IN (?)`; // fallback
      }
    );

    // :param → ?
    processed = processed.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
      if (!(name in paramMap)) {
        paramMap[name] = idx++;
        const raw = params[name] !== undefined ? params[name] : null;
        paramValues.push(raw ?? null);
      }
      return '?';
    });

    return { sql: processed, values: paramValues };
  }
}

module.exports = MysqlAdapter;