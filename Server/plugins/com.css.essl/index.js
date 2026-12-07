/**
 * plugins/com.css.essl/index.js
 *
 * CSS V3 ESSL Biometric Plugin
 * ────────────────────────────
 * Downloads and stores attendance punch logs from ESSL / ZKTeco biometric
 * devices. Supports three modes:
 *
 *   1. TCP Pull  — connects directly to a device over the LAN (ZKTeco protocol)
 *   2. TCP Push  — starts a listener; devices push logs to the server in real-time
 *   3. File Upload — parse ESSL offline export files (DAT / CSV / TXT, base64)
 *
 * Invoked via:
 *   POST /api/plugins/<app>/com.css.essl/execute
 *   { "action": "ESSL.PULL", "param": { "device_id": "D001", ... } }
 *
 * Actions:
 *   ESSL.INIT_DB        — create essl_devices + essl_attendance tables
 *   ESSL.DEVICE_ADD     — register a biometric device
 *   ESSL.DEVICE_LIST    — list all registered devices
 *   ESSL.DEVICE_DELETE  — remove a device
 *   ESSL.PULL           — pull logs from one device (TCP)
 *   ESSL.PULL_ALL       — pull from all registered devices
 *   ESSL.UPLOAD         — parse and import a DAT/CSV/TXT file (base64 or plain)
 *   ESSL.SYNC_USERS     — map device user IDs to your employee master table
 *   ESSL.ATTENDANCE     — query stored punch records
 *   ESSL.SUMMARY        — first-in/last-out daily summary per employee
 *   ESSL.DELETE_LOGS    — remove raw logs for a date/device range
 *   ESSL.START_LISTENER — start a TCP push listener (devices → server)
 *   ESSL.STOP_LISTENER  — stop the TCP push listener
 */

'use strict';

const path = require('path');
const net  = require('net');
const { pullFromDevice, parseFileContent } = require('./essl');

// ── DB table definitions ─────────────────────────────────────────────────────

const INIT_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS essl_devices (
    device_id   VARCHAR(50)  PRIMARY KEY,
    name        VARCHAR(100) NOT NULL,
    location    VARCHAR(100),
    ip          VARCHAR(50),
    port        INTEGER      DEFAULT 4370,
    comm_key    INTEGER      DEFAULT 0,
    pull_mode   BOOLEAN      DEFAULT FALSE,
    last_pulled TIMESTAMPTZ,
    last_count  INTEGER      DEFAULT 0,
    created_on  TIMESTAMPTZ  DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS essl_attendance (
    id          BIGSERIAL    PRIMARY KEY,
    device_id   VARCHAR(50),
    user_id     VARCHAR(50)  NOT NULL,
    punch_time  TIMESTAMP    NOT NULL,
    punch_type  SMALLINT     DEFAULT 0,
    verify_mode SMALLINT     DEFAULT 0,
    emp_code    VARCHAR(50),
    synced_on   TIMESTAMP    DEFAULT NOW(),
    punchdate   DATE,
    punchtime   VARCHAR(8),
    UNIQUE (device_id, user_id, punch_time)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_essl_att_uid   ON essl_attendance (user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_essl_att_ptime ON essl_attendance (punch_time)`,
  `CREATE INDEX IF NOT EXISTS idx_essl_att_dev   ON essl_attendance (device_id)`,
  `CREATE INDEX IF NOT EXISTS idx_essl_att_pd    ON essl_attendance (punchdate)`,
  // Migration: add punchdate/punchtime to existing tables
  `ALTER TABLE essl_attendance ADD COLUMN IF NOT EXISTS punchdate DATE`,
  `ALTER TABLE essl_attendance ADD COLUMN IF NOT EXISTS punchtime VARCHAR(8)`,
  // device settings from the admin screen (comm type, model, timeout, status, remarks) as JSON
  `ALTER TABLE essl_devices ADD COLUMN IF NOT EXISTS remarks TEXT`,
];

// punch_time is stored as UTC (TIMESTAMP without zone); punchdate / punchtime hold the IST date / time.
// IST punch date — punchdate, or worked out from punch_time for rows saved before punchdate existed.
const IST_DATE = (a = '') => `COALESCE(${a}punchdate, ((${a}punch_time AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date)`;
const IST_TS   = (a = '') => `((${a}punch_time AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')`;
// Pull date range as IST day bounds: from 00:00:00 IST to 23:59:59.999 IST
function filterByIstDates(records, fromDate, toDate) {
  let out = records;
  const ok = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '').slice(0, 10));
  if (fromDate && ok(fromDate)) { const from = new Date(`${String(fromDate).slice(0, 10)}T00:00:00+05:30`); out = out.filter(r => new Date(r.punch_time) >= from); }
  if (toDate && ok(toDate))     { const to = new Date(`${String(toDate).slice(0, 10)}T23:59:59.999+05:30`); out = out.filter(r => new Date(r.punch_time) <= to); }
  return out;
}
// remarks JSON of a device → its settings
function devSettings(dev) {
  try { const j = JSON.parse(dev?.remarks || '{}'); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}

// ── Helper: resolve appQuery ──────────────────────────────────────────────────

function getAppQuery() {
  try {
    return require(path.join(__dirname, '../../src/routes/appUsers')).appQuery;
  } catch {
    return null;
  }
}

// ── TCP push listener state ──────────────────────────────────────────────────
// app → net.Server (one listener per app, shared across all devices of that app)
const listeners = new Map();

// ── Main plugin class ─────────────────────────────────────────────────────────

class EsslPlugin {
  constructor(injection) {
    this.injection = injection || {};
  }

  id          = 'com.css.essl';
  name        = 'essl-biometric';
  title       = 'ESSL Biometric';
  description = 'Download and sync attendance logs from ESSL biometric devices';
  type        = 'in-build';
  version     = '1.0.0';
  isRegRequired = false;

  install()   {}
  uninstall() {}
  start()     {}
  stop() {
    // Stop all listeners on shutdown
    for (const [app, server] of listeners) {
      try { server.close(); } catch { /* ignore */ }
      console.log(`[essl] listener stopped for app: ${app}`);
    }
    listeners.clear();
  }

  // ── Core query helper ────────────────────────────────────────────────────────
  _query(ctx, app) {
    const appQuery = getAppQuery();
    if (appQuery) return (sql, vals = []) => appQuery(app, sql, vals);
    const pool = ctx.pool || (ctx.getPool ? ctx.getPool(app) : null);
    if (!pool) throw new Error('No database pool available');
    return (sql, vals = []) => pool.query(sql, vals);
  }

  // ── Store records — upsert on (device_id, user_id, punch_time) ──────────────
  async _storeRecords(query, deviceId, records) {
    if (!records || records.length === 0) return 0;
    let inserted = 0;
    const BATCH = 200;
    for (let i = 0; i < records.length; i += BATCH) {
      const chunk = records.slice(i, i + BATCH);
      const values = [];
      const placeholders = chunk.map((r, idx) => {
        const base = idx * 7;
        // punch_time is now correct UTC (device IST - 5:30)
        // punchdate/punchtime = IST = UTC + 5:30
        const pt  = new Date(r.punch_time);
        const ist = new Date(pt.getTime() + (5.5 * 60 * 60 * 1000));
        const punchdate = ist.toISOString().slice(0, 10);   // 'YYYY-MM-DD' IST
        const punchtime = ist.toISOString().slice(11, 19);  // 'HH:MM:SS'   IST
        values.push(
          deviceId,
          r.user_id,
          r.punch_time,                                             // TIMESTAMPTZ (UTC)
          r.punch_type  || 0,
          r.verify_mode || 0,
          punchdate,
          punchtime,
        );
        return `($${base+1}, $${base+2}, $${base+3}, $${base+4}, $${base+5}, $${base+6}, $${base+7})`;
      }).join(', ');
      // A row already stored gets the Punch / Verify of this download (rows saved before the record-layout
      // fix had the verify mode as punch_type); only new rows are counted (xmax = 0 → inserted).
      const sql = `
        INSERT INTO essl_attendance (device_id, user_id, punch_time, punch_type, verify_mode, punchdate, punchtime)
        VALUES ${placeholders}
        ON CONFLICT (device_id, user_id, punch_time) DO UPDATE
          SET punch_type = EXCLUDED.punch_type, verify_mode = EXCLUDED.verify_mode
          WHERE (essl_attendance.punch_type, essl_attendance.verify_mode) IS DISTINCT FROM (EXCLUDED.punch_type, EXCLUDED.verify_mode)
        RETURNING (xmax = 0) AS ins`;
      const res = await query(sql, values);
      inserted += (res.rows || []).filter(r => r.ins === true || r.ins === 't' || r.INS === 1).length;
    }
    return inserted;
  }

  // ── Execute dispatcher ────────────────────────────────────────────────────────
  async execute(action, param = {}, ctx = {}) {
    const a   = String(action || '').toUpperCase();
    const app = ctx.app || param.app;
    if (!app) return { status: false, message: 'No application context' };

    const query = this._query(ctx, app);

    try {

      // ── INIT_DB ────────────────────────────────────────────────────────────
      if (a === 'ESSL.INIT_DB') {
        for (const sql of INIT_TABLES_SQL) {
          await query(sql).catch(e => console.warn('[essl] init:', e.message));
        }
        return { status: true, message: 'ESSL tables ready (essl_devices, essl_attendance)' };
      }

      // ── DEVICE_ADD ────────────────────────────────────────────────────────
      if (a === 'ESSL.DEVICE_ADD') {
        const { device_id, name, location = '', ip = '', port = 4370, comm_key = 0, pull_mode = false } = param;
        if (!device_id || !name) return { status: false, message: 'device_id and name are required' };
        await query(`ALTER TABLE essl_devices ADD COLUMN IF NOT EXISTS remarks TEXT`).catch(() => {});
        // remarks: the admin screen's other settings as JSON (comm_type, model, timeout, status, remarks)
        const remarks = param.remarks == null ? null : (typeof param.remarks === 'string' ? param.remarks : JSON.stringify(param.remarks));
        await query(
          `INSERT INTO essl_devices (device_id, name, location, ip, port, comm_key, pull_mode, remarks)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (device_id) DO UPDATE
             SET name=$2, location=$3, ip=$4, port=$5, comm_key=$6, pull_mode=$7, remarks=COALESCE($8, essl_devices.remarks)`,
          [device_id, name, location, ip, parseInt(port, 10) || 4370, parseInt(comm_key, 10) || 0, !!pull_mode, remarks]
        );
        return { status: true, message: `Device "${name}" (${device_id}) registered` };
      }

      // ── DEVICE_LIST ───────────────────────────────────────────────────────
      if (a === 'ESSL.DEVICE_LIST') {
        const { rows } = await query(`SELECT * FROM essl_devices ORDER BY name`);
        // settings saved in remarks come back as fields (comm_type, model, timeout, status, remarks text)
        const data = rows.map(r => {
          const s = devSettings(r);
          return { ...r, comm_type: s.comm_type, model: s.model, timeout: s.timeout, status: s.status, remarks: s.remarks ?? '' };
        });
        return { status: true, data };
      }

      // ── DEVICE_DELETE ─────────────────────────────────────────────────────
      if (a === 'ESSL.DEVICE_DELETE') {
        const { device_id } = param;
        if (!device_id) return { status: false, message: 'device_id required' };
        await query(`DELETE FROM essl_devices WHERE device_id=$1`, [device_id]);
        return { status: true, message: `Device ${device_id} removed` };
      }

      // ── PULL (single device) ──────────────────────────────────────────────
      if (a === 'ESSL.PULL') {
        const { device_id } = param;
        if (!device_id) return { status: false, message: 'device_id required' };

        const { rows: devs } = await query(
          `SELECT * FROM essl_devices WHERE device_id=$1`, [device_id]);
        if (!devs.length) return { status: false, message: `Device ${device_id} not found` };

        const dev = devs[0];
        if (!dev.ip) return { status: false, message: `Device ${device_id} has no IP configured` };

        console.log(`[essl] pulling from device ${device_id} (${dev.ip}:${dev.port})`);

        let records;
        try {
          records = await pullFromDevice({
            ip:      dev.ip,
            port:    dev.port,
            commKey: dev.comm_key,
            timeout: devSettings(dev).timeout,
          });
        } catch (e) {
          return { status: false, message: `Device connection failed: ${e.message}` };
        }

        // Filter by date (IST days) if provided
        const filtered = filterByIstDates(records, param.from_date, param.to_date);

        const inserted = await this._storeRecords(query, device_id, filtered);

        // Update last_pulled on device
        await query(
          `UPDATE essl_devices SET last_pulled=NOW(), last_count=$1 WHERE device_id=$2`,
          [inserted, device_id]
        );

        return {
          status:   true,
          message:  `Pulled ${records.length} records from ${dev.name}; ${inserted} new records saved`,
          data:     { device_id, total: records.length, inserted },
        };
      }

      // ── PULL_ALL ──────────────────────────────────────────────────────────
      if (a === 'ESSL.PULL_ALL') {
        const { rows: devs } = await query(
          `SELECT * FROM essl_devices WHERE ip IS NOT NULL AND ip != ''`
        );
        if (!devs.length) return { status: true, message: 'No pull-mode devices configured', data: [] };

        const results = [];
        for (const dev of devs) {
          try {
            let records = await pullFromDevice({ ip: dev.ip, port: dev.port, commKey: dev.comm_key, timeout: devSettings(dev).timeout });
            records = filterByIstDates(records, param.from_date, param.to_date);
            const inserted = await this._storeRecords(query, dev.device_id, records);
            await query(
              `UPDATE essl_devices SET last_pulled=NOW(), last_count=$1 WHERE device_id=$2`,
              [inserted, dev.device_id]
            );
            results.push({ device_id: dev.device_id, name: dev.name, total: records.length, inserted, status: 'ok' });
            console.log(`[essl] pull_all: ${dev.device_id} → ${inserted} new records`);
          } catch (e) {
            results.push({ device_id: dev.device_id, name: dev.name, status: 'error', message: e.message });
            console.warn(`[essl] pull_all: ${dev.device_id} failed: ${e.message}`);
          }
        }
        // every device failed → not a success (the scheduler / screen show the reason)
        const failed = results.filter(r => r.status === 'error');
        const why = failed.map(r => `${r.device_id}: ${r.message}`).join('; ');
        if (failed.length === results.length) {
          return { status: false, data: results, message: `Could not pull from ${failed.length === 1 ? 'the device' : `any of ${failed.length} devices`} — ${why}` };
        }
        return { status: true, data: results,
          message: `Pulled from ${results.length - failed.length} of ${results.length} device(s)` + (failed.length ? ` — failed: ${why}` : '') };
      }

      // ── UPLOAD (file import) ───────────────────────────────────────────────
      if (a === 'ESSL.UPLOAD') {
        const { device_id = 'UPLOAD', content, filename = '' } = param;
        if (!content) return { status: false, message: 'content is required (base64 or plain text)' };

        // Detect base64 and decode
        let text;
        const isBase64 = /^[A-Za-z0-9+/]+=*$/.test(content.replace(/\s/g, '')) && content.length > 100;
        if (isBase64) {
          try {
            text = Buffer.from(content, 'base64').toString('utf-8');
          } catch {
            text = content;
          }
        } else {
          text = content;
        }

        const records = parseFileContent(text);
        if (!records.length) {
          return { status: false, message: 'No valid records parsed from file. Check format (DAT/CSV/TXT).' };
        }

        const inserted = await this._storeRecords(query, device_id, records);
        return {
          status:  true,
          message: `File "${filename}" parsed: ${records.length} records, ${inserted} new saved`,
          data:    { device_id, total: records.length, inserted },
        };
      }

      // ── SYNC_USERS ────────────────────────────────────────────────────────
      if (a === 'ESSL.SYNC_USERS') {
        const {
          emp_table   = 'employees',
          emp_id_col  = 'emp_code',
          emp_name_col = 'emp_name',
        } = param;
        // Update emp_code on attendance rows by matching user_id = emp_code from employee table
        const sql = `
          UPDATE essl_attendance ea
          SET emp_code = e.${emp_id_col}
          FROM ${emp_table} e
          WHERE TRIM(ea.user_id) = TRIM(e.${emp_id_col}::TEXT)
            AND ea.emp_code IS NULL`;
        const res = await query(sql);
        return { status: true, message: `Synced ${res.rowCount || 0} attendance rows to employee master` };
      }

      // ── ATTENDANCE (raw punch query) ──────────────────────────────────────
      if (a === 'ESSL.ATTENDANCE') {
        const { from_date, to_date, emp_id = '', device_id = '', page = 1, page_size = 500 } = param;
        const conditions = [];
        const values     = [];

        // a. — the query joins essl_devices (which has device_id too); dates are IST punch dates
        if (from_date) { values.push(from_date); conditions.push(`${IST_DATE('a.')} >= $${values.length}::date`); }
        if (to_date)   { values.push(to_date);   conditions.push(`${IST_DATE('a.')} <= $${values.length}::date`); }
        if (emp_id)    { values.push(emp_id);     conditions.push(`(a.user_id=$${values.length} OR a.emp_code=$${values.length})`); }
        if (device_id) { values.push(device_id);  conditions.push(`a.device_id=$${values.length}`); }

        const where  = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const offset = (parseInt(page, 10) - 1) * parseInt(page_size, 10);
        values.push(parseInt(page_size, 10), offset);

        const { rows } = await query(
          `SELECT a.*, ${IST_DATE('a.')}::text AS punchdate, d.name AS device_name
           FROM essl_attendance a
           LEFT JOIN essl_devices d ON d.device_id = a.device_id
           ${where}
           ORDER BY a.punch_time DESC
           LIMIT $${values.length - 1} OFFSET $${values.length}`,
          values
        );

        // Total count
        const countVals = values.slice(0, -2);
        const { rows: cnt } = await query(
          `SELECT COUNT(*) AS total FROM essl_attendance a ${where}`, countVals);

        return {
          status: true,
          data:   rows,
          total:  parseInt(cnt[0]?.total || '0', 10),
          page:   parseInt(page, 10),
          page_size: parseInt(page_size, 10),
        };
      }

      // ── SUMMARY (first-in / last-out per employee per day) ────────────────
      if (a === 'ESSL.SUMMARY') {
        const { from_date, to_date, emp_id = '', device_id = '' } = param;
        const conditions = [];
        const values     = [];
        // a punch this close to the previous punch is a repeat (same person pressing again)
        const dupSec = Math.max(0, Number(param.dup_minutes ?? 2) || 0) * 60;

        // IST days: a punch at 02:00 IST belongs to that day (not the day before, as UTC dates gave)
        if (from_date) { values.push(from_date); conditions.push(`${IST_DATE()} >= $${values.length}::date`); }
        if (to_date)   { values.push(to_date);   conditions.push(`${IST_DATE()} <= $${values.length}::date`); }
        if (emp_id)    { values.push(emp_id);     conditions.push(`(user_id=$${values.length} OR emp_code=$${values.length})`); }
        if (device_id) { values.push(device_id);  conditions.push(`device_id=$${values.length}`); }

        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

        const { rows } = await query(`
          SELECT
            COALESCE(emp_code, user_id)       AS emp_id,
            ${IST_DATE()}::text              AS punch_date,
            to_char(MIN(${IST_TS()}), 'YYYY-MM-DD HH24:MI:SS') AS first_in,    -- IST
            to_char(MAX(${IST_TS()}), 'YYYY-MM-DD HH24:MI:SS') AS last_out,    -- IST
            COUNT(*)                          AS total_punches,
            ROUND(EXTRACT(EPOCH FROM (MAX(punch_time) - MIN(punch_time))) / 3600.0, 2) AS hours_present,
            STRING_AGG(device_id, ',' ORDER BY punch_time) AS devices,
            STRING_AGG(to_char(${IST_TS()}, 'HH24:MI:SS'), ',' ORDER BY punch_time) AS punch_times,  -- IST, every punch
            STRING_AGG(COALESCE(punch_type, -1)::text, ',' ORDER BY punch_time) AS punch_types
          FROM essl_attendance
          ${where}
          GROUP BY COALESCE(emp_code, user_id), ${IST_DATE()}
          ORDER BY punch_date DESC, emp_id
        `, values);

        // In/Out pairs per day, repeats (within dup_minutes of the previous punch) dropped:
        //  - 'status': every kept punch has a device In/Out state and the day has both kinds (0 Check-In, 3 Break-In, 4 OT-In = In;
        //    1 Check-Out, 2 Break-Out, 5 OT-Out = Out) → an In opens a pair (a 2nd In while open is ignored),
        //    an Out closes it (an Out with nothing open = pair with no In)
        //  - 'order': otherwise (state missing / unknown, or all In / all Out) → 1st→2nd, 3rd→4th, … ; an odd last punch has no Out
        const IN = new Set([0, 3, 4]), OUT = new Set([1, 2, 5]);
        const sec = t => { const [h, m, s] = String(t).split(':').map(Number); return h * 3600 + m * 60 + (s || 0); };
        const r2  = n => Math.round(n * 100) / 100;
        const hrs = s => r2(Math.round(s / 60) / 60);   // seconds → whole minutes → hours (8h 56m = 8.93)
        const data = rows.map(r => {
          const times = String(r.punch_times || '').split(',').filter(Boolean);
          const types = String(r.punch_types || '').split(',').map(Number);
          const punches = []; let last = null;
          times.forEach((t, i) => {
            const type = Number.isFinite(types[i]) ? types[i] : -1;
            const io   = IN.has(type) ? 'in' : OUT.has(type) ? 'out' : null;
            const dup  = last !== null && sec(t) - sec(last) < dupSec;
            punches.push({ t, type, io, dup });
            last = t;
          });
          const kept  = punches.filter(p => !p.dup);
          const mode  = kept.length && kept.every(p => p.io) && kept.some(p => p.io === 'in') && kept.some(p => p.io === 'out') ? 'status' : 'order';
          const pairs = [];
          if (mode === 'status') {
            let open = null;
            for (const p of kept) {
              if (p.io === 'in') { if (!open) open = { in: p.t, out: null }; continue; }
              if (open) { open.out = p.t; pairs.push(open); open = null; } else pairs.push({ in: null, out: p.t });
            }
            if (open) pairs.push(open);
          } else {
            for (let i = 0; i < kept.length; i += 2) pairs.push({ in: kept[i].t, out: kept[i + 1]?.t ?? null });
          }
          let worked = 0, brk = 0, prevOut = null;
          for (const p of pairs) {
            p.hours = p.in && p.out ? hrs(sec(p.out) - sec(p.in)) : 0;
            if (p.in && p.out) worked += sec(p.out) - sec(p.in);
            if (p.in && prevOut) brk += Math.max(0, sec(p.in) - sec(prevOut));
            prevOut = p.out || null;
          }
          return { ...r, punches, pairs, pair_mode: mode, valid_punches: kept.length, dup_count: punches.length - kept.length,
                   worked_hours: hrs(worked), break_hours: hrs(brk),
                   missing_out: pairs.some(p => p.in && !p.out), missing_in: pairs.some(p => !p.in && p.out) };
        });

        return { status: true, data };
      }

      // ── DELETE_LOGS ───────────────────────────────────────────────────────
      if (a === 'ESSL.DELETE_LOGS') {
        const { from_date, to_date, device_id = '' } = param;
        const conditions = [];
        const values     = [];

        if (from_date) { values.push(from_date); conditions.push(`${IST_DATE()} >= $${values.length}::date`); }
        if (to_date)   { values.push(to_date);   conditions.push(`${IST_DATE()} <= $${values.length}::date`); }
        if (device_id) { values.push(device_id);  conditions.push(`device_id = $${values.length}`); }

        if (!conditions.length) return { status: false, message: 'Provide at least from_date or device_id to avoid bulk delete' };

        const { rowCount } = await query(
          `DELETE FROM essl_attendance WHERE ${conditions.join(' AND ')}`, values);
        return { status: true, message: `Deleted ${rowCount} attendance records` };
      }

      // ── START_LISTENER ────────────────────────────────────────────────────
      // Starts a raw TCP server. ESSL devices configured in "push" mode will
      // connect and stream their attendance logs in the ZKTeco binary format.
      if (a === 'ESSL.START_LISTENER') {
        const listenPort = parseInt(param.port || 4370, 10);
        const key = `${app}:${listenPort}`;

        if (listeners.has(key)) {
          return { status: true, message: `Listener already running on port ${listenPort}` };
        }

        const plugin = this;  // capture for closure
        const server = net.createServer((socket) => {
          const remote = `${socket.remoteAddress}:${socket.remotePort}`;
          console.log(`[essl-listener] device connected: ${remote} → app:${app}`);

          const chunks = [];
          socket.on('data', (chunk) => chunks.push(chunk));

          socket.on('end', async () => {
            try {
              const { parseAttendanceBuffer } = require('./essl');
              const buf = Buffer.concat(chunks);
              if (buf.length < 8) return;

              // Strip framing to get raw attendance data
              // Push mode: device sends continuous DATA frames
              let attBuf = Buffer.alloc(0);
              let pos = 0;
              while (pos < buf.length - 8) {
                const tag = buf.readUInt16LE(pos);
                if (tag !== 0xFFBB) { pos++; continue; }
                const dataLen = buf.readUInt16LE(pos + 2);
                const cmd     = buf.readUInt16LE(pos + 4);
                if (cmd === 0x05DD && dataLen > 0) {   // DATA frame
                  attBuf = Buffer.concat([attBuf, buf.slice(pos + 8, pos + 8 + dataLen)]);
                }
                pos += 8 + dataLen;
              }

              if (attBuf.length === 0) return;

              const records  = parseAttendanceBuffer(attBuf);
              const deviceId = `PUSH_${socket.remoteAddress.replace(/\./g, '_')}`;
              const q        = plugin._query({}, app);
              const inserted = await plugin._storeRecords(q, deviceId, records);
              console.log(`[essl-listener] ${remote}: ${records.length} records, ${inserted} new`);
            } catch (e) {
              console.warn(`[essl-listener] parse error from ${remote}: ${e.message}`);
            }
          });

          socket.on('error', (e) => console.warn(`[essl-listener] socket error ${remote}: ${e.message}`));
        });

        server.listen(listenPort, () => {
          console.log(`[essl] TCP push listener started on port ${listenPort} for app: ${app}`);
        });

        server.on('error', (e) => {
          console.error(`[essl] listener error port ${listenPort}: ${e.message}`);
          listeners.delete(key);
        });

        listeners.set(key, server);
        return { status: true, message: `ESSL push listener started on TCP port ${listenPort}` };
      }

      // ── STOP_LISTENER ─────────────────────────────────────────────────────
      if (a === 'ESSL.STOP_LISTENER') {
        const listenPort = parseInt(param.port || 4370, 10);
        const key = `${app}:${listenPort}`;
        const server = listeners.get(key);
        if (!server) return { status: false, message: `No listener running on port ${listenPort}` };
        server.close();
        listeners.delete(key);
        return { status: true, message: `ESSL listener stopped on port ${listenPort}` };
      }

      return { status: false, message: `Unknown action: ${action}` };

    } catch (err) {
      console.error(`[essl] execute error (${action}):`, err.message);
      return { status: false, message: err.message };
    }
  }
}

module.exports = EsslPlugin;