/**
 * db_router/index.js — DB-aware query router
 * 
 * Usage in routes:
 *   const { dbQuery, dbGetClient, CSS_SQL } = require('../db_router');
 *   const { rows } = await dbQuery(app, CSS_SQL.login(username), [username]);
 *
 * CSS_SQL contains pre-built SQL objects for each operation, with variants per DB type.
 */

'use strict';

const fs   = require('fs');
const path = require('path');

const getDbJsonPath = () => path.join(process.env.APP_ROOT || path.dirname(process.execPath) || process.cwd(), 'data/databases.json');

// ── Config resolver ───────────────────────────────────────────────────────────
function resolveDbType(appName) {
  try {
    const { display, database } = JSON.parse(fs.readFileSync(getDbJsonPath(), 'utf8'));
    const idx = display.findIndex(d => d.lable === appName);
    if (idx === -1) return 'postgres';
    const d = display[idx];
    return (d.dbtype || database[idx]?.dbtype || 'postgres').toLowerCase();
  } catch { return 'postgres'; }
}

// ── Placeholder converters ────────────────────────────────────────────────────
// Convert $1,$2... positional params to DB-native placeholders
function toOraclePlaceholders(sql, params = []) {
  const out = []; let i = 1;
  const s = sql.replace(/\$(\d+)/g, (_, n) => {
    out.push(params[parseInt(n) - 1] ?? null);
    return `:b${i++}`;
  });
  return { sql: s, params: out };
}

function toMssqlPlaceholders(sql, params = []) {
  const out = []; let i = 1;
  const s = sql.replace(/\$(\d+)/g, (_, n) => {
    out.push(params[parseInt(n) - 1] ?? null);
    return `@p${i++}`;
  });
  return { sql: s, params: out };
}

function toMysqlPlaceholders(sql, params = []) {
  const out = [];
  const s = sql.replace(/\$(\d+)/g, (_, n) => {
    out.push(params[parseInt(n) - 1] ?? null);
    return '?';
  });
  return { sql: s, params: out };
}

// ── CSS System SQL — DB-native variants ──────────────────────────────────────
const CSS_SQL = {

  // Login queries
  selectUser: (dbtype) => ({
    postgres: `SELECT * FROM cssusers WHERE username = $1`,
    oracle:   `SELECT * FROM cssusers WHERE username = :b1`,
    mssql:    `SELECT * FROM cssusers WHERE username = @p1`,
    mysql:    `SELECT * FROM cssusers WHERE username = ?`,
  }[dbtype] || `SELECT * FROM cssusers WHERE username = $1`),

  checkSession: (dbtype) => ({
    postgres: `SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM cssconnections WHERE username = $1`,
    oracle:   `SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM cssconnections WHERE username = :b1`,
    mssql:    `SELECT COUNT(*) AS cnt FROM cssconnections WHERE username = @p1`,
    mysql:    `SELECT COUNT(*) AS cnt FROM cssconnections WHERE username = ?`,
  }[dbtype] || `SELECT CAST(COUNT(*) AS INTEGER) AS cnt FROM cssconnections WHERE username = $1`),

  insertConnection: (dbtype) => ({
    postgres: `INSERT INTO cssconnections (username, usergroup) VALUES ($1, $2)`,
    oracle:   `INSERT INTO cssconnections (username, usergroup) VALUES (:b1, :b2)`,
    mssql:    `INSERT INTO cssconnections (username, usergroup) VALUES (@p1, @p2)`,
    mysql:    `INSERT INTO cssconnections (username, usergroup) VALUES (?, ?)`,
  }[dbtype] || `INSERT INTO cssconnections (username, usergroup) VALUES ($1, $2)`),

  deleteConnection: (dbtype) => ({
    postgres: `DELETE FROM cssconnections WHERE username = $1`,
    oracle:   `DELETE FROM cssconnections WHERE username = :b1`,
    mssql:    `DELETE FROM cssconnections WHERE username = @p1`,
    mysql:    `DELETE FROM cssconnections WHERE username = ?`,
  }[dbtype] || `DELETE FROM cssconnections WHERE username = $1`),

  updateCurrentPage: (dbtype) => ({
    postgres: `UPDATE cssconnections SET currentpage = $1 WHERE username = $2`,
    oracle:   `UPDATE cssconnections SET currentpage = :b1 WHERE username = :b2`,
    mssql:    `UPDATE cssconnections SET currentpage = @p1 WHERE username = @p2`,
    mysql:    `UPDATE cssconnections SET currentpage = ? WHERE username = ?`,
  }[dbtype] || `UPDATE cssconnections SET currentpage = $1 WHERE username = $2`),

  // Forms
  selectForms: (dbtype) => ({
    postgres: `SELECT tscid, name, caption, layout, createdby, createdon, updateby, updateon FROM cssforms ORDER BY tscid`,
    oracle:   `SELECT tscid, name, caption, layout, createdby, createdon, updateby, updateon FROM cssforms ORDER BY tscid`,
    mssql:    `SELECT tscid, name, caption, layout, createdby, createdon, updateby, updateon FROM cssforms ORDER BY tscid`,
    mysql:    `SELECT tscid, name, caption, layout, createdby, createdon, updateby, updateon FROM cssforms ORDER BY tscid`,
  }[dbtype] || `SELECT tscid, name, caption, layout, createdby, createdon, updateby, updateon FROM cssforms ORDER BY tscid`),

  selectForm: (dbtype) => ({
    postgres: `SELECT * FROM cssforms WHERE TRIM(name) = $1`,
    oracle:   `SELECT * FROM cssforms WHERE TRIM(name) = :b1`,
    mssql:    `SELECT * FROM cssforms WHERE TRIM(name) = @p1`,
    mysql:    `SELECT * FROM cssforms WHERE TRIM(name) = ?`,
  }[dbtype] || `SELECT * FROM cssforms WHERE TRIM(name) = $1`),

  selectDocuments: (dbtype) => ({
    postgres: `SELECT * FROM cssdocuments WHERE TRIM(tscreen) = $1 ORDER BY dcno ASC`,
    oracle:   `SELECT * FROM cssdocuments WHERE TRIM(tscreen) = :b1 ORDER BY dcno ASC`,
    mssql:    `SELECT * FROM cssdocuments WHERE TRIM(tscreen) = @p1 ORDER BY dcno ASC`,
    mysql:    `SELECT * FROM cssdocuments WHERE TRIM(tscreen) = ? ORDER BY dcno ASC`,
  }[dbtype] || `SELECT * FROM cssdocuments WHERE TRIM(tscreen) = $1 ORDER BY dcno ASC`),

  selectFields: (dbtype) => ({
    postgres: `SELECT * FROM cssdcfields WHERE TRIM(tscreen) = $1 ORDER BY tscid`,
    oracle:   `SELECT * FROM cssdcfields WHERE TRIM(tscreen) = :b1 ORDER BY tscid`,
    mssql:    `SELECT * FROM cssdcfields WHERE TRIM(tscreen) = @p1 ORDER BY tscid`,
    mysql:    `SELECT * FROM cssdcfields WHERE TRIM(tscreen) = ? ORDER BY tscid`,
  }[dbtype] || `SELECT * FROM cssdcfields WHERE TRIM(tscreen) = $1 ORDER BY tscid`),

  // Physical columns (table introspection)
  physicalColumns: (dbtype, schemaName) => ({
    postgres: `SELECT column_name, data_type, character_maximum_length
               FROM information_schema.columns
               WHERE table_schema = current_schema() AND table_name = $1`,
    oracle:   `SELECT LOWER(column_name) AS column_name,
                      LOWER(data_type) AS data_type,
                      char_length AS character_maximum_length
               FROM all_tab_columns
               WHERE owner = '${(schemaName||'').toUpperCase()}' AND table_name = UPPER(:b1)
               ORDER BY column_id`,
    mssql:    `SELECT column_name, data_type, character_maximum_length
               FROM information_schema.columns WHERE table_name = @p1`,
    mysql:    `SELECT column_name, data_type, character_maximum_length
               FROM information_schema.columns
               WHERE table_schema = DATABASE() AND table_name = ?`,
  }[dbtype] || `SELECT column_name, data_type, character_maximum_length
                FROM information_schema.columns
                WHERE table_schema = current_schema() AND table_name = $1`),

  tableExists: (dbtype, schemaName) => ({
    postgres: `SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = $1`,
    oracle:   `SELECT 1 FROM all_tables WHERE owner = '${(schemaName||'').toUpperCase()}' AND table_name = UPPER(:b1)`,
    mssql:    `SELECT 1 FROM information_schema.tables WHERE table_name = @p1`,
    mysql:    `SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?`,
  }[dbtype] || `SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = $1`),

  // Users
  selectIsActive: (dbtype) => ({
    postgres: `SELECT isactive FROM cssusers WHERE username = $1`,
    oracle:   `SELECT isactive FROM cssusers WHERE username = :b1`,
    mssql:    `SELECT isactive FROM cssusers WHERE username = @p1`,
    mysql:    `SELECT isactive FROM cssusers WHERE username = ?`,
  }[dbtype] || `SELECT isactive FROM cssusers WHERE username = $1`),

  updatePassword: (dbtype) => ({
    postgres: `UPDATE cssusers SET password = $1, pwdchgdt = CURRENT_DATE WHERE username = $2`,
    oracle:   `UPDATE cssusers SET password = :b1, pwdchgdt = TRUNC(SYSDATE) WHERE username = :b2`,
    mssql:    `UPDATE cssusers SET password = @p1, pwdchgdt = CAST(GETDATE() AS DATE) WHERE username = @p2`,
    mysql:    `UPDATE cssusers SET password = ?, pwdchgdt = CURDATE() WHERE username = ?`,
  }[dbtype] || `UPDATE cssusers SET password = $1, pwdchgdt = CURRENT_DATE WHERE username = $2`),

  // Role access
  selectUserGroups: (dbtype) => ({
    postgres: `SELECT COALESCE(userroles, '') AS userroles FROM cssusergroups WHERE TRIM(groupname) = $1`,
    oracle:   `SELECT COALESCE(userroles, '') AS userroles FROM cssusergroups WHERE TRIM(groupname) = :b1`,
    mssql:    `SELECT COALESCE(userroles, '') AS userroles FROM cssusergroups WHERE TRIM(groupname) = @p1`,
    mysql:    `SELECT COALESCE(userroles, '') AS userroles FROM cssusergroups WHERE TRIM(groupname) = ?`,
  }[dbtype] || `SELECT COALESCE(userroles, '') AS userroles FROM cssusergroups WHERE TRIM(groupname) = $1`),

  selectRoleAccess: (dbtype, roles) => {
    const n = roles.length;
    switch(dbtype) {
      case 'oracle': {
        const ph = roles.map((_,i) => `:b${i+1}`).join(',');
        return `SELECT TRIM(tscreen) AS tscreen,
                  COALESCE(can_new, 'T') AS can_new, COALESCE(can_view, 'T') AS can_view,
                  COALESCE(can_edit, 'T') AS can_edit, COALESCE(can_delete, 'T') AS can_delete,
                  COALESCE(can_all, 'T') AS can_all
                FROM cssuseraccess WHERE TRIM(rollname) IN (${ph})`;
      }
      case 'mssql': {
        const ph = roles.map((_,i) => `@p${i+1}`).join(',');
        return `SELECT TRIM(tscreen) AS tscreen,
                  COALESCE(can_new, 1) AS can_new, COALESCE(can_view, 1) AS can_view,
                  COALESCE(can_edit, 1) AS can_edit, COALESCE(can_delete, 1) AS can_delete,
                  COALESCE(can_all, 1) AS can_all
                FROM cssuseraccess WHERE TRIM(rollname) IN (${ph})`;
      }
      case 'mysql': {
        const ph = roles.map(() => '?').join(',');
        return `SELECT TRIM(tscreen) AS tscreen,
                  COALESCE(can_new, 1) AS can_new, COALESCE(can_view, 1) AS can_view,
                  COALESCE(can_edit, 1) AS can_edit, COALESCE(can_delete, 1) AS can_delete,
                  COALESCE(can_all, 1) AS can_all
                FROM cssuseraccess WHERE TRIM(rollname) IN (${ph})`;
      }
      default: {
        const ph = roles.map((_,i) => `$${i+1}`).join(',');
        return `SELECT TRIM(tscreen) AS tscreen,
                  COALESCE(can_new, true) AS can_new, COALESCE(can_view, true) AS can_view,
                  COALESCE(can_edit, true) AS can_edit, COALESCE(can_delete, true) AS can_delete,
                  COALESCE(can_all, true) AS can_all
                FROM cssuseraccess WHERE TRIM(rollname) IN (${ph})`;
      }
    }
  },

  // Notifications
  fetchNotifications: (dbtype, limit = 5) => ({
    postgres: `SELECT notification_id AS id, title, message, type, priority,
                link, linktype, linkvalue, url, imgpath, created_date
               FROM notification_table
               WHERE status = 'PENDING'
                 AND (show_from IS NULL OR CURRENT_DATE >= DATE(show_from))
                 AND (show_until IS NULL OR CURRENT_DATE <= DATE(show_until))
                 AND (user_id = $1 OR user_id IS NULL)
                 AND (linktype IS NULL OR linktype <> 'Chat')
               ORDER BY CASE priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
                        created_date DESC LIMIT ${limit}`,
    oracle:   `SELECT notification_id AS id, title, message, type, priority,
                link, linktype, linkvalue, url, imgpath, created_date
               FROM notification_table
               WHERE status = 'PENDING'
                 AND (show_from IS NULL OR TRUNC(SYSDATE) >= TRUNC(show_from))
                 AND (show_until IS NULL OR TRUNC(SYSDATE) <= TRUNC(show_until))
                 AND (user_id = :b1 OR user_id IS NULL)
                 AND (linktype IS NULL OR linktype <> 'Chat')
               ORDER BY CASE priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
                        created_date DESC
               FETCH FIRST ${limit} ROWS ONLY`,
    mssql:    `SELECT TOP ${limit} notification_id AS id, title, message, type, priority,
                link, linktype, linkvalue, url, imgpath, created_date
               FROM notification_table
               WHERE status = 'PENDING'
                 AND (show_from IS NULL OR CAST(GETDATE() AS DATE) >= CAST(show_from AS DATE))
                 AND (show_until IS NULL OR CAST(GETDATE() AS DATE) <= CAST(show_until AS DATE))
                 AND (user_id = @p1 OR user_id IS NULL)
                 AND (linktype IS NULL OR linktype <> 'Chat')
               ORDER BY CASE priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
                        created_date DESC`,
    mysql:    `SELECT notification_id AS id, title, message, type, priority,
                link, linktype, linkvalue, url, imgpath, created_date
               FROM notification_table
               WHERE status = 'PENDING'
                 AND (show_from IS NULL OR CURDATE() >= DATE(show_from))
                 AND (show_until IS NULL OR CURDATE() <= DATE(show_until))
                 AND (user_id = ? OR user_id IS NULL)
                 AND (linktype IS NULL OR linktype <> 'Chat')
               ORDER BY CASE priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
                        created_date DESC LIMIT ${limit}`,
  }[dbtype] || ''),

  markNotificationRead: (dbtype) => ({
    postgres: `UPDATE notification_table SET status='READ', read_date=NOW(), read_by=$1 WHERE notification_id=$2`,
    oracle:   `UPDATE notification_table SET status='READ', read_date=SYSDATE, read_by=:b1 WHERE notification_id=:b2`,
    mssql:    `UPDATE notification_table SET status='READ', read_date=GETDATE(), read_by=@p1 WHERE notification_id=@p2`,
    mysql:    `UPDATE notification_table SET status='READ', read_date=NOW(), read_by=? WHERE notification_id=?`,
  }[dbtype] || `UPDATE notification_table SET status='READ', read_date=NOW(), read_by=$1 WHERE notification_id=$2`),

  // NOW() equivalent
  now: (dbtype) => ({
    postgres: 'NOW()',
    oracle:   'SYSDATE',
    mssql:    'GETDATE()',
    mysql:    'NOW()',
  }[dbtype] || 'NOW()'),

  // Pagination
  limit: (dbtype, n, offset = 0) => ({
    postgres: `LIMIT ${n}${offset ? ` OFFSET ${offset}` : ''}`,
    oracle:   offset ? `OFFSET ${offset} ROWS FETCH FIRST ${n} ROWS ONLY` : `FETCH FIRST ${n} ROWS ONLY`,
    mssql:    `ORDER BY (SELECT NULL) OFFSET ${offset} ROWS FETCH NEXT ${n} ROWS ONLY`,
    mysql:    `LIMIT ${n}${offset ? ` OFFSET ${offset}` : ''}`,
  }[dbtype] || `LIMIT ${n}`),

  // Boolean value
  bool: (dbtype, v) => ({
    postgres: v ? 'true' : 'false',
    oracle:   v ? "'T'" : "'F'",
    mssql:    v ? '1' : '0',
    mysql:    v ? '1' : '0',
  }[dbtype] || (v ? 'true' : 'false')),
};

module.exports = { resolveDbType, CSS_SQL, toOraclePlaceholders, toMssqlPlaceholders, toMysqlPlaceholders };