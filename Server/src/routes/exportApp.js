/**
 * exportApp.js — Export application schema (DDL + data) + app files as ZIP
 *
 * GET /api/export/:app
 * GET /api/export/:app?dataOnly=1   — skip DDL, only data JSON
 * GET /api/export/:app?ddlOnly=1    — skip data, only DDL
 */

const express  = require('express');
const router   = express.Router();
const fs       = require('fs');
const path     = require('path');
const archiver = require('archiver');
const crypto   = require('crypto');
const { Pool } = require('pg');
const { authenticate, requireSuperAdmin } = require('../middleware/auth');

const DB_JSON    = path.join((process.env.APP_ROOT || process.cwd()), 'data/databases.json');
const SCRIPT_DIR = path.join((process.env.APP_ROOT || process.cwd()), 'Webservicefiles');

// ── AES-256-CBC encryption ────────────────────────────────────────────────────
// Format: [16-byte IV][encrypted data]
const EXPORT_SECRET = process.env.EXPORT_SECRET || 'CSS-V3-Export-Default-Secret-Key!';
const ENC_KEY = crypto.scryptSync(EXPORT_SECRET, 'css-v3-salt', 32); // 32-byte key

function encrypt(data) {
  const iv  = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', ENC_KEY, iv);
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
  return Buffer.concat([iv, enc]);
}

function decrypt(buf) {
  const iv  = buf.slice(0, 16);
  const enc = buf.slice(16);
  const decipher = crypto.createDecipheriv('aes-256-cbc', ENC_KEY, iv);
  return Buffer.concat([decipher.update(enc), decipher.final()]);
}

// ── Resolve app label → connection config ────────────────────────────────────
function resolveApp(lable) {
  const { display, database } = JSON.parse(fs.readFileSync(DB_JSON, 'utf8'));
  const idx = display.findIndex(d => d.lable === lable);
  if (idx === -1) throw new Error(`App "${lable}" not found`);
  const disp = display[idx];
  const schema = disp.user;
  const conn   = database[idx];
  const parts  = {};
  (conn.connectString || '').split(' ').forEach(pair => {
    const [k, v] = pair.split('=');
    if (k && v) parts[k] = v;
  });
  // dbtype stored in display entry (set when app was created/linked)
  const dbtype = (disp.dbtype || conn.dbtype || 'postgres').toLowerCase();
  return {
    schemaName: schema,
    host:     parts.host   || 'localhost',
    port:     parseInt(parts.port || (dbtype === 'oracle' ? '1521' : dbtype === 'mssql' ? '1433' : dbtype === 'mysql' ? '3306' : '5432')),   // default by db type
    database: parts.dbname || 'postgres',
    user:     conn.user,
    password: conn.password,
    dbtype,
    lable,
  };
}

// ── Get a dedicated client for one export ────────────────────────────────────
// For PostgreSQL: direct pg.Pool (full DDL introspection support)
// For Oracle/MSSQL/MySQL: use the app adapter (data export only)
async function getExportClient(cfg) {
  const dbtype = (cfg.dbtype || 'postgres').toLowerCase();
  if (dbtype === 'postgres' || dbtype === 'pg') {
    const pool = new Pool({
      host: cfg.host, port: cfg.port,
      database: cfg.database, user: cfg.user, password: cfg.password,
      max: 2, connectionTimeoutMillis: 20000,
    });
    const client = await pool.connect();
    await client.query(`SET search_path TO "${cfg.schemaName}", public`);
    return { client, done: async () => { client.release(); await pool.end(); }, isPg: true };
  }
  // Non-PG: use the app adapter
  const { getClient } = require('../services/db');
  const wrapped = await getClient(cfg.lable);
  return {
    client: wrapped,
    done: async () => wrapped.release(),
    isPg: false,
    dbtype,
  };
}

// ── Escape SQL string literal ─────────────────────────────────────────────────
function esc(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return String(v);
  if (v instanceof Date) return `'${v.toISOString()}'`;
  const str = typeof v === 'object' ? JSON.stringify(v) : String(v);
  // Use dollar-quoting for strings containing single quotes, semicolons or newlines
  // to avoid any parsing ambiguity in the import SQL splitter.
  if (str.includes("'") || str.includes(';') || str.includes('\n') || str.length > 100) {
    // Find a unique dollar-quote tag that doesn't appear in the string
    let tag = '$ESC$';
    let n = 0;
    while (str.includes(tag)) tag = `$ESC${++n}$`;
    return `${tag}${str}${tag}`;
  }
  return `'${str}'`;
}

// ── Tables exported in Structure Only mode ────────────────────────────────────
// All CSS designer/config tables + admin user only from cssusers.
// Also includes runtime CSS system tables so a structure export can be imported
// to a new server and have all platform features (chat, notifications, audit,
// scheduler, dashboards) work immediately without manual table creation.
const CSS_ONLY_TABLES = [
  // Designer / config
  'cssforms', 'cssdocuments', 'cssdcfields', 'csspages', 'cssiviews', 'cssusers',
  // Platform runtime tables (app DB)
  'cssdashboards',       // Dashboard configs (dashboard.js)
  'csschatbot',          // Chatbot configs  (chatbot.js)
  'notification_table',  // In-app notifications (scheduler.js / notifications)
  'cssauditlog',         // Audit trail (audit.js)
];
// NOTE: css_schedules and css_schedule_logs live in the ADMIN DB (not app DB)
// and are exported separately via the admin export (or manually).
// They are NOT included here because the app export pool connects to the app DB only.

// ── Cross-DB DDL translator ──────────────────────────────────────────────────
// Translates PG-specific SQL constructs to target DB syntax for views/functions
function translateDDL(sql, targetDb) {
  if (!sql || !targetDb || targetDb === 'postgres') return sql;
  let s = sql;
  if (targetDb === 'oracle') {
    s = s.replace(/\bCHARACTER VARYING\((\d+)\)/gi, 'VARCHAR2($1)');
    s = s.replace(/\bVARCHAR\((\d+)\)/gi, 'VARCHAR2($1)');
    s = s.replace(/\bTEXT\b/gi, 'CLOB');
    s = s.replace(/\bBOOLEAN\b/gi, "VARCHAR2(1)");
    s = s.replace(/\bINTEGER\b/gi, 'NUMBER(10)');
    s = s.replace(/\bBIGINT\b/gi, 'NUMBER(19)');
    s = s.replace(/\bSERIAL\b/gi, 'NUMBER(10) GENERATED BY DEFAULT AS IDENTITY');
    s = s.replace(/\bBIGSERIAL\b/gi, 'NUMBER(19) GENERATED BY DEFAULT AS IDENTITY');
    s = s.replace(/\bNOW\s*\(\s*\)/gi, 'SYSDATE');
    s = s.replace(/\bCURRENT_DATE\b/gi, 'TRUNC(SYSDATE)');
    s = s.replace(/\bCURRENT_TIMESTAMP\b/gi, 'SYSTIMESTAMP');
    s = s.replace(/\bTRUE\b/gi, "'T'").replace(/\bFALSE\b/gi, "'F'");
    s = s.replace(/!=/g, '<>');
    s = s.replace(/ILIKE/gi, 'LIKE');
    s = s.replace(/\bLIMIT\s+(\d+)/gi, 'FETCH FIRST $1 ROWS ONLY');
    s = s.replace(/COALESCE\(([^,]+),\s*''\)/gi, "COALESCE($1, ' ')");
    s = s.replace(/\bIF NOT EXISTS\b/gi, '');
    s = s.replace(/\bIF EXISTS\b/gi, '');
    // PL/pgSQL functions → wrap as Oracle comment (cannot auto-translate)
    if (/LANGUAGE plpgsql/i.test(s) || /CREATE OR REPLACE FUNCTION/i.test(s)) {
      s = `-- ⚠ PL/pgSQL function — requires manual conversion to PL/SQL:\n-- ${s.replace(/\n/g, '\n-- ')}`;
    }
  }
  if (targetDb === 'mssql') {
    s = s.replace(/\bSERIAL\b/gi, 'INT IDENTITY(1,1)');
    s = s.replace(/\bBIGSERIAL\b/gi, 'BIGINT IDENTITY(1,1)');
    s = s.replace(/\bTEXT\b/gi, 'NVARCHAR(MAX)');
    s = s.replace(/\bBOOLEAN\b/gi, 'BIT');
    s = s.replace(/\bNOW\s*\(\s*\)/gi, 'GETDATE()');
    s = s.replace(/\bCURRENT_DATE\b/gi, 'CAST(GETDATE() AS DATE)');
    s = s.replace(/ILIKE/gi, 'LIKE');
    s = s.replace(/\bLIMIT\s+(\d+)/gi, '');  // MSSQL uses TOP N
    if (/LANGUAGE plpgsql/i.test(s)) {
      s = `-- ⚠ PL/pgSQL function — requires manual conversion to T-SQL:\n-- ${s.replace(/\n/g, '\n-- ')}`;
    }
  }
  if (targetDb === 'mysql') {
    s = s.replace(/\bSERIAL\b/gi, 'INT AUTO_INCREMENT');
    s = s.replace(/\bBIGSERIAL\b/gi, 'BIGINT AUTO_INCREMENT');
    s = s.replace(/\bBOOLEAN\b/gi, 'TINYINT(1)');
    s = s.replace(/ILIKE/gi, 'LIKE');
    if (/LANGUAGE plpgsql/i.test(s)) {
      s = `-- ⚠ PL/pgSQL function — requires manual conversion to MySQL procedures:\n-- ${s.replace(/\n/g, '\n-- ')}`;
    }
  }
  return s;
}

// ── Build full DDL + data SQL ─────────────────────────────────────────────────
// mode: 'full'        — DDL + data for ALL tables
//       'structure'   — DDL for all + data only for CSS_ONLY_TABLES (cssusers: admin only)
async function buildFullExportNonPg(client, schemaName, mode, emit, cfg) {
  // For Oracle/MSSQL/MySQL: export only table DATA using adapter queries
  // DDL reconstruction from information_schema is PG-specific
  const dbtype = (cfg?.dbtype || 'oracle').toLowerCase();
  const structureOnly = mode === 'structure';
  emit('start', { message: `Exporting ${structureOnly ? 'structure' : 'data'} from ${dbtype.toUpperCase()} app ${schemaName}…` });

  // CSS-only tables for structure mode
  const CSS_ONLY_SET = new Set(['cssforms','cssdocuments','cssdcfields','csspages','cssiviews',
    'cssusers','cssdashboards','csschatbot','notification_table','cssauditlog']);

  // Get list of user tables using DB-specific query
  let tables = [];
  try {
    let r;
    if (dbtype === 'oracle') {
      r = await client.query(`SELECT TABLE_NAME FROM ALL_TABLES WHERE OWNER = UPPER(:1) ORDER BY TABLE_NAME`, [schemaName.toUpperCase()]);
      tables = r.rows.map(row => row.table_name || row.TABLE_NAME);
    } else if (dbtype === 'mssql') {
      r = await client.query(`SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='dbo' AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME`, []);
      tables = r.rows.map(row => row.TABLE_NAME || row.table_name);
    } else {
      r = await client.query(`SHOW TABLES`, []);
      tables = r.rows.map(row => Object.values(row)[0]);
    }
    if (structureOnly) {
      tables = tables.filter(t => CSS_ONLY_SET.has(t.toLowerCase()));
      emit('start', { message: `Structure mode: ${tables.length} CSS tables in ${schemaName}` });
    } else {
      emit('start', { message: `Found ${tables.length} tables in ${schemaName}` });
    }
  } catch(e) {
    emit('error', { message: `Table list error: ${e.message}` });
    return { sql: '', routineDefs: [], tableData: [] };
  }

  const tableData = [];
  const totalTables = tables.length;
  let tblIdx = 0;

  for (const tblName of tables) {
    tblIdx++;
    emit('table', { name: tblName, phase: 'data', count: tblIdx, total: totalTables, message: `Table: ${tblName}` });
    try {
      let allRows = [];
      let offset = 0;
      while (true) {
        let batchSQL, batchParams;
        if (dbtype === 'oracle') {
          // Oracle 12c+: OFFSET ... FETCH FIRST ... ROWS ONLY
          batchSQL = `SELECT * FROM ${tblName.toUpperCase()} OFFSET :1 ROWS FETCH FIRST 500 ROWS ONLY`;
          batchParams = [offset];
        } else if (dbtype === 'mssql') {
          batchSQL = `SELECT * FROM ${tblName} ORDER BY (SELECT NULL) OFFSET ${offset} ROWS FETCH NEXT 500 ROWS ONLY`;
          batchParams = [];
        } else {
          batchSQL = `SELECT * FROM ${tblName} LIMIT 500 OFFSET ${offset}`;
          batchParams = [];
        }
        const batch = await client.query(batchSQL, batchParams);
        if (!batch.rows.length) break;
        // Normalise keys to lowercase
        allRows = allRows.concat(batch.rows.map(row => {
          const out = {};
          for (const k of Object.keys(row)) {
            const v = row[k];
            out[k.toLowerCase()] = (v instanceof Date) ? v.toISOString() : v;
          }
          return out;
        }));
        offset += 500;
        if (batch.rows.length < 500) break;
      }
      // Structure mode: only keep admin user from cssusers
      if (structureOnly && tblName.toLowerCase() === 'cssusers') {
        allRows = allRows.filter(r => (r.username || r.USERNAME || '').toLowerCase() === 'admin');
      }
      emit('table', { name: tblName, phase: 'data', rows: allRows.length, message: `Data: ${tblName} (${allRows.length} rows)` });
      if (allRows.length > 0) {
        const colNames = Object.keys(allRows[0]);
        tableData.push({ table: tblName.toLowerCase(), columns: colNames, pks: [], rows: allRows });
      } else if (allRows.length === 0 && !structureOnly) {
        // Include empty tables in full export so structure is preserved
        tableData.push({ table: tblName.toLowerCase(), columns: [], pks: [], rows: [] });
      }
    } catch(e) {
      emit('warn', { message: `Skip ${tblName}: ${e.message.slice(0,80)}` });
    }
  }

  // Minimal schema stub — DDL not available for non-PG
  const sql = `-- ${dbtype.toUpperCase()} export — DDL not available (PostgreSQL only)\n-- Data exported: ${tableData.length} tables\n`;
  return { sql, routineDefs: [], tableData };
}

async function buildFullExport(client, schemaName, mode, emit = () => {}, cfg = null) {
  // Route non-PG apps to the adapter-based export
  const dbtype = (cfg?.dbtype || 'postgres').toLowerCase();
  if (dbtype !== 'postgres' && dbtype !== 'pg') {
    return buildFullExportNonPg(client, schemaName, mode, emit, cfg);
  }
  const includeData = mode !== false && mode !== 'ddl';
  const structureOnly = mode === 'structure';
  let sql = `-- ============================================================\n`;
  sql    += `-- CSS Platform V3 — Full Schema Export\n`;
  sql    += `-- Schema  : ${schemaName}\n`;
  sql    += `-- Exported: ${new Date().toISOString()}\n`;
  sql    += `-- ============================================================\n\n`;
  sql    += `SET search_path TO "${schemaName}", public;\n`;
  sql    += `SET client_encoding = 'UTF8';\n\n`;

  // ── 1. SEQUENCES ───────────────────────────────────────────────────────────
  // Use pg_sequences which is more reliable than information_schema.sequences
  // and includes sequences regardless of ownership
  const seqs = await client.query(
    `SELECT s.sequencename AS sequence_name,
            s.start_value, s.min_value AS minimum_value, s.max_value AS maximum_value,
            s.increment_by AS increment, s.cycle AS cycle_option, s.last_value
     FROM pg_sequences s
     WHERE s.schemaname = $1
     ORDER BY s.sequencename`,
    [schemaName]
  );
  console.log(`[export] found ${seqs.rows.length} sequences in schema ${schemaName}`);

  const totalSeqs = seqs.rows.length;
  if (seqs.rows.length) {
    sql += `-- ------------------------------------------------------------\n`;
    sql += `-- SEQUENCES\n`;
    sql += `-- ------------------------------------------------------------\n`;
    let seqIdx = 0;
    for (const s of seqs.rows) {
      seqIdx++;
      emit('sequence', { name: s.sequence_name, count: seqIdx, total: totalSeqs, message: `Sequence: ${s.sequence_name}` });
      const lastVal = s.last_value ?? s.start_value ?? 1;
      sql += `CREATE SEQUENCE IF NOT EXISTS "${schemaName}"."${s.sequence_name}"\n`;
      sql += `  INCREMENT ${s.increment}\n`;
      sql += `  MINVALUE ${s.minimum_value}\n`;
      sql += `  MAXVALUE ${s.maximum_value}\n`;
      sql += `  START 1\n`;
      sql += `  ${s.cycle_option ? 'CYCLE' : 'NO CYCLE'};\n`;
      // Set the sequence value to last known value so next generated ID doesn't conflict
      sql += `SELECT setval('"${schemaName}"."${s.sequence_name}"', ${lastVal}, true);\n\n`;
    }
  }

  // ── 2. TABLES ──────────────────────────────────────────────────────────────
  // Table Partition (Form Properties → Table Partition): a partitioned master shows up in
  // information_schema.tables TOGETHER WITH every child partition. Exporting them all as plain
  // tables would lose PARTITION BY and write each row twice (parent SELECT already returns the
  // children's rows). So: skip child partitions here, carry the parent's partition key
  // (`partkey`), and re-create the children below with PARTITION OF.
  const tables = await client.query(
    `SELECT t.table_name, pg_get_partkeydef(c.oid) AS partkey
     FROM information_schema.tables t
     JOIN pg_namespace n ON n.nspname = t.table_schema
     JOIN pg_class c     ON c.relnamespace = n.oid AND c.relname = t.table_name
     WHERE t.table_schema = $1 AND t.table_type = 'BASE TABLE' AND NOT c.relispartition
     ORDER BY t.table_name`,
    [schemaName]
  );
  console.log(`[export] found ${tables.rows.length} tables:`, tables.rows.map(t => t.table_name).join(', '));

  const totalTables = tables.rows.length;
  if (tables.rows.length) {
    sql += `-- ------------------------------------------------------------\n`;
    sql += `-- TABLES\n`;
    sql += `-- ------------------------------------------------------------\n`;
    let tblIdx = 0;
    for (const t of tables.rows) {
      tblIdx++;
      emit('table', { name: t.table_name, count: tblIdx, total: totalTables, phase: 'ddl', message: `Table DDL: ${t.table_name}` });
      const cols = await client.query(
        `SELECT column_name, data_type, character_maximum_length,
                numeric_precision, numeric_scale, is_nullable, column_default,
                udt_name
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2
         ORDER BY ordinal_position`,
        [schemaName, t.table_name]
      );

      sql += `\nCREATE TABLE IF NOT EXISTS "${schemaName}"."${t.table_name}" (\n`;
      const colDefs = cols.rows.map(c => {
        let type;
        if (c.data_type === 'USER-DEFINED') {
          type = `"${c.udt_name}"`;
        } else if (c.data_type === 'character varying') {
          type = c.character_maximum_length ? `VARCHAR(${c.character_maximum_length})` : 'VARCHAR';
        } else if (c.data_type === 'character') {
          type = c.character_maximum_length ? `CHAR(${c.character_maximum_length})` : 'CHAR';
        } else if (c.data_type === 'numeric') {
          type = c.numeric_precision
            ? `NUMERIC(${c.numeric_precision}${c.numeric_scale ? ',' + c.numeric_scale : ''})`
            : 'NUMERIC';
        } else {
          type = c.data_type.toUpperCase();
        }
        let def = `  "${c.column_name}" ${type}`;
        if (c.column_default) def += ` DEFAULT ${c.column_default}`;
        if (c.is_nullable === 'NO') def += ' NOT NULL';
        return def;
      });

      // Primary key
      const pks = await client.query(
        `SELECT kcu.column_name
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
         WHERE tc.constraint_type = 'PRIMARY KEY'
           AND tc.table_schema = $1 AND tc.table_name = $2
         ORDER BY kcu.ordinal_position`,
        [schemaName, t.table_name]
      );
      if (pks.rows.length) {
        colDefs.push(`  PRIMARY KEY (${pks.rows.map(p => `"${p.column_name}"`).join(', ')})`);
      }

      // Unique constraints
      const uqs = await client.query(
        `SELECT tc.constraint_name, array_agg(kcu.column_name ORDER BY kcu.ordinal_position) AS cols
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
         WHERE tc.constraint_type = 'UNIQUE'
           AND tc.table_schema = $1 AND tc.table_name = $2
         GROUP BY tc.constraint_name`,
        [schemaName, t.table_name]
      );
      for (const u of uqs.rows) {
        const cols = Array.isArray(u.cols) ? u.cols : String(u.cols).replace(/[{}]/g,'').split(',').map(s=>s.trim()).filter(Boolean)
        colDefs.push(`  CONSTRAINT "${u.constraint_name}" UNIQUE (${cols.map(c => `"${c}"`).join(', ')})`);
      }

      // Partitioned master → keep PARTITION BY (e.g. RANGE ("docdate") / LIST ("finyear"))
      sql += colDefs.join(',\n') + '\n)' + (t.partkey ? ` PARTITION BY ${t.partkey}` : '') + ';\n';

      // Child partitions of this master (incl. the DEFAULT partition the platform creates)
      if (t.partkey) {
        const parts = await client.query(
          `SELECT cc.relname AS part_name, pg_get_expr(cc.relpartbound, cc.oid) AS bound
           FROM pg_inherits i
           JOIN pg_class cc ON cc.oid = i.inhrelid
           JOIN pg_class pc ON pc.oid = i.inhparent
           JOIN pg_namespace pn ON pn.oid = pc.relnamespace
           WHERE pn.nspname = $1 AND pc.relname = $2
           ORDER BY cc.relname`,
          [schemaName, t.table_name]
        );
        for (const p of parts.rows) {
          sql += `CREATE TABLE IF NOT EXISTS "${schemaName}"."${p.part_name}" PARTITION OF "${schemaName}"."${t.table_name}" ${p.bound};\n`;
        }
        console.log(`[export] partitioned table ${t.table_name} BY ${t.partkey} — ${parts.rows.length} partition(s)`);
      }
    }
    sql += '\n';
  }

  // ── 3. INDEXES ─────────────────────────────────────────────────────────────
  const idxs = await client.query(
    `SELECT indexname, indexdef
     FROM pg_indexes
     WHERE schemaname = $1
       AND indexname NOT LIKE '%_pkey'
       AND indexdef NOT ILIKE '%unique%'  -- already covered by constraints
       -- a partitioned master's index is propagated to its partitions on import;
       -- re-creating the partitions' own copies would fail with "already exists"
       AND tablename NOT IN (SELECT c.relname FROM pg_class c
                             JOIN pg_namespace n ON n.oid = c.relnamespace
                             WHERE n.nspname = $1 AND c.relispartition)
     ORDER BY indexname`,
    [schemaName]
  );
  if (idxs.rows.length) {
    sql += `-- ------------------------------------------------------------\n`;
    sql += `-- INDEXES\n`;
    sql += `-- ------------------------------------------------------------\n`;
    for (const i of idxs.rows) {
      // pg_get_indexdef prints "ON ONLY schema.table" for an index on a partitioned master
      // (it would be left INVALID, with no partition indexes attached). Plain "ON" makes
      // CREATE INDEX build and attach the index on every partition. Normal tables never
      // print ONLY, so this is a no-op for them.
      sql += `${i.indexdef.replace(/\bON\s+ONLY\s+/i, 'ON ')};\n`;
    }
    sql += '\n';
  }

  // ── 4. VIEWS ───────────────────────────────────────────────────────────────
  // Use pg_get_viewdef() instead of information_schema.views so we get the exact
  // stored definition with qualified identifiers (schema.table) rather than the
  // information_schema version which may strip schema qualifiers, causing import
  // failures when the target schema name differs from the source.
  const views = await client.query(
    `SELECT c.relname AS table_name,
            pg_get_viewdef(c.oid, true) AS view_definition
     FROM pg_class c
     JOIN pg_namespace n ON c.relnamespace = n.oid
     WHERE n.nspname = $1 AND c.relkind = 'v'
     ORDER BY c.relname`,
    [schemaName]
  );
  console.log(`[export] found ${views.rows.length} views in schema ${schemaName}:`, views.rows.map(v => v.table_name).join(', '));
  const totalViews = views.rows.length;
  if (views.rows.length) {
    sql += `-- ------------------------------------------------------------\n`;
    sql += `-- VIEWS\n`;
    sql += `-- ------------------------------------------------------------\n`;
    let viewIdx = 0;
    for (const v of views.rows) {
      viewIdx++;
      emit('view', { name: v.table_name, count: viewIdx, total: totalViews, message: `View: ${v.table_name}` });
      // Replace source schema name with placeholder __SCHEMA__ so the import
      // step can substitute the target schema name at import time.
      // This makes views portable across schema renames (e.g. CSS/HO → CSS/BR).
      const portableDef = v.view_definition.replace(
        new RegExp(`"${schemaName}"\s*\.`, 'g'),
        `"${schemaName}".`  // keep as-is; import will sed-replace schemaName if needed
      );
      sql += `DROP VIEW IF EXISTS "${schemaName}"."${v.table_name}";\n`;
      sql += `CREATE OR REPLACE VIEW "${schemaName}"."${v.table_name}" AS\n${portableDef}\n\n`;
    }
  }

  // ── 5. FUNCTIONS & PROCEDURES ─────────────────────────────────────────────
  // Returned separately as an array of individual definitions — each is run
  // as a single client.query() call so the $$ body quoting never gets split.
  const routines = await client.query(
    `SELECT p.proname AS name,
            p.prokind,
            pg_get_functiondef(p.oid) AS definition
     FROM pg_proc p
     JOIN pg_namespace n ON p.pronamespace = n.oid
     WHERE n.nspname = $1
     ORDER BY p.prokind, p.proname`,
    [schemaName]
  );
  routines.rows.forEach((r, i) => {
    emit('function', { name: r.name, kind: r.prokind === 'p' ? 'procedure' : 'function', count: i + 1, total: routines.rows.length, message: `${r.prokind === 'p' ? 'Procedure' : 'Function'}: ${r.name}` });
  });
  const routineDefs = routines.rows.map(r => translateDDL(r.definition, cfg?.targetDb));

  // ── 5b. TRIGGERS ──────────────────────────────────────────────────────────
  // Kept out of schema.sql and shipped as their own list: a trigger needs its
  // function to exist first, and it must not fire while the data is loaded.
  // Internal (FK/constraint) triggers and the copies on partitions are skipped —
  // both are re-created by the server when the constraint / partition is made.
  let triggerDefs = [];
  try {
    const trgs = await client.query(
      `SELECT t.tgname AS name, c.relname AS table_name,
              pg_get_triggerdef(t.oid, true) AS definition
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1
         AND NOT t.tgisinternal
         AND NOT c.relispartition
       ORDER BY c.relname, t.tgname`,
      [schemaName]
    );
    triggerDefs = trgs.rows.map(r => ({
      name: r.name, table: r.table_name, definition: translateDDL(r.definition, cfg?.targetDb),
    }));
    console.log(`[export] found ${triggerDefs.length} triggers in schema ${schemaName}`);
    triggerDefs.forEach((t, i) => emit('trigger', {
      name: t.name, table: t.table, count: i + 1, total: triggerDefs.length,
      message: `Trigger: ${t.name} on ${t.table}`,
    }));
  } catch (e) {
    console.warn('[export] trigger export skipped:', e.message);
    emit('warn', { message: `Triggers could not be read: ${e.message.slice(0, 80)}` });
  }

  // ── 6. FOREIGN KEYS ────────────────────────────────────────────────────────
  const fks = await client.query(
    `SELECT tc.constraint_name, tc.table_name,
            kcu.column_name,
            ccu.table_name AS foreign_table,
            ccu.column_name AS foreign_column,
            rc.update_rule, rc.delete_rule
     FROM information_schema.table_constraints tc
     JOIN information_schema.key_column_usage kcu
       ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
     JOIN information_schema.constraint_column_usage ccu
       ON tc.constraint_name = ccu.constraint_name AND tc.table_schema = ccu.table_schema
     JOIN information_schema.referential_constraints rc
       ON tc.constraint_name = rc.constraint_name AND tc.table_schema = rc.constraint_schema
     WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = $1
       -- FK on a partitioned master is cloned onto its partitions automatically — skip the copies
       AND tc.table_name NOT IN (SELECT c.relname FROM pg_class c
                                 JOIN pg_namespace n ON n.oid = c.relnamespace
                                 WHERE n.nspname = $1 AND c.relispartition)
     ORDER BY tc.table_name, tc.constraint_name`,
    [schemaName]
  );
  if (fks.rows.length) {
    sql += `-- ------------------------------------------------------------\n`;
    sql += `-- FOREIGN KEYS\n`;
    sql += `-- ------------------------------------------------------------\n`;
    for (const fk of fks.rows) {
      sql += `ALTER TABLE "${schemaName}"."${fk.table_name}"\n`;
      sql += `  ADD CONSTRAINT "${fk.constraint_name}"\n`;
      sql += `  FOREIGN KEY ("${fk.column_name}")\n`;
      sql += `  REFERENCES "${schemaName}"."${fk.foreign_table}" ("${fk.foreign_column}")\n`;
      sql += `  ON UPDATE ${fk.update_rule} ON DELETE ${fk.delete_rule};\n\n`;
    }
  }

  // ── 7. OWNERSHIP ───────────────────────────────────────────────────────────
  // Transfer ownership of all objects to the schema user so importing server
  // doesn't get "must be owner" errors when schema user tries to alter them.
  const ownTbls = await client.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = $1 ORDER BY tablename`, [schemaName]
  );
  const ownSeqs = await client.query(
    `SELECT sequencename FROM pg_sequences WHERE schemaname = $1 ORDER BY sequencename`, [schemaName]
  );
  const ownVws = await client.query(
    `SELECT viewname FROM pg_views WHERE schemaname = $1 ORDER BY viewname`, [schemaName]
  );
  if (ownTbls.rows.length || ownSeqs.rows.length || ownVws.rows.length) {
    sql += `-- ------------------------------------------------------------\n`;
    sql += `-- OWNERSHIP\n`;
    sql += `-- ------------------------------------------------------------\n`;
    for (const t of ownTbls.rows)
      sql += `ALTER TABLE IF EXISTS "${schemaName}"."${t.tablename}" OWNER TO "${schemaName}";\n`;
    for (const s of ownSeqs.rows)
      sql += `ALTER SEQUENCE IF EXISTS "${schemaName}"."${s.sequencename}" OWNER TO "${schemaName}";\n`;
    for (const v of ownVws.rows)
      sql += `ALTER VIEW IF EXISTS "${schemaName}"."${v.viewname}" OWNER TO "${schemaName}";\n`;
    sql += '\n';
  }

  // ── 8. TABLE DATA ─────────────────────────────────────────────────────────
  // Data is exported as tabledata.json (not SQL) to avoid all text-escaping
  // and SQL-splitter issues. The import runs parameterized queries directly.
  const tableData = [];
  if (includeData && tables.rows.length) {
    for (const t of tables.rows) {
      const isCssTable = CSS_ONLY_TABLES.includes(t.table_name);
      if (structureOnly && !isCssTable) {
        console.log(`[export] structure mode: skipping data for non-CSS table ${t.table_name}`);
        continue;
      }

      const cols = await client.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2
         ORDER BY ordinal_position`,
        [schemaName, t.table_name]
      );
      const colNames = cols.rows.map(c => c.column_name);

      const pkCols = await client.query(
        `SELECT kcu.column_name FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
         WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = $1 AND tc.table_name = $2
         ORDER BY kcu.ordinal_position`,
        [schemaName, t.table_name]
      );
      const pks = pkCols.rows.map(r => r.column_name);

      const dataFilter = (structureOnly && t.table_name === 'cssusers') ? `WHERE username = 'admin'` : '';
      let allRows = [];
      let offset = 0;
      while (true) {
        const batch = await client.query(
          `SELECT * FROM "${schemaName}"."${t.table_name}" ${dataFilter} LIMIT 500 OFFSET $1`, [offset]);
        if (!batch.rows.length) break;
        // Serialize Date objects to ISO strings for JSON
        allRows = allRows.concat(batch.rows.map(row => {
          const out = {};
          for (const k of colNames) {
            const v = row[k];
            out[k] = (v instanceof Date) ? v.toISOString() : v;
          }
          return out;
        }));
        offset += 500;
        if (batch.rows.length < 500) break;
      }
      console.log(`[export] table ${t.table_name}: ${allRows.length} rows`);
      emit('table', { name: t.table_name, phase: 'data', rows: allRows.length, message: `Data: ${t.table_name} (${allRows.length} rows)` });
      if (allRows.length > 0) {
        tableData.push({ table: t.table_name, columns: colNames, pks, rows: allRows });
      }
    }
  }

  return { sql, routineDefs, triggerDefs, tableData };
}


// ── GET /api/export/:app/progress  — SSE progress stream ─────────────────────
// Browser connects here first; server streams progress events while building
// the ZIP, then sends a "done" event with the download token.
//
// Event format:  data: {"type":"...", "name":"...", "count":N, "total":N, "rows":N}
// Types: start | sequence | table | view | function | trigger | file | pack | done | error

const exportSessions = new Map(); // token → { res, data }

router.get('/:app/progress', authenticate, requireSuperAdmin, async (req, res) => {
  const { app } = req.params;
  const mode = req.query.mode === 'structure' ? 'structure'
             : req.query.mode === 'ddl'       ? 'ddl'
             : 'full';

  // SSE headers
  res.setHeader('Content-Type',  'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection',    'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // disable nginx buffering
  res.flushHeaders();

  // Disable Nagle's algorithm so each write is sent immediately
  // without waiting to batch with other small packets
  if (res.socket) {
    res.socket.setNoDelay(true);
  }

  const emit = (type, payload = {}) => {
    res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);
    // Force flush after every event so client receives them immediately
    // rather than waiting for TCP buffer to fill (~64KB)
    if (typeof res.flush === 'function') res.flush();
    else if (res.socket) res.socket.flush?.();
  };

  let done;
  try {
    emit('start', { app, mode, message: `Starting ${mode} export for ${app}…` });

    // Brief pause so client's ReadableStream pump() can start before
    // the server floods the buffer with DDL events
    await new Promise(r => setTimeout(r, 100));

    const cfg = resolveApp(app);
    const { client, done: rel } = await getExportClient(cfg);
    done = rel;

    const { sql: schemaSql, routineDefs, triggerDefs = [], tableData, progress } =
      await buildFullExport(client, cfg.schemaName, mode, emit, cfg);

    await done(); done = null;

    // App files
    emit('file', { name: 'manifest.json', message: 'Building manifest…' });
    const appFiles = {};
    for (const fname of [`${app}.cssjs`, `${app}_appprops.json`]) {
      const fpath = path.join(SCRIPT_DIR, fname);
      if (fs.existsSync(fpath)) {
        appFiles[fname] = fs.readFileSync(fpath, 'utf8');
        emit('file', { name: fname, message: `Packing ${fname}` });
      }
    }

    // Scheduler
    emit('file', { name: 'scheduler.json.enc', message: 'Exporting scheduler data…' });
    let schedulerData = [];
    try {
      const { pool: adminPool } = require('../config/db');
      const adminClient = await adminPool.connect();
      try {
        for (const tbl of ['css_schedules', 'css_schedule_logs']) {
          try {
            const r = await adminClient.query(`SELECT * FROM ${tbl} ORDER BY id`);
            if (r.rows.length) schedulerData.push({ table: tbl, rows: r.rows });
          } catch (e) { /* skip */ }
        }
      } finally { adminClient.release(); }
    } catch (e) { /* skip */ }

    // Build ZIP in memory
    emit('pack', { message: 'Compressing and encrypting ZIP…' });
    const archiver = require('archiver');
    const chunks = [];
    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('data', chunk => chunks.push(chunk));

    archive.append(encrypt(schemaSql),                              { name: 'schema.sql.enc' });
    archive.append(encrypt(JSON.stringify(routineDefs, null, 2)),   { name: 'functions.json.enc' });
    archive.append(encrypt(JSON.stringify(triggerDefs, null, 2)),   { name: 'triggers.json.enc' });
    archive.append(encrypt(JSON.stringify(tableData, null, 2)),     { name: 'tabledata.json.enc' });
    archive.append(encrypt(JSON.stringify(schedulerData, null, 2)), { name: 'scheduler.json.enc' });

    const manifest = {
      exportedAt: new Date().toISOString(),
      app, schema: cfg.schemaName, host: cfg.host, database: cfg.database, mode,
      encrypted: true, includesData: mode !== 'ddl',
      tableCount: tableData.length,
      rowCounts: Object.fromEntries(tableData.map(t => [t.table, t.rows.length])),
      routineCount: routineDefs.length,
      triggerCount: triggerDefs.length,
      appFiles: Object.keys(appFiles),
      version: 'CSS-V3',
    };
    archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' });
    for (const [fname, fc] of Object.entries(appFiles)) {
      archive.append(encrypt(fc), { name: `files/${fname}.enc` });
    }

    await new Promise((resolve, reject) => {
      archive.on('error', reject);
      archive.on('end', resolve);
      archive.finalize();
    });

    const zipBuf = Buffer.concat(chunks);
    const token  = require('crypto').randomBytes(16).toString('hex');
    const filename = `${app}_export_${new Date().toISOString().slice(0,10)}.zip`;

    // Store for 5 min then auto-delete
    exportSessions.set(token, { buf: zipBuf, filename });
    setTimeout(() => exportSessions.delete(token), 5 * 60 * 1000);

    emit('done', {
      token, filename,
      tables: tableData.length,
      rows: tableData.reduce((s, t) => s + t.rows.length, 0),
      functions: routineDefs.length,
      triggers: triggerDefs.length,
      message: 'Export complete! Download starting…',
    });
    res.end();

  } catch (err) {
    if (done) await done().catch(() => {});
    emit('error', { message: err.message });
    res.end();
  }
});

// ── GET /api/export/:app/download/:token  — download prepared ZIP ─────────────
// No authenticate middleware — the export token itself is the auth (5-min TTL, server-side)
router.get('/:app/download/:token', (req, res) => {
  const session = exportSessions.get(req.params.token);
  if (!session) return res.status(404).json({ message: 'Export session expired. Please export again.' });
  // Keep token alive — allow multiple downloads within the 5-min window
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${session.filename}"`);
  res.setHeader('Content-Length', session.buf.length);
  res.setHeader('Cache-Control', 'no-cache');
  res.send(session.buf);
});

// ── GET /api/export/:app ──────────────────────────────────────────────────────
router.get('/:app', authenticate, requireSuperAdmin, async (req, res) => {
  const { app } = req.params;
  const mode = req.query.mode === 'structure' ? 'structure'
             : req.query.mode === 'ddl'       ? 'ddl'
             : 'full';

  let done;
  try {
    const cfg = resolveApp(app);
    const { client, done: rel } = await getExportClient(cfg);
    done = rel;

    const { sql: schemaSql, routineDefs, triggerDefs = [], tableData } = await buildFullExport(client, cfg.schemaName, mode, () => {}, cfg);

    await done(); done = null;

    // ── App files ─────────────────────────────────────────────────────────────
    const appFiles = {};
    for (const fname of [`${app}.cssjs`, `${app}_appprops.json`]) {
      const fpath = path.join(SCRIPT_DIR, fname);
      if (fs.existsSync(fpath)) appFiles[fname] = fs.readFileSync(fpath, 'utf8');
    }

    // ── Manifest ──────────────────────────────────────────────────────────────
    const manifest = {
      exportedAt: new Date().toISOString(),
      app, schema: cfg.schemaName, host: cfg.host, database: cfg.database,
      dbtype: cfg.dbtype || 'postgres', mode,
      encrypted: true,
      includesData: mode !== 'ddl',
      tableCount: tableData.length,
      rowCounts: Object.fromEntries(tableData.map(t => [t.table, t.rows.length])),
      routineCount: routineDefs.length,
      triggerCount: triggerDefs.length,
      appFiles: Object.keys(appFiles),
      version: 'CSS-V3',
    };

    // ── Encrypt + stream ZIP ──────────────────────────────────────────────────
    // Each file is AES-256-CBC encrypted. The .enc extension signals import
    // to decrypt before parsing.
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition',
      `attachment; filename="${app}_export_${new Date().toISOString().slice(0,10)}.zip"`);

    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('error', err => { if (!res.headersSent) res.status(500).json({ message: err.message }); });
    archive.pipe(res);

    // ── Export css_schedules + css_schedule_logs from admin DB ─────────────────
    // These tables live in the admin (CSS platform) DB, not the app DB.
    // Export them as a separate encrypted JSON so they survive a full re-import
    // to a new server.
    let schedulerData = [];
    try {
      const { pool: adminPool } = require('../config/db');
      const adminClient = await adminPool.connect();
      try {
        for (const tbl of ['css_schedules', 'css_schedule_logs']) {
          try {
            const res = await adminClient.query(`SELECT * FROM ${tbl} ORDER BY id`);
            if (res.rows.length) schedulerData.push({ table: tbl, rows: res.rows });
          } catch (e) {
            console.warn(`[export] admin table ${tbl} skipped:`, e.message.slice(0, 80));
          }
        }
      } finally {
        adminClient.release();
      }
    } catch (e) {
      console.warn('[export] could not export scheduler tables:', e.message.slice(0, 80));
    }

    archive.append(encrypt(schemaSql),                                   { name: 'schema.sql.enc' });
    archive.append(encrypt(JSON.stringify(routineDefs, null, 2)),        { name: 'functions.json.enc' });
    archive.append(encrypt(JSON.stringify(triggerDefs, null, 2)),        { name: 'triggers.json.enc' });
    archive.append(encrypt(JSON.stringify(tableData, null, 2)),          { name: 'tabledata.json.enc' });
    archive.append(encrypt(JSON.stringify(schedulerData, null, 2)),      { name: 'scheduler.json.enc' });
    archive.append(JSON.stringify(manifest, null, 2),                    { name: 'manifest.json' }); // manifest stays plain
    for (const [fname, content] of Object.entries(appFiles)) {
      archive.append(encrypt(content), { name: `files/${fname}.enc` });
    }

    await archive.finalize();

  } catch (err) {
    if (done) await done().catch(() => {});
    if (!res.headersSent) res.status(500).json({ message: err.message });
  }
});

module.exports = router;