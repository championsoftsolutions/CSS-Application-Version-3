/**
 * createDB_postgres.js — PostgreSQL Application Provisioner
 * ===========================================================
 * Refactored from the original createDB.js.
 * Uses systemTables.js for all DDL so table definitions are
 * shared across all DB provisioners.
 */

'use strict';

const { Pool }    = require('pg');
const bcrypt      = require('bcryptjs');
const tables      = require('../models/systemTables');
const PostgresAdapter = require('../../services/db/postgres');

function quoteIdent(name)   { return '"' + String(name).replace(/"/g, '""') + '"'; }
function quoteLiteral(value){ return "'"  + String(value).replace(/'/g, "''") + "'"; }

async function createDBDefTable(dbUser) {
  if (!dbUser) throw new Error('DBDT002: User Profile is null');

  // ── Step 1: Connect as superuser — create role + schema ────────────────────
  const adminPool = new Pool({
    host:     dbUser.server,
    port:     parseInt(dbUser.port) || 5432,
    database: dbUser.service,
    user:     dbUser.user,
    password: dbUser.password,
  });

  const adminClient = await adminPool.connect();
  try {
    if (dbUser.sql) await adminClient.query(dbUser.sql);

    const roleIdent = quoteIdent(dbUser.newUser);

    // Create role if not exists
    const { rows: roleRows } = await adminClient.query(
      `SELECT 1 FROM pg_roles WHERE rolname = $1`, [dbUser.newUser]
    );
    if (roleRows.length === 0) {
      await adminClient.query(
        `CREATE ROLE ${roleIdent} WITH LOGIN PASSWORD ${quoteLiteral(dbUser.NewPassword)}`
      );
      console.log('[createDB:pg] Role created:', dbUser.newUser);
    } else {
      console.log('[createDB:pg] Role exists:', dbUser.newUser);
    }

    await adminClient.query(
      `CREATE SCHEMA IF NOT EXISTS ${roleIdent} AUTHORIZATION ${roleIdent}`
    );
    await adminClient.query(
      `GRANT ALL PRIVILEGES ON SCHEMA ${roleIdent} TO ${roleIdent}`
    );
    await adminClient.query(
      `GRANT CONNECT ON DATABASE ${quoteIdent(dbUser.service)} TO ${roleIdent}`
    );

    // Grant shared views (non-fatal)
    for (const view of ['user_voucher_type_list']) {
      await adminClient.query(`GRANT SELECT ON ${view} TO ${roleIdent}`)
        .catch(e => console.warn(`[createDB:pg] GRANT ${view} skipped:`, e.message));
    }
  } finally {
    adminClient.release();
    await adminPool.end();
    console.log('[createDB:pg] Admin pool closed');
  }

  // ── Step 2: Connect as new role + create all system tables ─────────────────
  const appPool = new Pool({
    host:     dbUser.server,
    port:     parseInt(dbUser.port) || 5432,
    database: dbUser.service,
    user:     dbUser.newUser,
    password: dbUser.NewPassword,
    options:  `--search_path=${dbUser.newUser}`,
  });

  // Build a minimal adapter just for DDL generation
  const adapter = new PostgresAdapter({
    schemaName: dbUser.newUser,
    dbtype: 'postgres',
  });
  // Patch adapter.cfg so colType() works without a pool
  adapter.cfg.dbtype = 'postgres';

  let client;
  try {
    client = await appPool.connect();
    console.log('[createDB:pg] Connected as:', dbUser.newUser);

    // ── Sequences ────────────────────────────────────────────────────────────
    await client.query('BEGIN');
    await client.query(`
      CREATE SEQUENCE IF NOT EXISTS css_recid_seq
        START WITH  10000000000001
        MAXVALUE    9223372036854775807
        MINVALUE    10000000000000
        NO CYCLE
    `);
    await client.query(`
      CREATE SEQUENCE IF NOT EXISTS css_user_grp_seq
        START WITH 1
        MAXVALUE   9223372036854775807
        MINVALUE   1
        NO CYCLE
    `);
    await client.query('COMMIT');
    console.log('[createDB:pg] Sequences created');

    // ── All system tables — each run individually (no wrapping transaction)
    // so a syntax error in one DDL doesn't abort the rest via PG transaction
    const ddlMap = [
      ['cssuseraccess',       () => tables.sqlCssuseraccess(adapter)],
      ['cssusergroups',       () => tables.sqlCssusergroups(adapter)],
      ['cssconnections',      () => tables.sqlCssconnections(adapter)],
      ['notification_table',  () => tables.sqlNotificationTable(adapter)],
      ['cssforms',            () => tables.sqlCssforms(adapter)],
      ['cssdocuments',        () => tables.sqlCssdocuments(adapter)],
      ['cssdcfields',         () => tables.sqlCssdcfields(adapter)],
      ['csspages',            () => tables.sqlCsspages(adapter)],
      ['cssusers',            () => tables.sqlCssusers(adapter)],
      ['cssfilldatas',        () => tables.sqlCssfilldatas(adapter)],
      ['cssfilldatamaps',     () => tables.sqlCssfilldatamaps(adapter)],
      ['cssiviews',           () => tables.sqlCssiviews(adapter)],
      ['cssdashboards',       () => tables.sqlCssdashboards(adapter)],
      ['csscardpermissions',  () => tables.sqlCsscardpermissions(adapter)],
      ['cssauditlog',         () => tables.sqlCssauditlog(adapter)],
      ['chat_room',           () => tables.sqlChatRoom(adapter)],
      ['chat_member',         () => tables.sqlChatMember(adapter)],
      ['chat_message',        () => tables.sqlChatMessage(adapter)],
      ['chat_read',           () => tables.sqlChatRead(adapter)],
      ['csschatbot',          () => tables.sqlCsschatbot(adapter)],
      ['dpdp_audit_log',      () => tables.sqlDpdpAuditLog(adapter)],
      ['dpdp_consent_log',    () => tables.sqlDpdpConsentLog(adapter)],
      ['dpdp_data_requests',  () => tables.sqlDpdpDataRequests(adapter)],
    ];

    for (const [tblName, ddlFn] of ddlMap) {
      try {
        const ddl = ddlFn();
        await client.query(ddl);
        console.log(`[createDB:pg] ✅ ${tblName}`);
      } catch (e) {
        console.warn(`[createDB:pg] ⚠ ${tblName}: ${e.message}`);
      }
    }

    // Indexes — also isolated
    await client.query(`CREATE INDEX IF NOT EXISTS idx_cssaudit_app_form ON cssauditlog(appname, formname)`).catch(()=>{});
    await client.query(`CREATE INDEX IF NOT EXISTS idx_cssaudit_loggedon  ON cssauditlog(loggedon DESC)`).catch(()=>{});

    console.log('[createDB:pg] All system tables created');

    // ── Default admin user ───────────────────────────────────────────────────
    await client.query('BEGIN');
    const pw = await bcrypt.hash('Admin@123', 10);
    await client.query(`
      INSERT INTO cssusers (username, password, userrole, rollno, build, email, reportingto, usergroup)
      VALUES ($1,$2,'default',2,'T','','','default')
      ON CONFLICT (username) DO NOTHING
    `, ['admin', pw]);
    await client.query('COMMIT');
    console.log('[createDB:pg] Admin user ready');

    return 'Create Db';

  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('[createDB:pg] Error:', error);
    return error.message;
  } finally {
    if (client) client.release();
    await appPool.end();
  }
}

module.exports = { createDBDefTable };