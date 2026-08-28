/**
 * createDB_mssql.js — SQL Server Application Provisioner
 * ========================================================
 * SQL Server differences:
 *   • Login (server-level) + User (database-level) — two separate objects.
 *   • Schema = CREATE SCHEMA inside a specific database.
 *   • IF NOT EXISTS via: IF OBJECT_ID(N'table', N'U') IS NULL CREATE TABLE ...
 *   • Sequences: CREATE SEQUENCE (SQL Server 2012+), use NEXT VALUE FOR.
 *   • Boolean: BIT.
 *   • GETDATE() instead of NOW().
 *   • NVARCHAR instead of VARCHAR for Unicode.
 *   • IDENTITY(1,1) for auto-increment PKs.
 */

'use strict';

const bcrypt  = require('bcryptjs');
const tables  = require('../models/systemTables');
const MssqlAdapter = require('../../services/db/mssql');

async function createDBDefTable(dbUser) {
  if (!dbUser) throw new Error('DBDT002: User Profile is null');

  let sql;
  try {
    sql = require('mssql');
  } catch {
    return 'mssql npm package not installed. Run: npm install mssql';
  }

  const connCfg = {
    server:   dbUser.server,
    port:     parseInt(dbUser.port) || 1433,
    database: dbUser.service,
    user:     dbUser.user,
    password: dbUser.password,
    options: { encrypt: false, trustServerCertificate: true, enableArithAbort: true },
    pool: { max: 2, min: 1, idleTimeoutMillis: 10000 },
  };

  // ── Step 1: Connect as sysadmin — create login + user + schema ─────────────
  const adminPool = await sql.connect(connCfg);
  try {
    // Create LOGIN (server-level)
    const loginCheck = await adminPool.request().query(
      `SELECT COUNT(*) AS cnt FROM sys.server_principals WHERE name = '${dbUser.newUser}'`
    );
    if ((loginCheck.recordset[0]?.cnt ?? 0) === 0) {
      await adminPool.request().query(
        `CREATE LOGIN [${dbUser.newUser}] WITH PASSWORD = '${dbUser.NewPassword.replace(/'/g, "''")}'`
      );
      console.log('[createDB:mssql] Login created:', dbUser.newUser);
    } else {
      console.log('[createDB:mssql] Login exists:', dbUser.newUser);
    }

    // Create DATABASE USER
    await adminPool.request().query(`
      IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = '${dbUser.newUser}')
        CREATE USER [${dbUser.newUser}] FOR LOGIN [${dbUser.newUser}]
    `);

    // Create SCHEMA owned by the new user
    await adminPool.request().query(`
      IF NOT EXISTS (SELECT 1 FROM sys.schemas WHERE name = '${dbUser.newUser}')
        EXEC ('CREATE SCHEMA [${dbUser.newUser}] AUTHORIZATION [${dbUser.newUser}]')
    `);

    // Grant schema permissions
    await adminPool.request().query(`
      GRANT CONTROL ON SCHEMA::[${dbUser.newUser}] TO [${dbUser.newUser}]
    `).catch(e => console.warn('[createDB:mssql] grant warn:', e.message));

    // Grant connect
    await adminPool.request().query(`
      GRANT CONNECT TO [${dbUser.newUser}]
    `).catch(e => console.warn('[createDB:mssql] connect grant warn:', e.message));

    console.log('[createDB:mssql] Schema and permissions ready');
  } finally {
    await adminPool.close();
  }

  // ── Step 2: Connect as new user — create all system tables ─────────────────
  const appPool = await sql.connect({
    ...connCfg,
    user:     dbUser.newUser,
    password: dbUser.NewPassword,
  });

  const adapter = new MssqlAdapter({
    schemaName: dbUser.newUser,
    dbtype: 'mssql',
  });

  try {
    const req = () => appPool.request();

    // ── Sequence ─────────────────────────────────────────────────────────────
    await req().query(`
      IF NOT EXISTS (SELECT 1 FROM sys.sequences
                     WHERE name = 'css_recid_seq'
                       AND schema_id = SCHEMA_ID('${dbUser.newUser}'))
        CREATE SEQUENCE [${dbUser.newUser}].[css_recid_seq]
          AS BIGINT
          START WITH 10000000000001
          INCREMENT BY 1
          NO CYCLE
    `);
    await req().query(`
      IF NOT EXISTS (SELECT 1 FROM sys.sequences
                     WHERE name = 'css_user_grp_seq'
                       AND schema_id = SCHEMA_ID('${dbUser.newUser}'))
        CREATE SEQUENCE [${dbUser.newUser}].[css_user_grp_seq]
          AS INT
          START WITH 1
          INCREMENT BY 1
          NO CYCLE
    `);
    console.log('[createDB:mssql] Sequences created');

    // ── System tables ─────────────────────────────────────────────────────────
    const ddls = [
      tables.sqlCssuseraccess(adapter),
      tables.sqlCssusergroups(adapter),
      tables.sqlCssconnections(adapter),
      tables.sqlNotificationTable(adapter),
      tables.sqlCssforms(adapter),
      tables.sqlCssdocuments(adapter),
      tables.sqlCssdcfields(adapter),
      tables.sqlCsspages(adapter),
      tables.sqlCssusers(adapter),
      tables.sqlCssfilldatas(adapter),
      tables.sqlCssfilldatamaps(adapter),
      tables.sqlCssiviews(adapter),
      tables.sqlCssdashboards(adapter),
      tables.sqlCsscardpermissions(adapter),
      tables.sqlCssauditlog(adapter),
      tables.sqlChatRoom(adapter),
      tables.sqlChatMember(adapter),
      tables.sqlChatMessage(adapter),
      tables.sqlChatRead(adapter),
      tables.sqlCsschatbot(adapter),
      tables.sqlDpdpAuditLog(adapter),
      tables.sqlDpdpConsentLog(adapter),
      tables.sqlDpdpDataRequests(adapter),
    ];

    for (const ddl of ddls) {
      await req().query(ddl)
        .catch(e => console.warn('[createDB:mssql] table warn:', e.message));
    }

    // Indexes
    await req().query(`
      IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_cssaudit_app_form')
        CREATE INDEX idx_cssaudit_app_form ON [${dbUser.newUser}].[cssauditlog](appname, formname)
    `).catch(()=>{});
    await req().query(`
      IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_cssaudit_loggedon')
        CREATE INDEX idx_cssaudit_loggedon ON [${dbUser.newUser}].[cssauditlog](loggedon DESC)
    `).catch(()=>{});

    console.log('[createDB:mssql] All system tables created');

    // ── Default admin user ─────────────────────────────────────────────────────
    const pw = await bcrypt.hash('Admin@123', 10);
    await req().query(`
      IF NOT EXISTS (SELECT 1 FROM [${dbUser.newUser}].[cssusers] WHERE username = 'admin')
        INSERT INTO [${dbUser.newUser}].[cssusers]
          (username, password, userrole, rollno, build, email, reportingto, usergroup)
        VALUES ('admin', '${pw.replace(/'/g, "''")}', 'default', 2, 'T', '', '', 'default')
    `);
    console.log('[createDB:mssql] Admin user ready');

    return 'Create Db';

  } catch (error) {
    console.error('[createDB:mssql] Error:', error);
    return error.message;
  } finally {
    await appPool.close();
  }
}

module.exports = { createDBDefTable };