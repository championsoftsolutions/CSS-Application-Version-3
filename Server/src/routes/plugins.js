/**
 * routes/plugins.js  —  generic server-plugin endpoints. Mounted at /api/plugins.
 *
 *   GET  /api/plugins                          → list loaded plugins (public)
 *   POST /api/plugins/:app/:pluginId/execute   → run a plugin action (app-user JWT)
 *        body: { action: string, param: object }
 *
 * The route builds a ctx { app, pool, getPool, user } and calls the plugin's
 * execute(action, param, ctx). This is how e.g. the "webtel" plugin is invoked:
 *
 *   POST /api/plugins/<app>/com.webtel.eway/execute
 *   { "action": "EINVOICE.GENIRN",
 *     "param": { "id": 123, "gstin": "33AAACW3775F036",
 *                "header": "einv_hdr_view", "details": "einv_dtl_view" } }
 */
const express = require('express');
const router  = express.Router();
const { authenticate, requireSuperAdmin } = require('../middleware/auth');
const { getPool, appQuery } = require('./appUsers');
const { resolveDbType } = require('../services/db_router');
const host = require('../services/plugins/host');

// Public: discover what plugins are available + their install status.
router.get('/', (req, res) => res.json({ status: true, data: host.list() }));

// Install / uninstall a plugin (activates / deactivates it at runtime).
router.post('/:pluginId/install', authenticate, requireSuperAdmin, (req, res) => res.json(host.install(req.params.pluginId)));
router.post('/:pluginId/uninstall', authenticate, requireSuperAdmin, (req, res) => res.json(host.uninstall(req.params.pluginId)));

// Everything under /:app requires an app-user token.
router.use('/:app', authenticate);

// ── GET /api/plugins/:app/ws-token — return current JWT for WS auth ──────────
router.get('/:app/ws-token', authenticate, (req, res) => {
  // Re-sign a short-lived token for WS use
  const jwt    = require('jsonwebtoken');
  const SECRET = process.env.JWT_SECRET || 'secret';
  const token  = jwt.sign(
    { username: req.user?.username || req.user?.user, app: req.params.app },
    SECRET,
    { expiresIn: '24h' }
  );
  res.json({ token });
});

router.post('/:app/:pluginId/execute', async (req, res) => {
  try {
    const { app, pluginId } = req.params;
    const { action, param } = req.body || {};
    if (!action) return res.status(400).json({ status: false, message: 'action required' });
    const pool = getPool(app);
    const ctx  = { app, pool, getPool, appQuery, resolveDbType, user: req.user };
    const out  = await host.execute(pluginId, String(action), { ...(param || {}), app }, ctx);
    res.json(out);
  } catch (e) {
    res.status(500).json({ status: false, message: e.message });
  }
});

module.exports = router;