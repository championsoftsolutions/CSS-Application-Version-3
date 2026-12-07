/**
 * dashboard.js — src/routes/dashboard.js
 * Aggregates stats from all app schemas in databases.json.
 * Multi-DB: PostgreSQL, Oracle, MSSQL, MySQL.
 */
const express = require('express')
const router  = require('express').Router()
const fs      = require('fs')
const path    = require('path')
const { authenticate }  = require('../middleware/auth')
const { appQuery, _readOnlySqlError, _replaceInCode } = require('./appUsers')
const { resolveDbType } = require('../services/db_router')

const APP_ROOT = process.env.APP_ROOT || process.cwd()
const DB_JSON  = path.join(APP_ROOT, 'data/databases.json')

router.use(authenticate)

function readDB() {
  if (!fs.existsSync(DB_JSON)) return { display: [], database: [] }
  try { return JSON.parse(fs.readFileSync(DB_JSON, 'utf8')) }
  catch { return { display: [], database: [] } }
}

// ── GET /api/dashboard/stats ──────────────────────────────────────────────────
router.get('/stats', async (req, res, next) => {
  try {
    const { display } = readDB()
    const apps = (display || []).map(d => d.lable)

    let totalUsers = 0, totalRoles = 0
    const recentUsers = []

    for (const lable of apps) {
      try {
        const dt = resolveDbType(lable)
        const countSql = dt === 'oracle'
          ? `SELECT CAST(COUNT(*) AS NUMBER) cnt FROM cssusers`
          : `SELECT COUNT(*) AS cnt FROM cssusers`
        const roleSql = dt === 'oracle'
          ? `SELECT CAST(COUNT(*) AS NUMBER) cnt FROM cssusergroups`
          : `SELECT COUNT(*) AS cnt FROM cssusergroups`
        const recentSql = dt === 'oracle'
          ? `SELECT username, userrole, email, pwdchgdt AS lastlogindate FROM cssusers WHERE ROWNUM <= 5 ORDER BY username`
          : `SELECT username, userrole, email, pwdchgdt AS lastlogindate FROM cssusers ORDER BY username LIMIT 5`

        const uRows = await appQuery(lable, countSql)
        totalUsers += parseInt(uRows.rows[0]?.cnt || uRows.rows[0]?.CNT || 0)

        const rRows = await appQuery(lable, roleSql)
        totalRoles += parseInt(rRows.rows[0]?.cnt || rRows.rows[0]?.CNT || 0)

        const recent = await appQuery(lable, recentSql)
        recentUsers.push(...(recent.rows || []).map(r => ({
          username:      r.username      || r.USERNAME,
          userrole:      r.userrole      || r.USERROLE,
          email:         r.email         || r.EMAIL || '',
          lastlogindate: r.lastlogindate || r.LASTLOGINDATE || null,
          app:           lable,
          dbtype:        dt,
        })))
      } catch (_) { /* skip unreachable apps */ }
    }

    recentUsers.sort((a, b) => {
      if (!a.lastlogindate && !b.lastlogindate) return 0
      if (!a.lastlogindate) return 1
      if (!b.lastlogindate) return -1
      return new Date(b.lastlogindate) - new Date(a.lastlogindate)
    })

    res.json({
      status: true,
      stats: { applications: apps.length, users: totalUsers, roles: totalRoles },
      apps: (display || []).map(d => ({
        lable:   d.lable,
        server:  d.server,
        service: d.service,
        schema:  d.user,
        status:  d.status || 'ok',
        dbtype:  d.dbtype || 'postgres',
      })),
      recentUsers: recentUsers.slice(0, 10),
    })
  } catch (err) { next(err) }
})

// ── Ensure cssdashboards table exists (multi-DB) ──────────────────────────────
// Oracle: cssdashboards was originally created by createDB_oracle.js using
// systemTables.sqlCssdashboards() which defines dashid as VARCHAR2(20) NOT NULL.
// The runtime PUT was trying to INSERT with dashid omitted (GENERATED IDENTITY)
// — that caused ORA-01400 NULL into dashid. Fix: always pass dash.id as dashid.
//
// The table DDL (from systemTables.js) for all DBs:
//   dashid   VARCHAR(20)  NOT NULL  -- PK candidate, holds the dashboard's JS id (e.g. "mz2hkku")
//   appname  VARCHAR(100) NOT NULL
//   dashdata TEXT/CLOB    NOT NULL
//   updateon TIMESTAMP    DEFAULT NOW/SYSDATE
async function ensureDashTable(app, dt) {
  // Check existence via a lightweight probe
  const probeSQL = {
    oracle:   `SELECT 1 FROM cssdashboards WHERE ROWNUM = 1`,
    mssql:    `SELECT TOP 1 1 FROM cssdashboards`,
    mysql:    `SELECT 1 FROM cssdashboards LIMIT 1`,
    postgres: `SELECT 1 FROM cssdashboards LIMIT 1`,
  }[dt] || `SELECT 1 FROM cssdashboards LIMIT 1`

  try {
    await appQuery(app, probeSQL)
    return // table exists
  } catch (e) {
    const msg = e.message || ''
    // Only create if the error is "table not found"
    const notFound =
      msg.includes('ORA-00942') ||   // Oracle
      msg.includes('does not exist') || // PostgreSQL
      msg.includes("doesn't exist") ||  // MySQL
      msg.includes('Invalid object name') // MSSQL
    if (!notFound) throw e
  }

  // Create table — schema matches systemTables.sqlCssdashboards()
  const createSQL = {
    oracle: `CREATE TABLE cssdashboards (
      DASHID    VARCHAR2(20)  NOT NULL,
      APPNAME   VARCHAR2(100) NOT NULL,
      DASHDATA  CLOB          NOT NULL,
      UPDATEON  TIMESTAMP     DEFAULT SYSDATE,
      PRIMARY KEY (DASHID, APPNAME)
    )`,
    mssql: `CREATE TABLE [cssdashboards] (
      [dashid]   NVARCHAR(20)   NOT NULL,
      [appname]  NVARCHAR(100)  NOT NULL,
      [dashdata] NVARCHAR(MAX)  NOT NULL,
      [updateon] DATETIME2      DEFAULT GETDATE(),
      PRIMARY KEY ([dashid], [appname])
    )`,
    mysql: `CREATE TABLE IF NOT EXISTS \`cssdashboards\` (
      \`dashid\`   VARCHAR(20)  NOT NULL,
      \`appname\`  VARCHAR(100) NOT NULL,
      \`dashdata\` LONGTEXT     NOT NULL,
      \`updateon\` TIMESTAMP    DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`dashid\`, \`appname\`)
    )`,
    postgres: `CREATE TABLE IF NOT EXISTS "cssdashboards" (
      "dashid"   VARCHAR(20)  NOT NULL,
      "appname"  VARCHAR(100) NOT NULL,
      "dashdata" TEXT         NOT NULL,
      "updateon" TIMESTAMPTZ  DEFAULT NOW(),
      PRIMARY KEY ("dashid", "appname")
    )`,
  }[dt] || `CREATE TABLE IF NOT EXISTS "cssdashboards" (
    "dashid"   VARCHAR(20)  NOT NULL,
    "appname"  VARCHAR(100) NOT NULL,
    "dashdata" TEXT         NOT NULL,
    "updateon" TIMESTAMPTZ  DEFAULT NOW(),
    PRIMARY KEY ("dashid", "appname")
  )`

  // Oracle: wrap in DECLARE/EXCEPTION block (no IF NOT EXISTS)
  if (dt === 'oracle') {
    await appQuery(app, `
      BEGIN
        EXECUTE IMMEDIATE q'[${createSQL}]';
      EXCEPTION
        WHEN OTHERS THEN
          IF SQLCODE = -955 THEN NULL;
          ELSE RAISE;
          END IF;
      END;`)
  } else {
    await appQuery(app, createSQL)
  }
}

// ── GET /api/dashboard/dashboards/:app ────────────────────────────────────────
router.get('/dashboards/:app', async (req, res) => {
  try {
    const app = req.params.app
    const dt  = resolveDbType(app)
    await ensureDashTable(app, dt)

    const sql = dt === 'oracle'
      ? `SELECT dashdata FROM cssdashboards WHERE appname = :b1 ORDER BY dashid`
      : dt === 'mssql'
        ? `SELECT [dashdata] FROM [cssdashboards] WHERE [appname] = @p1 ORDER BY [dashid]`
        : dt === 'mysql'
          ? 'SELECT `dashdata` FROM `cssdashboards` WHERE `appname` = ? ORDER BY `dashid`'
          : `SELECT "dashdata" FROM "cssdashboards" WHERE "appname" = $1 ORDER BY "dashid"`

    const r = await appQuery(app, sql, [app])
    const data = (r.rows || []).map(row => {
      const raw = row.dashdata || row.DASHDATA
      // Oracle CLOB: oracledb may return a Lob object — use .getData() if so
      const str = raw && typeof raw === 'object' && typeof raw.getData === 'function'
        ? null   // skip Lob objects (shouldn't happen with fetchTypeHandler but guard anyway)
        : raw
      try { return JSON.parse(str) } catch { return null }
    }).filter(Boolean)

    res.json({ status: true, data })
  } catch (err) {
    console.error('[dashboard/get]', err.message)
    // NOT 200 + data:[] — the designer took that as "no dashboards" and its next Save deleted them all
    res.status(500).json({ status: false, message: err.message, data: [] })
  }
})

// ── PUT /api/dashboard/dashboards/:app ───────────────────────────────────────
// BUG FIX (Oracle ORA-01400): cssdashboards.dashid is VARCHAR NOT NULL (not IDENTITY).
// Must always INSERT the dashboard's id string (dash.id) as dashid.
// Old code omitted dashid from INSERT — Oracle rejected it as NULL violation.
router.put('/dashboards/:app', async (req, res) => {
  try {
    const app        = req.params.app
    const dt         = resolveDbType(app)
    const dashboards = req.body?.dashboards || req.body || []
    // the Dashboards screen is locked as a whole (saved all together)
    if (require('../services/editLocks').blockIfLocked(req, res, app, 'dashboard', 'all')) return

    await ensureDashTable(app, dt)

    // Validate BEFORE the delete: the delete + re-insert is not transactional, so a row
    // rejected half-way (dashid is varchar(20)) would drop every dashboard after it.
    if (!Array.isArray(dashboards)) return res.json({ status: false, message: 'dashboards must be an array' })
    const badId = dashboards.find(d => !d || d.id == null || String(d.id) === '' || String(d.id).length > 20)
    if (badId) return res.json({ status: false, message: `Invalid dashboard id "${badId?.id ?? ''}" (1-20 characters required)` })

    // Delete all existing rows for this app, then re-insert
    if (dt === 'oracle') {
      await appQuery(app, `DELETE FROM cssdashboards WHERE appname = :b1`, [app])
      for (const dash of dashboards) {
        // dashid = dash.id (the JS-generated uid like "mz2hkku"), NOT a DB sequence
        // Use __oraClob for dashdata to avoid ORA-03146 on large dashboard JSON
        await appQuery(app,
          `INSERT INTO cssdashboards (dashid, appname, dashdata, updateon)
           VALUES (:b1, :b2, :b3, SYSDATE)`,
          [String(dash.id), app, { __oraClob: JSON.stringify(dash) }])
      }
    } else if (dt === 'mssql') {
      await appQuery(app, `DELETE FROM [cssdashboards] WHERE [appname] = @p1`, [app])
      for (const dash of dashboards) {
        await appQuery(app,
          `INSERT INTO [cssdashboards] ([dashid],[appname],[dashdata],[updateon])
           VALUES (@p1, @p2, @p3, GETDATE())`,
          [String(dash.id), app, JSON.stringify(dash)])
      }
    } else if (dt === 'mysql') {
      await appQuery(app, 'DELETE FROM `cssdashboards` WHERE `appname` = ?', [app])
      for (const dash of dashboards) {
        await appQuery(app,
          'INSERT INTO `cssdashboards` (`dashid`,`appname`,`dashdata`,`updateon`) VALUES (?,?,?,NOW())',
          [String(dash.id), app, JSON.stringify(dash)])
      }
    } else {
      // PostgreSQL — one transaction: a failure half-way (or a second save running at the same
      // time) can no longer leave the app with only some of its dashboards
      const { getClient } = require('../services/db')
      const client = await getClient(app)
      try {
        await client.query('BEGIN')
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('cssdashboards:' || $1))`, [app])   // saves of one app run one at a time
        await client.query(`DELETE FROM "cssdashboards" WHERE "appname" = $1`, [app])
        for (const dash of dashboards) {
          await client.query(
            `INSERT INTO "cssdashboards" ("dashid","appname","dashdata","updateon")
             VALUES ($1,$2,$3,NOW())`,
            [String(dash.id), app, JSON.stringify(dash)])
        }
        await client.query('COMMIT')
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {})
        throw e
      } finally {
        await client.release()
      }
    }

    res.json({ status: true })
  } catch (err) {
    console.error('[dashboard/put]', err.message)
    res.json({ status: false, message: err.message })
  }
})

// ── POST /api/dashboard/query/:app ───────────────────────────────────────────
// BUG FIX (404 on Oracle): the old Postgres-only dashboard.js (passed by the user)
// had this route; the current server's dashboard.js was missing it entirely.
// Added back, now with multi-DB placeholder rewriting for Oracle/MSSQL/MySQL.
//
// Body: { sql: string, params: { key: value, ... }, limit?: number }
// Replaces {{key}} and :key tokens → positional $N / :bN / @pN / ? per DB.
router.post('/query/:app', async (req, res) => {
  try {
    let { sql, params = {}, limit = 500 } = req.body
    if (!sql || !sql.trim())
      return res.status(400).json({ status: false, message: 'SQL is required' })
    if (!sql.trim().toLowerCase().startsWith('select') && !sql.trim().toLowerCase().startsWith('with'))
      return res.status(400).json({ status: false, message: 'Only SELECT statements are allowed' })
    // one read-only statement only: a ';' could close the LIMIT wrapper and run a second statement
    const _roErr = _readOnlySqlError(sql)
    if (_roErr) return res.status(400).json({ status: false, message: _roErr })

    // Inject authenticated username so {{username}} always works
    // the logged-in user wins: a username sent by the browser (or a blank filter named username)
    // must not replace it — that let a client read another user's rows
    if (req.user?.username) params = { ...params, username: req.user.username }

    const app = req.params.app
    const dt  = resolveDbType(app)
    const safeLimit = parseInt(limit) || 500

    // ── Step 1: collect token → value map (order of first appearance) ────────
    // Both {{key}} and :key are supported; :key skips ::cast (PostgreSQL type cast)
    const tokenOrder = []   // ordered list of unique token keys
    const seen = {}

    const collectTokens = (s) => {
      s.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => {
        if (!(k in seen)) { seen[k] = tokenOrder.length; tokenOrder.push(k) }
      })
      _replaceInCode(s, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) => {
        if (!(k in seen)) { seen[k] = tokenOrder.length; tokenOrder.push(k) }
      })
    }
    collectTokens(sql)

    const positional = tokenOrder.map(k => params[k] !== undefined ? params[k] : null)

    // ── Step 2: rewrite SQL placeholders per DB dialect ───────────────────────
    //
    // FROM DUAL normalisation:
    //   Oracle & MySQL  → keep FROM DUAL (both natively support it)
    //   PostgreSQL/MSSQL → strip all "FROM DUAL" occurrences (no DUAL table)
    //
    // This lets the frontend use a single canonical SQL with FROM DUAL that
    // works across all four DB engines without maintaining four separate copies.
    //
    const stripDual = (s) => s.replace(/\bFROM\s+DUAL\b/gi, '')

    let resolved = sql

    if (dt === 'oracle') {
      // Oracle: :b1, :b2 ... — FROM DUAL kept as-is (required for literal SELECTs)
      resolved = resolved.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => `:b${seen[k] + 1}`)
      resolved = _replaceInCode(resolved, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) =>
        // a date filter sends YYYY-MM-DD: compare it as a DATE, not as text (ORA-01861)
        /^\d{4}-\d{2}-\d{2}$/.test(String(params[k] ?? '')) ? `TO_DATE(:b${seen[k] + 1},'YYYY-MM-DD')` : `:b${seen[k] + 1}`)
      // Wrap with ROWNUM (not FETCH FIRST — Oracle requires ORDER BY before FETCH FIRST;
      // omitting it causes ORA-00911 "invalid character" on the FETCH keyword).
      const inner = resolved.trim().replace(/;+$/, '')
      resolved = `SELECT * FROM (${inner}) WHERE ROWNUM <= ${safeLimit}`
    } else if (dt === 'mssql') {
      // MSSQL: @p1, @p2 ... — strip FROM DUAL (MSSQL has no DUAL table)
      resolved = stripDual(resolved)
      resolved = resolved.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => `@p${seen[k] + 1}`)
      resolved = _replaceInCode(resolved, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) => `@p${seen[k] + 1}`)
      const inner = resolved.trim().replace(/;+$/, '')
      resolved = `SELECT TOP ${safeLimit} * FROM (${inner}) __dq`
    } else if (dt === 'mysql') {
      // MySQL: ? — FROM DUAL kept (MySQL supports it identically to Oracle)
      // one pass, in the order the tokens appear ({{key}} and :key mixed kept their order wrong
      // when replaced in two passes), and never inside quotes / comments
      const mysqlParams = []
      resolved = _replaceInCode(sql, /\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}|(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k1, k2) => {
        const k = k1 || k2
        mysqlParams.push(params[k] !== undefined ? params[k] : null)
        return '?'
      })
      const inner = resolved.trim().replace(/;+$/, '')
      resolved = `SELECT * FROM (${inner}) __dq LIMIT ${safeLimit}`
      const rows = await appQuery(app, resolved, mysqlParams)
      const mr = rows.rows || []
      return res.json({ status: true, rows: mr, count: mr.length, limit: safeLimit, truncated: mr.length >= safeLimit })
    } else {
      // PostgreSQL: $1, $2 ... — strip FROM DUAL (PG has no DUAL table)
      resolved = stripDual(resolved)
      resolved = resolved.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => `$${seen[k] + 1}`)
      resolved = _replaceInCode(resolved, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) => `$${seen[k] + 1}`)
      const inner = resolved.trim().replace(/;+$/, '')
      resolved = `SELECT * FROM (${inner}) __dq LIMIT ${safeLimit}`
    }

    const result = await appQuery(app, resolved, positional)
    const rr = result.rows || []
    // truncated: the row cap was hit — totals / charts built from these rows are incomplete
    res.json({ status: true, rows: rr, count: rr.length, limit: safeLimit, truncated: rr.length >= safeLimit })

  } catch (err) {
    console.error('[dashboard/query]', err.message)
    // Return 200 with status:false so the frontend shows the error in-card
    res.status(200).json({ status: false, message: err.message, rows: [], count: 0 })
  }
})

module.exports = router
// ══════════════════════════════════════════════════════════════════════════════
// cView — QlikView-style analytics views
// Stored in csscviews table (id, app, name, caption, config JSON)
// ══════════════════════════════════════════════════════════════════════════════

// Ensure csscviews table exists
async function ensureCViewTable(app) {
  const dt = resolveDbType(app)
  const check = {
    oracle:   `SELECT 1 FROM csscviews WHERE ROWNUM = 1`,
    mssql:    `SELECT TOP 1 1 FROM csscviews`,
    mysql:    `SELECT 1 FROM csscviews LIMIT 1`,
    postgres: `SELECT 1 FROM csscviews LIMIT 1`,
  }[dt] || `SELECT 1 FROM csscviews LIMIT 1`

  try { await appQuery(app, check) }
  catch {
    const create = {
      oracle: `CREATE TABLE csscviews (
        viewid VARCHAR2(50) NOT NULL PRIMARY KEY,
        viewname VARCHAR2(100),
        viewcaption VARCHAR2(200),
        viewconfig CLOB,
        createdby VARCHAR2(60),
        createdon DATE DEFAULT SYSDATE,
        updateby VARCHAR2(60),
        updateon DATE DEFAULT SYSDATE
      )`,
      mssql: `CREATE TABLE csscviews (
        viewid VARCHAR2(50) NOT NULL PRIMARY KEY,
        viewname NVARCHAR(100),
        viewcaption NVARCHAR(200),
        viewconfig NVARCHAR(MAX),
        createdby NVARCHAR(60),
        createdon DATETIME DEFAULT GETDATE(),
        updateby NVARCHAR(60),
        updateon DATETIME DEFAULT GETDATE()
      )`,
      mysql: `CREATE TABLE csscviews (
        viewid VARCHAR(50) NOT NULL PRIMARY KEY,
        viewname VARCHAR(100),
        viewcaption VARCHAR(200),
        viewconfig LONGTEXT,
        createdby VARCHAR(60),
        createdon DATETIME DEFAULT NOW(),
        updateby VARCHAR(60),
        updateon DATETIME DEFAULT NOW()
      )`,
      postgres: `CREATE TABLE IF NOT EXISTS csscviews (
        viewid VARCHAR(50) NOT NULL PRIMARY KEY,
        viewname VARCHAR(100),
        viewcaption VARCHAR(200),
        viewconfig TEXT,
        createdby VARCHAR(60),
        createdon TIMESTAMP DEFAULT NOW(),
        updateby VARCHAR(60),
        updateon TIMESTAMP DEFAULT NOW()
      )`,
    }[dt] || `CREATE TABLE IF NOT EXISTS csscviews (
      viewid VARCHAR(50) NOT NULL PRIMARY KEY,
      viewname VARCHAR(100), viewcaption VARCHAR(200),
      viewconfig TEXT, createdby VARCHAR(60),
      createdon TIMESTAMP DEFAULT NOW(),
      updateby VARCHAR(60), updateon TIMESTAMP DEFAULT NOW()
    )`
    await appQuery(app, create)
  }
}

// GET /api/dashboard/cviews/:app — list all cViews
// ── POST /exec/:app — execute DML (UPDATE/INSERT/DELETE) with named params ──
// Body: { sql: string, params: { key: value, ... } }
// Uses same :key / {{key}} token replacement as /query but allows non-SELECT SQL.
router.post('/exec/:app', authenticate, async (req, res) => {
  try {
    let { sql, params = {} } = req.body
    if (!sql || !sql.trim())
      return res.status(400).json({ status: false, message: 'SQL is required' })

    const stmt = sql.trim().toLowerCase()
    const allowed = ['update', 'insert', 'delete', 'merge', 'begin']
    if (!allowed.some(kw => stmt.startsWith(kw)))
      return res.status(400).json({ status: false, message: 'Only DML statements (UPDATE/INSERT/DELETE/MERGE) are allowed' })

    // the logged-in user wins: a username sent by the browser (or a blank filter named username)
    // must not replace it — that let a client read another user's rows
    if (req.user?.username) params = { ...params, username: req.user.username }

    const app = req.params.app
    const dt  = resolveDbType(app)

    // Collect tokens in order
    const tokenOrder = []
    const seen = {}
    const collectTokens = (s) => {
      s.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => {
        if (!(k in seen)) { seen[k] = tokenOrder.length; tokenOrder.push(k) }
      })
      _replaceInCode(s, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) => {
        if (!(k in seen)) { seen[k] = tokenOrder.length; tokenOrder.push(k) }
      })
    }
    collectTokens(sql)
    const positional = tokenOrder.map(k => params[k] !== undefined ? params[k] : null)

    let resolved = sql
    let result

    if (dt === 'oracle') {
      resolved = resolved.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => `:b${seen[k] + 1}`)
      resolved = _replaceInCode(resolved, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) => `:b${seen[k] + 1}`)
      const binds = {}
      tokenOrder.forEach((k, i) => { binds[`b${i+1}`] = positional[i] })
      result = await appQuery(app, resolved, binds)
    } else if (dt === 'mssql') {
      resolved = resolved.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => `@p${seen[k] + 1}`)
      resolved = _replaceInCode(resolved, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) => `@p${seen[k] + 1}`)
      result = await appQuery(app, resolved, positional)
    } else if (dt === 'mysql') {
      resolved = resolved.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => '?')
      resolved = resolved.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, () => '?')
      result = await appQuery(app, resolved, positional)
    } else {
      // postgres
      resolved = resolved.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_, k) => `$${seen[k] + 1}`)
      resolved = _replaceInCode(resolved, /(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, k) => `$${seen[k] + 1}`)
      result = await appQuery(app, resolved, positional)
    }

    return res.json({ status: true, rowsAffected: result?.rowsAffected ?? result?.rowCount ?? 1 })
  } catch (err) {
    console.error('DML exec error:', err)
    return res.status(500).json({ status: false, message: err.message || 'Exec failed' })
  }
})


router.get('/cviews/:app', async (req, res) => {
  try {
    const { app } = req.params
    // Optional ?ids=viewid1,viewid2 to fetch only specific views
    const ids = req.query.ids ? String(req.query.ids).split(',').map(s => s.trim()).filter(Boolean) : []
    await ensureCViewTable(app)
    const dt  = resolveDbType(app)
    let sql, params = []
    if (ids.length > 0) {
      const placeholders = ids.map((_, i) => dt === 'oracle' ? `:b${i+1}` : `$${i+1}`).join(',')
      sql = `SELECT viewid, viewname, viewcaption, viewconfig, createdby, updateon FROM csscviews WHERE viewid IN (${placeholders}) ORDER BY viewname`
      params = ids
    } else {
      sql = `SELECT viewid, viewname, viewcaption, viewconfig, createdby, updateon FROM csscviews ORDER BY viewname`
    }
    const { rows } = await appQuery(app, sql, params)
    const views = (rows || []).map(r => ({
      viewid:      r.viewid      || r.VIEWID,
      viewname:    r.viewname    || r.VIEWNAME,
      viewcaption: r.viewcaption || r.VIEWCAPTION,
      viewconfig:  (() => {
        try { return JSON.parse(r.viewconfig || r.VIEWCONFIG || '{}') }
        catch { return {} }
      })(),
      createdby: r.createdby || r.CREATEDBY,
      updateon:  r.updateon  || r.UPDATEON,
    }))
    res.json({ status: true, views })
  } catch (e) {
    res.json({ status: false, message: e.message })
  }
})

// Upsert one cView row — shared by PUT /cviews/:app and the AI Agent's dashboard save
// (appUsers.js POST /:app/ai/dashboard/save).
async function upsertCView(app, { viewid, viewname, viewcaption, viewconfig }, user) {
  await ensureCViewTable(app)
  const cfg = JSON.stringify(viewconfig || {})
  const dt  = resolveDbType(app)

  if (dt === 'oracle') {
    // Use __oraClob marker so the oracle adapter binds viewconfig as a CLOB,
    // avoiding ORA-03146 (invalid buffer length for TTC field) on large JSON.
    const cfgClob = { __oraClob: cfg }
    await appQuery(app, `MERGE INTO csscviews t
      USING (SELECT :b1 AS viewid FROM DUAL) s ON (t.viewid = s.viewid)
      WHEN MATCHED THEN UPDATE SET viewname=:b2, viewcaption=:b3, viewconfig=:b4, updateby=:b5, updateon=SYSDATE
      WHEN NOT MATCHED THEN INSERT (viewid,viewname,viewcaption,viewconfig,createdby,updateby)
        VALUES (:b6,:b7,:b8,:b9,:b10,:b11)`,
      [viewid, viewname, viewcaption || viewname, cfgClob, user,
       viewid, viewname, viewcaption || viewname, cfgClob, user, user])
  } else if (dt === 'mssql') {
    await appQuery(app,
      `IF EXISTS (SELECT 1 FROM csscviews WHERE viewid=@p1)
        UPDATE csscviews SET viewname=@p2,viewcaption=@p3,viewconfig=@p4,updateby=@p5,updateon=GETDATE() WHERE viewid=@p1
       ELSE INSERT INTO csscviews(viewid,viewname,viewcaption,viewconfig,createdby,updateby) VALUES(@p1,@p2,@p3,@p4,@p5,@p5)`,
      [viewid, viewname, viewcaption || viewname, cfg, user])
  } else if (dt === 'mysql') {
    await appQuery(app,
      `INSERT INTO csscviews(viewid,viewname,viewcaption,viewconfig,createdby,updateby,updateon)
       VALUES(?,?,?,?,?,?,NOW())
       ON DUPLICATE KEY UPDATE viewname=VALUES(viewname),viewcaption=VALUES(viewcaption),
         viewconfig=VALUES(viewconfig),updateby=VALUES(updateby),updateon=NOW()`,
      [viewid, viewname, viewcaption || viewname, cfg, user, user])
  } else {
    await appQuery(app,
      `INSERT INTO csscviews(viewid,viewname,viewcaption,viewconfig,createdby,updateby,updateon)
       VALUES($1,$2,$3,$4,$5,$5,NOW())
       ON CONFLICT(viewid) DO UPDATE SET
         viewname=$2,viewcaption=$3,viewconfig=$4,updateby=$5,updateon=NOW()`,
      [viewid, viewname, viewcaption || viewname, cfg, user])
  }
}
module.exports.upsertCView = upsertCView

// PUT /api/dashboard/cviews/:app — save (upsert) a cView
router.put('/cviews/:app', async (req, res) => {
  try {
    const { app } = req.params
    const { viewid, viewname, viewcaption, viewconfig } = req.body
    const user = req.user?.username || req.user?.email || 'admin'
    if (!viewid || !viewname) return res.json({ status: false, message: 'viewid and viewname required' })
    if (require('../services/editLocks').blockIfLocked(req, res, app, 'cview', String(viewid))) return
    await upsertCView(app, { viewid, viewname, viewcaption, viewconfig }, user)
    res.json({ status: true, message: 'Saved' })
  } catch (e) {
    res.json({ status: false, message: e.message })
  }
})

// DELETE /api/dashboard/cviews/:app/:viewid
router.delete('/cviews/:app/:viewid', async (req, res) => {
  try {
    const { app, viewid } = req.params
    // same lock as save: a view another developer has open for editing must not vanish under them
    if (require('../services/editLocks').blockIfLocked(req, res, app, 'cview', String(viewid))) return
    const dt  = resolveDbType(app)
    const sql = dt === 'oracle' ? `DELETE FROM csscviews WHERE viewid=:b1`
              : dt === 'mssql'  ? `DELETE FROM csscviews WHERE viewid=@p1`
              : dt === 'mysql'  ? `DELETE FROM csscviews WHERE viewid=?`
              :                   `DELETE FROM csscviews WHERE viewid=$1`
    await appQuery(app, sql, [viewid])
    res.json({ status: true })
  } catch (e) {
    res.json({ status: false, message: e.message })
  }
})

// ══════════════════════════════════════════════════════════════════════════════
// Planning Board — Gantt-style line allocation boards
// Stored in cssplanboards table (boardid, app, boardname, boardconfig JSON)
// ══════════════════════════════════════════════════════════════════════════════

async function ensurePlanBoardTable(app) {
  const dt = resolveDbType(app)
  const check = {
    oracle:   `SELECT 1 FROM cssplanboards WHERE ROWNUM = 1`,
    mssql:    `SELECT TOP 1 1 FROM cssplanboards`,
    mysql:    `SELECT 1 FROM cssplanboards LIMIT 1`,
    postgres: `SELECT 1 FROM cssplanboards LIMIT 1`,
  }[dt] || `SELECT 1 FROM cssplanboards LIMIT 1`

  try { await appQuery(app, check) }
  catch {
    const create = {
      oracle: `CREATE TABLE cssplanboards (
        boardid VARCHAR2(50) NOT NULL PRIMARY KEY,
        appname VARCHAR2(100),
        boardname VARCHAR2(200),
        boardconfig CLOB,
        createdby VARCHAR2(60),
        createdon DATE DEFAULT SYSDATE,
        updateby VARCHAR2(60),
        updateon DATE DEFAULT SYSDATE
      )`,
      mssql: `CREATE TABLE cssplanboards (
        boardid NVARCHAR(50) NOT NULL PRIMARY KEY,
        appname NVARCHAR(100),
        boardname NVARCHAR(200),
        boardconfig NVARCHAR(MAX),
        createdby NVARCHAR(60),
        createdon DATETIME DEFAULT GETDATE(),
        updateby NVARCHAR(60),
        updateon DATETIME DEFAULT GETDATE()
      )`,
      mysql: `CREATE TABLE cssplanboards (
        boardid VARCHAR(50) NOT NULL PRIMARY KEY,
        appname VARCHAR(100),
        boardname VARCHAR(200),
        boardconfig LONGTEXT,
        createdby VARCHAR(60),
        createdon DATETIME DEFAULT NOW(),
        updateby VARCHAR(60),
        updateon DATETIME DEFAULT NOW()
      )`,
      postgres: `CREATE TABLE IF NOT EXISTS cssplanboards (
        boardid VARCHAR(50) NOT NULL PRIMARY KEY,
        appname VARCHAR(100),
        boardname VARCHAR(200),
        boardconfig TEXT,
        createdby VARCHAR(60),
        createdon TIMESTAMP DEFAULT NOW(),
        updateby VARCHAR(60),
        updateon TIMESTAMP DEFAULT NOW()
      )`,
    }[dt] || `CREATE TABLE IF NOT EXISTS cssplanboards (
      boardid VARCHAR(50) NOT NULL PRIMARY KEY,
      appname VARCHAR(100), boardname VARCHAR(200),
      boardconfig TEXT, createdby VARCHAR(60),
      createdon TIMESTAMP DEFAULT NOW(),
      updateby VARCHAR(60), updateon TIMESTAMP DEFAULT NOW()
    )`
    await appQuery(app, create)
  }
}

// GET /api/dashboard/planboards/:app — list all planning boards
router.get('/planboards/:app', async (req, res) => {
  try {
    const { app } = req.params
    await ensurePlanBoardTable(app)
    const dt  = resolveDbType(app)
    const sql = dt === 'oracle' ? `SELECT boardid, boardname, boardconfig FROM cssplanboards WHERE appname=:b1 ORDER BY boardname`
              : dt === 'mssql'  ? `SELECT boardid, boardname, boardconfig FROM cssplanboards WHERE appname=@p1 ORDER BY boardname`
              : dt === 'mysql'  ? `SELECT boardid, boardname, boardconfig FROM cssplanboards WHERE appname=? ORDER BY boardname`
              :                   `SELECT boardid, boardname, boardconfig FROM cssplanboards WHERE appname=$1 ORDER BY boardname`
    const rows = await appQuery(app, sql, [app])
    const boards = (Array.isArray(rows) ? rows : rows?.rows ?? []).map(r => {
      let config = {}
      try { config = JSON.parse(r.boardconfig || r.BOARDCONFIG || '{}') } catch {}
      return { id: r.boardid || r.BOARDID, name: r.boardname || r.BOARDNAME, ...config }
    })
    res.json({ status: true, boards })
  } catch (e) {
    res.json({ status: false, message: e.message })
  }
})

// PUT /api/dashboard/planboards/:app — save (upsert) a planning board
router.put('/planboards/:app', async (req, res) => {
  try {
    const { app } = req.params
    const { id, name, ...config } = req.body
    const boardid   = id || Date.now().toString()
    const boardname = name || 'Unnamed Board'
    const configStr = JSON.stringify(config)
    const username  = req.user?.username || ''
    await ensurePlanBoardTable(app)
    const dt = resolveDbType(app)

    if (dt === 'oracle') {
      await appQuery(app,
        `MERGE INTO cssplanboards t USING DUAL ON (t.boardid=:b1)
         WHEN MATCHED THEN UPDATE SET boardname=:b2,boardconfig=:b3,updateby=:b4,updateon=SYSDATE,appname=:b5
         WHEN NOT MATCHED THEN INSERT (boardid,appname,boardname,boardconfig,createdby,updateby)
           VALUES(:b1,:b5,:b2,:b3,:b4,:b4)`,
        [boardid, boardname, configStr, username, app])
    } else if (dt === 'mssql') {
      await appQuery(app,
        `IF EXISTS (SELECT 1 FROM cssplanboards WHERE boardid=@p1)
           UPDATE cssplanboards SET boardname=@p2,boardconfig=@p3,updateby=@p4,updateon=GETDATE(),appname=@p5 WHERE boardid=@p1
         ELSE INSERT INTO cssplanboards(boardid,appname,boardname,boardconfig,createdby,updateby)
           VALUES(@p1,@p5,@p2,@p3,@p4,@p4)`,
        [boardid, boardname, configStr, username, app])
    } else if (dt === 'mysql') {
      await appQuery(app,
        `INSERT INTO cssplanboards(boardid,appname,boardname,boardconfig,createdby,updateby,updateon)
           VALUES(?,?,?,?,?,?,NOW())
         ON DUPLICATE KEY UPDATE boardname=VALUES(boardname),boardconfig=VALUES(boardconfig),
           updateby=VALUES(updateby),updateon=NOW(),appname=VALUES(appname)`,
        [boardid, app, boardname, configStr, username, username])
    } else {
      await appQuery(app,
        `INSERT INTO cssplanboards(boardid,appname,boardname,boardconfig,createdby,updateby,updateon)
           VALUES($1,$2,$3,$4,$5,$5,NOW())
         ON CONFLICT(boardid) DO UPDATE SET boardname=$3,boardconfig=$4,updateby=$5,updateon=NOW(),appname=$2`,
        [boardid, app, boardname, configStr, username])
    }
    res.json({ status: true, id: boardid })
  } catch (e) {
    res.json({ status: false, message: e.message })
  }
})

// DELETE /api/dashboard/planboards/:app/:boardid
router.delete('/planboards/:app/:boardid', async (req, res) => {
  try {
    const { app, boardid } = req.params
    const dt  = resolveDbType(app)
    const sql = dt === 'oracle' ? `DELETE FROM cssplanboards WHERE boardid=:b1`
              : dt === 'mssql'  ? `DELETE FROM cssplanboards WHERE boardid=@p1`
              : dt === 'mysql'  ? `DELETE FROM cssplanboards WHERE boardid=?`
              :                   `DELETE FROM cssplanboards WHERE boardid=$1`
    await appQuery(app, sql, [boardid])
    res.json({ status: true })
  } catch (e) {
    res.json({ status: false, message: e.message })
  }
})