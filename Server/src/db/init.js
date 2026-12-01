// Locate .env: works both in the source tree (Server/src/db/init.js → Server/.env)
// and in the bundled host folder (v3host/db-init.js → v3host/.env).
const _path = require('path');
const _fs = require('fs');
const _envCandidates = [
  process.env.APP_ROOT && _path.join(process.env.APP_ROOT, '.env'),
  _path.join(process.cwd(), '.env'),
  _path.join(__dirname, '.env'),
  _path.resolve(__dirname, '../../.env'),
].filter(Boolean);
const _envFile = _envCandidates.find(p => _fs.existsSync(p));
if (_envFile) require('dotenv').config({ path: _envFile });

const _missing = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'].filter(k => !process.env[k]);
if (_missing.length) {
  console.error(`❌  DB init failed: ${_missing.join(', ')} not set.`);
  console.error(_envFile
    ? `    Set them in ${_envFile}`
    : `    No .env found. Looked in:\n      ${_envCandidates.join('\n      ')}`);
  process.exit(1);
}

const { query, pool } = require('../config/db');

const SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id         SERIAL PRIMARY KEY,
    name       VARCHAR(100)        NOT NULL,
    email      VARCHAR(255) UNIQUE NOT NULL,
    password   VARCHAR(255),
    role       VARCHAR(20)         NOT NULL DEFAULT 'admin',
    created_at TIMESTAMPTZ         NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ         NOT NULL DEFAULT NOW()
  );

  CREATE OR REPLACE FUNCTION set_updated_at()
  RETURNS TRIGGER AS $$
  BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql;

  -- Limit table to max 2 rows
  CREATE OR REPLACE FUNCTION check_users_limit()
  RETURNS TRIGGER AS $$
  BEGIN
    IF (SELECT COUNT(*) FROM users) >= 2 THEN
      RAISE EXCEPTION 'users table is limited to 2 records';
    END IF;
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql;

  DROP TRIGGER IF EXISTS users_limit ON users;
  CREATE TRIGGER users_limit
    BEFORE INSERT ON users
    FOR EACH ROW EXECUTE FUNCTION check_users_limit();

  DROP TRIGGER IF EXISTS users_updated_at ON users;
  CREATE TRIGGER users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
`;

const SEED_USERS = [
  { name: 'Admin',       email: 'admin@css.com',      role: 'admin'      },
  { name: 'Super Admin', email: 'superadmin@css.com', role: 'superadmin' },
];

(async () => {
  try {
    await query(SQL);
    console.log('✅  Database initialised — tables ready.');

    for (const u of SEED_USERS) {
      // UPDATE-then-INSERT (not ON CONFLICT): the BEFORE INSERT users_limit trigger
      // fires before conflict detection, so ON CONFLICT fails once 2 users exist.
      // Existing passwords are never touched.
      const upd = await query(
        `UPDATE users SET name = $1, role = $3 WHERE email = $2`,
        [u.name, u.email, u.role]
      );
      if (upd.rowCount > 0) {
        console.log(`✅  User exists: ${u.email} (${u.role}) — kept existing password`);
        continue;
      }
      await query(
        `INSERT INTO users (name, email, password, role) VALUES ($1, $2, NULL, $3)`,
        [u.name, u.email, u.role]
      );
      console.log(`✅  User seeded: ${u.email} (${u.role}) — no password, set on first login`);
    }
  } catch (err) {
    console.error('❌  DB init failed:', err.message);
  } finally {
    await pool.end();
  }
})();