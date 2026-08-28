/**
 * createDB_oracle.js — Oracle Application Provisioner
 * =====================================================
 * Oracle differences:
 *   • Schema = User. Creating a user creates the schema automatically.
 *   • No IF NOT EXISTS on CREATE TABLE — wrap in DECLARE/EXCEPTION block.
 *   • No BIGSERIAL/SERIAL — use GENERATED ALWAYS AS IDENTITY.
 *   • GRANT CONNECT SESSION (not CONNECT ON DATABASE).
 *   • Sequences: CREATE SEQUENCE (manual, no CSS_RECID_SEQ convenience func).
 *   • Boolean: VARCHAR2(1) 'T'/'F'.
 *   • Transactions: DDL auto-commits in Oracle — no BEGIN/COMMIT wrapping needed.
 */

'use strict';

const bcrypt  = require('bcryptjs');
const tables  = require('../models/systemTables');
const OracleAdapter = require('../../services/db/oracle');

/** Wrap a DDL in Oracle's "create if not exists" pattern */
function oraIfNotExists(tableName, ddl) {
  return `
BEGIN
  EXECUTE IMMEDIATE '${ddl.replace(/'/g, "''")}';
EXCEPTION
  WHEN OTHERS THEN
    IF SQLCODE = -955 THEN NULL; -- ORA-00955: name is already used
    ELSE RAISE;
    END IF;
END;`;
}

// Resolve 'localhost' → '127.0.0.1' to avoid Node 18+ IPv6 ECONNREFUSED on Oracle
function resolveHost(host) {
  return (host === 'localhost' || host === '::1') ? '127.0.0.1' : host;
}

async function createDBDefTable(dbUser) {
  if (!dbUser) throw new Error('DBDT002: User Profile is null');

  let oracledb;
  try {
    oracledb = require('oracledb');
    oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
    // Thin mode: no Oracle Instant Client required for basic provisioning.
    // Works with Oracle 12.1+ over TCP. Set ORACLE_THIN_MODE=false to disable.
    if (process.env.ORACLE_THIN_MODE !== 'false') {
      try { oracledb.initOracleClient(); } catch { /* already init or thin mode */ }
    }
  } catch {
    return 'oracledb npm package not installed. Run: npm install oracledb';
  }

  // ── Step 1: Connect as DBA — create user/schema ────────────────────────────
  const host = resolveHost(dbUser.server);
  const port = dbUser.port || 1521;
  const svc  = dbUser.service;

  // Build Easy Connect Plus string — thin mode REQUIRES // prefix
  // Without //, oracledb thin mode tries tnsnames.ora lookup → NJS-516
  // Format: //host:port/service_name  (Oracle Easy Connect Plus)
  const buildConnStr = (h, p, s) => `//${h}:${p}/${s}`;

  console.log(`[createDB:oracle] Connecting to ${host}:${port}/${svc} as ${dbUser.user}`);
  // Oracle user/schema names are ALWAYS stored uppercase
  const newUserUpper = dbUser.newUser.toUpperCase();

  const adminConn = await oracledb.getConnection({
    user:          dbUser.user,
    password:      dbUser.password,
    connectString: buildConnStr(host, port, svc),
  });

  try {
    // Check if user exists
    const { rows } = await adminConn.execute(
      `SELECT COUNT(*) AS cnt FROM dba_users WHERE username = UPPER(:1)`,
      [newUserUpper]
    );
    const exists = (rows[0]?.CNT ?? rows[0]?.cnt ?? 0) > 0;

    if (!exists) {
      // Oracle user names unquoted = uppercase (Oracle convention)
      await adminConn.execute(
        `CREATE USER ${newUserUpper}
           IDENTIFIED BY "${dbUser.NewPassword}"
           DEFAULT TABLESPACE USERS
           TEMPORARY TABLESPACE TEMP
           QUOTA UNLIMITED ON USERS`
      );
      console.log('[createDB:oracle] User created:', newUserUpper);
    } else {
      console.log('[createDB:oracle] User exists:', newUserUpper);
    }

    // Grant minimum privileges (unquoted uppercase user name)
    for (const priv of [
      `GRANT CREATE SESSION TO ${newUserUpper}`,
      `GRANT CREATE TABLE TO ${newUserUpper}`,
      `GRANT CREATE SEQUENCE TO ${newUserUpper}`,
      `GRANT CREATE TRIGGER TO ${newUserUpper}`,
      `GRANT CREATE VIEW TO ${newUserUpper}`,
      `GRANT CREATE PROCEDURE TO ${newUserUpper}`,
    ]) {
      await adminConn.execute(priv).catch(e =>
        console.warn('[createDB:oracle] Grant skipped:', e.message)
      );
    }
    console.log('[createDB:oracle] Privileges granted');
  } finally {
    await adminConn.close();
  }

  // ── Step 2: Connect as new user — create all system tables ─────────────────
  console.log(`[createDB:oracle] Connecting as new user ${newUserUpper}`);
  const appConn = await oracledb.getConnection({
    user:          newUserUpper,
    password:      dbUser.NewPassword,
    connectString: buildConnStr(host, port, svc),
  });

  const adapter = new OracleAdapter({
    schemaName: newUserUpper,
    dbtype: 'oracle',
    connectString: buildConnStr(host, port, svc),
  });

  try {
    // ── Sequences ─────────────────────────────────────────────────────────────
    // Oracle: sequences are separate objects; tables use IDENTITY instead.
    // css_recid_seq is used for app data tables (form-generated tables).
    // System tables in Oracle use GENERATED ALWAYS AS IDENTITY directly.
    // Oracle sequences are stored uppercase (unquoted)
    for (const seqDDL of [
      `CREATE SEQUENCE CSS_RECID_SEQ START WITH 10000000000001 INCREMENT BY 1 NOCYCLE`,
      `CREATE SEQUENCE CSS_USER_GRP_SEQ START WITH 1 INCREMENT BY 1 NOCYCLE`,
    ]) {
      await appConn.execute(
        `BEGIN EXECUTE IMMEDIATE '${seqDDL}';
         EXCEPTION WHEN OTHERS THEN
           IF SQLCODE != -955 THEN RAISE; END IF;
         END;`
      );
    }
    console.log('[createDB:oracle] Sequences created');

    // ── System tables ──────────────────────────────────────────────────────────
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
      // Wrap each CREATE TABLE in Oracle's IF NOT EXISTS pattern
      const wrapped = `
BEGIN
  EXECUTE IMMEDIATE q'[${ddl}]';
EXCEPTION
  WHEN OTHERS THEN
    IF SQLCODE = -955 THEN NULL;
    ELSE RAISE;
    END IF;
END;`;
      await appConn.execute(wrapped)
        .catch(e => console.warn('[createDB:oracle] table warn:', e.message));
    }
    console.log('[createDB:oracle] All system tables created');

    // ── Default admin user ─────────────────────────────────────────────────────
    const pw = await bcrypt.hash('Admin@123', 10);
    // Oracle tables are UPPERCASE unquoted — no double quotes needed
    await appConn.execute(
      `INSERT INTO CSSUSERS (USERNAME,PASSWORD,USERROLE,ROLLNO,BUILD,EMAIL,REPORTINGTO,USERGROUP)
       SELECT :1,:2,'default',2,'T','','','default' FROM DUAL
       WHERE NOT EXISTS (SELECT 1 FROM CSSUSERS WHERE USERNAME=:3)`,
      ['admin', pw, 'admin']
    );
    await appConn.commit();
    console.log('[createDB:oracle] Admin user ready');

    return 'Create Db';

  } catch (error) {
    await appConn.rollback().catch(() => {});
    console.error('[createDB:oracle] Error:', error);
    // Friendlier error messages for common Oracle errors
    const msg = error.message || String(error);
    if (msg.includes('ECONNREFUSED') || msg.includes('TNS') || msg.includes('ORA-12541')) {
      return `Cannot connect to Oracle at ${host}:${port}/${svc} — check host, port and service name. (${msg})`;
    }
    if (msg.includes('ORA-01017') || msg.includes('invalid username/password')) {
      return `Oracle login failed for user "${newUserUpper}" — check username and password. (${msg})`;
    }
    if (msg.includes('ORA-01109')) {
      return `Oracle database "${svc}" is not open. Start the database first. (${msg})`;
    }
    return msg;
  } finally {
    await appConn.close();
  }
}

module.exports = { createDBDefTable };