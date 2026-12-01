/**
 * notifications.js — Dedicated notification router
 * Handles fetch / mark-read / mark-all-read for all DB types (PG, Oracle, MSSQL, MySQL)
 *
 * Routes (all require JWT):
 *   GET  /api/notifications/:app          — fetch pending notifications
 *   PUT  /api/notifications/:app/:id/read — mark one as read
 *   PUT  /api/notifications/:app/read-all — mark all as read
 *   POST /api/notifications/:app          — insert a new notification (server/action use)
 */

'use strict';

const express       = require('express');
const router        = express.Router();
const { authenticate } = require('../middleware/auth');
const path          = require('path');
const fs            = require('fs');

// ── DB config reader ──────────────────────────────────────────────────────────
const DB_JSON = path.join(process.env.APP_ROOT || process.cwd(), 'data/databases.json');

function resolveApp(lable) {
  const { display, database } = JSON.parse(fs.readFileSync(DB_JSON, 'utf8'));
  const idx = display.findIndex(d => d.lable === lable);
  if (idx === -1) throw new Error(`App "${lable}" not found`);
  const disp = display[idx];
  const conn = database[idx];
  const parts = {};
  (conn.connectString || '').split(' ').forEach(pair => {
    const [k, v] = pair.split('=');
    if (k && v) parts[k] = v;
  });
  const _dbt = (disp.dbtype || conn.dbtype || 'postgres').toLowerCase()
  return {
    schemaName: disp.user,
    host:       parts.host     || 'localhost',
    port:       parseInt(parts.port || (_dbt === 'oracle' ? '1521' : _dbt === 'mssql' ? '1433' : _dbt === 'mysql' ? '3306' : '5432')),   // default by db type
    database:   parts.dbname   || 'postgres',
    user:       conn.user,
    password:   conn.password,
    dbtype:     (disp.dbtype || conn.dbtype || 'postgres').toLowerCase(),
    lable,
  };
}

// ── DB query helper ───────────────────────────────────────────────────────────
async function dbQuery(cfg, sql, params = []) {
  // console.log(`[notif:${cfg.dbtype}] ${sql.replace(/\s+/g,' ').substring(0,300)}`);
  // if (params.length) console.log(`[notif:params]`, JSON.stringify(params).substring(0,200));
  // Use the app's SHARED pool (services/db) for every DB type. The old code created a brand-new
  // pg Pool + TCP connection on every poll and closed it again — with many users polling the bell
  // that exhausted Postgres connections and produced "Connection terminated due to connection timeout".
  const { getClient } = require('../services/db');
  const client = await getClient(cfg.lable);
  try {
    return await client.query(sql, params);
  } finally {
    await client.release();
  }
}

// ── SQL builders per DB type ──────────────────────────────────────────────────
// ── Dialect helpers ───────────────────────────────────────────────────────────
// SQL below is written with `?` placeholders and these helpers; ph() turns `?` into the
// dialect's own ($1 / :b1 / @p1 / ?).
function ph(dt, sql) {
  let n = 0
  return sql.replace(/\?/g, () => { n++; return dt === 'oracle' ? `:b${n}` : dt === 'mssql' ? `@p${n}` : dt === 'mysql' ? '?' : `$${n}` })
}
const NOW  = dt => dt === 'oracle' ? 'SYSDATE' : dt === 'mssql' ? 'GETDATE()' : 'NOW()'
const TODAY_IN_WINDOW = dt => dt === 'oracle'
  ? `(show_from IS NULL OR TRUNC(SYSDATE) >= TRUNC(show_from)) AND (show_until IS NULL OR TRUNC(SYSDATE) <= TRUNC(show_until))`
  : dt === 'mssql'
  ? `(show_from IS NULL OR CAST(GETDATE() AS DATE) >= CAST(show_from AS DATE)) AND (show_until IS NULL OR CAST(GETDATE() AS DATE) <= CAST(show_until AS DATE))`
  : dt === 'mysql'
  ? `(show_from IS NULL OR CURDATE() >= DATE(show_from)) AND (show_until IS NULL OR CURDATE() <= DATE(show_until))`
  : `(show_from IS NULL OR CURRENT_DATE >= DATE(show_from)) AND (show_until IS NULL OR CURRENT_DATE <= DATE(show_until))`
// "delivered_to does not contain ?" — a position test, not LIKE: no wildcard / [ ] surprises
const NOT_IN_DELIVERED = dt => dt === 'oracle' ? `(delivered_to IS NULL OR INSTR(delivered_to, ?) = 0)`
  : dt === 'mssql' ? `(delivered_to IS NULL OR CHARINDEX(?, delivered_to) = 0)`
  : dt === 'mysql' ? `(delivered_to IS NULL OR LOCATE(?, delivered_to) = 0)`
  : `(delivered_to IS NULL OR POSITION(? IN delivered_to) = 0)`
const APPEND_DELIVERED = dt => dt === 'oracle' ? `delivered_to = NVL(delivered_to,'') || ?`
  : dt === 'mssql' ? `delivered_to = ISNULL(delivered_to,'') + ?`
  : dt === 'mysql' ? `delivered_to = CONCAT(IFNULL(delivered_to,''), ?)`
  : `delivered_to = COALESCE(delivered_to,'') || ?`

// A notification with user_id NULL goes to EVERY user, so its read state cannot live in the
// shared status column (the first reader used to hide it from everyone). Each user's read is
// recorded as a {u:name} token in delivered_to (a text column the APK already appends
// [device] markers to) — no schema change.
const readToken = u => `{u:${u}}`

// Pending notifications this user still has to see (own unread + broadcasts they have not read)
function pendingWhere(dt) {
  return `status = 'PENDING'
            AND ${TODAY_IN_WINDOW(dt)}
            AND (user_id = ? OR (user_id IS NULL AND ${NOT_IN_DELIVERED(dt)}))
            AND (linktype IS NULL OR linktype <> 'Chat')`
}

function buildFetchSQL(cfg, username, limit = 5) {
  const dt = cfg.dbtype
  const lim = Math.min(Math.max(parseInt(limit, 10) || 5, 1), 100)
  const cols = `notification_id AS id, title, message, type, priority,
            link, linktype, linkvalue, url, imgpath, created_date`
  const order = `ORDER BY CASE priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, created_date DESC`
  const where = pendingWhere(dt)
  const sql = dt === 'mssql'
    ? `SELECT TOP ${lim} ${cols} FROM notification_table WHERE ${where} ${order}`
    : dt === 'oracle'
    ? `SELECT ${cols} FROM notification_table WHERE ${where} ${order} FETCH FIRST ${lim} ROWS ONLY`
    : `SELECT ${cols} FROM notification_table WHERE ${where} ${order} LIMIT ${lim}`
  return { sql: ph(dt, sql), params: [username, readToken(username)] }
}

// Total pending for the badge — the list is capped, the count is not
function buildCountSQL(cfg, username) {
  const dt = cfg.dbtype
  return { sql: ph(dt, `SELECT COUNT(*) AS n FROM notification_table WHERE ${pendingWhere(dt)}`), params: [username, readToken(username)] }
}

// Mark one read — only the user's OWN row, or (for a broadcast) this user's read token.
// Returns two statements; together they touch at most one row.
function buildMarkReadSQL(cfg, notifId, username) {
  const dt = cfg.dbtype
  return [
    { sql: ph(dt, `UPDATE notification_table SET status = 'READ', read_date = ${NOW(dt)}, read_by = ?
                   WHERE notification_id = ? AND user_id = ?`), params: [username, notifId, username] },
    { sql: ph(dt, `UPDATE notification_table SET ${APPEND_DELIVERED(dt)}
                   WHERE notification_id = ? AND user_id IS NULL AND ${NOT_IN_DELIVERED(dt)}`), params: [readToken(username), notifId, readToken(username)] },
  ]
}

function buildMarkAllReadSQL(cfg, username) {
  const dt = cfg.dbtype
  return [
    { sql: ph(dt, `UPDATE notification_table SET status = 'READ', read_date = ${NOW(dt)}, read_by = ?
                   WHERE status = 'PENDING' AND user_id = ? AND (linktype IS NULL OR linktype <> 'Chat')`), params: [username, username] },
    { sql: ph(dt, `UPDATE notification_table SET ${APPEND_DELIVERED(dt)}
                   WHERE status = 'PENDING' AND user_id IS NULL AND (linktype IS NULL OR linktype <> 'Chat') AND ${NOT_IN_DELIVERED(dt)}`), params: [readToken(username), readToken(username)] },
  ]
}

// The token belongs to one application (switching apps logs in again). A token from app A
// must not read or mark app B's notifications.
function wrongApp(req, res) {
  const tokApp = String(req.user?.app ?? '').trim().toLowerCase()
  if (tokApp && tokApp !== String(req.params.app ?? '').trim().toLowerCase()) {
    res.status(403).json({ status: false, rows: [], message: 'This session belongs to another application.' })
    return true
  }
  return false
}

function buildInsertSQL(cfg, data) {
  const { title, message, type = 'info', priority = 'medium',
          user_id, link, linktype, linkvalue, url, imgpath,
          show_from, show_until, created_by } = data;
  const dt = cfg.dbtype;

  if (dt === 'oracle') return {
    sql: `INSERT INTO notification_table
            (title, message, type, priority, status, user_id,
             link, linktype, linkvalue, url, imgpath,
             show_from, show_until, created_by)
          VALUES (:b1,:b2,:b3,:b4,'PENDING',:b5,
                  :b6,:b7,:b8,:b9,:b10,
                  :b11,:b12,:b13)`,
    params: [title, message, type, priority, user_id || null,
             link || null, linktype || null, linkvalue || null,
             url || null, imgpath || null,
             show_from || null, show_until || null, created_by || null],
  };

  if (dt === 'mssql') return {
    sql: `INSERT INTO notification_table
            (title, message, type, priority, status, user_id,
             link, linktype, linkvalue, url, imgpath,
             show_from, show_until, created_by)
          VALUES (@p1,@p2,@p3,@p4,'PENDING',@p5,
                  @p6,@p7,@p8,@p9,@p10,@p11,@p12,@p13)`,
    params: [title, message, type, priority, user_id || null,
             link || null, linktype || null, linkvalue || null,
             url || null, imgpath || null,
             show_from || null, show_until || null, created_by || null],
  };

  if (dt === 'mysql') return {
    sql: `INSERT INTO notification_table
            (title, message, type, priority, status, user_id,
             link, linktype, linkvalue, url, imgpath,
             show_from, show_until, created_by)
          VALUES (?,?,?,?,'PENDING',?,?,?,?,?,?,?,?,?)`,
    params: [title, message, type, priority, user_id || null,
             link || null, linktype || null, linkvalue || null,
             url || null, imgpath || null,
             show_from || null, show_until || null, created_by || null],
  };

  return {
    sql: `INSERT INTO notification_table
            (title, message, type, priority, status, user_id,
             link, linktype, linkvalue, url, imgpath,
             show_from, show_until, created_by)
          VALUES ($1,$2,$3,$4,'PENDING',$5,
                  $6,$7,$8,$9,$10,$11,$12,$13)`,
    params: [title, message, type, priority, user_id || null,
             link || null, linktype || null, linkvalue || null,
             url || null, imgpath || null,
             show_from || null, show_until || null, created_by || null],
  };
}

// ── Routes ────────────────────────────────────────────────────────────────────

// GET /api/notifications/:app — fetch pending notifications
router.get('/:app', authenticate, async (req, res) => {
  try {
    if (wrongApp(req, res)) return
    const cfg      = resolveApp(req.params.app);
    const username = req.user?.username || req.user?.email || '';
    const limit    = parseInt(req.query.limit || '5', 10);
    const { sql, params } = buildFetchSQL(cfg, username, limit);
    const { rows }        = await dbQuery(cfg, sql, params);
    // total pending for the badge (the list itself is capped at `limit`)
    let total = rows.length
    try {
      const c = buildCountSQL(cfg, username)
      const r = await dbQuery(cfg, c.sql, c.params)
      const v = r.rows?.[0]; total = Number(v?.n ?? v?.N ?? total) || 0
    } catch { /* keep rows.length */ }
    res.json({ status: true, rows, rowCount: rows.length, total });
  } catch (err) {
    console.error('[notifications:fetch]', err.message);
    res.status(200).json({ status: false, rows: [], message: err.message });
  }
});

// PUT /api/notifications/:app/:id/read — mark one as read
router.put('/:app/:id/read', authenticate, async (req, res) => {
  try {
    if (wrongApp(req, res)) return
    const cfg      = resolveApp(req.params.app);
    const username = req.user?.username || req.user?.email || '';
    const notifId  = req.params.id;
    let rowCount = 0
    for (const st of buildMarkReadSQL(cfg, notifId, username)) rowCount += (await dbQuery(cfg, st.sql, st.params)).rowCount || 0
    res.json({ status: true, rowCount });
  } catch (err) {
    console.error('[notifications:mark-read]', err.message);
    res.status(200).json({ status: false, message: err.message });
  }
});

// PUT /api/notifications/:app/read-all — mark all as read
router.put('/:app/read-all', authenticate, async (req, res) => {
  try {
    if (wrongApp(req, res)) return
    const cfg      = resolveApp(req.params.app);
    const username = req.user?.username || req.user?.email || '';
    let rowCount = 0
    for (const st of buildMarkAllReadSQL(cfg, username)) rowCount += (await dbQuery(cfg, st.sql, st.params)).rowCount || 0
    res.json({ status: true, rowCount });
  } catch (err) {
    console.error('[notifications:read-all]', err.message);
    res.status(200).json({ status: false, message: err.message });
  }
});

// POST /api/notifications/:app — insert notification
router.post('/:app', authenticate, async (req, res) => {
  try {
    if (wrongApp(req, res)) return
    const cfg    = resolveApp(req.params.app);
    const user   = req.user?.username || req.user?.email || '';
    const data   = { ...req.body, created_by: req.body.created_by || user };
    if (!data.title || !data.message)
      return res.status(400).json({ status: false, message: 'title and message are required' });
    const { sql, params } = buildInsertSQL(cfg, data);
    await dbQuery(cfg, sql, params);
    res.json({ status: true, message: 'Notification created' });
  } catch (err) {
    console.error('[notifications:insert]', err.message);
    res.status(200).json({ status: false, message: err.message });
  }
});


module.exports = router

// ── APK / Mobile device endpoints (no JWT — device uses app token) ────────────

/**
 * GET /api/notifications/:app/apk?device=USERNAME&token=APP_TOKEN
 * Called by the APK WebView every 30 seconds.
 * Uses a lightweight app-token instead of full JWT so the APK
 * doesn't need to re-authenticate after JWT expiry.
 * Returns undelivered notifications for this device.
 */
router.get('/:app/apk', async (req, res) => {
  try {
    const cfg      = resolveApp(req.params.app);
    const device   = (req.query.device || '').trim();
    const token    = (req.query.token  || '').trim();

    if (!device) return res.json({ status: false, notifications: [], message: 'device required' });

    // Lightweight token validation: SHA-256(device + app + secret)
    const crypto   = require('crypto');
    const secret   = process.env.JWT_SECRET || 'css-secret';
    const expected = crypto.createHmac('sha256', secret)
      .update(`${device}:${req.params.app}`)
      .digest('hex')
      .slice(0, 16);
    if (token !== expected) {
      return res.json({ status: false, notifications: [], message: 'invalid token' });
    }

    // Fetch pending + not yet delivered to this device
    const { sql, params } = buildApkFetchSQL(cfg, device);
    const { rows } = await dbQuery(cfg, sql, params);

    // Mark as delivered immediately so next poll doesn't re-send
    if (rows.length > 0) {
      const ids = rows.map(r => r.id || r.ID || r.notification_id || r.NOTIFICATION_ID);
      for (const id of ids) {
        const { sql: ms, params: mp } = buildMarkDeliveredSQL(cfg, id, device);
        await dbQuery(cfg, ms, mp).catch(() => {});
      }
    }

    const notifications = rows.map(r => ({
      id:        r.id        || r.ID,
      title:     r.title     || r.TITLE     || 'Notification',
      message:   r.message   || r.MESSAGE   || '',
      type:      r.type      || r.TYPE      || 'info',
      priority:  r.priority  || r.PRIORITY  || 'medium',
      url:       r.url       || r.URL       || '',
      link:      r.link      || r.LINK      || '',
      linktype:  r.linktype  || r.LINKTYPE  || '',
      linkvalue: r.linkvalue || r.LINKVALUE || '',
    }));

    res.json({ status: true, notifications, count: notifications.length });
  } catch (err) {
    console.error('[notifications:apk]', err.message);
    res.json({ status: false, notifications: [], message: err.message });
  }
});

/**
 * GET /api/notifications/:app/apk-token?device=USERNAME&secret=APP_SECRET
 * Called once when the APK starts — returns a polling token.
 * APP_SECRET = first 8 chars of JWT_SECRET (configured in APK settings).
 */
router.get('/:app/apk-token', async (req, res) => {
  try {
    const device = (req.query.device || '').trim();
    const appSecret = (req.query.secret || '').trim();
    if (!device) return res.json({ status: false, message: 'device required' });

    const jwtSecret = process.env.JWT_SECRET || 'css-secret';
    // Validate app secret = first 8 chars of JWT_SECRET
    if (appSecret !== jwtSecret.slice(0, 8)) {
      return res.json({ status: false, message: 'invalid secret' });
    }

    const crypto = require('crypto');
    const token  = crypto.createHmac('sha256', jwtSecret)
      .update(`${device}:${req.params.app}`)
      .digest('hex')
      .slice(0, 16);

    res.json({ status: true, token, device, app: req.params.app });
  } catch (err) {
    res.json({ status: false, message: err.message });
  }
});

// ── Extra SQL builders for APK ────────────────────────────────────────────────

function buildApkFetchSQL(cfg, device) {
  const dt = cfg.dbtype;
  const limit = 10;

  // Uses delivered_to column (added by migration below)
  if (dt === 'oracle') return {
    sql: `SELECT notification_id AS id, title, message, type, priority,
                 link, linktype, linkvalue, url, imgpath
          FROM   notification_table
          WHERE  status IN ('PENDING','READ')
            AND  (user_id = :b1 OR user_id IS NULL)
            AND  (delivered_to IS NULL OR INSTR(delivered_to, :b2) = 0)
            AND  (show_from  IS NULL OR TRUNC(SYSDATE) >= TRUNC(show_from))
            AND  (show_until IS NULL OR TRUNC(SYSDATE) <= TRUNC(show_until))
          ORDER  BY created_date DESC
          FETCH FIRST ${limit} ROWS ONLY`,
    params: [device, `[${device}]`],   // the marker buildMarkDeliveredSQL writes
  };

  if (dt === 'mssql') return {
    sql: `SELECT TOP ${limit} notification_id AS id, title, message, type, priority,
                 link, linktype, linkvalue, url, imgpath
          FROM   notification_table
          WHERE  status IN ('PENDING','READ')
            AND  (user_id = @p1 OR user_id IS NULL)
            AND  (delivered_to IS NULL OR CHARINDEX(@p2, delivered_to) = 0)
            AND  (show_from  IS NULL OR CAST(GETDATE() AS DATE) >= CAST(show_from AS DATE))
            AND  (show_until IS NULL OR CAST(GETDATE() AS DATE) <= CAST(show_until AS DATE))
          ORDER  BY created_date DESC`,
    params: [device, `[${device}]`],   // the marker buildMarkDeliveredSQL writes
  };

  if (dt === 'mysql') return {
    sql: `SELECT notification_id AS id, title, message, type, priority,
                 link, linktype, linkvalue, url, imgpath
          FROM   notification_table
          WHERE  status IN ('PENDING','READ')
            AND  (user_id = ? OR user_id IS NULL)
            AND  (delivered_to IS NULL OR LOCATE(?, delivered_to) = 0)
            AND  (show_from  IS NULL OR CURDATE() >= DATE(show_from))
            AND  (show_until IS NULL OR CURDATE() <= DATE(show_until))
          ORDER  BY created_date DESC
          LIMIT  ${limit}`,
    params: [device, `[${device}]`],   // the marker buildMarkDeliveredSQL writes
  };

  // PostgreSQL
  return {
    sql: `SELECT notification_id AS id, title, message, type, priority,
                 link, linktype, linkvalue, url, imgpath
          FROM   notification_table
          WHERE  status IN ('PENDING','READ')
            AND  (user_id = $1 OR user_id IS NULL)
            AND  (delivered_to IS NULL OR POSITION($2 IN delivered_to) = 0)
            AND  (show_from  IS NULL OR CURRENT_DATE >= DATE(show_from))
            AND  (show_until IS NULL OR CURRENT_DATE <= DATE(show_until))
          ORDER  BY created_date DESC
          LIMIT  ${limit}`,
    params: [device, `[${device}]`],   // the marker buildMarkDeliveredSQL writes
  };
}

function buildMarkDeliveredSQL(cfg, id, device) {
  const dt = cfg.dbtype;
  const marker = `[${device}]`;

  if (dt === 'oracle') return {
    sql: `UPDATE notification_table
          SET delivered_to = NVL(delivered_to,'') || :b1
          WHERE notification_id = :b2`,
    params: [marker, id],
  };
  if (dt === 'mssql') return {
    sql: `UPDATE notification_table
          SET delivered_to = ISNULL(delivered_to,'') + @p1
          WHERE notification_id = @p2`,
    params: [marker, id],
  };
  if (dt === 'mysql') return {
    sql: `UPDATE notification_table
          SET delivered_to = CONCAT(IFNULL(delivered_to,''), ?)
          WHERE notification_id = ?`,
    params: [marker, id],
  };
  return {
    sql: `UPDATE notification_table
          SET delivered_to = COALESCE(delivered_to,'') || $1
          WHERE notification_id = $2`,
    params: [marker, id],
  };
}