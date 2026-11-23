/**
 * DPDP Audit Routes — Digital Personal Data Protection
 * Base: /api/dpdp/:app
 */
const express = require('express')
const router  = express.Router({ mergeParams: true })
const { appQuery } = require('./appUsers')
const { resolveDbType } = require('../services/db_router')
const { authenticate } = require('../middleware/auth')

// Every DPDP route reads or changes personal data — a logged-in user is required.
// (css-app / css-admin call these through the axios instance, which sends the Bearer token.)
router.use(authenticate)

// screen / field names are placed into SQL as quoted identifiers, so only plain names are accepted
const SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/

// DB-aware query helper
const q = (app, sql, params = []) => appQuery(app, sql, params)

// Build param placeholder ($N or :bN)
const ph = (dt, n) => dt === 'oracle' ? `:b${n}` : `$${n}`

// ── POST /log ──────────────────────────────────────────────────────────────────
router.post('/log', async (req, res, next) => {
  try {
    const { app } = req.params
    const dt = resolveDbType(app)
    const { event_type, screen, record_id, pii_fields, username, ip_address, purpose, outcome, extra } = req.body
    const vals = [
      event_type||'VIEW', String(screen||'').trim(), String(record_id||''),
      pii_fields ? JSON.stringify(pii_fields) : null,
      username||req.user?.username||'', ip_address||req.ip||'',
      purpose||'Form access', outcome||'SUCCESS',
      extra ? JSON.stringify(extra) : null,
    ]
    if (dt === 'oracle') {
      await q(app, `INSERT INTO dpdp_audit_log (event_type,screen,record_id,pii_fields,username,ip_address,purpose,outcome,extra)
        VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9)`, vals)
    } else {
      await q(app, `INSERT INTO dpdp_audit_log (event_type,screen,record_id,pii_fields,username,ip_address,purpose,outcome,extra)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, vals)
    }
    res.json({ status: true })
  } catch (err) { next(err) }
})

// ── GET /logs ──────────────────────────────────────────────────────────────────
router.get('/logs', async (req, res, next) => {
  try {
    const { app } = req.params
    const dt = resolveDbType(app)
    const { screen, username, event_type, from_date, to_date, record_id, limit = 500, offset = 0 } = req.query
    const where = ['1=1']
    const vals  = []
    let n = 1
    if (screen)     { where.push(`TRIM(screen) = ${ph(dt,n++)}`);  vals.push(String(screen).trim()) }
    if (username)   { where.push(`username LIKE ${ph(dt,n++)}`);   vals.push(`%${username}%`) }
    if (event_type) { where.push(`event_type = ${ph(dt,n++)}`);    vals.push(event_type) }
    if (record_id)  { where.push(`record_id = ${ph(dt,n++)}`);     vals.push(String(record_id)) }
    if (from_date)  { where.push(`logged_on >= ${ph(dt,n++)}`);    vals.push(from_date) }
    if (to_date)    { where.push(`logged_on <= ${ph(dt,n++)}`);    vals.push(to_date) }

    let sql
    if (dt === 'oracle') {
      sql = `SELECT * FROM (SELECT * FROM dpdp_audit_log WHERE ${where.join(' AND ')} ORDER BY logged_on DESC) WHERE ROWNUM <= ${ph(dt,n++)}`
      vals.push(Number(limit))
    } else {
      sql = `SELECT * FROM dpdp_audit_log WHERE ${where.join(' AND ')} ORDER BY logged_on DESC LIMIT ${ph(dt,n++)} OFFSET ${ph(dt,n++)}`
      vals.push(Number(limit), Number(offset))
    }
    const { rows } = await q(app, sql, vals)
    res.json({ status: true, logs: rows })
  } catch (err) { next(err) }
})

// ── GET /summary ───────────────────────────────────────────────────────────────
router.get('/summary', async (req, res, next) => {
  try {
    const { app } = req.params
    const dt = resolveDbType(app)
    const { from_date, to_date } = req.query

    // Build parameterised date filter to avoid SQL injection
    const dateVals = []
    const dateClauses = []
    let dn = 1
    if (from_date) { dateClauses.push(`logged_on >= ${ph(dt,dn++)}`); dateVals.push(from_date) }
    if (to_date)   { dateClauses.push(`logged_on <= ${ph(dt,dn++)}`); dateVals.push(to_date) }
    const dateWhere = dateClauses.length ? `WHERE ${dateClauses.join(' AND ')}` : ''

    const byType = await q(app, `SELECT event_type, COUNT(*) cnt FROM dpdp_audit_log ${dateWhere} GROUP BY event_type ORDER BY cnt DESC`, dateVals)
    const byUser = await q(app, `SELECT username, COUNT(*) cnt FROM dpdp_audit_log ${dateWhere} GROUP BY username ORDER BY cnt DESC${dt==='oracle'?' FETCH FIRST 10 ROWS ONLY':' LIMIT 10'}`, dateVals)

    let consents, requests
    if (dt === 'oracle') {
      consents = await q(app, `SELECT COUNT(*) total, SUM(CASE WHEN granted='T' THEN 1 ELSE 0 END) granted FROM dpdp_consent_log`)
      requests = await q(app, `SELECT status, COUNT(*) cnt FROM dpdp_data_requests GROUP BY status`)
    } else {
      consents = await q(app, `SELECT COUNT(*) total, COUNT(*) FILTER (WHERE granted) granted FROM dpdp_consent_log`)
      requests = await q(app, `SELECT status, COUNT(*) cnt FROM dpdp_data_requests GROUP BY status`)
    }
    res.json({
      status: true,
      byEventType: byType.rows, topUsers: byUser.rows,
      consents: consents.rows[0] || { total:0, granted:0 },
      requestsByStatus: requests.rows,
      serverConfig: {
        encryptionEnabled: !!(process.env.DB_ENCRYPT_KEY && process.env.DB_ENCRYPT_KEY.length >= 64),
        csrfEnforced:      process.env.CSRF_ENFORCE === 'true',
        jwtSecretStrong:   !!(process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32),
        nodeEnv:           process.env.NODE_ENV || 'development',
      },
    })
  } catch (err) { next(err) }
})

// ── POST /consent ──────────────────────────────────────────────────────────────
router.post('/consent', async (req, res, next) => {
  try {
    const { app } = req.params
    const dt = resolveDbType(app)
    const { record_id, screen, username, consent_for, granted, expires_on, notes } = req.body
    const grantedVal = dt === 'oracle' ? (granted ? 'T' : 'F') : !!granted

    if (dt === 'oracle') {
      await q(app, `INSERT INTO dpdp_consent_log (record_id,screen,username,consent_for,granted,expires_on,notes)
        VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7)`,
        [String(record_id||''), screen, username, consent_for, grantedVal, expires_on||null, notes||null])
      const r = await q(app, `SELECT id FROM dpdp_consent_log WHERE record_id=:b1 AND username=:b2 AND ROWNUM<=1 ORDER BY granted_on DESC`,
        [String(record_id||''), username])
      res.json({ status: true, id: r.rows[0]?.id || r.rows[0]?.ID })
    } else {
      const { rows } = await q(app, `INSERT INTO dpdp_consent_log (record_id,screen,username,consent_for,granted,expires_on,notes)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [String(record_id||''), screen, username, consent_for, grantedVal, expires_on||null, notes||null])
      res.json({ status: true, id: rows[0]?.id })
    }
  } catch (err) { next(err) }
})

// ── GET /consents ──────────────────────────────────────────────────────────────
router.get('/consents', async (req, res, next) => {
  try {
    const { app } = req.params
    const dt = resolveDbType(app)
    const { record_id, screen } = req.query
    const where = [], vals = []
    let n = 1
    if (record_id) { where.push(`record_id = ${ph(dt,n++)}`); vals.push(String(record_id)) }
    if (screen)    { where.push(`screen = ${ph(dt,n++)}`);    vals.push(screen) }
    const { rows } = await q(app,
      `SELECT * FROM dpdp_consent_log ${where.length ? 'WHERE '+where.join(' AND ') : ''} ORDER BY granted_on DESC`, vals)
    res.json({ status: true, consents: rows })
  } catch (err) { next(err) }
})

// ── POST /request ──────────────────────────────────────────────────────────────
router.post('/request', async (req, res, next) => {
  try {
    const { app } = req.params
    const dt = resolveDbType(app)
    const { request_type, requester, record_id, screen, notes } = req.body
    if (screen != null && screen !== '' && !SAFE_IDENT.test(String(screen)))
      return res.status(400).json({ status: false, error: 'Invalid screen name' })

    if (dt === 'oracle') {
      await q(app, `INSERT INTO dpdp_data_requests (request_type,requester,record_id,screen,notes)
        VALUES (:b1,:b2,:b3,:b4,:b5)`, [request_type, requester, String(record_id||''), screen, notes||null])
      const r = await q(app, `SELECT id FROM dpdp_data_requests WHERE requester=:b1 AND request_type=:b2 AND ROWNUM<=1 ORDER BY requested_on DESC`,
        [requester, request_type])
      res.json({ status: true, id: r.rows[0]?.id || r.rows[0]?.ID })
    } else {
      const { rows } = await q(app, `INSERT INTO dpdp_data_requests (request_type,requester,record_id,screen,notes)
        VALUES ($1,$2,$3,$4,$5) RETURNING id`, [request_type, requester, String(record_id||''), screen, notes||null])
      res.json({ status: true, id: rows[0]?.id })
    }
  } catch (err) { next(err) }
})

// ── GET /requests ──────────────────────────────────────────────────────────────
router.get('/requests', async (req, res, next) => {
  try {
    const { app } = req.params
    const dt = resolveDbType(app)
    const { status, requester, screen } = req.query
    const where = [], vals = []
    let n = 1
    if (status)    { where.push(`status = ${ph(dt,n++)}`);         vals.push(status) }
    if (requester) { where.push(`requester LIKE ${ph(dt,n++)}`);   vals.push(`%${requester}%`) }
    if (screen)    { where.push(`screen = ${ph(dt,n++)}`);         vals.push(screen) }
    const { rows } = await q(app,
      `SELECT * FROM dpdp_data_requests ${where.length ? 'WHERE '+where.join(' AND ') : ''} ORDER BY requested_on DESC`, vals)
    res.json({ status: true, requests: rows })
  } catch (err) { next(err) }
})

// ── PUT /requests/:id ──────────────────────────────────────────────────────────
router.put('/requests/:id', async (req, res, next) => {
  try {
    const { app, id } = req.params
    const dt = resolveDbType(app)
    const { status, handled_by, notes } = req.body
    const completed = (status === 'COMPLETED' || status === 'REJECTED')
      ? (dt === 'oracle' ? 'SYSDATE' : 'NOW()')
      : 'NULL'
    if (dt === 'oracle') {
      await q(app, `UPDATE dpdp_data_requests SET status=:b1, handled_by=:b2, notes=:b3, completed_on=${completed} WHERE id=:b4`,
        [status, handled_by||'', notes||'', Number(id)])
    } else {
      await q(app, `UPDATE dpdp_data_requests SET status=$1, handled_by=$2, notes=$3, completed_on=${completed} WHERE id=$4`,
        [status, handled_by||'', notes||'', Number(id)])
    }
    res.json({ status: true })
  } catch (err) { next(err) }
})

// ── DELETE /purge ──────────────────────────────────────────────────────────────
router.delete('/purge', async (req, res, next) => {
  try {
    const { app } = req.params
    const dt = resolveDbType(app)
    const retentionDays = parseInt(req.query.retention_days || '1825', 10)
    const cutoff = new Date()
    cutoff.setDate(cutoff.getDate() - retentionDays)

    let r1, r2
    if (dt === 'oracle') {
      r1 = await q(app, `DELETE FROM dpdp_audit_log WHERE logged_on < :b1`, [cutoff])
      r2 = await q(app, `DELETE FROM dpdp_consent_log WHERE granted_on < :b1`, [cutoff])
    } else {
      r1 = await q(app, `DELETE FROM dpdp_audit_log WHERE logged_on < $1`, [cutoff])
      r2 = await q(app, `DELETE FROM dpdp_consent_log WHERE granted_on < $1`, [cutoff])
    }
    res.json({ status: true, deleted: { audit_logs: r1.rowCount||0, consent_logs: r2.rowCount||0 }, cutoffDate: cutoff.toISOString().slice(0,10) })
  } catch (err) { next(err) }
})

// ── GET /report ────────────────────────────────────────────────────────────────
router.get('/report', async (req, res, next) => {
  try {
    const { app } = req.params
    const dt = resolveDbType(app)
    const { from_date, to_date } = req.query
    // Parameterised date filter to avoid SQL injection
    const rptVals = []
    const rptClauses = []
    let rn = 1
    if (from_date) { rptClauses.push(`logged_on >= ${ph(dt,rn++)}`); rptVals.push(from_date) }
    if (to_date)   { rptClauses.push(`logged_on <= ${ph(dt,rn++)}`); rptVals.push(to_date) }
    const dateFilter = rptClauses.length ? `WHERE ${rptClauses.join(' AND ')}` : ''

    const events = await q(app, `SELECT event_type, COUNT(*) cnt FROM dpdp_audit_log ${dateFilter} GROUP BY event_type ORDER BY cnt DESC`, rptVals)

    let users, consentStats
    if (dt === 'oracle') {
      users = await q(app, `SELECT username, COUNT(*) total_events FROM dpdp_audit_log ${dateFilter} GROUP BY username ORDER BY total_events DESC FETCH FIRST 20 ROWS ONLY`, rptVals)
      consentStats = await q(app, `SELECT COUNT(*) total, SUM(CASE WHEN granted='T' THEN 1 ELSE 0 END) granted, SUM(CASE WHEN granted='F' THEN 1 ELSE 0 END) revoked FROM dpdp_consent_log`)
    } else {
      users = await q(app, `SELECT username, COUNT(*) total_events,
        COUNT(*) FILTER (WHERE event_type='VIEW') views,
        COUNT(*) FILTER (WHERE event_type='EDIT') edits,
        COUNT(*) FILTER (WHERE event_type='EXPORT') exports
        FROM dpdp_audit_log ${dateFilter} GROUP BY username ORDER BY total_events DESC LIMIT 20`, rptVals)
      consentStats = await q(app, `SELECT COUNT(*) total, COUNT(*) FILTER (WHERE granted=true) granted, COUNT(*) FILTER (WHERE granted=false) revoked FROM dpdp_consent_log`)
    }
    const pendingReqs = await q(app, `SELECT request_type, status, COUNT(*) cnt FROM dpdp_data_requests GROUP BY request_type, status ORDER BY cnt DESC`)

    res.json({
      status: true, generatedAt: new Date().toISOString(),
      period: { from: from_date||'all time', to: to_date||'now' },
      eventSummary: events.rows, userActivity: users.rows,
      dataRequests: pendingReqs.rows, consentSummary: consentStats.rows[0]||{},
    })
  } catch (err) { next(err) }
})

// ── POST /requests/:id/erasure — Anonymize PII fields for ERASURE request ─────
// Replaces PII field values with '[ERASED]' and marks request COMPLETED
router.post('/requests/:id/erasure', async (req, res, next) => {
  try {
    const { app } = req.params
    const dt = resolveDbType(app)
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) return res.status(400).json({ status: false, error: 'Invalid request id' })

    // Load the data request
    const reqRow = dt === 'oracle'
      ? await q(app, `SELECT * FROM dpdp_data_requests WHERE id=:b1`, [id])
      : await q(app, `SELECT * FROM dpdp_data_requests WHERE id=$1`, [id])
    if (!reqRow.rows.length) return res.status(404).json({ status: false, error: 'Request not found' })
    const dr = reqRow.rows[0]
    if (dr.request_type !== 'ERASURE') return res.status(400).json({ status: false, error: 'Not an ERASURE request' })

    // Load form schema to find PII fields
    const { getSchemaFields } = require('./appUsers')
    const { decryptPII } = require('../services/piiEncryption')
    const screen = String(dr.screen || '').trim()
    const recordId = dr.record_id
    if (!SAFE_IDENT.test(screen))
      return res.status(400).json({ status: false, error: 'Invalid screen name on request' })

    let piiFieldNames = []
    try {
      const fields = await getSchemaFields(app, screen)
      piiFieldNames = fields.filter(f => f.isPII === true || f.isPII === 'true').map(f => f.name)
        .filter(n => SAFE_IDENT.test(String(n)))
    } catch (e) {
      return res.status(400).json({ status: false, error: `Schema not found for form: ${screen}` })
    }

    if (!piiFieldNames.length) {
      return res.json({ status: true, message: 'No PII fields to erase', erased: [] })
    }

    // Build UPDATE: set each PII field to '[ERASED]'
    const tableName = screen
    let updateSql, updateParams
    if (dt === 'oracle') {
      const setClauses = piiFieldNames.map((f, i) => `"${f}"=:b${i+1}`).join(', ')
      updateSql = `UPDATE "${tableName}" SET ${setClauses} WHERE "${tableName}id"=:b${piiFieldNames.length+1}`
      updateParams = [...piiFieldNames.map(() => '[ERASED]'), recordId]
    } else {
      const setClauses = piiFieldNames.map((f, i) => `"${f}"=$${i+1}`).join(', ')
      updateSql = `UPDATE "${tableName}" SET ${setClauses} WHERE "${tableName}id"=$${piiFieldNames.length+1}`
      updateParams = [...piiFieldNames.map(() => '[ERASED]'), recordId]
    }
    await q(app, updateSql, updateParams)

    // Mark request COMPLETED
    const handled = req.body.handled_by || 'system'
    if (dt === 'oracle') {
      await q(app, `UPDATE dpdp_data_requests SET status='COMPLETED',handled_by=:b1,completed_on=SYSDATE WHERE id=:b2`, [handled, id])
    } else {
      await q(app, `UPDATE dpdp_data_requests SET status='COMPLETED',handled_by=$1,completed_on=NOW() WHERE id=$2`, [handled, id])
    }

    // Audit log
    try {
      if (dt === 'oracle') {
        await q(app, `INSERT INTO dpdp_audit_log (action,field_name,record_id,screen,performed_by,logged_on)
          VALUES (:b1,:b2,:b3,:b4,:b5,SYSDATE)`,
          ['ERASURE', piiFieldNames.join(','), String(recordId), screen, handled])
      } else {
        await q(app, `INSERT INTO dpdp_audit_log (action,field_name,record_id,screen,performed_by)
          VALUES ($1,$2,$3,$4,$5)`,
          ['ERASURE', piiFieldNames.join(','), String(recordId), screen, handled])
      }
    } catch (_) {}

    res.json({ status: true, message: 'PII fields erased', erased: piiFieldNames, recordId })
  } catch (err) { next(err) }
})

// ── POST /requests/:id/portability — Export record data as JSON (PORTABILITY) ──
router.post('/requests/:id/portability', async (req, res, next) => {
  try {
    const { app } = req.params
    const dt = resolveDbType(app)
    const id = parseInt(req.params.id, 10)
    if (isNaN(id)) return res.status(400).json({ status: false, error: 'Invalid request id' })

    const reqRow = dt === 'oracle'
      ? await q(app, `SELECT * FROM dpdp_data_requests WHERE id=:b1`, [id])
      : await q(app, `SELECT * FROM dpdp_data_requests WHERE id=$1`, [id])
    if (!reqRow.rows.length) return res.status(404).json({ status: false, error: 'Request not found' })
    const dr = reqRow.rows[0]
    if (dr.request_type !== 'PORTABILITY') return res.status(400).json({ status: false, error: 'Not a PORTABILITY request' })

    const screen   = String(dr.screen || '').trim()
    const recordId = dr.record_id
    if (!SAFE_IDENT.test(screen))
      return res.status(400).json({ status: false, error: 'Invalid screen name on request' })

    // Load schema for PII field names + captions
    const { getSchemaFields } = require('./appUsers')
    const { decryptPII } = require('../services/piiEncryption')
    let schema = []
    try { schema = await getSchemaFields(app, screen) } catch (_) {}

    // Fetch the actual record
    const tableName = screen
    let row
    if (dt === 'oracle') {
      const r = await q(app, `SELECT * FROM "${tableName}" WHERE "${tableName}id"=:b1`, [recordId])
      row = r.rows[0]
    } else {
      const r = await q(app, `SELECT * FROM "${tableName}" WHERE "${tableName}id"=$1`, [recordId])
      row = r.rows[0]
    }
    if (!row) return res.status(404).json({ status: false, error: 'Record not found' })

    // Decrypt PII fields for export
    const piiSet = new Set(schema.filter(f => f.isPII === true || f.isPII === 'true').map(f => f.name.toLowerCase()))
    const exported = {}
    for (const [k, v] of Object.entries(row)) {
      exported[k] = piiSet.has(k.toLowerCase()) ? decryptPII(v) : v
    }

    // Mark request COMPLETED
    const handled = req.body.handled_by || 'system'
    if (dt === 'oracle') {
      await q(app, `UPDATE dpdp_data_requests SET status='COMPLETED',handled_by=:b1,completed_on=SYSDATE WHERE id=:b2`, [handled, id])
    } else {
      await q(app, `UPDATE dpdp_data_requests SET status='COMPLETED',handled_by=$1,completed_on=NOW() WHERE id=$2`, [handled, id])
    }

    // Audit log
    try {
      if (dt === 'oracle') {
        await q(app, `INSERT INTO dpdp_audit_log (action,field_name,record_id,screen,performed_by,logged_on)
          VALUES (:b1,:b2,:b3,:b4,:b5,SYSDATE)`,
          ['PORTABILITY_EXPORT', [...piiSet].join(','), String(recordId), screen, handled])
      } else {
        await q(app, `INSERT INTO dpdp_audit_log (action,field_name,record_id,screen,performed_by)
          VALUES ($1,$2,$3,$4,$5)`,
          ['PORTABILITY_EXPORT', [...piiSet].join(','), String(recordId), screen, handled])
      }
    } catch (_) {}

    // Return data for client to download as JSON file
    res.json({
      status: true,
      export: {
        generatedAt: new Date().toISOString(),
        app, screen, recordId,
        data: exported,
        piiFields: [...piiSet],
        note: 'Exported under DPDP Act 2023 — Data Portability Right (Section 16)'
      }
    })
  } catch (err) { next(err) }
})

module.exports = router