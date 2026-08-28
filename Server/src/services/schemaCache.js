// ── Schema cache ─────────────────────────────────────────────────────────────
// getMasterTablePK / getPhysicalColumns / getSchemaFields are called on every
// save (and many reads). Each fires a SQL round-trip + JSON parse. At 1000
// concurrent users that's ~3000 needless queries/sec.
//
// This cache memoizes those lookups per (app, key) with a TTL. Cluster-safe:
// each worker gets its own cache, no cross-process invalidation needed
// because:
//   - schema only changes when the designer (css-dev) saves a form, which
//     is infrequent and happens via a separate write path
//   - workers refresh independently within TTL_MS
//   - explicit invalidation is exposed for the designer save endpoint
//
// Memory: ~50 forms × ~5KB each × ~10 apps = ~2.5MB per worker. Negligible.

const TTL_MS = parseInt(process.env.SCHEMA_CACHE_TTL_MS || '60000', 10); // 60s default

// Three separate maps so one entry doesn't fall out and force the others to refetch
const _master = new Map();    // key: `${app}|${form}`  → { value, expires }
const _cols   = new Map();    // key: `${app}|${table}` → { value, expires }
const _fields = new Map();    // key: `${app}|${form}`  → { value, expires }

function _get(map, key) {
  const e = map.get(key);
  if (!e) return null;
  if (Date.now() > e.expires) { map.delete(key); return null; }
  return e.value;
}
function _set(map, key, value) {
  map.set(key, { value, expires: Date.now() + TTL_MS });
}

const cache = {
  // Returns cached value or null. Loaders are responsible for calling .set
  // after fetching from DB.
  getMaster(app, form)        { return _get(_master, `${app}|${form}`); },
  setMaster(app, form, value) { _set(_master, `${app}|${form}`, value); },

  getCols(app, table)         { return _get(_cols, `${app}|${table}`); },
  setCols(app, table, value)  { _set(_cols, `${app}|${table}`, value); },

  getFields(app, form)        { return _get(_fields, `${app}|${form}`); },
  setFields(app, form, value) { _set(_fields, `${app}|${form}`, value); },

  /**
   * Invalidate every cache entry for a given form. Call this from the form-save
   * endpoint in the designer (css-dev) so workers pick up schema changes
   * within one request instead of waiting up to TTL_MS.
   */
  invalidateForm(app, form) {
    _master.delete(`${app}|${form}`);
    _fields.delete(`${app}|${form}`);
    // tableName lookup keyed by table not form — drop all cols entries for this app
    // (cheap; rare; better than guessing the tableName)
    for (const k of _cols.keys()) {
      if (k.startsWith(`${app}|`)) _cols.delete(k);
    }
  },

  /** Stats for a /health-detailed endpoint */
  stats() {
    return { master: _master.size, cols: _cols.size, fields: _fields.size, ttlMs: TTL_MS };
  },
};

module.exports = cache;
