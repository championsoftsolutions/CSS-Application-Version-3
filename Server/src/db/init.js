require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') });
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
      await query(
        `INSERT INTO users (name, email, password, role)
         VALUES ($1, $2, NULL, $3)
         ON CONFLICT (email) DO UPDATE
           SET name = EXCLUDED.name,
               role = EXCLUDED.role,
               updated_at = NOW()`,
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