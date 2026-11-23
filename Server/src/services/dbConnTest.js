/** Connection test shared by Link Existing DB and Import (PostgreSQL / MySQL / SQL Server / Oracle). */
const testDbConnection = async (b, expect = 'exists') => {
  const dt   = (b.dbtype || 'postgres').toLowerCase();
  const port = parseInt(b.port || (dt==='oracle'?1521:dt==='mssql'?1433:dt==='mysql'?3306:5432), 10);
  const T    = 8000;
  const open = {
    postgres: async (user, password) => {
      const { Client } = require('pg');
      const c = new Client({ host: b.server, port, database: b.service, user, password, connectionTimeoutMillis: T });
      await c.connect();
      return { q: async (sql, a) => (await c.query(sql, a)).rows.length, close: () => c.end() };
    },
    mysql: async (user, password) => {
      const my = require('mysql2/promise');
      const c = await my.createConnection({ host: b.server, port, user, password, database: b.service, connectTimeout: T });
      return { q: async (sql, a) => (await c.query(sql, a))[0].length, close: () => c.end() };
    },
    mssql: async (user, password) => {
      const sql = require('mssql');
      const pool = await new sql.ConnectionPool({ server: b.server, port, database: b.service, user, password,
        options: { encrypt: false, trustServerCertificate: true }, connectionTimeout: T }).connect();
      return { q: async (q, a) => { const r = pool.request(); (a || []).forEach((v, i) => r.input('p' + i, v)); return (await r.query(q)).recordset.length }, close: () => pool.close() };
    },
    oracle: async (user, password) => {
      const ora = require('oracledb');
      const c = await ora.getConnection({ user, password, connectString: `${b.server}:${port}/${b.service}`, connectTimeout: T / 1000 });
      return { q: async (sql, a) => (await c.execute(sql, a || [])).rows.length, close: () => c.close() };
    },
  }[dt];
  const schemaSql = {
    postgres: ['SELECT 1 FROM information_schema.schemata WHERE schema_name = $1', b.schema],
    mysql:    ['SELECT 1 FROM information_schema.schemata WHERE schema_name = ?', b.schema],
    mssql:    ['SELECT 1 FROM sys.schemas WHERE name = @p0', b.schema],
    oracle:   ['SELECT 1 FROM all_users WHERE username = UPPER(:1)', b.schema],
  }[dt];
  if (!open) return [{ name: 'DB type', ok: false, message: `Unsupported DB type "${b.dbtype}"` }];

  const steps = [];
  let su;
  try {
    su = await open(b.user, b.password);
    steps.push({ name: 'Superuser login', ok: true, message: `Connected as ${b.user}` });
  } catch (e) {
    steps.push({ name: 'Superuser login', ok: false, message: e.message });
    return steps;
  }
  try {
    const found = await su.q(schemaSql[0], [schemaSql[1]]);
    if (expect === 'new') {
      steps.push(found
        ? { name: 'New schema is free', ok: false, message: `Schema/role "${b.schema}" already exists — choose another name` }
        : { name: 'New schema is free', ok: true, message: `"${b.schema}" does not exist yet (will be created)` });
    } else {
      steps.push(found
        ? { name: 'Schema exists', ok: true, message: `Schema "${b.schema}" found` }
        : { name: 'Schema exists', ok: false, message: `Schema "${b.schema}" not found in database "${b.service}"` });
    }
  } catch (e) { steps.push({ name: 'Schema exists', ok: false, message: e.message }); }
  finally { await su.close().catch(() => {}); }

  if (expect !== 'new' && steps.every(x => x.ok) && b.schemaPassword) {
    try {
      const sc = await open(b.schema, b.schemaPassword);
      await sc.close().catch(() => {});
      steps.push({ name: 'Schema role login', ok: true, message: `Role "${b.schema}" password is correct` });
    } catch (e) { steps.push({ name: 'Schema role login', ok: false, message: e.message }); }
  }
  return steps;
};

module.exports = { testDbConnection };