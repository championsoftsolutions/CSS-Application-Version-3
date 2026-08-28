/**
 * cluster.js — Multi-worker bootstrap.
 *
 * Run with `node src/cluster.js` (or via PM2 — see ecosystem.config.js).
 *
 * Spawns one worker per CPU core. Each worker is an independent Node process
 * running src/app.js. The master process supervises and respawns crashed
 * workers, but keeps a backoff so a poison pill can't infinite-loop spawn.
 *
 * For 1000 concurrent users the typical sizing is:
 *   - 8-core box → 8 workers → ~125 users/worker steady-state
 *   - 16-core box → 16 workers → ~63 users/worker
 *
 * Workers share NOTHING in process memory. The schema cache (src/services/schemaCache.js)
 * is per-worker, which is correct — schema rarely changes and TTL refresh
 * happens independently per worker.
 *
 * For development with hot reload, run src/app.js directly (single-worker)
 * via `npm run dev`.
 */

const cluster = require('cluster');
const os = require('os');

if (cluster.isPrimary) {
  const requested = parseInt(process.env.CLUSTER_WORKERS || '0', 10);
  const numWorkers = requested > 0 ? requested : os.cpus().length;

  console.log(`[cluster] primary ${process.pid} starting ${numWorkers} workers`);

  // Track recent restarts to prevent crash-loops
  const RESTART_WINDOW_MS = 10_000;
  const MAX_RESTARTS_IN_WINDOW = numWorkers * 3;
  let recentRestarts = [];

  for (let i = 0; i < numWorkers; i++) cluster.fork();

  cluster.on('exit', (worker, code, signal) => {
    console.error(`[cluster] worker ${worker.process.pid} died (code ${code}, signal ${signal})`);
    if (shuttingDown) return;

    const now = Date.now();
    recentRestarts = recentRestarts.filter(t => now - t < RESTART_WINDOW_MS);
    if (recentRestarts.length >= MAX_RESTARTS_IN_WINDOW) {
      console.error('[cluster] too many crashes in window — refusing to respawn');
      return;
    }
    recentRestarts.push(now);
    cluster.fork();
  });

  // Forward SIGTERM/SIGINT to all workers for graceful shutdown
  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[cluster] ${signal} received — shutting down workers`);
    for (const id in cluster.workers) {
      try { cluster.workers[id].process.kill('SIGTERM'); }
      catch (e) { /* worker already dead */ }
    }
    // Hard exit if workers don't drain in time
    const FORCE_AFTER_MS = parseInt(process.env.SHUTDOWN_TIMEOUT_MS || '30000', 10) + 5000;
    setTimeout(() => {
      console.error('[cluster] force exit');
      process.exit(1);
    }, FORCE_AFTER_MS).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT',  () => shutdown('SIGINT'));

} else {
  // Worker process — boot the app
  require('./app');
}
