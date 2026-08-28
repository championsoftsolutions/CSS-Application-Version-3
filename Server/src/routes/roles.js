/**
 * roles.js — src/routes/roles.js
 * CRUD for user roles stored in the ADMIN database (always PostgreSQL).
 * These tables live in the admin DB, not per-app schemas.
 */
const express = require('express')
const router  = express.Router()
const db      = require('../config/db')
const { authenticate, authorize } = require('../middleware/auth')

router.use(authenticate)

// ── GET /api/roles ─────────────────────────────────────────────────────────────
router.get('/', async (req, res, next) => {
  try {
    const { rows } = await db.query(`
      SELECT groupid AS id, groupname AS name, userroles AS permissions
      FROM cssusergroups ORDER BY groupid
    `)
    const roles = rows.map(r => ({
      ...r,
      permissions: r.permissions ? r.permissions.split(',').map(s => s.trim()).filter(Boolean) : [],
    }))
    res.json({ roles })
  } catch (err) { next(err) }
})

// ── GET /api/roles/:id ─────────────────────────────────────────────────────────
router.get('/:id', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT groupid AS id, groupname AS name, userroles AS permissions FROM cssusergroups WHERE groupid = $1`,
      [req.params.id]
    )
    if (!rows[0]) return res.status(404).json({ message: 'Role not found.' })
    res.json({ role: { ...rows[0], permissions: rows[0].permissions ? rows[0].permissions.split(',').map(s => s.trim()).filter(Boolean) : [] } })
  } catch (err) { next(err) }
})

// ── POST /api/roles ────────────────────────────────────────────────────────────
router.post('/', authorize('admin'), async (req, res, next) => {
  try {
    const { name, permissions = [] } = req.body
    if (!name) return res.status(400).json({ message: 'name is required.' })
    const permsStr = Array.isArray(permissions) ? permissions.join(',') : permissions
    // Insert then fetch (avoids RETURNING which some DB configs may not support)
    await db.query(`INSERT INTO cssusergroups (groupname, userroles) VALUES ($1, $2)`, [name, permsStr])
    const { rows } = await db.query(`SELECT groupid AS id, groupname AS name, userroles AS permissions FROM cssusergroups WHERE groupname = $1 ORDER BY groupid DESC LIMIT 1`, [name])
    res.status(201).json({ role: rows[0] })
  } catch (err) { next(err) }
})

// ── PUT /api/roles/:id ─────────────────────────────────────────────────────────
router.put('/:id', authorize('admin'), async (req, res, next) => {
  try {
    const { name, permissions } = req.body
    const fields = [], values = []
    let idx = 1
    if (name)        { fields.push(`groupname = $${idx++}`); values.push(name) }
    if (permissions !== undefined) {
      const permsStr = Array.isArray(permissions) ? permissions.join(',') : permissions
      fields.push(`userroles = $${idx++}`); values.push(permsStr)
    }
    if (!fields.length) return res.status(400).json({ message: 'No fields to update.' })
    values.push(req.params.id)
    await db.query(`UPDATE cssusergroups SET ${fields.join(', ')} WHERE groupid = $${idx}`, values)
    const { rows } = await db.query(`SELECT groupid AS id, groupname AS name, userroles AS permissions FROM cssusergroups WHERE groupid = $1`, [req.params.id])
    if (!rows[0]) return res.status(404).json({ message: 'Role not found.' })
    res.json({ role: rows[0] })
  } catch (err) { next(err) }
})

// ── DELETE /api/roles/:id ──────────────────────────────────────────────────────
router.delete('/:id', authorize('admin'), async (req, res, next) => {
  try {
    const { rowCount } = await db.query(`DELETE FROM cssusergroups WHERE groupid = $1`, [req.params.id])
    if (!rowCount) return res.status(404).json({ message: 'Role not found.' })
    res.status(204).send()
  } catch (err) { next(err) }
})

module.exports = router