/**
 * createDB.js
 * Creates a new application schema + all default tables in PostgreSQL.
 */

const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const {
  initForm, initDocument, initField, initPage,
  initUserTable, initFillData, initFillDataMap,
  initIViewData, initDashBoard, initUserRoleDashboard, initUpdateMap, initNotificationTable, initChatTables, initChatbotTable, initAuditLog,
} = require('../models/initTables');

async function createDBDefTable(dbUser) {
  if (!dbUser) throw new Error('DBDT002: User Profile is null');

  // ── Step 1: Connect as superuser ─────────────────────────────────────────
  const adminPool = new Pool({
    host:     dbUser.server,
    port:     parseInt(dbUser.port) || 5432,
    database: dbUser.service,
    user:     dbUser.user,
    password: dbUser.password,
  });

  const adminClient = await adminPool.connect();

  try {
    if (dbUser.sql) {
      await adminClient.query(dbUser.sql);
    }

    const roleIdent = quoteIdent(dbUser.newUser);

    const { rows: roleRows } = await adminClient.query(
      `SELECT 1 FROM pg_roles WHERE rolname = $1`,
      [dbUser.newUser]
    );

    if (roleRows.length === 0) {
      await adminClient.query(
        `CREATE ROLE ${roleIdent} WITH LOGIN PASSWORD ${quoteLiteral(dbUser.NewPassword)}`
      );
      console.log('[createDB] Role created:', dbUser.newUser);
    } else {
      console.log('[createDB] Role already exists:', dbUser.newUser);
    }

    await adminClient.query(
      `CREATE SCHEMA IF NOT EXISTS ${roleIdent} AUTHORIZATION ${roleIdent}`
    );
    console.log('[createDB] Schema ready:', dbUser.newUser);

    await adminClient.query(
      `GRANT ALL PRIVILEGES ON SCHEMA ${roleIdent} TO ${roleIdent}`
    );

    // Grant SELECT on any shared views the app user needs to query.
    // These views are typically owned by the superuser in public schema and
    // the app role has no access by default.
    const sharedViews = [
      'user_voucher_type_list',
    ];
    for (const view of sharedViews) {
      await adminClient.query(
        `GRANT SELECT ON ${view} TO ${roleIdent}`
      ).catch(err =>
        // Non-fatal — view may not exist in every installation
        console.warn(`[createDB] GRANT on ${view} skipped: ${err.message}`)
      );
    }

    // FIX: Also grant connect on the database so the role can log in
    await adminClient.query(
      `GRANT CONNECT ON DATABASE ${quoteIdent(dbUser.service)} TO ${roleIdent}`
    );

  } finally {
    adminClient.release();
    await adminPool.end();
    console.log('[createDB] Admin pool closed');
  }

  // ── Step 2: Connect as new role + build all tables ────────────────────────
  const appPool = new Pool({
    host:     dbUser.server,
    port:     parseInt(dbUser.port) || 5432,
    database: dbUser.service,
    user:     dbUser.newUser,
    password: dbUser.NewPassword,
    options:  `--search_path=${dbUser.newUser}`,
  });

  // FIX: appPool.connect() moved INSIDE try so errors are caught + returned
  let client;
  try {
    client = await appPool.connect();
    console.log('[createDB] Connected as:', dbUser.newUser);

    // ── Transaction 1: Sequences ────────────────────────────────────────────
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
    console.log('[createDB] Sequences created');

    // ── Transaction 2: Core tables ──────────────────────────────────────────
    await client.query('BEGIN');

    await client.query(`
      CREATE TABLE IF NOT EXISTS cssuseraccess (
        rollname   VARCHAR(20),
        tscreen    VARCHAR(15),
        caption    VARCHAR(100),
        stype      VARCHAR(1),
        updatedon  VARCHAR(25),
        can_new    BOOLEAN DEFAULT TRUE,
        can_view   BOOLEAN DEFAULT TRUE,
        can_edit   BOOLEAN DEFAULT TRUE,
        can_delete BOOLEAN DEFAULT TRUE,
        can_all    BOOLEAN DEFAULT TRUE
      )
    `);
    // Migration: add CRUD + data-visibility columns to existing cssuseraccess tables
    for (const col of ['can_new','can_view','can_edit','can_delete','can_all']) {
      await client.query(`ALTER TABLE cssuseraccess ADD COLUMN IF NOT EXISTS ${col} BOOLEAN DEFAULT TRUE`).catch(()=>{})
    }

    // ── DPDP Audit Log Table ──────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS dpdp_audit_log (
        id          BIGSERIAL PRIMARY KEY,
        event_type  VARCHAR(20) NOT NULL,  -- 'VIEW','EDIT','DELETE','EXPORT','CONSENT','REQUEST'
        screen      VARCHAR(50),           -- form/screen name
        record_id   VARCHAR(100),          -- recid of the accessed record
        pii_fields  TEXT,                  -- JSON array of PII field names accessed
        username    VARCHAR(100),          -- who accessed
        ip_address  VARCHAR(50),           -- client IP
        purpose     VARCHAR(200),          -- why (auto or user-provided)
        outcome     VARCHAR(20),           -- 'SUCCESS','DENIED','PARTIAL'
        logged_on   TIMESTAMPTZ DEFAULT NOW(),
        extra       TEXT                   -- JSON for consent/request details
      )
    `).catch(()=>{})

    await client.query(`
      CREATE TABLE IF NOT EXISTS dpdp_consent_log (
        id          BIGSERIAL PRIMARY KEY,
        record_id   VARCHAR(100),
        screen      VARCHAR(50),
        username    VARCHAR(100),
        consent_for VARCHAR(200),          -- what data/purpose consent is for
        granted     BOOLEAN,
        granted_on  TIMESTAMPTZ DEFAULT NOW(),
        expires_on  TIMESTAMPTZ,
        notes       TEXT
      )
    `).catch(()=>{})

    await client.query(`
      CREATE TABLE IF NOT EXISTS dpdp_data_requests (
        id            BIGSERIAL PRIMARY KEY,
        request_type  VARCHAR(30),   -- 'ACCESS','ERASURE','CORRECTION','PORTABILITY'
        requester     VARCHAR(100),
        record_id     VARCHAR(100),
        screen        VARCHAR(50),
        status        VARCHAR(20) DEFAULT 'PENDING',   -- PENDING,IN_PROGRESS,COMPLETED,REJECTED
        requested_on  TIMESTAMPTZ DEFAULT NOW(),
        completed_on  TIMESTAMPTZ,
        handled_by    VARCHAR(100),
        notes         TEXT
      )
    `).catch(()=>{})

    await client.query(`
      CREATE TABLE IF NOT EXISTS cssusergroups (
        groupid    INTEGER      DEFAULT nextval('css_user_grp_seq'),
        groupname  VARCHAR(30),
        userroles  VARCHAR(250)
      )
    `);

    // ── User Groups model (uses cssusergroups directly) ───────────────────────
    // groupname    — display name for the group (e.g. "Sales Manager")
    // userroles    — comma-separated list of role names (each maps to a
    //                cssuseraccess.rollname — see role-management endpoints)
    //
    // At login the server resolves: user.userrole (group name) →
    // cssusergroups.userroles (CSV of role names) → cssuseraccess.tscreen[]
    // (union of all screens granted to those roles).
    //
    // Roles themselves are NOT stored in a separate definitions table; a
    // role is just a `rollname` value in cssuseraccess. Creating a role =
    // inserting access rows under that name. Deleting a role = removing
    // all rows with that rollname.

    await client.query(`
      CREATE TABLE IF NOT EXISTS cssconnections (
        logintime    TIMESTAMPTZ  DEFAULT NOW() NOT NULL,
        username     VARCHAR(50)  NOT NULL,
        usergroup    VARCHAR(250),
        currentpage  VARCHAR(200)
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS notification_table (
        notification_id  SERIAL        PRIMARY KEY,
        user_id          VARCHAR(100),
        title            VARCHAR(200)  NOT NULL,
        message          VARCHAR(1000) NOT NULL,
        type             VARCHAR(20)   DEFAULT 'info',
        priority         VARCHAR(20)   DEFAULT 'medium',
        link             VARCHAR(500),
        linktype         VARCHAR(50),
        linkvalue        VARCHAR(500),
        url              VARCHAR(1000),
        imgpath          VARCHAR(500),
        status           VARCHAR(20)   DEFAULT 'PENDING',
        show_from        TIMESTAMPTZ,
        show_until       TIMESTAMPTZ,
        created_date     TIMESTAMPTZ   DEFAULT NOW(),
        created_by       VARCHAR(100),
        read_date        TIMESTAMPTZ,
        read_by          VARCHAR(100),
        refpage          VARCHAR(5)
      )
    `);

    // Commit before running init functions — each gets its own auto-commit
    // to prevent one failure aborting the whole transaction
    await client.query('COMMIT');

    // Run each table init separately so failures are isolated
    const inits = [
      ['cssforms',            () => initForm(client)],
      ['cssdocuments',        () => initDocument(client)],
      ['cssdcfields',         () => initField(client)],
      ['csspages',            () => initPage(client)],
      ['cssusers',            () => initUserTable(client)],
      ['notification_table',  () => initNotificationTable(client)],
      ['chat tables',         () => initChatTables(client)],
      ['chatbot table',       () => initChatbotTable(client)],
      ['audit log',           () => initAuditLog(client)],
      ['cssfilldata',         () => initFillData(client)],
      ['cssfilldatamap',      () => initFillDataMap(client)],
      ['cssiviews',           () => initIViewData(client)],
      ['cssdashboard',        () => initDashBoard(client)],
      ['cssuserroledashboard',() => initUserRoleDashboard(client)],
    ];

    for (const [name, fn] of inits) {
      try {
        await fn();
        console.log(`[createDB] ✅ ${name}`);
      } catch (e) {
        console.warn(`[createDB] ⚠ ${name}: ${e.message}`);
      }
    }
    console.log('[createDB] All tables created');

    // ── Transaction 3: Default admin user ───────────────────────────────────
    await client.query('BEGIN');

    const defaultAdminPw = await bcrypt.hash('Admin@123', 10);

    await client.query(`
      INSERT INTO cssusers
        (username, password, userrole, rollno, build, email, reportingto, usergroup)
      VALUES
        ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (username) DO NOTHING
    `, [
      'admin',
      defaultAdminPw,
      'default',
      2,
      'T',
      '',
      '',
      'default',
    ]);

    await client.query('COMMIT');
    console.log('[createDB] Admin user inserted');

    return 'Create Db';

  } catch (error) {
    // Rollback only if client connected successfully
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    console.error('[createDBDefTable] Error:', error);
    return error.message;   // always return string — never throw

  } finally {
    if (client) client.release();
    await appPool.end();
  }
}

function quoteIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function quoteLiteral(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

module.exports = { createDBDefTable };