/**
 * scheduler.js — CSS Platform V3 Job Scheduler
 *
 * Schedules are stored in the admin DB (css_schedules table).
 * The engine runs setInterval-based ticks every minute and fires due jobs.
 *
 * Job types:
 *   api        — HTTP GET/POST to any URL
 *   query      — SQL SELECT  (runQuery)
 *   ddl        — SQL DDL/DML (runDDL)
 *   notification — insert into notification_table + WS push
 *   chat       — send chat message via CHAT.SEND plugin
 *   email      — send email via MAIL.SEND plugin
 *   report     — generate report (HTML/PDF/XML placeholder)
 *   refresh    — push Page or Data refresh to all open app clients via WS
 *   script     — run custom JS with runQuery/plugin/notify/sendMail/refresh builtins
 */

const express   = require('express')
const router    = express.Router()
const path      = require('path')
const fs        = require('fs')

// ── PostgreSQL storage for schedules ─────────────────────────────────────────
// Uses appQuery (sets correct search_path per app schema) so scheduler tables
// are created and queried in the correct app schema (e.g. pgposweb.css_schedules).
// Each app gets its own css_schedules + css_schedule_logs tables.
const { appQuery } = require('./appUsers')
const { getAdapter } = require('../services/db')

// ── Per-app table init (called once per app) ──────────────────────────────────
const _tablesReadyApps = new Set()
async function ensureTablesForApp(app) {
  if (_tablesReadyApps.has(app)) return
  const _schAdp = getAdapter(app);
  const _schDb  = (_schAdp.cfg.dbtype || 'postgres').toLowerCase();
  const _schNow = _schAdp.nowExpr();
  const _vc  = (n) => _schDb === 'oracle' ? `VARCHAR2(${n})` : _schDb === 'mssql' ? `NVARCHAR(${n})` : `VARCHAR(${n})`;
  const _txt = _schDb === 'oracle' ? 'CLOB'         : _schDb === 'mssql' ? 'NVARCHAR(MAX)'   : 'TEXT';
  const _ts  = _schDb === 'oracle' ? 'TIMESTAMP'    : _schDb === 'mssql' ? 'DATETIME2'       : 'TIMESTAMPTZ';
  const _bpk = _schDb === 'oracle' ? 'NUMBER(19) GENERATED ALWAYS AS IDENTITY PRIMARY KEY'
             : _schDb === 'mssql'  ? 'BIGINT IDENTITY(1,1) PRIMARY KEY'
             : _schDb === 'mysql'  ? 'BIGINT AUTO_INCREMENT PRIMARY KEY'
             : 'BIGSERIAL PRIMARY KEY';
  const _big = _schDb === 'oracle' ? 'NUMBER(19)' : 'BIGINT';
  const _bool= _schDb === 'oracle' ? "VARCHAR2(1) DEFAULT 'T'" : _schDb === 'mssql' ? 'BIT DEFAULT 1' : _schDb === 'mysql' ? 'TINYINT(1) DEFAULT 1' : 'BOOLEAN DEFAULT TRUE';
  const _json= _schDb === 'oracle' ? 'CLOB'       : _schDb === 'mssql' ? 'NVARCHAR(MAX)' : _schDb === 'mysql' ? 'JSON' : 'JSONB';
  const _ifne= (tbl) => _schDb === 'mssql' ? `IF OBJECT_ID(N'${tbl}',N'U') IS NULL` : '';
  const _tbl = (t) => _schDb === 'oracle' ? t.toUpperCase() : _schDb === 'mssql' ? `[${t}]` : t;

  // Oracle: DEFAULT must come BEFORE NOT NULL in column definition
  await appQuery(app, `
    ${_ifne('css_schedules')} CREATE TABLE ${_schDb === 'oracle' ? '' : 'IF NOT EXISTS'} ${_tbl('css_schedules')} (
      schedule_id  ${_bpk},
      name         ${_vc(200)} NOT NULL,
      app          ${_vc(100)} NOT NULL,
      job_type     ${_vc(50)}  NOT NULL,
      cron_expr    ${_vc(100)} NOT NULL,
      config       ${_json}    DEFAULT '{}' NOT NULL,
      enabled      ${_bool},
      last_run     ${_ts},
      last_status  ${_vc(20)},
      last_message ${_txt},
      next_run     ${_ts},
      created_at   ${_ts}  DEFAULT ${_schNow} NOT NULL,
      updated_at   ${_ts}  DEFAULT ${_schNow} NOT NULL
    )
  `).catch(e => { if (!e.message?.includes('ORA-00955') && !e.message?.includes('already exists')) throw e; })
  await appQuery(app, `
    ${_ifne('css_schedule_logs')} CREATE TABLE ${_schDb === 'oracle' ? '' : 'IF NOT EXISTS'} ${_tbl('css_schedule_logs')} (
      log_id      ${_bpk},
      schedule_id ${_big} NOT NULL,
      ran_at      ${_ts}  DEFAULT ${_schNow} NOT NULL,
      status      ${_vc(20)},
      message     ${_txt},
      duration_ms INTEGER
    )
  `).catch(e => { if (!e.message?.includes('ORA-00955') && !e.message?.includes('already exists')) throw e; })
  _tablesReadyApps.add(app)
}

// ── DB helpers (all schema-aware via appQuery) ────────────────────────────────
function dbRowToSchedule(row) {
  return {
    schedule_id:  row.schedule_id,
    name:         row.name,
    app:          row.app,
    job_type:     row.job_type,
    cron_expr:    row.cron_expr,
    config:       typeof row.config === 'object' ? row.config : JSON.parse(row.config || '{}'),
    enabled:      row.enabled,
    last_run:     row.last_run  ? new Date(row.last_run).toISOString()  : null,
    last_status:  row.last_status,
    last_message: row.last_message,
    next_run:     row.next_run  ? new Date(row.next_run).toISOString()  : null,
    created_at:   row.created_at,
    updated_at:   row.updated_at,
  }
}

// List all schedules — fetch from every known app
async function readSchedules() {
  // Get list of all apps that have css_schedules table
  const knownApps = Array.from(_tablesReadyApps)
  const results = []
  for (const app of knownApps) {
    try {
      const r = await appQuery(app, 'SELECT * FROM css_schedules ORDER BY name')
      results.push(...r.rows.map(dbRowToSchedule))
    } catch (_) {}
  }
  return results.sort((a, b) => (a.app + a.name).localeCompare(b.app + b.name))
}

async function readSchedulesForApp(app) {
  await ensureTablesForApp(app)
  const r = await appQuery(app, 'SELECT * FROM css_schedules ORDER BY name')
  return r.rows.map(dbRowToSchedule)
}

async function getScheduleById(id, app) {
  // app may be null — search all known apps
  if (app) {
    await ensureTablesForApp(app)
    const r = await appQuery(app, 'SELECT * FROM css_schedules WHERE schedule_id=$1', [id])
    return r.rows.length ? dbRowToSchedule(r.rows[0]) : null
  }
  for (const a of Array.from(_tablesReadyApps)) {
    try {
      const r = await appQuery(a, 'SELECT * FROM css_schedules WHERE schedule_id=$1', [id])
      if (r.rows.length) return dbRowToSchedule(r.rows[0])
    } catch (_) {}
  }
  return null
}

async function createSchedule({ name, app, job_type, cron_expr, config={}, enabled=true, next_run }) {
  await ensureTablesForApp(app)
  const r = await appQuery(app,
    `INSERT INTO css_schedules (name,app,job_type,cron_expr,config,enabled,next_run)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [name, app, job_type, cron_expr, JSON.stringify(config), enabled, next_run||null]
  )
  return dbRowToSchedule(r.rows[0])
}

async function updateSchedule(id, fields) {
  await ensureTablesForApp(fields.app)
  const r = await appQuery(fields.app,
    `UPDATE css_schedules SET
       name=$2, app=$3, job_type=$4, cron_expr=$5, config=$6,
       enabled=$7, next_run=$8, updated_at=NOW()
     WHERE schedule_id=$1 RETURNING *`,
    [id, fields.name, fields.app, fields.job_type, fields.cron_expr,
     JSON.stringify(fields.config||{}), fields.enabled??true, fields.next_run||null]
  )
  return r.rows.length ? dbRowToSchedule(r.rows[0]) : null
}

async function deleteSchedule(id, app) {
  await ensureTablesForApp(app)
  await appQuery(app, 'DELETE FROM css_schedules WHERE schedule_id=$1', [id])
}

async function toggleSchedule(id, app) {
  await ensureTablesForApp(app)
  const r = await appQuery(app,
    `UPDATE css_schedules SET enabled = NOT enabled, updated_at=NOW()
     WHERE schedule_id=$1 RETURNING *`,
    [id]
  )
  return r.rows.length ? dbRowToSchedule(r.rows[0]) : null
}

async function updateRunState(schedule_id, app, { last_run, last_status, last_message, next_run }) {
  await appQuery(app,
    `UPDATE css_schedules SET last_run=$2, last_status=$3, last_message=$4, next_run=$5, updated_at=NOW()
     WHERE schedule_id=$1`,
    [schedule_id, last_run, last_status, last_message?.slice(0,500), next_run]
  )
}

async function appendLog(app, { schedule_id, status, message, duration_ms }) {
  await appQuery(app,
    `INSERT INTO css_schedule_logs (schedule_id,status,message,duration_ms)
     VALUES ($1,$2,$3,$4)`,
    [schedule_id, status, message?.slice(0,1000), duration_ms]
  )
  // Keep last 500 logs per schedule
  await appQuery(app,
    `DELETE FROM css_schedule_logs WHERE log_id IN (
       SELECT log_id FROM css_schedule_logs WHERE schedule_id=$1
       ORDER BY ran_at DESC OFFSET 500
     )`,
    [schedule_id]
  ).catch(() => {})
}

async function getLogsForSchedule(app, schedule_id, limit=50) {
  await ensureTablesForApp(app)
  const r = await appQuery(app,
    `SELECT log_id,ran_at,status,message,duration_ms
     FROM css_schedule_logs WHERE schedule_id=$1
     ORDER BY ran_at DESC LIMIT $2`,
    [schedule_id, limit]
  )
  return r.rows.map(row => ({
    log_id:      row.log_id,
    ran_at:      row.ran_at,
    status:      row.status,
    message:     row.message,
    duration_ms: row.duration_ms,
  }))
}

async function getDueSchedules() {
  const results = []
  for (const app of Array.from(_tablesReadyApps)) {
    try {
      const r = await appQuery(app,
        `SELECT * FROM css_schedules WHERE enabled=true AND (next_run IS NULL OR next_run <= NOW())`
      )
      results.push(...r.rows.map(dbRowToSchedule))
    } catch (_) {}
  }
  return results
}

// (per-app table init handled by ensureTablesForApp)

// ── App pool from appUsers ─────────────────────────────────────────────────
let _getPool = null
function setAppPool(fn) { _getPool = fn }
function getAppPool(app) { return _getPool ? _getPool(app) : null }

// ── WS broadcast ref (injected from chat.js / app.js) ─────────────────────
let _wsBroadcast = null
function setWsBroadcast(fn) { _wsBroadcast = fn }
function broadcastToApp(app, payload) { _wsBroadcast?.(app, payload) }

// (schedules stored in data/css_schedules.json)

// ── Cron expression → next run time ──────────────────────────────────────────
// Supports: "every_N_minutes", "every_N_hours", "daily HH:MM", "weekly D HH:MM",
//           standard 5-part cron "* * * * *"
function calcNextRun(cronExpr) {
  const now = new Date()
  const next = new Date(now)

  if (cronExpr.startsWith('every_')) {
    const parts = cronExpr.split('_')      // every_5_minutes / every_2_hours
    const n = parseInt(parts[1]) || 1
    const unit = parts[2]
    if (unit === 'minutes') next.setMinutes(next.getMinutes() + n)
    else if (unit === 'hours') next.setHours(next.getHours() + n)
    return next
  }

  if (cronExpr.startsWith('daily ')) {
    const [h, m] = cronExpr.slice(6).split(':').map(Number)
    next.setHours(h, m, 0, 0)
    if (next <= now) next.setDate(next.getDate() + 1)
    return next
  }

  if (cronExpr.startsWith('weekly ')) {
    const [dayStr, time] = cronExpr.slice(7).split(' ')
    const [h, m] = time.split(':').map(Number)
    const targetDay = parseInt(dayStr) // 0=Sun
    next.setHours(h, m, 0, 0)
    const diff = (targetDay - now.getDay() + 7) % 7 || 7
    next.setDate(next.getDate() + diff)
    return next
  }

  // monthly DD HH:MM  e.g. "monthly 1 02:00" = 1st of every month at 2am
  if (cronExpr.startsWith('monthly ')) {
    const parts = cronExpr.slice(8).split(' ')   // ['1', '02:00']
    const dayOfMonth = parseInt(parts[0]) || 1
    const [h, m]     = (parts[1] || '00:00').split(':').map(Number)
    next.setDate(dayOfMonth)
    next.setHours(h, m, 0, 0)
    if (next <= now) {
      next.setMonth(next.getMonth() + 1)
      next.setDate(dayOfMonth)
      next.setHours(h, m, 0, 0)
    }
    return next
  }

  // Standard 5-part cron: MIN HOUR DOM MON DOW  e.g. "0 2 1 * *"
  if (/^[\d*,\-\/]+ [\d*,\-\/]+ [\d*,\-\/]+ [\d*,\-\/]+ [\d*,\-\/]+$/.test(cronExpr.trim())) {
    const [minPart, hourPart, domPart] = cronExpr.trim().split(' ')
    const targetMin  = minPart  === '*' ? 0 : parseInt(minPart)
    const targetHour = hourPart === '*' ? null : parseInt(hourPart)
    const targetDom  = domPart  === '*' ? null : parseInt(domPart)
    next.setSeconds(0, 0)

    if (targetDom !== null) {
      // Monthly: specific day of month
      next.setDate(targetDom)
      if (targetHour !== null) next.setHours(targetHour, targetMin, 0, 0)
      if (next <= now) {
        next.setMonth(next.getMonth() + 1)
        next.setDate(targetDom)
        if (targetHour !== null) next.setHours(targetHour, targetMin, 0, 0)
      }
    } else if (targetHour !== null) {
      // Daily: specific hour
      next.setHours(targetHour, targetMin, 0, 0)
      if (next <= now) next.setDate(next.getDate() + 1)
    } else {
      // Minutely
      next.setMinutes(next.getMinutes() + targetMin || 1)
    }
    return next
  }

  // Simple interval fallback (+1 minute)
  next.setMinutes(next.getMinutes() + 1)
  return next
}

function isDue(schedule) {
  if (!schedule.next_run) return true
  return new Date(schedule.next_run) <= new Date()
}

// ── Execute a single job ──────────────────────────────────────────────────────
async function runJob(schedule) {
  const cfg     = schedule.config || {}
  const app     = schedule.app
  const start   = Date.now()
  let status    = 'success'
  let message   = ''

  try {
    switch (schedule.job_type) {

      case 'query': {
        const pool = getAppPool(app)
        if (!pool) throw new Error('No pool for app: ' + app)
        const res = await pool.query(cfg.sql || 'SELECT 1')
        message = `${res.rowCount} rows`
        break
      }

      case 'ddl': {
        const pool = getAppPool(app)
        if (!pool) throw new Error('No pool for app: ' + app)
        await pool.query(cfg.sql || '')
        message = 'DDL executed'
        break
      }

      case 'api': {
        const fetch = require('node-fetch').default || require('node-fetch')
        const res = await fetch(cfg.url, {
          method: cfg.method || 'GET',
          headers: { 'Content-Type': 'application/json', ...(cfg.headers || {}) },
          body: cfg.body ? JSON.stringify(cfg.body) : undefined,
        })
        message = `HTTP ${res.status}`
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        break
      }

      case 'notification': {
        const pool = getAppPool(app)
        if (!pool) throw new Error('No pool for app: ' + app)
        const { appQuery: aq } = require('./appUsers')

        // ── runQuery: execute SQL and use result as message ─────────────────
        let notifMessage = cfg.message || ''
        if (cfg.querySQL && cfg.querySQL.trim()) {
          try {
            const { sql: _nsql, values: _nvals } = resolveNamedParams(cfg.querySQL, cfg.queryParams || {})
            const qr = await aq(app, _nsql, _nvals)
            const allQRows = qr.rows || []
            const row = allQRows[0]
            if (row) {
              // resolveTpl supports {colname} and {result[N].colname} across all rows
              notifMessage = cfg.message
                ? resolveTpl(cfg.message, row, allQRows)
                : String(Object.values(row)[0] ?? '')
            }
          } catch (e) { console.warn('[scheduler] notif querySQL:', e.message) }
        }

        // ── Resolve users ───────────────────────────────────────────────────
        const toUsers = cfg.to_users
          ? (typeof cfg.to_users === 'string'
              ? cfg.to_users.split(',').map((s) => s.trim()).filter(Boolean)
              : cfg.to_users)
          : ['*']
        const usersRes = await aq(app, `SELECT username FROM cssusers`)
        const users = toUsers.includes('*') ? usersRes.rows.map(r => r.username) : toUsers

        // ── Resolve link fields — column mapping:
        //   linktype  = 'Form' | 'Report' | 'URL' | 'Image'
        //   link      = form/report name  (e.g. 'stmas', 'salesReport')
        //   linkvalue = params JSON       (e.g. '{"recid":123}')
        //   url       = URL for URL type
        //   imgpath   = image path for Image type
        const linktype  = cfg.linktype || null
        const link      = cfg.link     || null   // form/report name
        const linkvalue = cfg.linkvalue || null  // params JSON
        const url       = (linktype === 'URL')   ? (cfg.url || cfg.link || null) : null
        const imgpath   = (linktype === 'Image') ? (cfg.imgpath || null)         : null

        for (const username of users) {
          await aq(app,
            `INSERT INTO notification_table
               (user_id, title, message, type, linktype, link, linkvalue, url, imgpath)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [username, cfg.title || 'Scheduled Notification', notifMessage,
             cfg.ntype || 'info', linktype, link, linkvalue, url, imgpath]
          )
        }
        broadcastToApp(app, { type: 'notification_refresh' })
        message = `Notified ${users.length} users`
        break
      }

      case 'chat': {
        const pluginHost = require('../services/plugins/host')
        const pool = getAppPool(app)
        if (!pool) throw new Error('No pool for app: ' + app)

        const sender = cfg.sender || 'scheduler'
        // chatTarget: 'general' | 'direct' | 'room' (room = also direct by username)
        let roomId = 0

        // If roomId not specified or 0, auto-resolve:
        // - direct or room → get/create direct room with CHAT.DIRECT using toUser
        // - general → find/create "General" group room
        if (!roomId) {
          if ((cfg.chatTarget === 'direct' || cfg.chatTarget === 'room') && cfg.toUser) {
            // Direct message room
            const dr = await pluginHost.execute('com.css.chat', 'CHAT.DIRECT', {
              app, username: sender, peer: cfg.toUser
            }, { app, pool })
            // CHAT.DIRECT returns { status, data: { room_id } } (single object, not array)
            roomId = dr.data?.room_id ?? dr.data?.[0]?.room_id
            if (!roomId) throw new Error('Could not resolve direct room for ' + cfg.toUser)
          } else {
            // Find or create "General" group room using appQuery (sets correct search_path)
            const { appQuery: aq } = require('./appUsers')
            const sel = await aq(app,
              `SELECT room_id FROM chat_room WHERE room_type='group' AND room_name='General' LIMIT 1`
            ).catch(() => ({ rows: [] }))
            if (sel.rows.length) {
              roomId = sel.rows[0].room_id
            } else {
              const ins = await aq(app,
                `INSERT INTO chat_room(room_name, room_type, created_by) VALUES('General','group',$1) RETURNING room_id`,
                [sender]
              )
              roomId = ins.rows[0].room_id
            }
          }
        }

        const res = await pluginHost.execute('com.css.chat', 'CHAT.SEND', {
          app, roomId, sender, message: cfg.message || '',
        }, { app, pool })
        message = res.status ? `Chat sent to room ${roomId}` : (res.message || 'Failed')
        if (!res.status) throw new Error(message)
        break
      }

      case 'email': {
        const pluginHost = require('../services/plugins/host')
        const pool = getAppPool(app)
        const { appQuery: aq } = require('./appUsers')

        // ── runQuery: resolve dynamic to/cc/subject/body from SQL ──────────
        // SQL should return one row with columns: to, cc, subject, text, html
        // Template placeholders {colname} are replaced in all string fields.
        let emailTo      = cfg.to      || ''
        let emailCc      = cfg.cc      || ''
        let emailSubject = cfg.subject || '(no subject)'
        let emailText    = cfg.text    || ''
        let emailHtml    = cfg.html    || ''

        if (cfg.querySQL && cfg.querySQL.trim()) {
          try {
            const { sql: _esql, values: _evals } = resolveNamedParams(cfg.querySQL, cfg.queryParams || {})
            const qr = await aq(app, _esql, _evals)
            // Support multiple rows — send one email per row
            const rows = qr.rows || []
            if (rows.length === 0) { message = 'Query returned no rows — email skipped'; break }

            // eachRecord (default false): false = use only first row; true = one email per row
            const rowsToProcess = cfg.eachRecord ? rows : [rows[0]]
            const results = []
            for (const row of rowsToProcess) {
              // resolveTpl supports {colname} and {result[N].colname} across all rows
              const resolve = (tpl, colFallback) => {
                const base = tpl || (colFallback && row[colFallback] ? String(row[colFallback]) : (tpl || ''))
                return resolveTpl(base, row, rows)
              }
              const to      = resolve(emailTo,      'to')      || String(Object.values(row)[0] ?? '')
              const cc      = resolve(emailCc,      'cc')
              const subject = resolve(emailSubject, 'subject')
              const text    = resolve(emailText,    'text')
              const html    = resolve(emailHtml,    'html')

              const r = await pluginHost.execute('com.css.mail', 'MAIL.SEND', {
                to, cc: cc || undefined, subject, text: text || undefined, html: html || undefined,
              }, { app, pool })
              results.push({ to, status: r.status, msg: r.message })
            }
            const ok  = results.filter(r => r.status).length
            const err = results.filter(r => !r.status).length
            message = `Email sent: ${ok} ok${err ? `, ${err} failed` : ''}`
            if (ok === 0) throw new Error(results.map(r => r.msg).join('; '))
            break
          } catch (e) {
            throw new Error('Email query error: ' + (e.message || e))
          }
        }

        // ── Static send (no query) ─────────────────────────────────────────
        const res = await pluginHost.execute('com.css.mail', 'MAIL.SEND', {
          to:      emailTo,
          cc:      emailCc || undefined,
          subject: emailSubject,
          text:    emailText || undefined,
          html:    emailHtml || undefined,
        }, { app, pool })
        message = res.status ? `Email sent to ${emailTo}` : (res.message || 'Failed')
        if (!res.status) throw new Error(message)
        break
      }

      case 'script': {
        // ── Custom JS script with scheduler builtins ─────────────────────────
        // Available: runQuery(sql,params), runDDL(sql,params), plugin(id,action,param),
        //            sendMail(param), notify(param), refresh(target,form),
        //            log(msg), result (set return message)
        const { appQuery: aq } = require('./appUsers')
        const pluginHost = require('../services/plugins/host')
        const pool = getAppPool(app)

        const logs = []
        let scriptResult = null

        const scriptScope = {
          app,
          // runQuery — SELECT, returns rows array
          // resolveNamedParams — converts :name params to $1,$2 positional
          // Accepts params as object {name:val} or array (pass-through)
          runQuery: async (sql, params = []) => {
            const { sql: psql, values } = resolveNamedParams(sql, params)
            const r = await aq(app, psql, values)
            return r.rows
          },
          // runDDL — INSERT/UPDATE/DELETE/DDL
          runDDL: async (sql, params = []) => {
            const { sql: psql, values } = resolveNamedParams(sql, params)
            const r = await aq(app, psql, values)
            return { rowCount: r.rowCount }
          },
          // plugin — call any installed plugin action
          plugin: async (pluginId, action, param = {}) => {
            return pluginHost.execute(pluginId, action, { ...param, app }, { app, pool })
          },
          // api — HTTP call to any URL
          // api(url, method='GET', body?, headers?)
          // Returns { status, data, headers } or throws on network error
          api: async (url, method = 'GET', body = null, headers = {}) => {
            const https  = require('https')
            const http   = require('http')
            const { URL } = require('url')
            const parsed = new URL(url)
            const lib    = parsed.protocol === 'https:' ? https : http
            return new Promise((resolve, reject) => {
              const bodyStr = body
                ? (typeof body === 'string' ? body : JSON.stringify(body))
                : null
              const opts = {
                hostname: parsed.hostname,
                port:     parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
                path:     parsed.pathname + parsed.search,
                method:   method.toUpperCase(),
                headers: {
                  'Content-Type': 'application/json',
                  ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr) } : {}),
                  ...headers,
                },
              }
              const req = lib.request(opts, res => {
                let raw = ''
                res.on('data', chunk => raw += chunk)
                res.on('end', () => {
                  let data = raw
                  try { data = JSON.parse(raw) } catch {}
                  resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300,
                    data, headers: res.headers })
                })
              })
              req.on('error', reject)
              if (bodyStr) req.write(bodyStr)
              req.end()
            })
          },
          // sendMail — shortcut for MAIL.SEND
          sendMail: async (param) => {
            return pluginHost.execute('com.css.mail', 'MAIL.SEND', { ...param, app }, { app, pool })
          },
          // notify — insert notification for users
          notify: async (param) => {
            const { appQuery: naq } = require('./appUsers')
            const toUsers = param.to_users
              ? (typeof param.to_users === 'string'
                  ? param.to_users.split(',').map(s => s.trim())
                  : param.to_users)
              : ['*']
            const usersRes = await naq(app, 'SELECT username FROM cssusers')
            const users = toUsers.includes('*') ? usersRes.rows.map(r => r.username) : toUsers
            for (const username of users) {
              await naq(app,
                'INSERT INTO notification_table (user_id,title,message,type,linktype,link,linkvalue,url,imgpath) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
                [username, param.title || 'Notification', param.message || '', param.ntype || 'info',
                 param.linktype || null, param.link || null, param.linkvalue || null,
                 param.url || null, param.imgpath || null]
              )
            }
            broadcastToApp(app, { type: 'notification_refresh' })
            return { sent: users.length }
          },
          // refresh — push page/data refresh to open app clients
          refresh: (target = 'Page', form = null) => {
            broadcastToApp(app, { type: 'scheduler_refresh', target, form })
          },
          // log — capture log messages
          log: (...args) => { logs.push(args.map(a => JSON.stringify(a)).join(' ')) },
          // resolveTpl utility
          resolveTpl: (tpl, row, rows) => resolveTpl(tpl, row, rows),
          // attachmentUrl(formName, recid, filename, expiresIn?) → public share URL
          // Generates a time-limited link to an attachment file — safe to use in emails
          attachmentUrl: async (formName, recid, filename, expiresIn = '7d') => {
            const jwt = require('jsonwebtoken')
            const shareToken = jwt.sign(
              { app, name: formName, recid: String(recid), filename },
              process.env.JWT_SECRET || 'css-secret',
              { expiresIn }
            )
            const base = process.env.APP_URL || ('http://localhost:' + (process.env.PORT || 3000))
            return base + '/api/app-users/' + app + '/attachments/share/' + shareToken
          },
        }

        try {
          // Wrap script in async IIFE so await works at top level
          const fn = new Function(
            ...Object.keys(scriptScope),
            `return (async () => { ${cfg.script || ''} })()`
          )
          scriptResult = await fn(...Object.values(scriptScope))
        } catch (scriptErr) {
          throw new Error('Script error: ' + scriptErr.message)
        }

        message = logs.length
          ? logs.slice(-3).join(' | ')
          : (scriptResult != null ? String(scriptResult).slice(0, 200) : 'Script executed')
        break
      }

      case 'report': {
        // ── Load report schema from cssiviews ────────────────────────────────
        const { appQuery: raq } = require('./appUsers')
        const rname = cfg.reportName || ''
        if (!rname) throw new Error('reportName is required')

        const rRes = await raq(app,
          `SELECT sqldata, columnname, rname, rcaption FROM cssiviews
           WHERE TRIM(rname) = $1 OR TRIM(rcaption) = $2 LIMIT 1`,
          [rname, rname]
        )
        if (!rRes.rows.length) throw new Error(`Report "${rname}" not found in cssiviews`)

        const rSchema = rRes.rows[0]
        const sql     = rSchema.sqldata || ''
        if (!sql.trim()) throw new Error(`Report "${rname}" has no SQL`)

        // Parse column definitions
        let cols = []
        try { cols = JSON.parse(rSchema.columnname || '[]') } catch {}

        // ── Run report SQL with params ────────────────────────────────────────
        const params   = cfg.params || {}
        const { sql: rsql, values: rvals } = resolveNamedParams(sql, params)
        const dataRes  = await raq(app, rsql, rvals)
        const rows     = dataRes.rows || []

        const format   = (cfg.format || 'HTML').toUpperCase()
        const title    = cfg.title || rSchema.rcaption || rname

        // ── Generate output ───────────────────────────────────────────────────
        let outputHtml = null
        let outputText = null
        let attachments = []

        // Always build HTML table (used for email body in all formats)
        // Additional format-specific outputs (XML/CSV) are attached separately
        if (true) {
          // Build styled HTML table
          // ColDef uses cname (data field) + caption (display label)
          // Fallback: use raw row keys if no column defs
          const visibleCols = cols.filter(c => !c.hidden)
          const thCols = visibleCols.length
            ? visibleCols
            : Object.keys(rows[0] || {}).map(k => ({ cname: k, caption: k }))
          const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          const num = (v, c) => {
            const n = Number(v)
            if (isNaN(n)) return esc(v)
            return c.colDecimal !== undefined ? n.toFixed(c.colDecimal) : String(v ?? '')
          }
          const fmtVal = (v, c) => {
            if (v === null || v === undefined || v === '') return ''
            if (c.dataType === 'numeric') return num(v, c)
            if (c.dataType === 'date' || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) || v instanceof Date) {
              try {
                const d = new Date(v)
                if (!isNaN(d.getTime())) {
                  // Format as DD/MM/YYYY
                  const dd = String(d.getDate()).padStart(2,'0')
                  const mm = String(d.getMonth()+1).padStart(2,'0')
                  const yyyy = d.getFullYear()
                  return `${dd}/${mm}/${yyyy}`
                }
              } catch {}
            }
            return esc(v)
          }
          const align = c => c.alignment || (c.dataType === 'numeric' ? 'right' : 'left')
          const thead = thCols.map(c =>
            `<th style="padding:8px 12px;text-align:${align(c)};background:#0747bd;color:#fff;font-size:12px;white-space:nowrap">${esc(c.caption || c.cname)}</th>`
          ).join('')
          const tbody = rows.map((r, i) =>
            `<tr style="background:${i % 2 ? '#f9fafb' : '#fff'}">` +
            thCols.map(c => {
              // cname may be upper or lower case in result — try both
              const v = r[c.cname] ?? r[(c.cname||'').toLowerCase()] ?? r[(c.cname||'').toUpperCase()] ?? ''
              return `<td style="padding:7px 12px;font-size:12px;border-bottom:1px solid #eee;text-align:${align(c)}">${fmtVal(v, c)}</td>`
            }).join('') +
            `</tr>`
          ).join('')
          outputHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8">
            <title>${esc(title)}</title></head><body style="font-family:Arial,sans-serif">
            <h2 style="color:#0747bd;margin-bottom:16px">${esc(title)}</h2>
            <p style="font-size:12px;color:#666;margin-bottom:12px">${rows.length} records · Generated ${new Date().toLocaleString()}</p>
            <table cellspacing="0" style="border-collapse:collapse;width:100%;font-size:12px">
              <thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody>
            </table></body></html>`
        }

        if (format === 'XML') {
          const esc2 = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
          const xmlRows = rows.map(r =>
            `  <row>${Object.entries(r).map(([k,v]) => `<${k}>${esc2(v)}</${k}>`).join('')}</row>`
          ).join('\n')
          outputText = `<?xml version="1.0" encoding="UTF-8"?>\n<report name="${esc2(rname)}">\n${xmlRows}\n</report>`
          attachments.push({ filename: rname + '.xml', content: Buffer.from(outputText).toString('base64'), encoding: 'base64', contentType: 'text/xml' })
        }

        if (format === 'CSV') {
          const keys = Object.keys(rows[0] || {})
          const csvHeader = keys.join(',')
          const csvBody = rows.map(r => keys.map(k => {
            const v = String(r[k] ?? '')
            return v.includes(',') || v.includes('"') ? `"${v.replace(/"/g, '""')}"` : v
          }).join(',')).join('\n')
          outputText = csvHeader + '\n' + csvBody
          attachments.push({ filename: rname + '.csv', content: Buffer.from(outputText).toString('base64'), encoding: 'base64', contentType: 'text/csv' })
        }

        if (format === 'PDF') {
          // Call FastReport/report server if available
          const reportServer = process.env.REPORT_SERVER || 'http://127.0.0.1:5000'
          try {
            const pdfRes = await fetch(`${reportServer}/api/report`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ report: rname, appname: app, screen: '', recordid: '', param: JSON.stringify(params) })
            })
            const pdfJson = await pdfRes.json()
            if (pdfJson.success) {
              attachments.push({
                filename: rname + '.pdf',
                content:  pdfJson.data,
                encoding: 'base64',
                contentType: 'application/pdf',
              })
            }
          } catch (pdfErr) {
            console.warn('[scheduler report] PDF server:', pdfErr.message)
          }
        }

        // ── Send email if configured ──────────────────────────────────────────
        if (cfg.emailTo) {
          const pluginHost = require('../services/plugins/host')
          const pool = getAppPool(app)

          // htmlMode: 'inline' (default) = table in body, 'attach' = table as .html attachment
          const htmlMode = cfg.htmlMode || 'inline'

          // Build full email HTML body
          const customHeader = cfg.emailHtml ? `${cfg.emailHtml}
<hr style="margin:16px 0;border:none;border-top:1px solid #eee">` : ''
          let finalHtml = null
          let finalText = cfg.emailText || null

          if (htmlMode === 'inline') {
            // Report table inline in mail body
            finalHtml = outputHtml
              ? outputHtml.replace('<body ', `<body `)
                  .replace(/<body[^>]*>/, match => match + customHeader)
              : `<html><body>${customHeader}<p>${rows.length} rows</p></body></html>`
          } else {
            // Report as .html attachment — body is just the custom HTML or a brief note
            finalHtml = customHeader ||
              `<html><body><p>Please find the report <strong>${title}</strong> attached (${rows.length} rows).</p></body></html>`
            attachments.push({
              filename: rname + '.html',
              content:  Buffer.from(outputHtml || '').toString('base64'),
              encoding: 'base64',
              contentType: 'text/html',
            })
          }

          const mailParam = {
            to:      cfg.emailTo,
            cc:      cfg.emailCc || undefined,
            subject: cfg.emailSubject || `Report: ${title} - ${new Date().toLocaleDateString()}`,
            html:    finalHtml,
            text:    finalText || undefined,
            attachments: attachments.length ? attachments : undefined,
          }
          const mailRes = await pluginHost.execute('com.css.mail', 'MAIL.SEND', mailParam, { app, pool })
          if (!mailRes.status) throw new Error('Mail failed: ' + mailRes.message)
          const accepted = mailRes.data?.[0]?.accepted || []
          const rejected = mailRes.data?.[0]?.rejected || []
          const invalid  = mailRes.data?.[0]?.invalid  || []
          message = `Report "${rname}" — ${rows.length} rows — Sent: ${accepted.join(', ')}` +
            (rejected.length ? ` | Rejected: ${rejected.join(', ')}` : '') +
            (invalid.length  ? ` | Invalid (skipped): ${invalid.join(', ')}` : '')
        } else {
          message = `Report "${rname}" — ${rows.length} rows — Format: ${format}`
        }
        break
      }

      case 'refresh': {
        // Push refresh command to all open css-app clients for this app
        broadcastToApp(app, {
          type:   'scheduler_refresh',
          target: cfg.target || 'Page',  // 'Page' or 'Data'
          form:   cfg.form   || null,     // optional: only refresh specific form
        })
        message = `Refresh ${cfg.target || 'Page'} pushed`
        break
      }

      default:
        throw new Error('Unknown job type: ' + schedule.job_type)
    }

  } catch (err) {
    status  = 'error'
    message = err.message || String(err)
    console.error(`[scheduler] job "${schedule.name}" failed:`, message)
  }

  const duration = Date.now() - start

  // Persist run state to PostgreSQL (app schema)
  try {
    const nextRun = calcNextRun(schedule.cron_expr)
    await updateRunState(schedule.schedule_id, schedule.app, {
      last_run:     new Date().toISOString(),
      last_status:  status,
      last_message: message,
      next_run:     nextRun.toISOString(),
    })
    await appendLog(schedule.app, { schedule_id: schedule.schedule_id, status, message, duration_ms: duration })
  } catch(e) { console.warn('[scheduler] save state:', e.message) }

  return { status, message, duration }
}

// ── Scheduler tick — runs every 60s ──────────────────────────────────────────
let _tickInterval = null

async function tick() {
  try {
    const due = await getDueSchedules()
    for (const schedule of due) {
      runJob(schedule).catch(e => console.error('[scheduler] runJob error:', e.message))
    }
  } catch (e) {
    console.warn('[scheduler] tick error:', e.message)
  }
}

async function startScheduler(appPoolFn, wsBroadcastFn) {
  setAppPool(appPoolFn)
  if (wsBroadcastFn) setWsBroadcast(wsBroadcastFn)

  // Init tables for all registered apps at boot so getDueSchedules works immediately
  try {
    const fs2   = require('fs')
    const path2 = require('path')
    const dbJson = path2.join(process.env.APP_ROOT || process.cwd(), 'data/databases.json')
    if (fs2.existsSync(dbJson)) {
      const { display } = JSON.parse(fs2.readFileSync(dbJson, 'utf8'))
      const appNames = (display || []).map(d => d.lable).filter(Boolean)
      for (const appName of appNames) {
        await ensureTablesForApp(appName).catch(e =>
          console.warn(`[scheduler] ensureTables for "${appName}":`, e.message)
        )
      }
      console.log(`[scheduler] tables ready for ${appNames.length} app(s):`, appNames.join(', '))
    }
  } catch(e) {
    console.warn('[scheduler] boot table init:', e.message)
  }

  if (_tickInterval) clearInterval(_tickInterval)
  _tickInterval = setInterval(tick, 60_000)
  console.log('[scheduler] started — tick every 60s, storage: PostgreSQL per-app schema')
  tick() // immediate first tick
}

function stopScheduler() {
  if (_tickInterval) { clearInterval(_tickInterval); _tickInterval = null }
}

// ── resolveNamedParams — convert :name params to $1,$2 positional ────────────
// Accepts params as object {name: value} or plain array (pass-through).
// Handles repeated :name references — same name → same $N index.
function resolveNamedParams(sql, params) {
  if (Array.isArray(params)) return { sql, values: params }
  if (!params || typeof params !== 'object') return { sql, values: [] }
  const values = []
  const nameToIdx = {}
  const psql = sql.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
    if (!(name in nameToIdx)) {
      values.push(params[name] ?? null)
      nameToIdx[name] = values.length
    }
    return '$' + nameToIdx[name]
  })
  return { sql: psql, values }
}

// ── resolveTpl — template engine for scheduler jobs ─────────────────────────
// Supports:
//   {colname}         — value from current row (or first row)
//   {result[N].col}   — value from row N (0-based) across all query rows
//   {result[N][col]}  — bracket notation alias
function resolveTpl(template, currentRow, allRows) {
  if (!template) return template || ''
  let s = String(template)
  // Replace {result[N].colname} and {result[N][colname]}
  s = s.replace(/\{result\[(\d+)\][\.\[]([a-zA-Z_][a-zA-Z0-9_]*)[\]?]\}/g, (_, idx, col) => {
    const row = allRows[parseInt(idx)]
    if (!row) return ''
    return row[col] != null ? String(row[col]) : ''
  })
  // Replace {colname} from current row
  if (currentRow) {
    for (const [k, v] of Object.entries(currentRow)) {
      s = s.replace(new RegExp(`\{${k}\}`, 'gi'), v != null ? String(v) : '')
    }
  }
  return s
}

// ── Auth middleware (admin only) ──────────────────────────────────────────────
const { authenticate, requireSuperAdmin } = require('../middleware/auth')
router.use(authenticate, requireSuperAdmin)

// ── CRUD routes (PostgreSQL storage) ─────────────────────────────────────────

// GET /api/scheduler — list all schedules
router.get('/', async (req, res) => {
  try {
    // If app param provided, ensure that app's tables exist and fetch only that app
    const appFilter = req.query.app
    if (appFilter) {
      await ensureTablesForApp(appFilter)
      const list = await readSchedulesForApp(appFilter)
      return res.json({ status: true, data: list })
    }
    const list = await readSchedules()
    res.json({ status: true, data: list })
  } catch (e) { res.status(500).json({ status: false, message: e.message }) }
})

// GET /api/scheduler/:id — single schedule
router.get('/:id', async (req, res) => {
  const id = parseInt(req.params.id)
  const app = req.query.app || null
  if (app) await ensureTablesForApp(app)
  const s = await getScheduleById(id, app)
  if (!s) return res.status(404).json({ message: 'Not found' })
  res.json({ status: true, data: s })
})

// POST /api/scheduler — create
router.post('/', async (req, res) => {
  const { name, app, job_type, cron_expr, config = {}, enabled = true } = req.body
  if (!name || !app || !job_type || !cron_expr)
    return res.status(400).json({ message: 'name, app, job_type, cron_expr required' })
  try {
    const record = await createSchedule({
      name, app, job_type, cron_expr, config, enabled,
      next_run: calcNextRun(cron_expr).toISOString(),
    })
    res.json({ status: true, data: record })
  } catch (e) { res.status(500).json({ status: false, message: e.message }) }
})

// PUT /api/scheduler/:id — update
router.put('/:id', async (req, res) => {
  const id = parseInt(req.params.id)
  const { name, app, job_type, cron_expr, config, enabled } = req.body
  try {
    const updated = await updateSchedule(id, {
      name, app, job_type, cron_expr,
      config: config || {}, enabled: enabled ?? true,
      next_run: calcNextRun(cron_expr).toISOString(),
    })
    if (!updated) return res.status(404).json({ message: 'Not found' })
    res.json({ status: true, data: updated })
  } catch (e) { res.status(500).json({ status: false, message: e.message }) }
})

// DELETE /api/scheduler/:id
router.delete('/:id', async (req, res) => {
  const id = parseInt(req.params.id)
  try {
    const { app: delApp } = req.body
    if (!delApp) return res.status(400).json({ message: 'app required' })
    await deleteSchedule(id, delApp)
    res.json({ status: true })
  } catch (e) { res.status(500).json({ status: false, message: e.message }) }
})

// POST /api/scheduler/:id/run — manual run
router.post('/:id/run', async (req, res) => {
  const id = parseInt(req.params.id)
  const runApp = req.body?.app || null
  if (runApp) await ensureTablesForApp(runApp)
  const s = await getScheduleById(id, runApp)
  if (!s) return res.status(404).json({ message: 'Not found' })
  try {
    const result = await runJob(s)
    res.json({ status: true, ...result })
  } catch (e) { res.status(500).json({ status: false, message: e.message }) }
})

// POST /api/scheduler/:id/toggle — enable/disable
router.post('/:id/toggle', async (req, res) => {
  const id = parseInt(req.params.id)
  try {
    const { app: togApp } = req.body
    if (!togApp) return res.status(400).json({ message: 'app required' })
    const updated = await toggleSchedule(id, togApp)
    if (!updated) return res.status(404).json({ message: 'Not found' })
    res.json({ status: true, data: updated })
  } catch (e) { res.status(500).json({ status: false, message: e.message }) }
})

// GET /api/scheduler/:id/logs — run history
router.get('/:id/logs', async (req, res) => {
  const id = parseInt(req.params.id)
  try {
    const logsApp = req.query.app || null
    if (!logsApp) return res.status(400).json({ message: 'app query param required' })
    const logs = await getLogsForSchedule(logsApp, id, 50)
    res.json({ status: true, data: logs })
  } catch (e) { res.status(500).json({ status: false, message: e.message }) }
})

module.exports = { router, startScheduler, stopScheduler }