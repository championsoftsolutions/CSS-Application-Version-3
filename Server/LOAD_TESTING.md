# Load Testing & 1000-User Deployment Guide

This document explains how to deploy css-app Server for ~1000 concurrent
users and how to verify the deployment with load testing.

---

## Recommended hardware

| Tier         | CPU      | RAM    | Disk       | Notes                          |
|--------------|----------|--------|------------|--------------------------------|
| App server   | 8 cores  | 16 GB  | 100 GB SSD | Runs Node cluster + nginx      |
| DB server    | 8 cores  | 16 GB  | 200 GB SSD | Postgres + PgBouncer           |

For tighter budgets a single 16-core / 32 GB box can host everything; just
be aware DB and app compete for CPU under spike load.

---

## Deployment topology

```
                     ┌──────────────────┐
                     │  nginx (TLS,     │
   client ────────►  │  static, gzip,   │
                     │  rate limit)     │
                     └────────┬─────────┘
                              │ HTTP keepalive
                              ▼
                     ┌──────────────────┐
                     │  Node cluster    │
                     │  8 workers       │
                     │  (PM2)           │
                     └────────┬─────────┘
                              │ pg pool (25/worker)
                              ▼
                     ┌──────────────────┐
                     │  PgBouncer       │
                     │  transaction mode│
                     │  pool_size=50    │
                     └────────┬─────────┘
                              │ ~50 physical conns
                              ▼
                     ┌──────────────────┐
                     │  PostgreSQL      │
                     │  max_connections=200 │
                     └──────────────────┘
```

The connection-multiplexing chain is what makes 1000 concurrent users work:

| Layer             | Logical conns         | Physical conns to next layer  |
|-------------------|-----------------------|-------------------------------|
| Browsers → nginx  | 1000                  | ~64 (HTTP keepalive)          |
| nginx → Node      | ~64                   | ~64 worker sockets            |
| Node → PgBouncer  | 8 workers × 25 = 200  | ~200 client sockets           |
| PgBouncer → PG    | 200 logical           | ~50 physical (multiplexed)    |

---

## Setup steps

### 1. PostgreSQL

```bash
# Apply tuning
sudo cp deploy/postgres/postgresql.recommended.conf \
        /etc/postgresql/14/main/conf.d/css-app.conf
sudo systemctl restart postgresql

# Create the application database and user
sudo -u postgres psql <<SQL
CREATE USER css_app WITH PASSWORD 'replace_me';
CREATE DATABASE css_main OWNER css_app;
GRANT ALL PRIVILEGES ON DATABASE css_main TO css_app;
SQL
```

### 2. PgBouncer

```bash
sudo apt install pgbouncer
sudo cp deploy/pgbouncer/pgbouncer.ini /etc/pgbouncer/pgbouncer.ini

# Generate auth file
echo '"css_app" "md5'$(echo -n 'replace_mecss_app' | md5sum | cut -d' ' -f1)'"' \
  | sudo tee /etc/pgbouncer/userlist.txt

sudo systemctl enable --now pgbouncer
psql -h 127.0.0.1 -p 6432 -U css_app css_main -c "select 1"   # smoke test
```

### 3. Node app

```bash
cd Server
npm install
cp .env.production.example .env
# Edit .env — set DB_HOST=127.0.0.1 DB_PORT=6432 (PgBouncer), passwords, JWT_SECRET, CORS_ORIGINS

# Option A: PM2 (recommended)
sudo npm install -g pm2
pm2 start ecosystem.config.js --env production
pm2 save && pm2 startup

# Option B: raw cluster
NODE_ENV=production node src/cluster.js
```

### 4. nginx

```bash
sudo cp deploy/nginx/css-app.conf            /etc/nginx/sites-available/css-app
sudo cp deploy/nginx/proxy_params_node.conf  /etc/nginx/proxy_params_node.conf
sudo ln -s /etc/nginx/sites-available/css-app /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

### 5. Smoke test

```bash
curl -i https://app.example.com/health
# {"status":"ok","timestamp":"...","pid":...}
```

---

## Capacity check (numbers to expect)

After applying everything above, on an 8-core / 16GB box:

| Concurrent users | Expected outcome                                |
|------------------|-------------------------------------------------|
| 50               | p95 < 200ms, 0% errors                          |
| 200              | p95 < 500ms, 0% errors                          |
| 500              | p95 < 1s, < 1% errors                           |
| 1000             | p95 < 2s, < 2% errors                           |
| 1500             | p95 climbs sharply — plan to scale horizontally |

If you exceed those numbers, the bottleneck is almost certainly:
1. App CPU (check `pm2 monit`) → add workers / scale out
2. Database CPU (check `top` on DB box) → tune queries, add indexes
3. PgBouncer pool exhaustion (`SHOW POOLS;` in psql connected to PgBouncer) → raise `default_pool_size`

---

## Load testing with k6

k6 is simpler than JMeter for HTTP load tests and has clean CLI output.

```bash
# Install
sudo gpg -k
sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" | sudo tee /etc/apt/sources.list.d/k6.list
sudo apt update && sudo apt install k6
```

Save this as `loadtest.js`:

```js
import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  scenarios: {
    ramp_to_1000: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m',  target: 100  },   // warm up
        { duration: '2m',  target: 500  },   // cruise
        { duration: '5m',  target: 1000 },   // target load
        { duration: '5m',  target: 1000 },   // sustain
        { duration: '1m',  target: 0    },   // ramp down
      ],
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<2000'],   // 95% under 2s
    http_req_failed:   ['rate<0.02'],    // < 2% failures
  },
};

const BASE = __ENV.BASE_URL || 'https://app.example.com';
const APP  = __ENV.APP      || 'Accounts';

export default function () {
  // Login (cheap — one per VU iteration is realistic)
  const login = http.post(`${BASE}/api/app-users/${APP}/login`, JSON.stringify({
    username: 'loadtest', password: 'loadtest',
  }), { headers: { 'Content-Type': 'application/json' } });
  check(login, { 'login 200': (r) => r.status === 200 });
  const token = login.json('token');
  if (!token) { sleep(1); return; }

  const headers = { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' };

  // Open a form schema (the hot read path — caches make this nearly free)
  http.get(`${BASE}/api/app-users/${APP}/forms/test`, { headers });

  // Search (the expensive read path)
  http.post(`${BASE}/api/app-users/${APP}/form/test/find`,
    JSON.stringify({ param: {} }), { headers });

  sleep(Math.random() * 2 + 1);  // 1–3s between iterations
}
```

Run it:

```bash
k6 run --env BASE_URL=https://app.example.com --env APP=Accounts loadtest.js
```

You want to see at the end:

```
http_req_duration..............: avg=... p(95)=... ✓
http_req_failed................: 0.5% ✓
checks.........................: 99.50%
```

If `http_req_failed` is > 2% or `p(95)` > 2s, look at the bottleneck checks below.

---

## Diagnosing problems under load

### Symptom: p95 > 5s, low CPU on app and DB
Likely PgBouncer pool exhaustion. Connect to PgBouncer's admin port:

```bash
psql -h 127.0.0.1 -p 6432 -U pgbouncer_admin pgbouncer
SHOW POOLS;
SHOW STATS;
```

Look for `cl_waiting > 0` consistently — that means clients are blocked
waiting for a server connection. Raise `default_pool_size` in `pgbouncer.ini`.

### Symptom: app CPU pinned at 100%
Cluster too small. Add workers (`CLUSTER_WORKERS` env var) up to CPU count.
If already at CPU count, scale out — run app on a second box and put both
behind nginx.

### Symptom: many 429 (Too Many Requests) responses
Rate limit is too tight for your real traffic. Raise `RL_READ_PER_MIN`
and `RL_WRITE_PER_MIN` in `.env`. Default of 600/120 assumes ~10 reads
and 2 writes per user per minute average.

### Symptom: `connection pool timeout` errors in logs
DB_POOL_MAX too small for load. With 8 workers × 25 = 200 connections, a
sudden spike of 1500 simultaneous queries will queue. Either raise the
limit or add workers.

### Symptom: `idle in transaction` slots in PG
A code path is forgetting to commit/rollback. Check the transaction
endpoints (form save/update/delete) — the `try/finally` blocks should
release on every path. The `idle_in_transaction_session_timeout` set in
`postgresql.recommended.conf` will kill stuck transactions after 60s,
but the underlying bug should be fixed.

### Symptom: server crashes under load
Should not happen anymore (process.exit removed, uncaught handlers added).
If it does, check `logs/css-app-error.log` and the stack trace — it's a
real bug to fix, not a config issue.

---

## What's monitored automatically

Once running:
- Slow request log: any request > 2s logs a `[slow]` line
- HTTP access log: morgan in 'combined' format
- PG slow query log: `log_min_duration_statement = 500`
- PM2 restart history: `pm2 status`
- Pool errors: `[pg pool error]` lines (no longer crash the server)

For real production, add Prometheus + Grafana via `prom-client` later —
out of scope for this baseline.

---

## What this delivers vs. what was wrong before

| Concern                          | Before                  | After                          |
|----------------------------------|-------------------------|--------------------------------|
| Connection pool                  | 10 hardcoded            | 25/worker, env-tunable, multiplexed via PgBouncer |
| Pool error handling              | `process.exit(-1)`      | log only — pool self-heals     |
| CPU utilisation                  | 1 core (single process) | All cores via cluster mode     |
| Schema lookup queries            | 3 SQL/save              | 0 SQL/save (cached, 60s TTL)   |
| Compression                      | None                    | gzip (5–10× bandwidth saving)  |
| Rate limiting                    | None                    | Per-IP, per-method, env-tunable |
| Body limits                      | 10mb everywhere         | 256kb default + per-route override |
| Graceful shutdown                | None                    | Drains in-flight + closes pools |
| Static files                     | Served by Express       | Served by nginx                |
| Request logging                  | None                    | morgan + slow-query log        |
| TLS                              | None                    | nginx terminator               |

Estimated safe concurrent ceiling jumped from ~30 to ~1000+.
