// PM2 ecosystem config for the bundled css production deployment.
//
// LIVES IN: D:\CSS\React\v3host\ecosystem.config.js
// (next to app.min.js — script paths below are relative to this file's folder)
//
// Setup once on a Windows server:
//   npm install -g pm2 pm2-windows-startup
//   pm2-startup install
//   cd /d D:\CSS\React\v3host
//   pm2 start ecosystem.config.js --env production
//   pm2 save
//
// After each `build.bat` deploy:
//   pm2 reload css-server         (zero-downtime reload)
//
// Daily ops:
//   pm2 list                      see worker health
//   pm2 logs css-server           tail combined logs
//   pm2 monit                     live CPU/memory dashboard
//   pm2 describe css-server       full config dump
//
// IMPORTANT: do NOT also run src/cluster.js — PM2 manages clustering itself.

const fs   = require('fs');
const path = require('path');
// Use the self-contained EXE if it was built (npm install -g pkg + npm run bundle)
// otherwise fall back to running the bundled JS with the local Node.js.
const exeExists = fs.existsSync(path.join(__dirname, 'css-server.exe'));
const script    = exeExists ? './css-server.exe' : './app.min.js';
const interpreter = exeExists ? 'none' : undefined;

module.exports = {
  apps: [{
    name:     'css-server',
    script,
    interpreter,
    cwd:      __dirname,

    // ── Fork / cluster mode ──────────────────────────────────────────────
    // css-server.exe is not a Node.js script, and PM2 cluster mode only runs Node.js scripts
    // (cluster workers of an .exe exit at once → "too many unstable restarts", errored).
    // So the EXE runs as ONE fork-mode process. The app.min.js fallback can use cluster mode:
    // 'max' = one worker per CPU core, PM2 round-robins requests across them. If anything
    // stateful lives in process memory (in-mem cache, websockets, sticky sessions), use 1 + fork.
    instances: exeExists ? 1 : 'max',
    exec_mode: exeExists ? 'fork' : 'cluster',

    // ── Crash supervision ────────────────────────────────────────────────
    autorestart: true,
    max_restarts: 10,                  // PM2 stops after 10 fast-fail restarts
    min_uptime: '10s',                 // workers exiting before 10s count as crashes
    max_memory_restart: '1G',          // recycle a worker if it leaks past 1GB

    // ── Graceful shutdown ────────────────────────────────────────────────
    // Server's SIGTERM handler drains in-flight requests for up to 30s
    // (SHUTDOWN_TIMEOUT_MS in src/app.js). PM2's kill_timeout MUST be >=
    // that or PM2 force-kills before drain completes.
    kill_timeout: 35000,
    listen_timeout: 30000,             // give workers up to 30s to bind on start

    watch: false,                      // never watch files in production
    wait_ready: false,

    // ── Logging ──────────────────────────────────────────────────────────
    // Logs go into v3host/logs/. Make sure the folder exists (mkdir logs)
    // before first start, or PM2 silently writes to its default ~/.pm2/logs/.
    merge_logs: true,                  // combine all cluster instances into one file
    log_date_format: 'YYYY-MM-DD HH:mm:ss',
    error_file: './logs/css-server-error.log',
    out_file:   './logs/css-server-out.log',

    // ── Environment ──────────────────────────────────────────────────────
    // Most config comes from the .env file (loaded by dotenv inside app.min.js).
    // Anything set here OVERRIDES .env (dotenv never replaces a variable that is already set).
    // Keep this slot for values that must differ per-environment without editing .env.
    // PORT 3100: the host must not take 3000, which the dev API server (npm run dev) uses, and
    // .env is re-copied to the host on every build, so the host port is set here.
    env: {
      NODE_ENV: 'production',
      APP_ROOT: __dirname,
      PORT: 3100,
    },
    env_production: {
      NODE_ENV: 'production',
      APP_ROOT: __dirname,
      PORT: 3100,
    },
  }],
};