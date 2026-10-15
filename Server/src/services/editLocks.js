/**
 * editLocks.js — "someone else has this screen open" for css-dev editors
 * (form, report, dashboard, cview).
 *
 * The first editor to open an item holds its lock. Its screen refreshes the lock
 * (heartbeat) every ~25 s and releases it when the item or the browser tab closes.
 * A lock that has not been refreshed for LOCK_TTL_MS (browser crashed, network gone)
 * is free again. Locks live in memory: a server restart frees them all, and screens
 * that are still open simply take them again on their next heartbeat.
 *
 * clientId = one per browser tab, so the same user in a second tab is also "another editor".
 */
const LOCK_TTL_MS = Number(process.env.EDIT_LOCK_TTL_MS || 75_000)

/** key → { app, type, name, username, clientId, since, seen } */
const locks = new Map()

const keyOf = (app, type, name) => `${String(app).toLowerCase()}|${String(type).toLowerCase()}|${String(name).toLowerCase()}`
const alive = (l, now = Date.now()) => l && now - l.seen < LOCK_TTL_MS
const view  = l => ({ username: l.username, since: new Date(l.since).toISOString(), clientId: l.clientId })

function acquire({ app, type, name, clientId, username }) {
  if (!app || !type || !name || !clientId) return { ok: false, error: 'app, type, name and clientId are required' }
  const k = keyOf(app, type, name), now = Date.now(), cur = locks.get(k)
  if (alive(cur, now) && cur.clientId !== clientId) return { ok: false, lockedBy: view(cur) }
  const since = alive(cur, now) && cur.clientId === clientId ? cur.since : now
  locks.set(k, { app, type, name, username: username || 'unknown', clientId, since, seen: now })
  return { ok: true }
}

/** Refresh the lock; if it was lost (expired and taken by someone else) say who has it. */
function heartbeat(args) { return acquire(args) }

function release({ app, type, name, clientId }) {
  const k = keyOf(app, type, name), cur = locks.get(k)
  if (cur && cur.clientId === clientId) locks.delete(k)
  return { ok: true }
}

/** Release every lock of a browser tab (tab closed / logout). */
function releaseClient(clientId) {
  for (const [k, l] of locks) if (l.clientId === clientId) locks.delete(k)
  return { ok: true }
}

/** Who else holds (app,type,name)? null when free or held by this clientId. */
function heldByOther(app, type, name, clientId) {
  const cur = locks.get(keyOf(app, type, name))
  return alive(cur) && cur.clientId !== clientId ? view(cur) : null
}

function list(app) {
  const now = Date.now(), out = []
  for (const [k, l] of locks) {
    if (!alive(l, now)) { locks.delete(k); continue }
    if (!app || String(l.app).toLowerCase() === String(app).toLowerCase()) out.push({ type: l.type, name: l.name, ...view(l) })
  }
  return out
}

/**
 * For save routes: answer 423 when another editor holds the lock.
 * Returns true when the response was sent (caller must stop).
 */
function blockIfLocked(req, res, app, type, name) {
  if (!name) return false
  const other = heldByOther(app, type, name, String(req.headers['x-edit-client'] || ''))
  if (!other) return false
  res.status(423).json({ status: false, locked: true, lockedBy: other,
    message: `This screen is already open by ${other.username} — not saved.`,
    error: { message: `This screen is already open by ${other.username} — not saved.` } })
  return true
}

module.exports = { acquire, heartbeat, release, releaseClient, heldByOther, list, blockIfLocked, LOCK_TTL_MS }
