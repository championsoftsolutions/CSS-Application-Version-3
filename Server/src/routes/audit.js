// ── Audit Log routes ──────────────────────────────────────────────────────────
const express    = require('express')
const router     = express.Router()
const { appQuery } = require('./appUsers')
const { resolveDbType } = require('../services/db_router')

// ── POST /api/audit/:app/log ─────────────────────────────────────────────────
router.post('/:app/log', async (req, res) => {
  try {
    const app = req.params.app
    const dt  = resolveDbType(app)
    const { formname, username, recid, changes } = req.body
    if (!changes?.length) return res.json({ status: true })

    if (dt === 'oracle') {
      // Oracle: insert one row at a time with :bN binds
      for (const ch of changes) {
        await appQuery(app,
          `INSERT INTO cssauditlog (appname,formname,fieldname,fieldcaption,oldvalue,newvalue,username,loggedon,recid)
           VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,SYSDATE,:b8)`,
          [app, formname, ch.fieldname, ch.fieldcaption||ch.fieldname, ch.oldvalue??'', ch.newvalue??'', username, recid||null]
        )
      }
    } else {
      // PG/MSSQL: multi-row insert
      const values = []
      const placeholders = changes.map((ch, i) => {
        const base = i * 8
        values.push(app, formname, ch.fieldname, ch.fieldcaption||ch.fieldname, ch.oldvalue??'', ch.newvalue??'', username, recid||null)
        return `($${base+1},$${base+2},$${base+3},$${base+4},$${base+5},$${base+6},$${base+7},NOW(),$${base+8})`
      })
      await appQuery(app,
        `INSERT INTO cssauditlog (appname,formname,fieldname,fieldcaption,oldvalue,newvalue,username,loggedon,recid) VALUES ${placeholders.join(',')}`,
        values
      )
    }
    res.json({ status: true })
  } catch (e) { res.json({ status: false, message: e.message }) }
})

// ── GET /api/audit/:app/logs ──────────────────────────────────────────────────
router.get('/:app/logs', async (req, res) => {
  try {
    const app = req.params.app
    const dt  = resolveDbType(app)
    const { formname, recid, field, limit = 200, offset = 0 } = req.query

    if (dt === 'oracle') {
      const conds = [`appname = :b1`]
      const vals  = [app]
      let i = 2
      if (formname) { conds.push(`formname = :b${i++}`);  vals.push(formname) }
      if (recid)    { conds.push(`recid = :b${i++}`);     vals.push(recid) }
      if (field)    { conds.push(`fieldname = :b${i++}`); vals.push(field) }
      // Oracle pagination via ROWNUM
      const r = await appQuery(app,
        `SELECT * FROM (SELECT * FROM cssauditlog WHERE ${conds.join(' AND ')} ORDER BY loggedon DESC) WHERE ROWNUM <= :b${i}`,
        [...vals, Number(limit)]
      )
      res.json({ status: true, logs: r.rows, total: r.rows.length })
    } else {
      const conds = [`appname = $1`]
      const vals  = [app]
      let i = 2
      if (formname) { conds.push(`formname = $${i++}`);  vals.push(formname) }
      if (recid)    { conds.push(`recid = $${i++}`);     vals.push(recid) }
      if (field)    { conds.push(`fieldname = $${i++}`); vals.push(field) }
      vals.push(limit, offset)
      const r = await appQuery(app,
        `SELECT * FROM cssauditlog WHERE ${conds.join(' AND ')} ORDER BY loggedon DESC LIMIT $${i++} OFFSET $${i}`,
        vals
      )
      res.json({ status: true, logs: r.rows, total: r.rows.length })
    }
  } catch (e) { res.json({ status: false, message: e.message }) }
})

module.exports = router