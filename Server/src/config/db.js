const { Pool } = require('pg');

// ── Pool sizing ──────────────────────────────────────────────────────────────
// All tunables are env-driven so a single build runs in dev (small pools)
// and prod (large pools) without code changes.
//
// Sizing math for 1000 concurrent users behind PgBouncer (transaction mode):
//   workers (cluster mode)           = N CPU cores (e.g. 8)
//   per-worker pool to PgBouncer     = DB_POOL_MAX (default 25)
//   PgBouncer default_pool_size      = 50 per database
//   PostgreSQL max_connections       = 200
//
// PgBouncer multiplexes ~200 logical connections (8 × 25) onto ~50 physical
// Postgres connections per app. See LOAD_TESTING.md.
//
// Without PgBouncer: drop DB_POOL_MAX to 8 — you'll cap at ~200 concurrent
// before Postgres connection exhaustion.
const DB_POOL_MAX                 = parseInt(process.env.DB_POOL_MAX                 || '25', 10);
const DB_POOL_IDLE_TIMEOUT_MS     = parseInt(process.env.DB_POOL_IDLE_TIMEOUT_MS     || '30000', 10);
const DB_POOL_CONNECT_TIMEOUT_MS  = parseInt(process.env.DB_POOL_CONNECT_TIMEOUT_MS  || '10000', 10);
const DB_STATEMENT_TIMEOUT_MS     = parseInt(process.env.DB_STATEMENT_TIMEOUT_MS     || '30000', 10);

const pool = new Pool({
  host:                    process.env.DB_HOST,
  port:                    parseInt(process.env.DB_PORT || '5432', 10),
  database:                process.env.DB_NAME,
  user:                    process.env.DB_USER,
  password:                process.env.DB_PASSWORD,
  max:                     DB_POOL_MAX,
  idleTimeoutMillis:       DB_POOL_IDLE_TIMEOUT_MS,
  connectionTimeoutMillis: DB_POOL_CONNECT_TIMEOUT_MS,
  statement_timeout:       DB_STATEMENT_TIMEOUT_MS,
});
 
// Pool errors must NEVER crash the process. The Postgres client emits errors
// for transient issues (server restart, network blip, idle client kicked).
// The pool self-heals — log and move on.
pool.on('error', (err) => {
  console.error('[pg pool error]', err.message);
});

const query     = (text, params) => pool.query(text, params);
const getClient = () => pool.connect();

// ── Graceful shutdown ────────────────────────────────────────────────────────
async function closePool() {
  try { await pool.end(); console.log('[pg pool] closed'); }
  catch (e) { console.error('[pg pool] close error', e.message); }
}

module.exports = { query, getClient, pool, closePool, DB_POOL_MAX };