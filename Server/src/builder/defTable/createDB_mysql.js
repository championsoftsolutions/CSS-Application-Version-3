/**
 * createDB_mysql.js — MySQL / MariaDB Application Provisioner
 * =============================================================
 * MySQL differences:
 *   • Schema = Database. CREATE DATABASE + CREATE USER + GRANT.
 *   • CREATE TABLE IF NOT EXISTS — supported natively ✓
 *   • No sequences natively — use AUTO_INCREMENT + css_recid emulation table.
 *   • Boolean: TINYINT(1).
 *   • NOW() for timestamps ✓ (same as PG).
 *   • Backtick quoting for identifiers.
 *   • NVARCHAR → VARCHAR with utf8mb4 charset.
 *   • CASCADE FK on chat tables require ENGINE=InnoDB.
 */

'use strict';

const bcrypt  = require('bcryptjs');
const tables  = require('../models/systemTables');
const MysqlAdapter = require('../../services/db/mysql');

async function createDBDefTable(dbUser) {
  if (!dbUser) throw new Error('DBDT002: User Profile is null');

  let mysql;
  try {
    mysql = require('mysql2/promise');
  } catch {
    return 'mysql2 npm package not installed. Run: npm install mysql2';
  }

  // ── Step 1: Connect as root/admin — create DB + user ───────────────────────
  const adminConn = await mysql.createConnection({
    host:     dbUser.server,
    port:     parseInt(dbUser.port) || 3306,
    user:     dbUser.user,
    password: dbUser.password,
    charset:  'utf8mb4',
  });

  try {
    // Create database (schema) if not exists
    await adminConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbUser.newUser}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    console.log('[createDB:mysql] Database ready:', dbUser.newUser);

    // Create user if not exists
    const [[{ cnt }]] = await adminConn.query(
      `SELECT COUNT(*) AS cnt FROM mysql.user WHERE user = ? AND host = '%'`,
      [dbUser.newUser]
    );
    if (cnt === 0) {
      await adminConn.query(
        `CREATE USER ?@'%' IDENTIFIED BY ?`,
        [dbUser.newUser, dbUser.NewPassword]
      );
      console.log('[createDB:mysql] User created:', dbUser.newUser);
    } else {
      console.log('[createDB:mysql] User exists:', dbUser.newUser);
    }

    // Grant all on the new database
    await adminConn.query(
      `GRANT ALL PRIVILEGES ON \`${dbUser.newUser}\`.* TO ?@'%'`,
      [dbUser.newUser]
    );
    await adminConn.query(`FLUSH PRIVILEGES`);
    console.log('[createDB:mysql] Grants applied');
  } finally {
    await adminConn.end();
  }

  // ── Step 2: Connect as new user to their database ───────────────────────────
  const appConn = await mysql.createConnection({
    host:     dbUser.server,
    port:     parseInt(dbUser.port) || 3306,
    database: dbUser.newUser,
    user:     dbUser.newUser,
    password: dbUser.NewPassword,
    charset:  'utf8mb4',
  });

  const adapter = new MysqlAdapter({
    schemaName: dbUser.newUser,
    dbtype: 'mysql',
  });

  try {
    // ── Sequence emulation table ─────────────────────────────────────────────
    // MySQL has no native sequences. We use a single-row table.
    // Each INSERT to a form table uses AUTO_INCREMENT on individual tables.
    // For the shared css_recid_seq pattern, we maintain this helper table.
    await appConn.query(`
      CREATE TABLE IF NOT EXISTS \`css_recid_seq\` (
        \`val\` BIGINT NOT NULL DEFAULT 10000000000001
      ) ENGINE=InnoDB
    `);
    await appConn.query(`
      INSERT INTO \`css_recid_seq\` (\`val\`)
      SELECT 10000000000001
      WHERE NOT EXISTS (SELECT 1 FROM \`css_recid_seq\`)
    `);

    await appConn.query(`
      CREATE TABLE IF NOT EXISTS \`css_user_grp_seq\` (
        \`val\` INT NOT NULL DEFAULT 1
      ) ENGINE=InnoDB
    `);
    await appConn.query(`
      INSERT INTO \`css_user_grp_seq\` (\`val\`)
      SELECT 1
      WHERE NOT EXISTS (SELECT 1 FROM \`css_user_grp_seq\`)
    `);
    console.log('[createDB:mysql] Sequence emulation tables ready');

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
      // MySQL needs ENGINE=InnoDB appended for FK support
      const ddlEngine = ddl.trim().endsWith(')') ? ddl + ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : ddl;
      await appConn.query(ddlEngine)
        .catch(e => console.warn('[createDB:mysql] table warn:', e.message));
    }

    // Indexes
    await appConn.query(`
      CREATE INDEX IF NOT EXISTS idx_cssaudit_app_form ON \`cssauditlog\` (appname, formname)
    `).catch(()=>{});
    await appConn.query(`
      CREATE INDEX IF NOT EXISTS idx_cssaudit_loggedon ON \`cssauditlog\` (loggedon DESC)
    `).catch(()=>{});

    console.log('[createDB:mysql] All system tables created');

    // ── Default admin user ─────────────────────────────────────────────────────
    const pw = await bcrypt.hash('Admin@123', 10);
    await appConn.query(`
      INSERT IGNORE INTO \`cssusers\`
        (username, password, userrole, rollno, build, email, reportingto, usergroup)
      VALUES ('admin', ?, 'default', 2, 'T', '', '', 'default')
    `, [pw]);
    console.log('[createDB:mysql] Admin user ready');

    return 'Create Db';

  } catch (error) {
    console.error('[createDB:mysql] Error:', error);
    return error.message;
  } finally {
    await appConn.end();
  }
}

module.exports = { createDBDefTable };