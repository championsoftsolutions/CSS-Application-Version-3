/**
 * /api/edit-locks — css-dev editors tell the server which item they have open.
 *   POST /acquire   { app, type, name, clientId } → { ok } | { ok:false, lockedBy:{username,since} }
 *   POST /heartbeat { same }                      → same answer (refreshes the lock)
 *   POST /release   { app, type, name, clientId } → { ok }
 *   POST /release-all { clientId }                → { ok }   (tab closing)
 *   GET  /?app=Garment                            → current locks
 */
const router = require('express').Router()
const { authenticate } = require('../middleware/auth')
const locks = require('../services/editLocks')

router.use(authenticate)
const who = req => req.user?.username || req.user?.email || req.user?.name || 'unknown'

router.post('/acquire',     (req, res) => res.json(locks.acquire({ ...req.body, username: who(req) })))
router.post('/heartbeat',   (req, res) => res.json(locks.heartbeat({ ...req.body, username: who(req) })))
router.post('/release',     (req, res) => res.json(locks.release(req.body || {})))
router.post('/release-all', (req, res) => res.json(locks.releaseClient(String(req.body?.clientId || ''))))
router.get('/',             (req, res) => res.json({ ttlMs: locks.LOCK_TTL_MS, locks: locks.list(req.query.app) }))

module.exports = router
