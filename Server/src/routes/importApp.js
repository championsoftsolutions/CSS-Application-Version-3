/**
 * importApp.js — Import a CSS Platform V3 export ZIP as a new application
 *
 * POST /api/import
 * multipart/form-data fields:
 *   file          — the .zip export file
 *   lable         — new application name (label)
 *   server        — PG host
 *   service       — PG database name
 *   port          — PG port (default 5432)
 *   user          — superuser login (to create role/schema)
 *   password      — superuser password
 *   newUser       — new schema/role name
 *   NewPassword   — new schema/role password
 */

const express  = require('express');
const router   = express.Router();
const fs       = require('fs');
const path     = require('path');
const os       = require('os');
const crypto   = require('crypto');
const multer   = require('multer');
const unzipper = require('unzipper');
const { Pool } = require('pg');
const { authenticate, requireSuperAdmin } = require('../middleware/auth');
const { createDBDefTable } = require('../builder/defTable');
const { addInstance }      = require('../services/instanceManager');

// ── AES-256-CBC decrypt (mirrors exportApp.js) ────────────────────────────────
const EXPORT_SECRET = process.env.EXPORT_SECRET || 'CSS-V3-Export-Default-Secret-Key!';
const ENC_KEY = crypto.scryptSync(EXPORT_SECRET, 'css-v3-salt', 32);

function decryptFile(filePath) {
  const buf = fs.readFileSync(filePath);
  // If file not encrypted (plain text fallback for old ZIPs), return as-is
  try {
    const iv  = buf.slice(0, 16);
    const enc = buf.slice(16);
    const decipher = crypto.createDecipheriv('aes-256-cbc', ENC_KEY, iv);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch (_) {
    return buf.toString('utf8'); // fallback: unencrypted
  }
}

function readEncFile(p) {
  // Try .enc version first, fall back to plain
  if (fs.existsSync(p + '.enc')) return decryptFile(p + '.enc');
  if (fs.existsSync(p))          return fs.readFileSync(p, 'utf8');
  return null;
}

const DB_JSON    = path.join((process.env.APP_ROOT || process.cwd()), 'data/databases.json');
const SCRIPT_DIR = path.join((process.env.APP_ROOT || process.cwd()), 'Webservicefiles');

// ── Multer: store upload in OS temp dir ──────────────────────────────────────
const upload = multer({
  dest: os.tmpdir(),
  // the upload goes to a temp file on disk (not memory) — a full export with data easily passes
  // 200 MB (a Payroll export was 397 MB and was refused with "File too large")
  limits: { fileSize: 2 * 1024 * 1024 * 1024 }, // 2 GB
  fileFilter: (req, file, cb) => {
    if (!file.originalname.endsWith('.zip')) return cb(new Error('Only .zip files allowed'));
    cb(null, true);
  },
});

// ── Extract ZIP to a temp directory ──────────────────────────────────────────
async function extractZip(zipPath, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  await fs.createReadStream(zipPath)
    .pipe(unzipper.Extract({ path: outDir }))
    .promise();
}

// Column definition of `col` as the exported schema.sql declares it, so a CSS system
// table created from an older/newer definition can be brought in line on import.
// NOT NULL is dropped: rows already in the table have no value for a new column.
function _colDefFromSql(sqlText, table, col) {
  try {
    if (!sqlText) return null;
    const re = new RegExp(`CREATE\\s+TABLE[^;(]*?"?${table}"?\\s*\\(([\\s\\S]*?)\\n\\s*\\)`, 'i');
    const m = re.exec(sqlText);
    if (!m) return null;
    for (const raw of m[1].split('\n')) {
      const line = raw.trim().replace(/,$/, '');
      if (/^(CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|EXCLUDE)\b/i.test(line)) continue;
      const cm = /^"?([A-Za-z_][\w$]*)"?\s+(.+)$/.exec(line);
      if (cm && cm[1].toLowerCase() === String(col).toLowerCase()) {
        const def = cm[2].replace(/\s+NOT\s+NULL/i, '').replace(/\s+PRIMARY\s+KEY/i, '').trim();
        return def || null;
      }
    }
  } catch { /* fall through */ }
  return null;
}

// ── Run schema.sql against a schema via superuser ─────────────────────────────
async function runSchemaSql(sql, cfg, emit = () => {}) {
  const pool = new Pool({
    host: cfg.host, port: cfg.port,
    database: cfg.database,
    user: cfg.superUser, password: cfg.superPassword,
    max: 1, connectionTimeoutMillis: 30000,
    statement_timeout: 300000,
  });
  const client = await pool.connect();
  try {
    await client.query(`SET search_path TO "${cfg.schemaName}", public`);

    const statements = splitSqlStatements(sql);
    console.log(`[import] parsed ${statements.length} SQL statements`);
    let ok = 0, skip = 0, warn = 0;
    for (let si = 0; si < statements.length; si++) {
      const stmt = statements[si];
      // Emit DDL progress
      const ddlMatch = stmt.match(/CREATE\s+(TABLE|SEQUENCE|INDEX|VIEW|FUNCTION|PROCEDURE)\s+(?:IF NOT EXISTS\s+)?["\w.]+["\w]+/i);
      if (ddlMatch) {
        const objType = ddlMatch[1].toUpperCase();
        const objName = (stmt.match(/(?:TABLE|SEQUENCE|INDEX|VIEW|FUNCTION|PROCEDURE)\s+(?:IF NOT EXISTS\s+)?["\'\w.]*["\w]+/i) || [''])[0]
          .replace(/.*?(TABLE|SEQUENCE|INDEX|VIEW|FUNCTION|PROCEDURE)\s+(?:IF NOT EXISTS\s+)?/i,'').replace(/["\']/g,'').split('(')[0].trim();
        emit('ddl', { name: objName, objType, count: si+1, total: statements.length, message: `${objType}: ${objName}` });
      }
      await client.query(stmt).then(() => ok++).catch(err => {
        if (['42P07','42710','23505','42P04','42701','42P01'].includes(err.code)) { skip++; return; }
        warn++;
        console.warn('[import] WARN:', err.code, err.message.slice(0, 200));
      });
    }
    emit('schema', { message: `Schema SQL: ${ok} ok, ${skip} skipped, ${warn} warnings`, ok, skip, warn });
    console.log(`[import] statements: ${ok} ok, ${skip} skipped, ${warn} warnings`);
  } finally {
    client.release();
    await pool.end();
  }
}

/**
 * schema.sql → statements. Respects 'single-quoted' and $TAG$dollar-quoted$TAG$ strings, and
 * skips -- line and \/* block *\/ comments ONLY outside them. (Comments used to be removed
 * afterwards with a blind /--[^\n]*\/ — a view holding the text '--' lost the rest of its line,
 * closing quote included, and failed with "unterminated quoted string": three Garment views
 * were never created.)
 */
function splitSqlStatements(sql) {
    const statements = [];
    let current = '';
    let inSingleQuote = false;
    let dollarTag = '';        // non-empty while inside $TAG$...$TAG$
    let i = 0;
    while (i < sql.length) {
      const ch = sql[i];

      if (!inSingleQuote && !dollarTag) {
        if (ch === '-' && sql[i + 1] === '-') {            // line comment → skip to end of line
          const nl = sql.indexOf('\n', i);
          if (nl === -1) break;
          current += '\n'; i = nl + 1; continue;
        }
        if (ch === '/' && sql[i + 1] === '*') {            // block comment
          const end = sql.indexOf('*/', i + 2);
          if (end === -1) break;
          current += ' '; i = end + 2; continue;
        }
        // Check for dollar-quote start: $[A-Za-z0-9_]*$
        if (ch === '$') {
          const end = sql.indexOf('$', i + 1);
          if (end !== -1) {
            const tag = sql.slice(i, end + 1);
            if (/^\$[A-Za-z0-9_]*\$$/.test(tag)) {
              dollarTag = tag;
              current += tag;
              i = end + 1;
              continue;
            }
          }
        }
        if (ch === "'") { inSingleQuote = true; current += ch; i++; continue; }
        if (ch === ';') {
          const stmt = current.trim();
          if (stmt) statements.push(stmt);
          current = ''; i++; continue;
        }
        current += ch; i++;
      } else if (dollarTag) {
        // Inside dollar-quote: look for closing tag
        if (sql.startsWith(dollarTag, i)) {
          current += dollarTag;
          i += dollarTag.length;
          dollarTag = '';
        } else {
          current += ch; i++;
        }
      } else {
        // Inside single-quote
        current += ch; i++;
        if (ch === "'") {
          if (sql[i] === "'") { current += sql[i++]; } // '' escaped quote
          else inSingleQuote = false;
        }
      }
    }
    const last = current.trim();
    if (last) statements.push(last);
    return statements;
}


// ── Import sessions (SSE progress) ───────────────────────────────────────────
const importSessions = new Map(); // token → progress callback

// ── POST /api/import/test-connection — superuser login + new schema must not exist yet ──
router.post('/test-connection', authenticate, requireSuperAdmin, express.json(), async (req, res) => {
  const b = req.body || {};
  const missing = ['server', 'service', 'user', 'password', 'newUser'].filter(k => !b[k]);
  if (missing.length) return res.status(400).json({ success: false, message: `Missing: ${missing.join(', ')}` });
  try {
    const { testDbConnection } = require('../services/dbConnTest');
    const steps = await testDbConnection({ ...b, schema: b.newUser }, 'new');
    res.json({ success: steps.every(x => x.ok), steps });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

// ── POST /api/import/start — SSE-based import with live progress ──────────────
// Step 1: POST to /import/start — returns an SSE token
// Step 2: GET  /import/progress/:token — SSE stream
// Step 3: The SSE stream runs the actual import and emits progress events
router.post('/start', authenticate, requireSuperAdmin, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'No ZIP file uploaded.' });
  const token = require('crypto').randomBytes(16).toString('hex');
  // Store req body + file path for SSE handler
  importSessions.set(token, {
    file: req.file,
    body: req.body,
    createdAt: Date.now(),
  });
  setTimeout(() => importSessions.delete(token), 10 * 60 * 1000); // 10 min TTL
  res.json({ success: true, token });
});

// ── GET /api/import/progress/:token — SSE stream that runs the import ─────────
router.get('/progress/:token', authenticate, requireSuperAdmin, async (req, res) => {
  const session = importSessions.get(req.params.token);
  if (!session) return res.status(404).json({ message: 'Import session not found or expired.' });
  importSessions.delete(req.params.token);

  // SSE headers
  res.setHeader('Content-Type',       'text/event-stream');
  res.setHeader('Cache-Control',      'no-cache');
  res.setHeader('Connection',         'keep-alive');
  res.setHeader('X-Accel-Buffering',  'no');
  res.flushHeaders();
  if (res.socket) res.socket.setNoDelay(true);

  const emit = (type, payload = {}) => {
    res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);
    if (typeof res.flush === 'function') res.flush();
    else if (res.socket) res.socket.flush?.();
  };

  const { file: reqFile, body } = session;
  const tmpZip = reqFile.path;
  const tmpDir = tmpZip + '_extracted';

  try {
    const { lable, server, service, port = '5432', user, password, newUser, NewPassword, dbtype = 'postgres' } = body;
    const missing = ['lable','server','service','user','password','newUser','NewPassword'].filter(k => !body[k]);
    if (missing.length) { emit('error', { message: `Missing: ${missing.join(', ')}` }); res.end(); return; }

    emit('start', { message: `Starting import of "${lable}"…`, lable });
    await new Promise(r => setTimeout(r, 80));

    // Validate app doesn't exist
    let dbJson = { display: [], database: [] };
    if (fs.existsSync(DB_JSON)) dbJson = JSON.parse(fs.readFileSync(DB_JSON, 'utf8'));
    if (dbJson.display.some(d => d.lable === lable)) {
      emit('error', { message: `Application "${lable}" already exists.` }); res.end(); return;
    }

    // Extract ZIP
    emit('extract', { message: 'Extracting ZIP archive…' });
    await extractZip(tmpZip, tmpDir);
    emit('extract', { message: 'ZIP extracted ✓' });

    // Read files
    emit('read', { message: 'Reading schema, data and manifest…' });
    const manifestPath  = path.join(tmpDir, 'manifest.json');
    const schemaSqlPath = path.join(tmpDir, 'schema.sql');
    const functionsPath = path.join(tmpDir, 'functions.json');
    const tabledataPath = path.join(tmpDir, 'tabledata.json');

    const manifestRaw  = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf8') : null;
    const schemaSqlRaw = readEncFile(schemaSqlPath);
    if (!schemaSqlRaw) { emit('error', { message: 'Invalid ZIP: schema.sql not found.' }); res.end(); return; }
    // Check for pre-translated DDL (from convert page with targetDb specified)
    const translatedSqlPath = path.join(tmpDir, 'schema_translated.sql');
    const translatedSqlRaw = fs.existsSync(translatedSqlPath) ? readEncFile(translatedSqlPath) : null;

    const routinesRaw   = readEncFile(functionsPath);
    const routineDefs   = routinesRaw ? JSON.parse(routinesRaw) : [];
    // Triggers ship as their own list (older exports have none)
    const triggersRaw   = readEncFile(path.join(tmpDir, 'triggers.json'));
    const triggerDefs   = triggersRaw ? JSON.parse(triggersRaw) : [];
    const tabledataRaw  = readEncFile(tabledataPath);
    const tableData     = tabledataRaw ? JSON.parse(tabledataRaw) : [];
    const manifest      = manifestRaw ? JSON.parse(manifestRaw) : {};
    const schedulerPath = path.join(tmpDir, 'scheduler.json');
    const schedulerRaw  = readEncFile(schedulerPath);
    const schedulerData = schedulerRaw ? JSON.parse(schedulerRaw) : [];
    const importedSchema = manifest.schema || '';
    const importMode     = manifest.mode || 'full';
    const isStructureOnly = importMode === 'structure';

    emit('read', { message: `Manifest OK · ${tableData.length} tables · ${routineDefs.length} functions · ${triggerDefs.length} triggers` });

    // Create schema + CSS system tables
    emit('schema', { message: `Creating schema "${newUser}" and CSS system tables…` });
    const createResult = await createDBDefTable({ lable, server, port, service, user, password, newUser, NewPassword, dbtype });
    if (createResult !== 'Create Db') { emit('error', { message: createResult }); res.end(); return; }
    emit('schema', { message: 'CSS system tables created ✓' });
      // Emit per-CSS-table events for comparison tracking
      const _CSS_TBL_LIST = ['cssforms','cssdocuments','cssdcfields','csspages','cssusers',
        'cssuseraccess','cssusergroups','cssconnections','cssiviews','cssfilldatas','cssfilldatamaps',
        'cssdashboards','csscardpermissions','cssauditlog','chat_room','chat_member','chat_message',
        'chat_read','csschatbot','notification_table','dpdp_audit_log','dpdp_consent_log','dpdp_data_requests'];
      for (const _ct of _CSS_TBL_LIST) emit('ddl', { name: _ct, message: `Tables: ${_ct}` });

    // Register app
    const connString = `host=${server} port=${port} dbname=${service}`;
    dbJson.display.push({ lable, server, service, user: newUser, password: '', status: 'ok', dbtype });
    dbJson.database.push({ user: newUser, password: NewPassword, connectString: connString });
    fs.mkdirSync(path.dirname(DB_JSON), { recursive: true });
    fs.writeFileSync(DB_JSON, JSON.stringify(dbJson, null, 3));

    // Register pool instance NOW so getClient(lable) works for data import below
    emit('schema', { message: 'Initialising database connection pool…' });
    await addInstance(lable);
    emit('schema', { message: 'Connection pool ready ✓' });

    // Run schema SQL with DDL progress — PG only
    // For Oracle/MSSQL/MySQL: schema was already created by createDBDefTable above
    if (dbtype === 'postgres' || dbtype === 'pg') {
      emit('ddl', { message: 'Running schema DDL (tables, sequences, indexes, views)…' });
      let fixedSql = schemaSqlRaw;
      if (importedSchema && importedSchema !== newUser) {
        fixedSql = fixedSql.replace(new RegExp(`"${importedSchema}"`, 'g'), `"${newUser}"`);
        fixedSql = fixedSql.replace(new RegExp(`\\b${importedSchema}\\.`, 'g'), `${newUser}.`);
        fixedSql = fixedSql.replace(new RegExp(`SET search_path TO "${importedSchema}"`, 'g'), `SET search_path TO "${newUser}"`);
      }
      await runSchemaSql(fixedSql, { host: server, port: parseInt(port), database: service, superUser: user, superPassword: password, schemaName: newUser }, emit);

      // Functions — PG only
      if (routineDefs.length) {
        emit('function', { message: `Importing ${routineDefs.length} functions/procedures…`, total: routineDefs.length });
        const Pool2 = require('pg').Pool;
        const rPool = new Pool2({ host: server, port: parseInt(port), database: service, user, password, max: 1, connectionTimeoutMillis: 30000 });
        const rClient = await rPool.connect();
        try {
          await rClient.query(`SET search_path TO "${newUser}", public`);
          let rfOk = 0;
          for (let ri = 0; ri < routineDefs.length; ri++) {
            const def = routineDefs[ri];
            const fixedDef = importedSchema && importedSchema !== newUser
              ? def.replace(new RegExp(importedSchema + '.', 'g'), newUser + '.').replace(new RegExp(`"${importedSchema}"`, 'g'), `"${newUser}"`)
              : def;
            const fnName = (def.match(/(?:FUNCTION|PROCEDURE)\s+[\w."]+/i) || [''])[0].replace(/(?:FUNCTION|PROCEDURE)\s+/i,'').replace(/[".]/g,'').split('(')[0];
            await rClient.query(fixedDef).then(() => {
              rfOk++;
              emit('function', { name: fnName, count: ri+1, total: routineDefs.length, message: `Function: ${fnName}` });
            }).catch(e => emit('warn', { message: `Function warn: ${e.message.slice(0,80)}` }));
          }
        } finally { rClient.release(); await rPool.end(); }
      }
    } else {
      emit('ddl', { message: `${dbtype.toUpperCase()} — CSS system tables ready, applying DDL from schema…` });

      // ── DDL translator: PG → target DB ──────────────────────────────────────
      // ── PG → Oracle VIEW SQL translator ──────────────────────────────────────
      function translateViewSQL(viewName, pgSql, targetDb) {
        if (targetDb !== 'oracle') return pgSql;
        let s = pgSql;

        // 1. Remove schema prefixes "schema"."table" → table
        s = s.replace(/"[^"]+"\.("?[a-z_][a-z0-9_]+"?)/gi, '$1');
        for (let i = 0; i < 3; i++)
          s = s.replace(/\b[a-z_][a-z0-9_]*\.([a-z_][a-z0-9_]*)/gi, '$1');

        // 2. Remove PG type casts ::type
        s = s.replace(/::[a-zA-Z_][a-zA-Z0-9_]*(\[\])?/g, '');

        // 3. Date/time
        s = s.replace(/\bCURRENT_DATE\b/gi, 'TRUNC(SYSDATE)');
        s = s.replace(/\bCURRENT_TIMESTAMP\b/gi, 'SYSTIMESTAMP');
        s = s.replace(/\bNOW\s*\(\)/gi, 'SYSDATE');

        // 4. Interval arithmetic: col - '1 day'::interval → col - 1
        s = s.replace(/([\w.]+)\s*-\s*'(\d+)\s+day[s]?'/gi, '$1 - $2');
        s = s.replace(/([\w.]+)\s*\+\s*'(\d+)\s+day[s]?'/gi, '$1 + $2');

        // 5. Boolean
        s = s.replace(/=\s*true\b/gi, "= 'T'").replace(/=\s*false\b/gi, "= 'F'");
        s = s.replace(/\bIS\s+TRUE\b/gi, "= 'T'").replace(/\bIS\s+FALSE\b/gi, "= 'F'");
        s = s.replace(/\btrue\b/gi, "'T'").replace(/\bfalse\b/gi, "'F'");

        // 6. ILIKE → LIKE (Oracle is case-sensitive; use UPPER for case-insensitive)
        s = s.replace(/(\S+)\s+ILIKE\s+(\S+)/gi, 'UPPER($1) LIKE UPPER($2)');

        // 7. String concat || is same in Oracle ✅

        // 8. WITH RECURSIVE → Oracle CONNECT BY
        if (/\bWITH\s+RECURSIVE\b/i.test(s)) {
          return translateRecursiveCTE(viewName, s);
        }

        // 9. Implicit comma-joins → explicit JOIN ON
        // Convert: FROM t1, t2, t3 WHERE t1.id=t2.fk AND ... → JOIN syntax
        // (complex - handled by fixing the ON ambiguity instead)

        // 10. Fix ambiguous ON clauses: ON col = col → ON a.col = b.col
        // Find JOINs with unqualified column references
        s = s.replace(/\bON\s+(\w+)\s*=\s*(\w+)\b/g, (match, c1, c2) => {
          // If both sides same name, it's ambiguous - try to qualify from context
          if (c1 === c2) return match; // will fail - needs manual fix
          return match;
        });

        // 11. != → <>
        s = s.replace(/!=/g, '<>');

        // 12. lpad/rpad with text cast already removed by step 2 ✅

        return s;
      }

      // Convert WITH RECURSIVE CTE to Oracle CONNECT BY
      function translateRecursiveCTE(viewName, pgSql) {
        // Extract: WITH RECURSIVE cte_name AS ( anchor UNION ALL recursive ) outer_select
        const m = pgSql.match(
          /WITH\s+RECURSIVE\s+(\w+)\s+AS\s*\(([\s\S]+?)\)([\s\S]*)$/i
        );
        if (!m) return null;

        const [, cteName, cteBody, outerPart] = m;

        // Split anchor and recursive at UNION ALL
        const uaIdx = cteBody.search(/\bUNION\s+ALL\b/i);
        if (uaIdx < 0) return null;

        const anchor    = cteBody.slice(0, uaIdx).trim();
        const recursive = cteBody.slice(uaIdx).replace(/^UNION\s+ALL/i, '').trim();

        // Extract base table and alias from anchor FROM clause
        const anchorFromM = anchor.match(/\bFROM\s+(\w+)(?:\s+(\w+))?/i);
        const baseTbl   = anchorFromM ? anchorFromM[1] : viewName;
        const baseAlias = anchorFromM ? (anchorFromM[2] || baseTbl[0]) : 'x';

        // START WITH = WHERE condition in anchor (typically parent IS NULL)
        const anchorWhereM = anchor.match(/\bWHERE\s+(.+?)(?:\s*$)/is);
        let startWith = anchorWhereM ? anchorWhereM[1].trim() : `${baseAlias}.mparent IS NULL`;

        // CONNECT BY = derive from recursive JOIN condition
        // Pattern: JOIN cte_name p ON c.parent = p.id → CONNECT BY PRIOR id = parent
        const connectM = recursive.match(
          /\bJOIN\s+\w+\s+(\w+)\s+ON\s+(\w+)\.(\w+)\s*=\s*(\w+)\.(\w+)/i
        );
        let connectBy;
        if (connectM) {
          // connectM[2].connectM[3] = connectM[4].connectM[5]
          // which side has the CTE alias (the "prior" side)?
          const priorAlias = cteName.toLowerCase();
          if (connectM[1].toLowerCase() === priorAlias ||
              connectM[4].toLowerCase() === priorAlias) {
            // PRIOR goes on the "id" side (the parent's PK)
            connectBy = `PRIOR ${connectM[5]} = ${connectM[3]}`;
          } else {
            connectBy = `PRIOR ${connectM[3]} = ${connectM[5]}`;
          }
        } else {
          connectBy = `PRIOR ${baseTbl}id = mparent`;
        }

        // Build SELECT columns from anchor (exclude recursive additions)
        const anchorSelectM = anchor.match(/^\s*SELECT([\s\S]+?)\bFROM\b/i);
        const anchorCols = anchorSelectM ? anchorSelectM[1].trim() : '*';

        // Build outer SELECT — replace CTE name references with base table alias
        let outerSel = outerPart.trim();
        outerSel = outerSel.replace(new RegExp(`\\b${cteName}\\b`, 'gi'), baseAlias);
        // Replace path references with SYS_CONNECT_BY_PATH equivalent
        outerSel = outerSel.replace(/t\.path/gi, `SYS_CONNECT_BY_PATH(${baseAlias}.${baseTbl}id, '/')`);
        outerSel = outerSel.replace(/\bORDER BY\s+t\.path\b/gi,
          `ORDER BY SYS_CONNECT_BY_PATH(${baseAlias}.${baseTbl}id, '/')`);
        // Add LEVEL AS lvl if referenced
        if (/\blvl\b/i.test(outerSel) && !/\bLEVEL\s+AS\s+lvl\b/i.test(outerSel)) {
          outerSel = outerSel.replace(/,?\s*t\.lvl\b/gi, ', LEVEL AS lvl');
        }

        // Extract JOINs from outer SELECT
        const fromIdx = outerSel.search(/\bFROM\b/i);
        if (fromIdx < 0) return null;

        const selectPart = outerSel.slice(0, fromIdx);
        const fromPart   = outerSel.slice(fromIdx);

        // Replace CTE table reference in FROM with base table
        let oraFrom = fromPart.replace(
          new RegExp(`\\b${cteName}\\s+(\\w+)`, 'gi'),
          `${baseTbl} ${baseAlias}`
        );

        // Build final Oracle view
        return `CREATE OR REPLACE VIEW ${viewName} AS
${selectPart}
${oraFrom}
START WITH ${startWith}
CONNECT BY ${connectBy}`;
      }

      function translateDDLForImport(sql, targetDb) {
        let s = sql;
        // ── PostgreSQL Table Partition → non-PG target ───────────────────────
        // Declarative partitioning (PARTITION BY / PARTITION OF) has no portable equivalent,
        // so land the data in ONE plain table. The export already carries every row on the
        // partitioned master, so nothing is lost by dropping the child partitions.
        //   CREATE TABLE x PARTITION OF y …   → skipped (child partition)
        //   CREATE TABLE y (…) PARTITION BY … → plain CREATE TABLE y (…)
        if (/^\s*CREATE\s+TABLE\b[^(]*\bPARTITION\s+OF\b/i.test(s)) return null;
        s = s.replace(/\)\s*PARTITION\s+BY\s+(?:RANGE|LIST|HASH)\s*\([^)]*\)/gi, ')');
        if (targetDb === 'oracle') {
          s = s.replace(/CHARACTER VARYING\((\d+)\)/gi, 'VARCHAR2($1)');
          s = s.replace(/\bVARCHAR\((\d+)\)/gi, 'VARCHAR2($1)');
          s = s.replace(/\bTEXT\b/gi, 'CLOB');
          s = s.replace(/\bBOOLEAN\b/gi, "VARCHAR2(1)");
          s = s.replace(/\bINTEGER\b/gi, 'NUMBER(10)');
          s = s.replace(/\bBIGINT\b/gi, 'NUMBER(19)');
          s = s.replace(/\bBIGSERIAL\b/gi, 'NUMBER(19) GENERATED BY DEFAULT AS IDENTITY');
          s = s.replace(/\bSERIAL\b/gi, 'NUMBER(10) GENERATED BY DEFAULT AS IDENTITY');
          s = s.replace(/DOUBLE PRECISION|FLOAT8/gi, 'NUMBER');
          s = s.replace(/\bNUMERIC\b/gi, 'NUMBER');
          s = s.replace(/\bTIMESTAMPTZ\b/gi, 'TIMESTAMP');
          s = s.replace(/TIMESTAMP WITH TIME ZONE/gi, 'TIMESTAMP');
          s = s.replace(/TIMESTAMP WITHOUT TIME ZONE/gi, 'TIMESTAMP');
          s = s.replace(/DEFAULT TRUE\b/gi, "DEFAULT 'T'").replace(/DEFAULT FALSE\b/gi, "DEFAULT 'F'");
          s = s.replace(/DEFAULT NOW\(\)/gi, 'DEFAULT SYSDATE');
          s = s.replace(/DEFAULT CURRENT_TIMESTAMP/gi, 'DEFAULT SYSTIMESTAMP');
          s = s.replace(/DEFAULT CURRENT_DATE/gi, 'DEFAULT TRUNC(SYSDATE)');
          s = s.replace(/\bNOW\s*\(\)/gi, 'SYSDATE');
          // nextval(...) → GENERATED BY DEFAULT AS IDENTITY (Oracle 12c+)
          // Replace DEFAULT nextval(...) with GENERATED BY DEFAULT AS IDENTITY
          // This must happen BEFORE schema removal and unquoting
          s = s.replace(/\s+DEFAULT\s+nextval\([^)]+\)/gi, ' GENERATED BY DEFAULT AS IDENTITY');
          s = s.replace(/NEXTVAL\('[^']*'(?:::regclass)?\)/gi, 'CSS_RECID_SEQ.NEXTVAL');
          s = s.replace(/::regclass/gi, '');
          s = s.replace(/ON UPDATE [A-Z ]+/gi, '');
          // USING btree/hash/gist → Oracle does not support, remove
          s = s.replace(/USING (btree|hash|gist|gin|brin)/gi, '');
          // NULLS LAST/FIRST → Oracle supports NULLS LAST but not in all contexts
          // Keep as-is, Oracle 11g+ supports it
          // CREATE SEQUENCE → Oracle has different syntax
          if (/^CREATE SEQUENCE/i.test(s.trim())) return null;
          if (/^SELECT setval/i.test(s.trim())) return null;
          if (/^SELECT pg_catalog/i.test(s.trim())) return null;
          if (/^CREATE EXTENSION/i.test(s.trim())) return null;
          // CREATE INDEX: remove CONCURRENTLY
          s = s.replace(/CREATE INDEX CONCURRENTLY/gi, 'CREATE INDEX');
          s = s.replace(/CREATE UNIQUE INDEX CONCURRENTLY/gi, 'CREATE UNIQUE INDEX');
          // Remove schema prefix from index ON clause
          // Remove WHERE clause from partial indexes (Oracle partial index syntax differs)
          s = s.replace(/WHERE [^;]+$/, '');
          // Remove schema.table prefixes BEFORE unquoting
          s = s.replace(/"[^"]+"\."([^"]+)"/g, '$1');  // "schema"."table" -> table
          s = s.replace(/"([a-z][a-z0-9_]*)"/g, '$1');      // remaining "col" -> col
          // After unquoting: schema.table -> table
          // Multi-pass schema.table removal (INDEX ON schema.table, ALTER TABLE schema.table etc)
          for (let _pi = 0; _pi < 3; _pi++) s = s.replace(/\b[a-zA-Z_][a-zA-Z0-9_]*\.([a-zA-Z_][a-zA-Z0-9_]*)/g, '$1');
          // JSONB/JSON -> CLOB
          s = s.replace(/\bJSONB\b/gi, 'CLOB');
          s = s.replace(/\bJSON\b/gi, 'CLOB');
          s = s.replace(/DEFAULT '\{\}'::(?:\w+)/gi, "DEFAULT '{}'");
          s = s.replace(/DEFAULT '\[\]'::(?:\w+)/gi, "DEFAULT '[]'");
          // Remove ALL remaining ::type casts
          s = s.replace(/::[a-zA-Z_][a-zA-Z0-9_]*(\[\])?/g, '');
          // WITH RECURSIVE -> skip (Oracle uses CONNECT BY)
          if (/WITH RECURSIVE/i.test(s)) return null;
          // Skip views with ambiguous JOIN ON col = col (same col both sides) → ORA-00918
          if (/CREATE.*VIEW/i.test(s) && /\bON\s+(\w+)\s*=\s*\1\b/i.test(s)) return null;
          // Skip views with 'interval' arithmetic (PG-specific) → ORA-00907
          if (/effdate\s*-\s*'[^']+'::\s*interval/i.test(s)) return null;
          // DROP VIEW/TABLE -> skip
          if (/^DROP (VIEW|TABLE)/i.test(s.trim())) return null;
          // Clean PG-specific view options
          s = s.replace(/\bWITH\s+(?:LOCAL\s+)?CASCADED?\s+CHECK\s+OPTION/gi, '');
          s = s.replace(/\bWITH\s+CHECK\s+OPTION/gi, '');
          s = s.replace(/\bSECURITY\s+(?:DEFINER|INVOKER)/gi, '');
          // Remove any remaining ::cast that slipped through
          s = s.replace(/::[a-zA-Z_][a-zA-Z0-9_]*(\[\])?/g, '');
          s = s.replace(/IF NOT EXISTS /gi, '');
          s = s.replace(/IF EXISTS /gi, '');
          if (/LANGUAGE plpgsql/i.test(s)) return null;
          if (/^SET /i.test(s.trim())) return null;  // skip ALL SET statements
          if (/^SELECT (setval|pg_catalog|currval)/i.test(s.trim())) return null;
          if (/^(GRANT|REVOKE|COMMENT ON|REASSIGN|DROP OWNED)/i.test(s.trim())) return null;
          if (/^ALTER (TABLE|SEQUENCE|VIEW|MATERIALIZED) .* OWNER TO/i.test(s.trim())) return null;
          if (/^ALTER DEFAULT PRIVILEGES/i.test(s.trim())) return null;
          if (/^\\connect|^\\i /i.test(s.trim())) return null;  // psql commands
        } else if (targetDb === 'mssql') {
          s = s.replace(/\bSERIAL\b/gi, 'INT IDENTITY(1,1)');
          s = s.replace(/\bBIGSERIAL\b/gi, 'BIGINT IDENTITY(1,1)');
          s = s.replace(/\bTEXT\b/gi, 'NVARCHAR(MAX)');
          s = s.replace(/\bBOOLEAN\b/gi, 'BIT');
          s = s.replace(/\bNOW\s*\(\)/gi, 'GETDATE()');
          s = s.replace(/DEFAULT CURRENT_TIMESTAMP/gi, 'DEFAULT GETDATE()');
          s = s.replace(/IF NOT EXISTS /gi, '');
          // Remove schema prefix for MSSQL
          s = s.replace(/\b[a-z][a-z0-9_]*\.\[/gi, '[');
          s = s.replace(/"[^"]+"\.("?[a-z][^"(]*"?)/gi, '$1');
          s = s.replace(/"([a-z][a-z0-9_]*)"/g, '[$1]');
          if (/LANGUAGE plpgsql/i.test(s)) return null;
          if (/^SET search_path/i.test(s.trim())) return null;
          if (/^(GRANT|REVOKE|COMMENT ON|REASSIGN|DROP OWNED)/i.test(s.trim())) return null;
        } else if (targetDb === 'mysql') {
          s = s.replace(/\bSERIAL\b/gi, 'INT AUTO_INCREMENT');
          s = s.replace(/\bBIGSERIAL\b/gi, 'BIGINT AUTO_INCREMENT');
          s = s.replace(/\bBOOLEAN\b/gi, 'TINYINT(1)');
          s = s.replace(/IF NOT EXISTS /gi, '');
          s = s.replace(/"([a-z][a-z0-9_]*)"/g, '`$1`');
          if (/LANGUAGE plpgsql/i.test(s)) return null;
          if (/^SET search_path/i.test(s.trim())) return null;
        }
        return s;
      }

      const CSS_TABLES = new Set(['cssforms','cssdocuments','cssdcfields','csspages','cssusers',
        'cssuseraccess','cssusergroups','cssconnections','cssiviews','cssfilldatas','cssfilldatamaps',
        'cssdashboards','csscardpermissions','cssauditlog','chat_room','chat_member','chat_message',
        'chat_read','csschatbot','dpdp_audit_log','dpdp_consent_log','dpdp_data_requests','notification_table']);

      const { getClient: _getClient2 } = require('../services/db');
      const _ddlClient = await _getClient2(lable);
      let ddlOk = 0, ddlSkip = 0, ddlErr = 0;

      // ── Apply schema.sql with DDL translation ──────────────────────────────
      if (schemaSqlRaw && schemaSqlRaw.trim()) {
        // Remove comment lines then split on semicolons
        const cleanSql = schemaSqlRaw
          .replace(/^--[^\n]*\n/gm, '\n')  // strip full-line comments
          .replace(/\n{3,}/g, '\n\n'); // collapse blanks
        const stmts = cleanSql.split(/;\s*\n/).map(s => s.trim()).filter(s => s && !/^--/.test(s) && s.length > 2);
        const tableStmts = stmts.filter(s => /CREATE TABLE/i.test(s)).length;
        emit('ddl', { message: `Translating schema DDL: ${stmts.length} statements, ${tableStmts} CREATE TABLE…` });

        // ── Categorise DDL into ordered buckets ──────────────────────────────
        // Order: 1.Tables(no FK) 2.Indexes 3.FK 4.Views 5.Functions 6.Procedures 7.Triggers 8.Other
        const buckets = {
          sequences: [], tables: [], indexes: [], views: [],
          functions: [], procedures: [], triggers: [], fk: [], other: [],
        };

        for (const stmt of stmts) {
          const tr = translateDDLForImport(stmt, dbtype);
          if (!tr || !tr.trim()) continue;
          const tUp = tr.trim();
          const tblM = tr.match(/CREATE\s+(?:GLOBAL\s+TEMPORARY\s+)?TABLE\s+(\w+)/i);
          if (tblM && CSS_TABLES.has(tblM[1].toLowerCase())) continue;

          if (/^CREATE\s+SEQUENCE/i.test(tUp)) {
            buckets.sequences.push(tr);
          } else if (/^CREATE\s+(?:GLOBAL\s+TEMPORARY\s+)?TABLE/i.test(tUp)) {
            // Strip inline FK constraints
            let t2 = tr.replace(/,?\s*CONSTRAINT\s+"?[^",(]+"?\s+FOREIGN\s+KEY\s*\([^)]+\)\s*REFERENCES\s+\w+\s*\([^)]+\)(?:\s+ON\s+(?:DELETE|UPDATE)\s+\w+)*/gi, '');
            // Deduplicate UNIQUE constraints by their COLUMN LIST (case-insensitive)
            // CSS exports both upper and lower case versions of the same constraint
            const seenCols = new Set();
            t2 = t2.replace(/,?\s*CONSTRAINT\s+"?[^"(,\s]+"?\s+UNIQUE\s*\(([^)]+)\)/gi, (m, cols) => {
              const k = cols.toLowerCase().replace(/\s+/g,'');
              if (seenCols.has(k)) return '';
              seenCols.add(k);
              return m;
            });
            // Clean up stray commas
            t2 = t2.replace(/,\s*,/g, ',').replace(/,\s*\)/g, ')').replace(/\(\s*,/g, '(');
            buckets.tables.push(t2);
          } else if (/^CREATE\s+(?:UNIQUE\s+)?INDEX/i.test(tUp)) {
            buckets.indexes.push(tr);
          } else if (/^CREATE\s+(?:OR\s+REPLACE\s+)?(?:FORCE\s+)?VIEW/i.test(tUp)) {
            if (dbtype === 'oracle') {
              const _vnM = tr.match(/VIEW\s+(\w+)/i);
              const _viewN = (_vnM ? _vnM[1] : '').toLowerCase();
              // Use hardcoded Oracle SQL if available — guaranteed correct syntax
              const _asIdx2 = tr.search(/\bAS\b/i);
              const _pgBody = _asIdx2 > 0 ? tr.slice(_asIdx2 + 3).trim() : tr;
              const _oraResult = translateViewSQL(_viewN, _pgBody, 'oracle');
              if (_oraResult) {
                const _oraView2 = _oraResult.trim().toUpperCase().startsWith('CREATE')
                  ? _oraResult
                  : `CREATE OR REPLACE VIEW ${_viewN} AS ${_oraResult}`;
                buckets.views.push(_oraView2);
              } else {
                console.log('[import:view] skipped (cannot translate):', _viewN,
                  _pgBody.substring(0,80).replace(/\n/g,' '));
                emit('warn', { message: `View [${_viewN}]: cannot auto-translate to Oracle (WITH RECURSIVE or complex PG syntax)` });
              }
            }
          } else if (/^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION/i.test(tUp)) {
            buckets.functions.push(tr);
          } else if (/^CREATE\s+(?:OR\s+REPLACE\s+)?PROCEDURE/i.test(tUp)) {
            buckets.procedures.push(tr);
          } else if (/^CREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER/i.test(tUp)) {
            buckets.triggers.push(tr);
          } else if (/ADD\s+(?:CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY|ADD\s+FOREIGN\s+KEY/i.test(tr)) {
            buckets.fk.push(tr);
          } else {
            buckets.other.push(tr);
          }
        }

        // ── Run bucket with error handling (show only real errors) ────────────
        const runBucket = async (label, list, evtType) => {
          if (!list.length) return;
          emit(evtType || 'ddl', { message: `${label}: ${list.length} statements…` });
          for (const sql of list) {
            const _objM = sql.match(/(?:TABLE|VIEW|SEQUENCE|INDEX|FUNCTION|PROCEDURE|TRIGGER)\s+(\w+)/i);
            const _objName = _objM ? _objM[1] : '';
            const _objType = _objM ? _objM[0].split(/\s+/)[0].toLowerCase() : label.toLowerCase();
            try {
              await _ddlClient.query(sql);
              ddlOk++;
              if (_objName) emit(_objType === 'view' ? 'view' : _objType === 'function' || _objType === 'procedure' || _objType === 'trigger' ? 'function' : evtType || 'ddl',
                { name: _objName, objType: _objType, message: `${label}: ${_objName}` });
            }
            catch(e) {
              const msg = (e.message || '').split('\n')[0];
              const skipCodes = ['ORA-00955','ORA-01430','ORA-02261','ORA-02264','ORA-02275','42P07'];
              const skipWords = ['already exists','Duplicate key'];
              if (skipCodes.some(c=>msg.includes(c)) || skipWords.some(w=>msg.includes(w))) {
                ddlSkip++; continue;
              }
              // Show Table/FK errors always; skip syntax errors for non-critical objects
              if (label !== 'Tables' && label !== 'FK Constraints' && label !== 'Indexes' &&
                  (msg.includes('ORA-00900') || msg.includes('ORA-00905') ||
                   msg.includes('NJS-098') || msg.includes('syntax error near') ||
                   msg.includes('ORA-00907') || msg.includes('ORA-00922'))) {
                ddlSkip++; continue;
              }
              ddlErr++;
              const obj = sql.match(/(?:TABLE|VIEW|INDEX|FUNCTION|PROCEDURE|TRIGGER)\s+(\w+)/i);
              emit('warn', { message: `[${label}${obj?':'+obj[1]:''}] ${msg.slice(0,150)}` });
            }
          }
        };

        // ══ 1. Sequences (Oracle skips — uses IDENTITY) ═══════════════════════
        if (dbtype === 'oracle') emit('ddl', { message: 'Sequences: skipped (Oracle uses IDENTITY)' });
        else await runBucket('Sequences', buckets.sequences);
        // ══ 2. Tables (no FK constraints) ════════════════════════════════════
        await runBucket('Tables', buckets.tables);
        // ══ 3. Indexes ════════════════════════════════════════════════════════
        await runBucket('Indexes', buckets.indexes);
        // ══ 4. FK Constraints (all tables exist now) ══════════════════════════
        // Deduplicate FK names case-insensitively (PG exports upper+lower case versions)
        const _seenFK = new Set();
        const _dedupFK = buckets.fk.filter(sql => {
          const m = sql.match(/ADD\s+CONSTRAINT\s+"?([^"\(\s]+)"?/i);
          if (!m) return true;
          const k = m[1].toLowerCase();
          if (_seenFK.has(k)) return false;
          _seenFK.add(k); return true;
        });
        await runBucket('FK Constraints', _dedupFK);
        // ══ 5. Views ══════════════════════════════════════════════════════════
        await runBucket('Views', buckets.views, 'view');
        // ══ 6. Functions ══════════════════════════════════════════════════════
        await runBucket('Functions', buckets.functions, 'function');
        // ══ 7. Procedures ═════════════════════════════════════════════════════
        await runBucket('Procedures', buckets.procedures, 'function');
        // ══ 8. Triggers ═══════════════════════════════════════════════════════
        await runBucket('Triggers', buckets.triggers, 'function');
        // ══ 9. Other ══════════════════════════════════════════════════════════
        if (buckets.other.length) {
          // Log what's in Other for diagnosis
          console.log('[import:DDL] Other bucket:', buckets.other.length, 'items:', buckets.other.map(s=>s.trim().substring(0,60)));
          await runBucket('Other', buckets.other);
        }

        emit('ddl', { message: `DDL complete: ${ddlOk} ok · ${ddlSkip} skipped · ${ddlErr} errors` });


      // ── Fallback: create any MISSING form tables from tableData ────────────
      // These are tables not in schema.sql (new tables, or schema.sql failed for them)
      // Silently skip ORA-00955 (already exists from schema.sql) - no logging for those
      let tblOk = 0;
      for (const td of tableData) {
        if (CSS_TABLES.has(td.table.toLowerCase())) continue;
        const cols = (td.columns || []);
        if (!cols.length) continue;
        const _Q  = (c) => dbtype === 'oracle' ? c.toUpperCase() : dbtype === 'mssql' ? `[${c}]` : `\`${c}\``;
        const colDefs = cols.map((c, i) => {
          const cUp = dbtype === 'oracle' ? c.toUpperCase() : c;
          if (i === 0 && c.toLowerCase().endsWith('id')) {
            if (dbtype === 'oracle') return `${cUp} NUMBER(19) GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`;
            if (dbtype === 'mssql')  return `${_Q(c)} BIGINT IDENTITY(1,1) PRIMARY KEY`;
            return `${_Q(c)} BIGINT AUTO_INCREMENT PRIMARY KEY`;
          }
          if (dbtype === 'oracle') return `${cUp} VARCHAR2(4000)`;
          return `${_Q(c)} VARCHAR(4000)`;
        });
        const tblQ = dbtype === 'oracle' ? td.table.toUpperCase() : _Q(td.table);
        try { await _ddlClient.query(`CREATE TABLE ${tblQ} (${colDefs.join(', ')})`); tblOk++; }
        catch(e) { /* already exists from schema.sql — silently skip, no log */ }
      }
      if (tblOk > 0) emit('ddl', { message: `Fallback: ${tblOk} additional tables created` });

      // ── Functions exported as SQL comments (cannot auto-execute PL/pgSQL) ──
      if (routineDefs.length) {
        emit('function', { message: `${routineDefs.length} PL/pgSQL functions exported as comments — manual conversion needed` });
      }

      await _ddlClient.release();
      emit('ddl', { message: `DDL complete ✓ (tables, indexes, views, constraints applied)` });
    }

    } // end non-PG DDL else block

    // Table data — use adapter for non-PG, direct pg.Pool for PG
    if (tableData.length) {
      emit('data', { message: `Importing data for ${tableData.length} tables…`, total: tableData.length });
      const isPg = dbtype === 'postgres' || dbtype === 'pg';
      let dClient, dCleanup;

      if (isPg) {
        const Pool3 = require('pg').Pool;
        const dPool = new Pool3({ host: server, port: parseInt(port), database: service, user, password, max: 1, connectionTimeoutMillis: 30000, statement_timeout: 300000 });
        const c = await dPool.connect();
        await c.query(`SET search_path TO "${newUser}", public`);
        await c.query(`SET session_replication_role = replica`);
        dClient = c;
        dCleanup = async () => { await c.query(`RESET session_replication_role`); c.release(); await dPool.end(); };
      } else {
        // Non-PG: use the app adapter (already provisioned by createDBDefTable)
        const { getClient } = require('../services/db');
        const wrapped = await getClient(lable);
        dClient = wrapped;
        dCleanup = async () => wrapped.release();
      }

      try {
        let totalOk = 0, totalWarn = 0, ti = 0;
        for (const td of tableData) {
          ti++;
          const { table: tbl, columns: cols, pks = [], rows = [] } = td;
          emit('data', { name: tbl, count: ti, total: tableData.length, rows: rows.length, message: `Data: ${tbl} (${rows.length} rows)` });
          if (!rows.length) continue;

          // Build DB-agnostic INSERT
          const Q  = (c) => isPg ? `"${c}"` : dbtype==='oracle' ? c.toUpperCase() : dbtype==='mssql' ? `[${c}]` : `\`${c}\``;
          const PH = (n) => isPg ? `$${n}` : dbtype==='oracle' ? `:${n}` : dbtype==='mssql' ? `@p${n}` : '?';
          const tblQ = isPg ? `"${newUser}"."${tbl}"` : dbtype==='oracle' ? tbl.toUpperCase() : dbtype==='mssql' ? `[${tbl}]` : `\`${tbl}\``;

          let conflictClause = '';

          // Oracle: skip GENERATED ALWAYS AS IDENTITY columns on INSERT
          // These are PK cols that Oracle auto-generates — inserting explicit values
          // raises ORA-32795. Detected by matching known patterns.
          const _isOracleIdentity = (colName) => {
            if (dbtype !== 'oracle') return false;
            const cl = colName.toLowerCase();
            // ONLY CSS system tables use GENERATED ALWAYS AS IDENTITY (rejects explicit values)
            // Form data tables created during import use GENERATED BY DEFAULT (allows explicit values)
            // So only skip identity for known CSS system table PKs
            const knownIdentity = new Set(['id','tscid','tsdocid','notification_id',
              'groupid','log_id','schedule_id','member_id','message_id','room_id',
              'cardpermid','iviewid','iview_id']);
            if (knownIdentity.has(cl)) return true;
            // For CSS system tables only (not form data tables created by import DDL)
            const cssTables = new Set(['cssforms','cssdocuments','cssdcfields','csspages',
              'cssusers','cssuseraccess','cssusergroups','cssconnections','cssiviews',
              'cssfilldatas','cssfilldatamaps','cssdashboards','csscardpermissions',
              'cssauditlog','chat_room','chat_member','chat_message','chat_read',
              'csschatbot','dpdp_audit_log','dpdp_consent_log','dpdp_data_requests',
              'notification_table']);
            if (!cssTables.has(tbl.toLowerCase())) return false; // form data table — allow explicit ids
            // Pattern for CSS tables: first column ending in 'id'
            const tblBase = tbl.toLowerCase().replace(/s$/, '');
            if (cl === tblBase + 'id' || cl === tbl.toLowerCase() + 'id') return true;
            return false;
          };
          // Filter out identity cols for Oracle INSERT (but keep for PG)
          let insertCols = (!isPg && dbtype === 'oracle')
            ? cols.filter(c => !_isOracleIdentity(c))
            : cols;

          // Filter cols to only those that exist in target table
          // (handles version mismatch — e.g. debug column added later)
          try {
            let targetCols = []
            if (isPg) {
              const tc = await dClient.query(
                `SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2`,
                [newUser, tbl]
              )
              targetCols = tc.rows.map(r => r.column_name.toLowerCase())
            } else if (dbtype === 'oracle') {
              const tc = await dClient.query(
                `SELECT LOWER(COLUMN_NAME) AS COLUMN_NAME FROM USER_TAB_COLUMNS WHERE UPPER(TABLE_NAME)=UPPER(:b1)`,
                [tbl]
              )
              targetCols = (tc.rows || []).map(r => (r.COLUMN_NAME || r.column_name || '').toLowerCase())
            }
            if (targetCols.length) {
              const _dropped = insertCols.filter(c => !targetCols.includes(c.toLowerCase()))
              insertCols = insertCols.filter(c => targetCols.includes(c.toLowerCase()))
              if (_dropped.length) {
                // A CSS system table is created from this server's own definition, so a table
                // exported by a newer/older build can have columns this one lacks. Add them from
                // the exported CREATE TABLE instead of dropping the data.
                const _added = [], _missing = [];
                for (const c of _dropped) {
                  const cdef = isPg ? _colDefFromSql(schemaSqlRaw, tbl, c) : null;
                  if (!cdef) { _missing.push(c); continue; }
                  try {
                    await dClient.query(`ALTER TABLE "${newUser}"."${tbl}" ADD COLUMN IF NOT EXISTS "${c}" ${cdef}`);
                    insertCols.push(c); _added.push(c);
                  } catch (ae) {
                    console.warn(`[import:${tbl}] add column ${c} failed: ${ae.message.slice(0,120)}`);
                    _missing.push(c);
                  }
                }
                if (_added.length) emit('schema', { name: tbl, message: `[${tbl}] column(s) added to match the export: ${_added.join(', ')}` });
                // Never lose data silently — tell the user which columns the target table lacks
                if (_missing.length) {
                  totalWarn++;
                  emit('warn', { name: tbl, message: `[${tbl}] column(s) not in target table, data skipped: ${_missing.join(', ')}` });
                }
              }
            }
          } catch(colErr) { /* ignore — proceed with all cols */ }

          const colSql = insertCols.map(c => Q(c)).join(', ');

          // Build conflict clause now that insertCols is defined
          if (isPg) {
            if (tbl === 'cssusers') conflictClause = `ON CONFLICT (username) DO UPDATE SET ${insertCols.filter(c=>c!=='username').map(c=>`"${c}" = EXCLUDED."${c}"`).join(', ')}`;
            else if (pks.length) conflictClause = 'ON CONFLICT DO NOTHING';
          }

          // Oracle: INSERT one row at a time to avoid repeated :N bind placeholder issue
          // (Oracle counts each :N occurrence as a separate bind slot)
          // PG/MySQL: batch 100 rows per INSERT for performance
          if (!isPg && dbtype !== 'mysql') {
            // Oracle / MSSQL: single-row inserts
            for (const row of rows) {
              const params = insertCols.map(c => {
                let v = row[c] ?? null;
                // ISO date strings → __oraDate marker for Oracle TO_DATE()
                if (dbtype === 'oracle' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
                  return { __oraDate: v.substring(0, 10) };
                }
                return v;
              });
              const phList = insertCols.map((_, i) => PH(i + 1)).join(', ');
              let sql2 = `INSERT INTO ${tblQ} (${colSql}) VALUES (${phList})`;
              // Oracle cssusers: use MERGE to avoid ORA-00001 on duplicate username
              // (createDBDefTable already inserts default admin user)
              if (dbtype === 'oracle' && tbl.toLowerCase() === 'cssusers') {
                const uCols = insertCols.filter(c => c.toLowerCase() !== 'username');
                const updateSet = uCols.map((c, i) => `t.${c.toUpperCase()} = s.${c.toUpperCase()}`).join(', ');
                const srcCols  = insertCols.map((c, i) => `:${i+1} AS ${c.toUpperCase()}`).join(', ');
                sql2 = `MERGE INTO ${tblQ} t
USING (SELECT ${srcCols} FROM DUAL) s
ON (t.USERNAME = s.USERNAME)
WHEN MATCHED THEN UPDATE SET ${updateSet}
WHEN NOT MATCHED THEN INSERT (${colSql}) VALUES (${phList})`;
                // params stay the same — MERGE uses same :N binds
              }
              await dClient.query(sql2, params).then(() => totalOk++).catch(err => {
                const msg = err.message || '';
                // Skip "table not found" errors
                if (msg.includes('ORA-00942') || msg.includes('42P01') || msg.includes('42S02')) return;
                totalWarn++;
                // Log ALL errors to console so we can diagnose
                console.warn(`[import:${tbl}] row=${JSON.stringify(Object.values(row).slice(0,3))} err=${err.code||''}: ${msg.slice(0,300)}`);
                emit('warn', { name: tbl, message: `[${tbl}] ${err.code||''}: ${msg.slice(0,120)}` });
              });
            }
          } else {
            // PG / MySQL: batch inserts
            const batchSize = 100;
            for (let b = 0; b < rows.length; b += batchSize) {
              const batch = rows.slice(b, b + batchSize);
              const params = [];
              const vals = batch.map(row => {
                const rp = insertCols.map(c => {
                  params.push(row[c] ?? null);
                  return PH(params.length);
                });
                return `(${rp.join(', ')})`;
              });
              const sql2 = `INSERT INTO ${tblQ} (${colSql})\nVALUES\n${vals.join(',\n')}${conflictClause ? '\n' + conflictClause : ''}`;
              await dClient.query(sql2, params).then(() => totalOk += batch.length).catch(err => {
                const skipCodes = ['42P01','ORA-00942','42S02'];
                if (skipCodes.some(c => (err.code||'').includes(c) || (err.message||'').includes(c))) return;
                totalWarn++;
                console.warn(`[import] data warn [${tbl}]:`, err.code, (err.message||'').slice(0,150));
              });
            }
          }
        }
        emit('data', { message: `Data import complete: ${totalOk} rows ok, ${totalWarn} warnings — check server console for details`, totalOk, totalWarn });
        if (totalWarn > 0) console.log('[import] SUMMARY: totalOk=', totalOk, 'totalWarn=', totalWarn);
      } finally { await dCleanup(); }
    }

    // Ownership + grants — PG only (Oracle/MSSQL/MySQL manage ownership differently)
    if (dbtype !== 'postgres' && dbtype !== 'pg') {
      emit('ownership', { message: `${dbtype.toUpperCase()} — ownership managed by DB server ✓` });
      // Skip PG-specific ownership + grant SQL for non-PG
    } else {
    emit('ownership', { message: 'Transferring object ownership…' });
    const ownerPool = new (require('pg').Pool)({ host: server, port: parseInt(port), database: service, user, password, max: 1, connectionTimeoutMillis: 30000 });
    const ownerClient = await ownerPool.connect();
    try {
      await ownerClient.query(`SET search_path TO "${newUser}", public`);
      const tbls = await ownerClient.query(`SELECT tablename FROM pg_tables WHERE schemaname = $1`, [newUser]);
      for (const t of tbls.rows) await ownerClient.query(`ALTER TABLE "${newUser}"."${t.tablename}" OWNER TO "${newUser}"`).catch(()=>{});
      const seqs = await ownerClient.query(`SELECT sequencename FROM pg_sequences WHERE schemaname = $1`, [newUser]);
      for (const s of seqs.rows) {
        await ownerClient.query(`ALTER SEQUENCE "${newUser}"."${s.sequencename}" OWNER TO "${newUser}"`).catch(()=>{});
        const dep = await ownerClient.query(`SELECT c.relname AS tbl,a.attname AS col FROM pg_class seq JOIN pg_namespace ns ON seq.relnamespace=ns.oid JOIN pg_depend d ON d.objid=seq.oid AND d.deptype IN('a','i') JOIN pg_class c ON c.oid=d.refobjid JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=d.refobjsubid WHERE seq.relkind='S' AND ns.nspname=$1 AND seq.relname=$2`,[newUser,s.sequencename]);
        if (dep.rows.length) {
          const {tbl,col} = dep.rows[0];
          const mx = await ownerClient.query(`SELECT COALESCE(MAX("${col}"),0) AS maxval FROM "${newUser}"."${tbl}"`).catch(()=>null);
          if (mx?.rows[0]?.maxval!=null) await ownerClient.query(`SELECT setval('"${newUser}"."${s.sequencename}"',$1,false)`,[Math.max(1,Number(mx.rows[0].maxval)+1)]).catch(()=>{});
        }
      }
      const vws = await ownerClient.query(`SELECT viewname FROM pg_views WHERE schemaname = $1`,[newUser]);
      for (const v of vws.rows) await ownerClient.query(`ALTER VIEW "${newUser}"."${v.viewname}" OWNER TO "${newUser}"`).catch(()=>{});
      emit('ownership', { message: `Ownership: ${tbls.rows.length} tables, ${seqs.rows.length} sequences, ${vws.rows.length} views ✓` });
    } finally { ownerClient.release(); await ownerPool.end(); }

    // Grants
    emit('grants', { message: 'Applying privileges…' });
    const grantSql = `GRANT USAGE ON SCHEMA "${newUser}" TO "${newUser}"; GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA "${newUser}" TO "${newUser}"; GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA "${newUser}" TO "${newUser}"; GRANT ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA "${newUser}" TO "${newUser}"; ALTER DEFAULT PRIVILEGES IN SCHEMA "${newUser}" GRANT ALL ON TABLES TO "${newUser}"; ALTER DEFAULT PRIVILEGES IN SCHEMA "${newUser}" GRANT ALL ON SEQUENCES TO "${newUser}";`;
    await runSchemaSql(grantSql, { host: server, port: parseInt(port), database: service, superUser: user, superPassword: password, schemaName: newUser });
    emit('grants', { message: 'Privileges granted ✓' });

    } // end PG-only ownership block

    // ── Structure Only: create any MISSING form data tables from CSS schema ──
    // Only create tables that don't already exist (schema.sql may have created them)
    if (isStructureOnly) {
      emit('schema', { message: 'Structure Only: creating form data tables from CSS schema…' });
      try {
        const { getClient: _gcFT } = require('../services/db');
        const _ftClient = await _gcFT(lable);
        const isPgFT = dbtype === 'postgres' || dbtype === 'pg';

        // Read all documents to get table names
        const docsRes = await _ftClient.query(
          isPgFT
            ? `SELECT DISTINCT TRIM(tablename) AS tbl, TRIM(tscreen) AS tscreen FROM cssdocuments WHERE tablename IS NOT NULL AND tablename <> '' AND asgrid = false ORDER BY tbl`
            : `SELECT DISTINCT TRIM(tablename) AS tbl, TRIM(tscreen) AS tscreen FROM cssdocuments WHERE tablename IS NOT NULL AND asgrid = 'F' ORDER BY tbl`
        );

        let ftOk = 0, ftSkip = 0;
        for (const docRow of (docsRes.rows || [])) {
          const tblName = (docRow.tbl || docRow.TBL || '').toLowerCase().trim();
          const tscreen = (docRow.tscreen || docRow.TSCREEN || '').toLowerCase().trim();
          if (!tblName) continue;

          // Get fields for this table from cssdcfields
          const fieldsRes = await _ftClient.query(
            isPgFT
              ? `SELECT name, fieldtype, fieldwidth, fielddecimal, allowempty, savecontrol FROM cssdcfields WHERE TRIM(tscreen) = $1 AND savecontrol = true ORDER BY tscid`
              : `SELECT name, fieldtype, fieldwidth, fielddecimal, allowempty, savecontrol FROM cssdcfields WHERE TRIM(tscreen) = :b1 AND savecontrol = 'T' ORDER BY tscid`,
            [tscreen]
          );

          const fields = fieldsRes.rows || [];
          if (!fields.length) continue;

          // Map fieldtype to DB column type
          const pgTypeMap = (ft, fw, fd) => {
            ft = (ft || 'character').toLowerCase();
            if (ft === 'numeric' || ft === 'number') return fd > 0 ? `NUMERIC(${fw||18},${fd})` : 'BIGINT';
            if (ft === 'date') return 'DATE';
            if (ft === 'datetime' || ft === 'timestamp') return 'TIMESTAMP';
            if (ft === 'binary' || ft === 'boolean') return 'BOOLEAN';
            return fw > 0 ? `CHARACTER VARYING(${fw})` : 'TEXT';
          };
          const oraTypeMap = (ft, fw, fd) => {
            ft = (ft || 'character').toLowerCase();
            if (ft === 'numeric' || ft === 'number') return fd > 0 ? `NUMBER(${fw||18},${fd})` : 'NUMBER(19)';
            if (ft === 'date') return 'DATE';
            if (ft === 'datetime' || ft === 'timestamp') return 'TIMESTAMP';
            if (ft === 'binary' || ft === 'boolean') return "VARCHAR2(1)";
            return fw > 0 ? `VARCHAR2(${fw})` : 'CLOB';
          };
          const msTypeMap = (ft, fw, fd) => {
            ft = (ft || 'character').toLowerCase();
            if (ft === 'numeric' || ft === 'number') return fd > 0 ? `DECIMAL(${fw||18},${fd})` : 'BIGINT';
            if (ft === 'date') return 'DATE';
            if (ft === 'datetime' || ft === 'timestamp') return 'DATETIME2';
            if (ft === 'binary' || ft === 'boolean') return 'BIT';
            return fw > 0 ? `NVARCHAR(${fw})` : 'NVARCHAR(MAX)';
          };

          // Build CREATE TABLE
          const pkCol = tblName + 'id';
          let colDefs = [];

          if (dbtype === 'oracle') {
            colDefs.push(`${pkCol.toUpperCase()} NUMBER(19) GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`);
            for (const f of fields) {
              const fn = (f.name || f.NAME || '').toUpperCase();
              if (!fn || fn === pkCol.toUpperCase()) continue;
              const ft = f.fieldtype || f.FIELDTYPE || 'character';
              const fw = parseInt(f.fieldwidth || f.FIELDWIDTH || 0);
              const fd = parseInt(f.fielddecimal || f.FIELDDECIMAL || 0);
              colDefs.push(`${fn} ${oraTypeMap(ft,fw,fd)}`);
            }
            colDefs.push('TSID VARCHAR2(10)', 'CANCEL VARCHAR2(1)', 'SOURCEID NUMBER(19)',
              'MAPNAME VARCHAR2(200)', 'POSTNAME VARCHAR2(200)', 'USERNAME VARCHAR2(100)',
              'CREATEDBY VARCHAR2(100)', 'CREATEDON TIMESTAMP', 'UPDATEBY VARCHAR2(100)', 'UPDATEON TIMESTAMP');
          } else if (dbtype === 'mssql') {
            colDefs.push(`[${pkCol}] BIGINT IDENTITY(1,1) PRIMARY KEY`);
            for (const f of fields) {
              const fn = f.name || f.NAME || '';
              if (!fn || fn.toLowerCase() === pkCol) continue;
              const ft = f.fieldtype || f.FIELDTYPE || 'character';
              const fw = parseInt(f.fieldwidth || f.FIELDWIDTH || 0);
              const fd = parseInt(f.fielddecimal || f.FIELDDECIMAL || 0);
              colDefs.push(`[${fn}] ${msTypeMap(ft,fw,fd)}`);
            }
            colDefs.push('[tsid] NVARCHAR(10)','[cancel] NVARCHAR(1)','[sourceid] BIGINT',
              '[mapname] NVARCHAR(200)','[postname] NVARCHAR(200)','[username] NVARCHAR(100)',
              '[createdby] NVARCHAR(100)','[createdon] DATETIME2','[updateby] NVARCHAR(100)','[updateon] DATETIME2');
          } else {
            // PostgreSQL
            colDefs.push(`"${pkCol}" BIGSERIAL PRIMARY KEY`);
            for (const f of fields) {
              const fn = f.name || f.NAME || '';
              if (!fn || fn.toLowerCase() === pkCol) continue;
              const ft = f.fieldtype || f.FIELDTYPE || 'character';
              const fw = parseInt(f.fieldwidth || f.FIELDWIDTH || 0);
              const fd = parseInt(f.fielddecimal || f.FIELDDECIMAL || 0);
              colDefs.push(`"${fn}" ${pgTypeMap(ft,fw,fd)}`);
            }
            colDefs.push('"tsid" CHARACTER(10)','"\cancel" CHARACTER(1)','"sourceid" BIGINT',
              '"mapname" CHARACTER VARYING(200)','"postname" CHARACTER VARYING(200)','"username" CHARACTER VARYING(100)',
              '"createdby" CHARACTER VARYING(100)','"createdon" TIMESTAMP','"updateby" CHARACTER VARYING(100)','"updateon" TIMESTAMP');
          }

          const tblQ = dbtype === 'oracle' ? tblName.toUpperCase() : dbtype === 'mssql' ? `[${tblName}]` : `"${tblName}"`;
          const createSQL = `CREATE TABLE ${tblQ} (${colDefs.join(', ')})`;

          try {
            await _ftClient.query(createSQL);
            ftOk++;
            emit('schema', { name: tblName, message: `Form table: ${tblName}` });
          } catch(e) {
            const msg = e.message || '';
            // Skip "already exists" - table was created by schema.sql DDL translation
            if (msg.includes('ORA-00955') || msg.includes('already exists') ||
                msg.includes('42P07') || msg.includes('ORA-00954')) {
              ftSkip++;
            } else {
              emit('warn', { message: `Form table [${tblName}]: ${msg.slice(0,100)}` });
            }
          }
        }
        await _ftClient.release();
        emit('schema', { message: `Form tables: ${ftOk} created, ${ftSkip} already exist ✓` });
      } catch(e) {
        emit('warn', { message: `Form table creation warn: ${e.message}` });
      }
    }

    // ── TRIGGERS ──────────────────────────────────────────────────────────────
    // Last DDL step: the trigger functions exist by now and the data is already
    // loaded, so nothing fires while importing.
    if (triggerDefs.length && (dbtype === 'postgres' || dbtype === 'pg')) {
      emit('trigger', { message: `Creating ${triggerDefs.length} triggers…`, total: triggerDefs.length });
      const Pool3 = require('pg').Pool;
      const tPool = new Pool3({ host: server, port: parseInt(port), database: service, user, password, max: 1, connectionTimeoutMillis: 30000 });
      let tClient = null;
      try {
        tClient = await tPool.connect();
        await tClient.query(`SET search_path TO "${newUser}", public`);
        let tOk = 0;
        for (let ti = 0; ti < triggerDefs.length; ti++) {
          const td = triggerDefs[ti];
          const rawDef = typeof td === 'string' ? td : (td.definition || '');
          if (!rawDef.trim()) continue;
          const tName = (typeof td === 'object' && td.name) ? td.name
            : (rawDef.match(/CREATE\s+(?:CONSTRAINT\s+)?TRIGGER\s+"?([\w$]+)"?/i) || [])[1] || 'trigger';
          const tTable = (typeof td === 'object' && td.table) ? td.table : '';
          const def = importedSchema && importedSchema !== newUser
            ? rawDef.replace(new RegExp(`"${importedSchema}"`, 'g'), `"${newUser}"`)
                    .replace(new RegExp(`\\b${importedSchema}\\.`, 'g'), `${newUser}.`)
            : rawDef;
          try {
            if (tTable) await tClient.query(`DROP TRIGGER IF EXISTS "${tName}" ON "${newUser}"."${tTable}"`);
            await tClient.query(def);
            tOk++;
            emit('trigger', { name: tName, table: tTable, count: ti + 1, total: triggerDefs.length,
              message: `Trigger: ${tName}${tTable ? ' on ' + tTable : ''}` });
          } catch (e) {
            emit('warn', { message: `Trigger warn (${tName}): ${e.message.slice(0, 90)}` });
          }
        }
        emit('trigger', { message: `Triggers: ${tOk}/${triggerDefs.length} created ✓` });
      } catch (e) {
        emit('warn', { message: `Trigger step skipped: ${e.message.slice(0, 90)}` });
      } finally {
        if (tClient) tClient.release();
        await tPool.end().catch(() => {});
      }
    }

    else if (triggerDefs.length) {
      emit('warn', { message: `${triggerDefs.length} PL/pgSQL triggers skipped — ${String(dbtype).toUpperCase()} needs manual conversion` });
    }

    // App files
    emit('files', { message: 'Copying application files…' });
    const filesDir = path.join(tmpDir, 'files');
    fs.mkdirSync(SCRIPT_DIR, { recursive: true });
    if (fs.existsSync(filesDir)) {
      const origApp = manifest.app || '';
      for (const fname of fs.readdirSync(filesDir)) {
        const isEnc = fname.endsWith('.enc');
        const base = isEnc ? fname.slice(0,-4) : fname;
        let dest = base;
        if (origApp && origApp !== lable) dest = base.startsWith(origApp) ? lable + base.slice(origApp.length) : base;
        const srcP = path.join(filesDir, fname);
        const fc = isEnc ? decryptFile(srcP) : fs.readFileSync(srcP,'utf8');
        fs.writeFileSync(path.join(SCRIPT_DIR, dest), fc, 'utf8');
        emit('files', { name: dest, message: `File: ${dest}` });
      }
    }

    // Scheduler
    if (schedulerData.length) {
      emit('scheduler', { message: 'Restoring scheduler data…' });
      try {
        const { pool: adminPool } = require('../config/db');
        const adminClient = await adminPool.connect();
        try {
          for (const { table, rows } of schedulerData) {
            if (!rows?.length) continue;
            const cols = Object.keys(rows[0]);
            for (const row of rows) {
              const vals = cols.map(c => row[c]);
              const colSql = cols.map(c=>`"${c}"`).join(', ');
              const phSql  = cols.map((_,i)=>`$${i+1}`).join(', ');
              const upd    = cols.filter(c=>c!=='id').map(c=>`"${c}" = EXCLUDED."${c}"`).join(', ');
              await adminClient.query(`INSERT INTO ${table} (${colSql}) VALUES (${phSql}) ON CONFLICT (id) DO UPDATE SET ${upd}`,vals).catch(()=>{});
            }
          }
        } finally { adminClient.release(); }
      } catch(e) { console.warn('[import] scheduler restore skip:', e.message); }
    }

    // Cleanup
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(tmpZip, { force: true });

    const totalRows = tableData.reduce((s,t)=>s+t.rows.length,0);
    emit('done', {
      message: `"${lable}" imported successfully!`,
      lable, schema: newUser, tables: tableData.length,
      rows: totalRows, functions: routineDefs.length, triggers: triggerDefs.length,
    });
    res.end();

  } catch (err) {
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
    if (fs.existsSync(tmpZip)) fs.rmSync(tmpZip, { force: true });
    console.error('[import/progress]', err);
    emit('error', { message: err.message });
    res.end();
  }
});

// ── POST /api/import ─────────────────────────────────────────────────────────
router.post('/', authenticate, requireSuperAdmin, upload.single('file'), async (req, res) => {
  const tmpZip  = req.file?.path;
  const tmpDir  = tmpZip ? tmpZip + '_extracted' : null;

  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No ZIP file uploaded.' });

    const { lable, server, service, port = '5432', user, password, newUser, NewPassword } = req.body;
    const missing = ['lable','server','service','user','password','newUser','NewPassword']
      .filter(k => !req.body[k]);
    if (missing.length) return res.status(400).json({ success: false, message: `Missing: ${missing.join(', ')}` });

    // ── 1. Check app not already registered ──────────────────────────────────
    let dbJson = { display: [], database: [] };
    if (fs.existsSync(DB_JSON)) dbJson = JSON.parse(fs.readFileSync(DB_JSON, 'utf8'));
    if (dbJson.display.some(d => d.lable === lable)) {
      return res.status(409).json({ success: false, message: `Application "${lable}" already exists.` });
    }

    // ── Licence check: enforce max application count ───────────────────────
    const { getLicencefile } = require('./validateLicence');
    const licFile = getLicencefile('Application') || {};
    const maxApps = parseInt(licFile.noOfApplications || '0', 10);
    if (maxApps > 0 && (dbJson.display || []).length >= maxApps) {
      return res.status(403).json({
        success: false,
        message: `Application limit reached. Your licence allows a maximum of ${maxApps} application${maxApps > 1 ? 's' : ''}.`,
      });
    }

    // ── 2. Extract ZIP ────────────────────────────────────────────────────────
    await extractZip(tmpZip, tmpDir);

    // ── 3. Read manifest + schema.sql ─────────────────────────────────────────
    const manifestPath   = path.join(tmpDir, 'manifest.json');
    const schemaSqlPath  = path.join(tmpDir, 'schema.sql');
    const functionsPath  = path.join(tmpDir, 'functions.json');
    const tabledataPath  = path.join(tmpDir, 'tabledata.json');

    const manifestRaw = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf8') : null;
    if (!manifestRaw && !fs.existsSync(schemaSqlPath) && !fs.existsSync(schemaSqlPath + '.enc')) {
      return res.status(400).json({ success: false, message: 'Invalid export ZIP: schema.sql not found.' });
    }

    const schemaSqlRaw = readEncFile(schemaSqlPath);
    if (!schemaSqlRaw) return res.status(400).json({ success: false, message: 'Invalid export ZIP: schema.sql not found.' });

    const schemaSql   = schemaSqlRaw;
    const routinesRaw = readEncFile(functionsPath);
    const routineDefs = routinesRaw ? JSON.parse(routinesRaw) : [];
    const tabledataRaw = readEncFile(tabledataPath);
    const tableData   = tabledataRaw ? JSON.parse(tabledataRaw) : [];
    const manifest    = manifestRaw ? JSON.parse(manifestRaw) : {};
    // scheduler.json.enc — optional (present from exports created after v3.1)
    const schedulerPath  = path.join(tmpDir, 'scheduler.json');
    const schedulerRaw   = readEncFile(schedulerPath);
    const schedulerData  = schedulerRaw ? JSON.parse(schedulerRaw) : [];

    // ── 4. Create new schema + CSS system tables ──────────────────────────────
    const createResult = await createDBDefTable({
      lable, server, port, service,
      user, password, newUser, NewPassword,
    });
    if (createResult !== 'Create Db') {
      return res.status(422).json({ success: false, message: createResult });
    }

    // ── 5. Register in databases.json ─────────────────────────────────────────
    const connString = `host=${server} port=${port} dbname=${service}`;
    dbJson.display.push({ lable, server, service, user: newUser, password: '', status: 'ok', dbtype });
    dbJson.database.push({ user: newUser, password: NewPassword, connectString: connString });
    fs.mkdirSync(path.dirname(DB_JSON), { recursive: true });
    fs.writeFileSync(DB_JSON, JSON.stringify(dbJson, null, 3));

    // ── 6. Run schema.sql (DDL + data) against new schema ────────────────────
    const importedSchema = manifest.schema || '';
    let fixedSql = schemaSql;
    if (importedSchema && importedSchema !== newUser) {
      // Replace quoted schema references: "pgposweb" → "posweb"
      fixedSql = fixedSql.replace(new RegExp(`"${importedSchema}"`, 'g'), `"${newUser}"`);
      // Replace unquoted schema in nextval/regclass refs: pgposweb. → posweb.
      fixedSql = fixedSql.replace(new RegExp(`\\b${importedSchema}\\.`, 'g'), `${newUser}.`);
      // Replace SET search_path references
      fixedSql = fixedSql.replace(new RegExp(`SET search_path TO "${importedSchema}"`, 'g'), `SET search_path TO "${newUser}"`);
    }
    await runSchemaSql(fixedSql, {
      host: server, port: parseInt(port), database: service,
      superUser: user, superPassword: password, schemaName: newUser,
    });

    // ── 6b. Run functions/procedures — each as a single query so $$ body ──────
    // quoting never gets broken by the SQL splitter.
    if (routineDefs.length) {
      const Pool2 = require('pg').Pool;
      const rPool = new Pool2({
        host: server, port: parseInt(port), database: service,
        user, password, max: 1, connectionTimeoutMillis: 30000,
      });
      const rClient = await rPool.connect();
      try {
        await rClient.query(`SET search_path TO "${newUser}", public`);
        let rfOk = 0, rfWarn = 0;
        for (const def of routineDefs) {
          // Replace original schema name in function definition
          const fixedDef = importedSchema && importedSchema !== newUser
            ? def.replace(new RegExp(importedSchema + '\\.', 'g'), newUser + '.')
                 .replace(new RegExp(`"${importedSchema}"`, 'g'), `"${newUser}"`)
            : def;
          await rClient.query(fixedDef).then(() => rfOk++).catch(err => {
            rfWarn++;
            console.warn('[import] routine warn:', err.code, err.message.slice(0, 100));
          });
        }
        console.log(`[import] routines: ${rfOk} ok, ${rfWarn} warnings`);
      } finally {
        rClient.release();
        await rPool.end();
      }
    }

    // ── 6c. Import table data via parameterized queries ───────────────────────
    // tabledata.json contains {table, columns, pks, rows} — no SQL text parsing.
    // FK checks disabled via session_replication_role = replica for the session.
    if (tableData.length) {
      const Pool3 = require('pg').Pool;
      const dPool = new Pool3({
        host: server, port: parseInt(port), database: service,
        user, password, max: 1, connectionTimeoutMillis: 30000, statement_timeout: 300000,
      });
      const dClient = await dPool.connect();
      try {
        await dClient.query(`SET search_path TO "${newUser}", public`);
        await dClient.query(`SET session_replication_role = replica`);
        let totalOk = 0, totalWarn = 0;
        for (const td of tableData) {
          const tbl = td.table;
          const cols = td.columns;
          const pks  = td.pks || [];
          const rows = td.rows || [];
          if (!rows.length) continue;

          // Build conflict clause
          // cssusers has UNIQUE on username (no PK) — use ON CONFLICT (username) DO UPDATE
          let conflictClause = '';
          if (tbl === 'cssusers') {
            conflictClause = `ON CONFLICT (username) DO UPDATE SET ${cols.filter(c => c !== 'username').map(c => `"${c}" = EXCLUDED."${c}"`).join(', ')}`;
          } else if (pks.length) {
            conflictClause = 'ON CONFLICT DO NOTHING';
          }

          // Insert in batches of 100 rows using parameterized query
          const batchSize = 100;
          for (let b = 0; b < rows.length; b += batchSize) {
            const batch = rows.slice(b, b + batchSize);
            const params = [];
            const valuePlaceholders = batch.map(row => {
              const rowParams = cols.map(c => {
                const v = row[c];
                params.push(v === undefined ? null : v);
                return `$${params.length}`;
              });
              return `(${rowParams.join(', ')})`;
            });
            const sql2 = `INSERT INTO "${newUser}"."${tbl}" ("${cols.join('","')}")\nVALUES\n${valuePlaceholders.join(',\n')}\n${conflictClause}`;
            await dClient.query(sql2, params).then(() => totalOk += batch.length).catch(err => {
              if (err.code === '42P01') {
                // Table doesn't exist in target — skip silently (temp tables, dropped tables)
                return;
              }
              totalWarn++;
              console.warn(`[import] data warn [${tbl}]:`, err.code, err.message.slice(0, 150));
            });
          }
        }
        await dClient.query(`RESET session_replication_role`);
        console.log(`[import] data: ${totalOk} rows ok, ${totalWarn} batch warnings`);
      } finally {
        dClient.release();
        await dPool.end();
      }
    }
    // ── Transfer ownership of all tables + sequences to the new schema user ──
    // This fixes "must be owner of table" errors. Tables/sequences were created
    // by the superuser, so we must transfer ownership before granting privileges.
    const ownerPool = new (require('pg').Pool)({
      host: server, port: parseInt(port), database: service,
      user, password, max: 1, connectionTimeoutMillis: 30000,
    });
    const ownerClient = await ownerPool.connect();
    try {
      await ownerClient.query(`SET search_path TO "${newUser}", public`);

      // Transfer table ownership
      const tbls = await ownerClient.query(
        `SELECT tablename FROM pg_tables WHERE schemaname = $1`, [newUser]
      );
      for (const t of tbls.rows) {
        await ownerClient.query(
          `ALTER TABLE "${newUser}"."${t.tablename}" OWNER TO "${newUser}"`
        ).catch(e => console.warn('[import] owner table warn:', e.message.slice(0,100)));
      }

      // Transfer sequence ownership + reset to max current data value
      const seqs = await ownerClient.query(
        `SELECT sequencename FROM pg_sequences WHERE schemaname = $1`, [newUser]
      );
      for (const s of seqs.rows) {
        // Transfer ownership
        await ownerClient.query(
          `ALTER SEQUENCE "${newUser}"."${s.sequencename}" OWNER TO "${newUser}"`
        ).catch(e => console.warn('[import] owner seq warn:', e.message.slice(0,100)));

        // Reset sequence to max ID from data to avoid PK conflicts
        // Find which table+column uses this sequence via pg_depend
        const dep = await ownerClient.query(
          `SELECT c.relname AS tbl, a.attname AS col
           FROM pg_class seq
           JOIN pg_namespace ns ON seq.relnamespace = ns.oid
           JOIN pg_depend d ON d.objid = seq.oid AND d.deptype IN ('a','i')
           JOIN pg_class c ON c.oid = d.refobjid
           JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = d.refobjsubid
           WHERE seq.relkind = 'S' AND ns.nspname = $1 AND seq.relname = $2`,
          [newUser, s.sequencename]
        );
        if (dep.rows.length) {
          const { tbl, col } = dep.rows[0];
          const maxRes = await ownerClient.query(
            `SELECT COALESCE(MAX("${col}"), 0) AS maxval FROM "${newUser}"."${tbl}"`
          ).catch(() => null);
          if (maxRes?.rows[0]?.maxval != null) {
            const nextVal = Math.max(1, Number(maxRes.rows[0].maxval) + 1);
            await ownerClient.query(
              `SELECT setval('"${newUser}"."${s.sequencename}"', $1, false)`, [nextVal]
            ).catch(e => console.warn('[import] setval warn:', e.message.slice(0,80)));
          }
        }
      }

      // Transfer view ownership
      const vws = await ownerClient.query(
        `SELECT viewname FROM pg_views WHERE schemaname = $1`, [newUser]
      );
      for (const v of vws.rows) {
        await ownerClient.query(
          `ALTER VIEW "${newUser}"."${v.viewname}" OWNER TO "${newUser}"`
        ).catch(e => console.warn('[import] owner view warn:', e.message.slice(0,100)));
      }

      console.log(`[import] ownership transferred: ${tbls.rows.length} tables, ${seqs.rows.length} sequences, ${vws.rows.length} views`);
    } finally {
      ownerClient.release();
      await ownerPool.end();
    }

    // GRANT privileges after ownership transfer
    const grantSql = `
      GRANT USAGE ON SCHEMA "${newUser}" TO "${newUser}";
      GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA "${newUser}" TO "${newUser}";
      GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA "${newUser}" TO "${newUser}";
      GRANT ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA "${newUser}" TO "${newUser}";
      ALTER DEFAULT PRIVILEGES IN SCHEMA "${newUser}" GRANT ALL ON TABLES TO "${newUser}";
      ALTER DEFAULT PRIVILEGES IN SCHEMA "${newUser}" GRANT ALL ON SEQUENCES TO "${newUser}";
    `;
    await runSchemaSql(grantSql, {
      host: server, port: parseInt(port), database: service,
      superUser: user, superPassword: password, schemaName: newUser,
    });

    // ── 7b. Restore scheduler tables to admin DB ─────────────────────────────
    // css_schedules and css_schedule_logs live in the admin DB.
    // Restore them if the export included scheduler.json.enc.
    if (schedulerData.length) {
      try {
        const { pool: adminPool } = require('../config/db');
        const adminClient = await adminPool.connect();
        try {
          for (const { table, rows } of schedulerData) {
            if (!rows || !rows.length) continue;
            const cols = Object.keys(rows[0]);
            for (const row of rows) {
              const vals  = cols.map(c => row[c]);
              const colSql = cols.map(c => `"${c}"`).join(', ');
              const phSql  = cols.map((_, i) => `$${i + 1}`).join(', ');
              const updateSql = cols.filter(c => c !== 'id')
                .map((c, i) => `"${c}" = EXCLUDED."${c}"`).join(', ');
              await adminClient.query(
                `INSERT INTO ${table} (${colSql}) VALUES (${phSql})
                 ON CONFLICT (id) DO UPDATE SET ${updateSql}`,
                vals
              ).catch(e => console.warn(`[import] scheduler row skip: ${e.message.slice(0,80)}`));
            }
            console.log(`[import] restored ${rows.length} rows into admin.${table}`);
          }
        } finally {
          adminClient.release();
        }
      } catch (e) {
        console.warn('[import] could not restore scheduler tables:', e.message.slice(0, 80));
      }
    }

    // ── 7. Copy app files (rename from original app name to new label) ────────
    const filesDir = path.join(tmpDir, 'files');
    fs.mkdirSync(SCRIPT_DIR, { recursive: true });
    if (fs.existsSync(filesDir)) {
      const origApp = manifest.app || '';
      for (let fname of fs.readdirSync(filesDir)) {
        const isEnc = fname.endsWith('.enc');
        const baseName = isEnc ? fname.slice(0, -4) : fname; // strip .enc
        let destName = baseName;
        if (origApp && origApp !== lable) {
          destName = baseName.startsWith(origApp)
            ? lable + baseName.slice(origApp.length)
            : baseName;
        }
        const srcPath  = path.join(filesDir, fname);
        const destPath = path.join(SCRIPT_DIR, destName);
        const content  = isEnc ? decryptFile(srcPath) : fs.readFileSync(srcPath, 'utf8');
        fs.writeFileSync(destPath, content, 'utf8');
        console.log(`[import] copied: ${fname} → Webservicefiles/${destName}`);
      }
    } else {
      // No files/ folder in ZIP — create empty defaults
      const cssjsPath  = path.join(SCRIPT_DIR, `${lable}.cssjs`);
      const propsPath  = path.join(SCRIPT_DIR, `${lable}_appprops.json`);
      if (!fs.existsSync(cssjsPath))  fs.writeFileSync(cssjsPath, '');
      if (!fs.existsSync(propsPath))  fs.writeFileSync(propsPath, JSON.stringify({
        company: { name: '' }, general: { applicationTitle: lable },
        parameters: [], version: '2.0.0',
      }, null, 2));
      console.log(`[import] created default app files for: ${lable}`);
    }

    // ── 8. Init pool instance ─────────────────────────────────────────────────
    await addInstance(lable);

    // Cleanup temp files
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(tmpZip, { force: true });

    res.json({
      success: true,
      message: `Application "${lable}" imported successfully from "${manifest.app || 'export'}".`,
      schema: newUser,
      originalApp: manifest.app,
      exportedAt: manifest.exportedAt,
    });

  } catch (err) {
    // Cleanup on error
    if (tmpDir && fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
    if (tmpZip && fs.existsSync(tmpZip)) fs.rmSync(tmpZip, { force: true });
    console.error('[import]', err);
    res.status(500).json({ success: false, message: err.message, detail: err.detail || err.hint || '' });
  }
});

// ── POST /api/import/grant/:app ───────────────────────────────────────────────
// Repair grants for an already-imported app whose tables were created by
// superuser (no privileges for the schema role). Call with superuser creds.
router.post('/grant/:app', authenticate, requireSuperAdmin, async (req, res) => {
  const { app } = req.params;
  const { user, password } = req.body;
  if (!user || !password) return res.status(400).json({ success: false, message: 'user and password required' });
  try {
    const dbJson = JSON.parse(fs.readFileSync(DB_JSON, 'utf8'));
    const idx = dbJson.display.findIndex(d => d.lable === app);
    if (idx === -1) return res.status(404).json({ success: false, message: `App "${app}" not found` });
    const schemaName = dbJson.display[idx].user;
    const conn = dbJson.database[idx];
    const parts = {};
    (conn.connectString || '').split(' ').forEach(pair => { const [k,v]=pair.split('='); if(k&&v) parts[k]=v; });
    const host = parts.host || 'localhost';
    const port = parseInt(parts.port || '5432');
    const database = parts.dbname || 'postgres';
    const grantSql = `
      GRANT USAGE ON SCHEMA "${schemaName}" TO "${schemaName}";
      GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA "${schemaName}" TO "${schemaName}";
      GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA "${schemaName}" TO "${schemaName}";
      GRANT ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA "${schemaName}" TO "${schemaName}";
      ALTER DEFAULT PRIVILEGES IN SCHEMA "${schemaName}" GRANT ALL ON TABLES TO "${schemaName}";
      ALTER DEFAULT PRIVILEGES IN SCHEMA "${schemaName}" GRANT ALL ON SEQUENCES TO "${schemaName}";
    `;
    await runSchemaSql(grantSql, { host, port, database, superUser: user, superPassword: password, schemaName });
    res.json({ success: true, message: `Grants applied to schema "${schemaName}" for role "${schemaName}"` });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message, detail: err.detail || err.hint || '' });
  }
});

module.exports = router;
// reused by repair scripts (re-create objects an older import could not split correctly)
module.exports.splitSqlStatements = splitSqlStatements;
module.exports.decryptFile = decryptFile;