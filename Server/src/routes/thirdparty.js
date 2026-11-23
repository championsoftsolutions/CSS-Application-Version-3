/**
 * Third Party API Management
 * ─────────────────────────────────────────────────────────────────────────────
 * Admin routes  : /api/thirdparty/clients   (CRUD)
 *               : /api/thirdparty/endpoints  (CRUD)
 * OAuth2 route  : /api/thirdparty/token      (public — issue access token)
 * External route: /api/thirdparty/ext/*      (bearer-protected dynamic executor)
 */

'use strict'

const express  = require('express')
const router   = express.Router()
const crypto   = require('crypto')
const jwt      = require('jsonwebtoken')
const fs       = require('fs')
const path     = require('path')

const { authenticate } = require('../middleware/auth')

// ── Storage file (JSON — no extra DB needed) ──────────────────────────────────
const DATA_DIR  = path.join(process.env.APP_ROOT || process.cwd(), 'data')
const TP_FILE   = path.join(DATA_DIR, 'thirdparty.json')
const DB_JSON   = path.join(DATA_DIR, 'databases.json')

function readStore() {
  if (!fs.existsSync(TP_FILE)) return { clients: [], endpoints: [] }
  try { return JSON.parse(fs.readFileSync(TP_FILE, 'utf8')) }
  catch { return { clients: [], endpoints: [] } }
}
function writeStore(data) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
  fs.writeFileSync(TP_FILE, JSON.stringify(data, null, 2), 'utf8')
}

// ── App list helper ───────────────────────────────────────────────────────────
function getAppNames() {
  try {
    if (!fs.existsSync(DB_JSON)) return []
    const { display } = JSON.parse(fs.readFileSync(DB_JSON, 'utf8'))
    return (display || []).map(a => a.label || a.name || a)
  } catch { return [] }
}

// ── JWT secret for third-party tokens (separate from main app JWT) ────────────
function tpSecret() {
  return process.env.TP_JWT_SECRET || process.env.JWT_SECRET + '_tp'
}

// ── DB type detector ─────────────────────────────────────────────────────────
function isOracleApp(appName) {
  try {
    const { resolveDbType } = require('./appUsers')
    const dbType = resolveDbType(appName)
    return dbType === 'oracle'
  } catch { return false }
}

// ── SQL executor — reuses appUsers helpers via dynamic require ────────────────
async function runSql(appName, sql, params, operation) {
  const { appQuery } = require('./appUsers')
  const oracle = isOracleApp(appName)

  let result
  if (operation === 'select') {
    // SELECT — appQuery works for both Postgres and Oracle
    const { sql: boundSql, values } = oracle
      ? bindParamsOracle(sql, params)   // keep :name style, pass object
      : bindParamsPg(sql, params)       // convert to $N style, pass array
    result = await appQuery(appName, boundSql, values)
    return { status: true, rows: result.rows, rowCount: result.rowCount }
  } else {
    // DML (INSERT / UPDATE / DELETE) — appQuery handles both Postgres and Oracle
    if (oracle) {
      // Oracle: keep :name bind style, pass as object
      const { sql: boundSql, values } = bindParamsOracle(sql, params)
      result = await appQuery(appName, boundSql, values)
    } else {
      // Postgres: convert :name → $N positional style
      const { sql: boundSql, values } = bindParamsPg(sql, params)
      result = await appQuery(appName, boundSql, values)
    }
    return { status: true, rowCount: result?.rowCount ?? result?.rowsAffected ?? 1, command: operation.toUpperCase() }
  }
}

// ── Bind variable resolver — Postgres ($N positional) ────────────────────────
function bindParamsPg(sql, params) {
  const values = []
  const paramMap = {}
  let idx = 1
  const resolved = sql.trim().replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
    if (!(name in paramMap)) {
      paramMap[name] = idx++
      values.push(params[name] !== undefined ? params[name] : null)
    }
    return `$${paramMap[name]}`
  })
  return { sql: resolved, values }
}

// ── Bind variable resolver — Oracle (keep :name, build bind object) ───────────
function bindParamsOracle(sql, params) {
  // Oracle oracledb driver accepts named binds as an object { name: value }
  const bindObj = {}
  const matches = sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) || []
  matches.forEach(m => {
    const name = m.slice(1)
    if (!(name in bindObj)) {
      bindObj[name] = params[name] !== undefined ? params[name] : null
    }
  })
  // SQL stays as-is with :paramname — Oracle driver resolves natively
  return { sql: sql.trim(), values: bindObj }
}

// ── Legacy alias for path matching (kept for executor route) ─────────────────
function bindParams(sql, params) { return bindParamsPg(sql, params) }

// ── Response transformer ──────────────────────────────────────────────────────
// config (stored in endpoint.res_config) keys:
//   wrap       : string  — rename "rows" key  e.g. "data" → { data: [...] }
//   single     : bool    — return rows[0] instead of array
//   rename     : object  — field rename map  { oldName: newName, ... }
//   omit       : array   — fields to remove  ["internalCol", ...]
//   dateFields : array   — fields to format as date
//   dateFormat : string  — "DD-MM-YYYY" | "YYYY-MM-DD" | "DD/MM/YYYY" (default DD-MM-YYYY)
//   nest       : object or array — single or multi-level nesting
//     Single  : { field, groupBy, childFields }
//     Multi   : [
//                 { field: "styles",  groupBy: "ordmasid", childFields: [...] },
//                 { field: "sizes",   groupBy: "styleid",  childFields: [...], parent: "styles" }
//               ]
//     "parent" points to which nested array this level lives inside.
//     Levels are processed in order — each level nests inside the previous.

// ── Date formatter helper ─────────────────────────────────────────────────────
function formatDate(val, fmt) {
  const d = new Date(val)
  if (isNaN(d)) return val
  const dd   = String(d.getUTCDate()).padStart(2, '0')
  const mm   = String(d.getUTCMonth() + 1).padStart(2, '0')
  const yyyy = d.getUTCFullYear()
  return fmt === 'YYYY-MM-DD' ? `${yyyy}-${mm}-${dd}`
       : fmt === 'DD/MM/YYYY' ? `${dd}/${mm}/${yyyy}`
       : `${dd}-${mm}-${yyyy}`   // default DD-MM-YYYY
}

// ── Single-level nest helper ──────────────────────────────────────────────────
// Groups flat rows into parent objects, each with a nested childArray.
// Returns array of parent objects.
function applyNestLevel(rows, nestCfg) {
  const { field, groupBy, childFields } = nestCfg
  const map = new Map()
  rows.forEach(r => {
    const key = r[groupBy] ?? '__null__'
    if (!map.has(key)) {
      const parent = { ...r }
      parent[field] = []
      if (Array.isArray(childFields)) childFields.forEach(f => delete parent[f])
      map.set(key, parent)
    }
    const child = {}
    if (Array.isArray(childFields) && childFields.length) {
      childFields.forEach(f => { child[f] = r[f] })
    } else {
      // No childFields — all non-groupBy fields go to child
      Object.entries(r).forEach(([k, v]) => { if (k !== groupBy) child[k] = v })
    }
    // Avoid duplicate children (same flat row repeated for sub-levels)
    const existing = map.get(key)[field]
    const isDup = existing.some(c => JSON.stringify(c) === JSON.stringify(child))
    if (!isDup) existing.push(child)
  })
  return Array.from(map.values())
}

// ── Recursive nest into a named parent field ─────────────────────────────────
// Finds all child arrays named `parentField` anywhere in the tree and
// replaces their flat-row children with grouped objects.
function nestIntoParent(tree, parentField, nestCfg) {
  tree.forEach(node => {
    if (Array.isArray(node[parentField])) {
      node[parentField] = applyNestLevel(node[parentField], nestCfg)
    }
    // Recurse into any other array fields
    Object.values(node).forEach(v => {
      if (Array.isArray(v) && v.length && typeof v[0] === 'object') {
        nestIntoParent(v, parentField, nestCfg)
      }
    })
  })
}

function transformResult(result, config) {
  if (!config || !result.rows) return result

  let rows = result.rows.map(row => {
    let r = { ...row }

    // 1. Rename fields
    if (config.rename) {
      Object.entries(config.rename).forEach(([from, to]) => {
        if (from in r) { r[to] = r[from]; delete r[from] }
      })
    }

    // 2. Omit fields
    if (Array.isArray(config.omit)) {
      config.omit.forEach(f => delete r[f])
    }

    // 3. Date format
    if (Array.isArray(config.dateFields) && config.dateFields.length) {
      const fmt = config.dateFormat || 'DD-MM-YYYY'
      config.dateFields.forEach(f => {
        if (r[f] != null) r[f] = formatDate(r[f], fmt)
      })
    }

    return r
  })

  // 4. Nest — single object or array of nest levels
  if (config.nest) {
    const levels = Array.isArray(config.nest) ? config.nest : [config.nest]

    levels.forEach((lvl, i) => {
      if (i === 0) {
        // First level — nest directly on flat rows
        rows = applyNestLevel(rows, lvl)
      } else {
        // Subsequent levels — nest inside the parent field named by lvl.parent
        // If no parent specified, nest inside the previous level's field
        const parentField = lvl.parent || levels[i - 1].field
        nestIntoParent(rows, parentField, lvl)
      }
    })
  }

  // 5. Single object
  if (config.single) {
    return { status: true, data: rows[0] || null }
  }

  // 6. Wrap key (rename "rows")
  const wrapKey = config.wrap || 'rows'
  return { status: true, [wrapKey]: rows, rowCount: rows.length }
}

// ════════════════════════════════════════════════════════════════════════════
// ADMIN ROUTES — require admin JWT (authenticate middleware)
// ════════════════════════════════════════════════════════════════════════════

// GET /api/thirdparty/clients
router.get('/clients', authenticate, (req, res) => {
  const store = readStore()
  res.json({ clients: store.clients })
})

// POST /api/thirdparty/clients
router.post('/clients', authenticate, (req, res) => {
  const { name, allowed_apps = [] } = req.body
  if (!name?.trim()) return res.status(400).json({ error: 'name required' })

  const store = readStore()
  const newClient = {
    id:            Date.now(),
    name:          name.trim(),
    client_id:     crypto.randomBytes(16).toString('hex'),
    client_secret: crypto.randomBytes(32).toString('hex'),
    allowed_apps,
    active:        true,
    created_at:    new Date().toISOString(),
  }
  store.clients.push(newClient)
  writeStore(store)
  res.json({ client: newClient })
})

// PATCH /api/thirdparty/clients/:id
router.patch('/clients/:id', authenticate, (req, res) => {
  const id = Number(req.params.id)
  const store = readStore()
  const idx = store.clients.findIndex(c => c.id === id)
  if (idx === -1) return res.status(404).json({ error: 'Client not found' })
  store.clients[idx] = { ...store.clients[idx], ...req.body, id }
  writeStore(store)
  res.json({ client: store.clients[idx] })
})

// POST /api/thirdparty/clients/:id/regenerate-secret
router.post('/clients/:id/regenerate-secret', authenticate, (req, res) => {
  const id = Number(req.params.id)
  const store = readStore()
  const idx = store.clients.findIndex(c => c.id === id)
  if (idx === -1) return res.status(404).json({ error: 'Client not found' })
  store.clients[idx].client_secret = crypto.randomBytes(32).toString('hex')
  // Bump secret_version — all previously issued tokens become invalid
  store.clients[idx].secret_version = (store.clients[idx].secret_version || 0) + 1
  writeStore(store)
  res.json({ client: store.clients[idx] })
})

// DELETE /api/thirdparty/clients/:id
router.delete('/clients/:id', authenticate, (req, res) => {
  const id = Number(req.params.id)
  const store = readStore()
  store.clients   = store.clients.filter(c => c.id !== id)
  store.endpoints = store.endpoints.filter(e => e.client_id !== id)
  writeStore(store)
  res.json({ ok: true })
})

// ── Endpoints CRUD ────────────────────────────────────────────────────────────

// GET /api/thirdparty/endpoints
router.get('/endpoints', authenticate, (req, res) => {
  const store = readStore()
  res.json({ endpoints: store.endpoints })
})

// POST /api/thirdparty/endpoints
router.post('/endpoints', authenticate, (req, res) => {
  const { name, method, path: ePath, app_name, sql, operation, description, client_id, active } = req.body
  if (!name || !ePath || !sql) return res.status(400).json({ error: 'name, path, sql required' })

  const store = readStore()
  // Ensure path starts with / and no whitespace/newlines
  const cleanPath = ('/' + ePath.trim().replace(/^\//, '')).trim()
  const newEp = {
    id: Date.now(), name, method: method || 'GET',
    path: cleanPath, app_name, sql, operation: operation || 'select',
    description: description || '', client_id: Number(client_id),
    active: active !== false,
    created_at: new Date().toISOString(),
  }
  store.endpoints.push(newEp)
  writeStore(store)
  res.json({ endpoint: newEp })
})

// PATCH /api/thirdparty/endpoints/:id
router.patch('/endpoints/:id', authenticate, (req, res) => {
  const id = Number(req.params.id)
  const store = readStore()
  const idx = store.endpoints.findIndex(e => e.id === id)
  if (idx === -1) return res.status(404).json({ error: 'Endpoint not found' })
  const patch = { ...req.body }
  if (patch.path) patch.path = ('/' + patch.path.trim().replace(/^\//, '')).trim()
  store.endpoints[idx] = { ...store.endpoints[idx], ...patch, id }
  writeStore(store)
  res.json({ endpoint: store.endpoints[idx] })
})

// DELETE /api/thirdparty/endpoints/:id
router.delete('/endpoints/:id', authenticate, (req, res) => {
  const id = Number(req.params.id)
  const store = readStore()
  store.endpoints = store.endpoints.filter(e => e.id !== id)
  writeStore(store)
  res.json({ ok: true })
})

// ════════════════════════════════════════════════════════════════════════════
// OAUTH2 TOKEN ENDPOINT (public)
// POST /api/thirdparty/token
// Body: { client_id, client_secret, expires_in? }
// ════════════════════════════════════════════════════════════════════════════
router.post('/token', (req, res) => {
  const { client_id, client_secret, expires_in } = req.body
  if (!client_id || !client_secret)
    return res.status(400).json({ error: 'client_id and client_secret required' })

  const store = readStore()
  const client = store.clients.find(c => c.client_id === client_id && c.client_secret === client_secret)
  if (!client)
    return res.status(401).json({ error: 'Invalid client credentials' })
  if (!client.active)
    return res.status(403).json({ error: 'Client is disabled' })

  const expiresIn = Math.min(Number(expires_in) || 3600, 86400) // max 24h
  const token = jwt.sign(
    {
      client_id: client.client_id,
      client_name: client.name,
      allowed_apps: client.allowed_apps,
      sv: client.secret_version || 0,   // secret version — invalidated on regenerate
    },
    tpSecret(),
    { expiresIn }
  )

  res.json({
    access_token: token,
    token_type:   'Bearer',
    expires_in:   expiresIn,
  })
})

// ════════════════════════════════════════════════════════════════════════════
// EXTERNAL API EXECUTOR
// All methods /api/ext/*
// Header: Authorization: Bearer <access_token>
// ════════════════════════════════════════════════════════════════════════════

// Middleware: verify third-party token
function tpAuth(req, res, next) {
  const header = req.headers.authorization || ''
  const token  = header.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) return res.status(401).json({ error: 'Bearer token required' })
  try {
    const payload = jwt.verify(token, tpSecret())
    // Check secret_version — if secret was regenerated, old tokens are invalid
    const store  = readStore()
    const client = store.clients.find(c => c.client_id === payload.client_id)
    if (!client) return res.status(401).json({ error: 'Client not found' })
    const currentSv = client.secret_version || 0
    const tokenSv   = payload.sv || 0
    if (tokenSv !== currentSv) {
      return res.status(401).json({ error: 'Token invalidated — secret was regenerated. Please get a new token.' })
    }
    req.tpClient = payload
    next()
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' })
  }
}

// Dynamic executor — matches any path under /api/thirdparty/ext/
router.all('/ext/*', tpAuth, async (req, res) => {
  try {
    const reqPath   = ('/' + req.params[0]).trim()  // path after /api/thirdparty/ext
    const reqMethod = req.method.toUpperCase()

    const store   = readStore()
    // Find matching endpoint: path + method, client allowed
    const endpoint = store.endpoints.find(e =>
      e.active &&
      e.method === reqMethod &&
      pathMatch(e.path, reqPath) &&
      e.client_id === findClientId(store, req.tpClient.client_id)
    )

    if (!endpoint)
      return res.status(404).json({ error: `No endpoint for ${reqMethod} ${reqPath}` })

    // Check app access
    const allowed = req.tpClient.allowed_apps || []
    if (allowed.length && !allowed.includes(endpoint.app_name))
      return res.status(403).json({ error: `App "${endpoint.app_name}" not allowed for this client` })

    // Collect params from body + query + path params
    const pathParams = extractPathParams(endpoint.path, reqPath)
    const params     = { ...req.query, ...req.body, ...pathParams }

    // Validate: check required params from SQL bind variables
    const sqlParams = (endpoint.sql.match(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g) || [])
      .map(m => m.slice(1))
    const missing = sqlParams.filter(p => params[p] === undefined || params[p] === null || params[p] === '')
    if (missing.length) {
      return res.status(400).json({
        error: 'Missing required parameters',
        missing,
        received: Object.keys(params),
        hint: `Required fields: ${missing.join(', ')}`
      })
    }

    // runSql handles bind resolution internally (Postgres $N vs Oracle :name)
    const result = await runSql(endpoint.app_name, endpoint.sql, params, endpoint.operation)

    // Apply response transform if configured
    const cfg = endpoint.res_config
      ? (typeof endpoint.res_config === 'string' ? JSON.parse(endpoint.res_config) : endpoint.res_config)
      : null
    res.json(cfg ? transformResult(result, cfg) : result)

  } catch (err) {
    console.error('[ThirdParty ext]', err.message)
    // Return structured error — DB errors, type mismatches etc.
    const msg = err.message || 'Unknown error'
    const status = msg.includes('ORA-') || msg.includes('syntax error') ? 400 : 500
    res.status(status).json({
      error: msg,
      hint: msg.includes('ORA-01400') ? 'NULL value not allowed in a NOT NULL column'
          : msg.includes('ORA-00904') ? 'Invalid column name in SQL'
          : msg.includes('ORA-00001') ? 'Duplicate value — unique constraint violated'
          : msg.includes('syntax error') ? 'SQL syntax error — check your SQL definition'
          : 'Server error — check server logs'
    })
  }
})

// ── Path matching helpers ─────────────────────────────────────────────────────
// Supports /orders, /orders/:id, /orders/:id/items
function pathMatch(pattern, actual) {
  const pParts = pattern.split('/').filter(Boolean)
  const aParts = actual.split('/').filter(Boolean)
  if (pParts.length !== aParts.length) return false
  return pParts.every((p, i) => p.startsWith(':') || p === aParts[i])
}

function extractPathParams(pattern, actual) {
  const pParts = pattern.split('/').filter(Boolean)
  const aParts = actual.split('/').filter(Boolean)
  const result = {}
  pParts.forEach((p, i) => { if (p.startsWith(':')) result[p.slice(1)] = aParts[i] })
  return result
}

function findClientId(store, clientIdStr) {
  const c = store.clients.find(c => c.client_id === clientIdStr)
  return c ? c.id : -1
}

module.exports = router