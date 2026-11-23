/**
 * systemTables.js — CSS Platform system table definitions
 * =========================================================
 * Each table is defined as a function that accepts an adapter and returns
 * the CREATE TABLE SQL string.  All DB-specific syntax (SERIAL vs IDENTITY
 * vs AUTO_INCREMENT, TIMESTAMPTZ vs DATETIME2 vs TIMESTAMP, etc.) is handled
 * by the adapter so this file has zero hardcoded DB syntax.
 *
 * Adapters referenced here must implement:
 *   adapter.nowExpr()              → 'NOW()' | 'SYSDATE' | 'GETDATE()'
 *   adapter.pkDefaultExpr()        → nextval(...) | IDENTITY | AUTO_INCREMENT
 *   adapter.createSequenceSQL()    → CREATE SEQUENCE / emulation
 *   adapter.columnType(field)      → VARCHAR(n) | VARCHAR2(n) | NVARCHAR(n)
 *
 * The builder (createDB_*.js) calls each function and executes the SQL.
 */

'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Helpers — build column definitions DB-agnostic
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Map a simple type tag to the adapter-native type string.
 * Tags: 'serial_pk', 'bigserial_pk', 'varchar(n)', 'text', 'boolean',
 *       'integer', 'bigint', 'numeric', 'date', 'timestamp', 'timestamptz'
 */
function colType(adapter, tag) {
  const db = adapter.cfg.dbtype || 'postgres';
  const t  = tag.toLowerCase();

  // Primary key auto-increment columns
  if (t === 'serial_pk') {
    if (db === 'mssql')  return 'INT IDENTITY(1,1) PRIMARY KEY';
    if (db === 'oracle') return 'NUMBER(10) GENERATED ALWAYS AS IDENTITY PRIMARY KEY';
    if (db === 'mysql')  return 'INT AUTO_INCREMENT PRIMARY KEY';
    return 'SERIAL PRIMARY KEY';
  }
  if (t === 'bigserial_pk') {
    if (db === 'mssql')  return 'BIGINT IDENTITY(1,1) PRIMARY KEY';
    if (db === 'oracle') return 'NUMBER(19) GENERATED ALWAYS AS IDENTITY PRIMARY KEY';
    if (db === 'mysql')  return 'BIGINT AUTO_INCREMENT PRIMARY KEY';
    return 'BIGSERIAL PRIMARY KEY';
  }

  // Text
  if (t === 'text') {
    if (db === 'oracle') return 'CLOB';
    if (db === 'mssql')  return 'NVARCHAR(MAX)';
    return 'TEXT';
  }

  // Boolean
  if (t === 'boolean') {
    if (db === 'oracle') return "VARCHAR2(1) DEFAULT 'T'";
    if (db === 'mssql')  return 'BIT';
    if (db === 'mysql')  return 'TINYINT(1)';
    return 'BOOLEAN';
  }
  if (t === 'boolean_true') {
    if (db === 'oracle') return "VARCHAR2(1) DEFAULT 'T'";
    if (db === 'mssql')  return 'BIT DEFAULT 1';
    if (db === 'mysql')  return 'TINYINT(1) DEFAULT 1';
    return 'BOOLEAN DEFAULT TRUE';
  }
  if (t === 'boolean_false') {
    if (db === 'oracle') return "VARCHAR2(1) DEFAULT 'F'";
    if (db === 'mssql')  return 'BIT DEFAULT 0';
    if (db === 'mysql')  return 'TINYINT(1) DEFAULT 0';
    return 'BOOLEAN DEFAULT FALSE';
  }

  // Timestamps
  if (t === 'timestamp') {
    if (db === 'oracle') return 'TIMESTAMP';
    if (db === 'mssql')  return 'DATETIME2';
    return 'TIMESTAMP';
  }
  if (t === 'timestamptz') {
    if (db === 'oracle') return 'TIMESTAMP WITH TIME ZONE';
    if (db === 'mssql')  return 'DATETIMEOFFSET';
    return 'TIMESTAMPTZ';
  }
  if (t === 'timestamp_now') {
    const n = adapter.nowExpr();
    if (db === 'oracle') return `TIMESTAMP DEFAULT ${n}`;
    if (db === 'mssql')  return `DATETIME2 DEFAULT ${n}`;
    if (db === 'mysql')  return `DATETIME DEFAULT ${n}`;
    return `TIMESTAMPTZ DEFAULT ${n}`;
  }

  // Numeric
  if (t === 'integer')  {
    if (db === 'oracle') return 'NUMBER(10)';
    return 'INTEGER';
  }
  if (t === 'bigint') {
    if (db === 'oracle') return 'NUMBER(19)';
    return 'BIGINT';
  }
  if (t === 'numeric') {
    if (db === 'oracle') return 'NUMBER';
    return 'NUMERIC';
  }
  if (t === 'date') return 'DATE';

  // varchar(n) / character(n)
  const vmatch = t.match(/^(?:varchar|character|char)\((\d+)\)$/);
  if (vmatch) {
    const n = vmatch[1];
    if (db === 'oracle') return `VARCHAR2(${n})`;
    if (db === 'mssql')  return `NVARCHAR(${n})`;
    return `VARCHAR(${n})`;
  }

  // character without size (fixed-width in PG → VARCHAR elsewhere)
  if (t === 'character') {
    if (db === 'oracle') return 'VARCHAR2(1)';
    if (db === 'mssql')  return 'NCHAR(1)';
    return 'CHARACTER(1)';
  }

  return tag; // passthrough
}

/** NULL / NOT NULL shorthand */
const NN  = 'NOT NULL';
const NUL = 'NULL';

/**
 * Build a CREATE TABLE statement from a column spec array.
 * colSpec: [ [name, typeTag, nullability, defaultExpr?], ... ]
 * Extra trailing items beyond nullability are appended as-is (e.g. 'UNIQUE').
 */
function buildCreate(adapter, tableName, colSpec, extra = '') {
  const db   = adapter.cfg.dbtype || 'postgres';
  const cols = colSpec.map(([name, type, nullability, ...rest]) => {
    const t = colType(adapter, type);
    const n = nullability || '';
    const x = rest.join(' ');
    return `  ${quoteCol(db, name)} ${t}${n ? ' ' + n : ''}${x ? ' ' + x : ''}`;
  });
  const tbl = quoteTable(db, tableName);

  // MySQL / Oracle / MSSQL don't support IF NOT EXISTS on all versions
  let ddl;
  if (db === 'oracle') {
    // Oracle: no IF NOT EXISTS — createDB_oracle.js wraps in DECLARE/EXCEPTION block
    // Table name is UPPERCASE unquoted (Oracle default — no quotes needed)
    ddl = `CREATE TABLE ${tbl} (\n${cols.join(',\n')}\n)${extra}`;
  } else if (db === 'mssql') {
    ddl = `IF OBJECT_ID(N'${tableName}', N'U') IS NULL\nCREATE TABLE ${tbl} (\n${cols.join(',\n')}\n)${extra}`;
  } else {
    ddl = `CREATE TABLE IF NOT EXISTS ${tbl} (\n${cols.join(',\n')}\n)${extra}`;
  }
  return ddl;
}

function quoteCol(db, name) {
  if (db === 'mssql')  return `[${name}]`;
  if (db === 'mysql')  return `\`${name}\``;
  // Oracle: UNQUOTED identifiers are stored as UPPERCASE (Oracle default behaviour).
  // Using "name" would force lowercase and require quotes on every query.
  // So we emit unquoted uppercase — matches how Oracle stores and looks up names.
  if (db === 'oracle') return name.toUpperCase();
  return `"${name}"`;
}
function quoteTable(db, name) {
  if (db === 'mssql')  return `[${name}]`;
  if (db === 'mysql')  return `\`${name}\``;
  if (db === 'oracle') return name.toUpperCase();   // unquoted → stored UPPERCASE
  return `"${name}"`;
}

// ─────────────────────────────────────────────────────────────────────────────
// System table builders — one function per table
// ─────────────────────────────────────────────────────────────────────────────

function sqlCssforms(adapter) {
  return buildCreate(adapter, 'cssforms', [
    ['tscid',     'serial_pk',    ''],
    ['name',      'varchar(6)',   NN, 'UNIQUE'],
    ['caption',   'varchar(255)', NN],
    ['layout',    'varchar(255)', NN],
    ['datafile',  'text',         NN],
    ['createdby', 'varchar(50)',  NUL],
    ['createdon', 'timestamp',    NUL],
    ['updateby',  'varchar(50)',  NUL],
    ['updateon',  'timestamp',    NUL],
  ]);
}

function sqlCssdocuments(adapter) {
  return buildCreate(adapter, 'cssdocuments', [
    ['tsdocid',      'serial_pk',    ''],
    ['tscreen',      'varchar(6)',   NN],
    ['name',         'varchar(6)',   NN],
    ['caption',      'varchar(100)', NN],
    ['tablename',    'varchar(100)', NN],
    ['asgrid',       'boolean',      NN],
    ['allowchanges', 'boolean',      NN],
    ['allowempty',   'boolean',      NN],
    ['allownewrow',  'boolean',      NN],
    ['allowdelrow',  'boolean',      NN],
    ['popup',        'boolean',      NUL],
    ['dcno',         'integer',      NN],
  ]);
}

function sqlCssdcfields(adapter) {
  return buildCreate(adapter, 'cssdcfields', [
    ['tscid',           'serial_pk',    ''],
    ['name',            'varchar(100)', NUL],
    ['caption',         'varchar(150)', NUL],
    ['tscreen',         'varchar(6)',   NUL],
    ['dcname',          'varchar(6)',   NUL],
    ['modeofentry',     'varchar(100)', NUL],
    ['fieldtype',       'varchar(100)', NUL],
    ['fieldwidth',      'numeric',      NUL],
    ['fielddecimal',    'numeric',      NUL],
    ['allowduplicate',  'boolean',      NUL],
    ['allowempty',      'boolean',      NUL],
    ['formid',          'varchar(6)',   NUL],
    ['savecontrol',     'boolean',      NUL],
    ['documenttsdocid', 'integer',      NUL],
    ['tablename',       'varchar(100)', NUL],
    ['cindex',          'boolean',      NUL],
  ]);
}

function sqlCsspages(adapter) {
  return buildCreate(adapter, 'csspages', [
    ['id',        'serial_pk',    ''],
    ['name',      'varchar(255)', NN, 'UNIQUE'],
    ['caption',   'varchar(255)', NUL],
    ['visible',   'varchar(10)',  NUL],
    ['type',      'varchar(10)',  NUL],
    ['parent',    'varchar(255)', NUL],
    ['pageord',   'integer',      NUL],
    ['levelno',   'numeric',      NUL],
    ['createdby', 'varchar(255)', NUL],
    ['createdon', 'timestamp',    NUL],
    ['updateby',  'varchar(255)', NUL],
    ['updateon',  'timestamp',    NUL],
    ['pagetype',  'varchar(255)', NUL],
    ['pagecat',   'varchar(255)', NUL],
    ['url',       'varchar(255)', NUL],
    ['pagedata',  'text',         NUL],
    ['orientation','varchar(20)', NUL],   // Page designer — Portrait / Landscape
    ['icon',      'varchar(20)',  NUL],   // Page menu icon
  ]);
}

function sqlCssusers(adapter) {
  return buildCreate(adapter, 'cssusers', [
    ['username',         'varchar(255)', NN, 'UNIQUE'],
    ['password',         'varchar(255)', NUL],
    ['userrole',         'varchar(255)', NUL],
    ['rollno',           'numeric',      NUL],
    ['build',            'varchar(5)',   NUL],
    ['email',            'varchar(255)', NUL],
    ['reportingto',      'varchar(255)', NUL],
    ['usergroup',        'varchar(255)', NUL],
    ['sms',              'varchar(5)',   NUL],
    ['captcha',          'varchar(5)',   NUL],
    ['application',      'varchar(5)',   NUL],
    ['loginsession',     'varchar(5)',   NUL],
    ['skiplogincontrol', 'varchar(5)',   NUL],
    ['pwdchgdt',         'date',         NUL],
    ['isactive',         'varchar(1)',   NUL],
    ['chat',             'varchar(1)',   NUL],
    ['chatbot',          'varchar(1)',   NUL],
    ['debug',            'varchar(1)',   NUL],     // css-app debug panel     (NULL ≡ 'F')
    ['defaultpage',      'varchar(255)', NUL],     // page opened after login (NULL ≡ '')
    ['appmfa',           'varchar(1)',   NUL],     // 2FA for css-app         (NULL ≡ 'F')
  ]);
}

function sqlCssuseraccess(adapter) {
  return buildCreate(adapter, 'cssuseraccess', [
    ['rollname',   'varchar(20)',  NUL],
    ['tscreen',    'varchar(15)',  NUL],
    ['caption',    'varchar(100)', NUL],
    ['stype',      'varchar(1)',   NUL],
    ['updatedon',  'varchar(25)',  NUL],
    ['can_new',    'boolean_true', NUL],
    ['can_view',   'boolean_true', NUL],
    ['can_edit',   'boolean_true', NUL],
    ['can_delete', 'boolean_true', NUL],
    ['can_all',    'boolean_true', NUL],
  ]);
}

function sqlCssusergroups(adapter) {
  // Uses a separate sequence for groupid (not css_recid_seq)
  const db = adapter.cfg.dbtype || 'postgres';
  if (db === 'postgres') {
    return `CREATE TABLE IF NOT EXISTS "cssusergroups" (
  "groupid"   INTEGER DEFAULT nextval('css_user_grp_seq'),
  "groupname" VARCHAR(30),
  "userroles" VARCHAR(250)
)`;
  }
  if (db === 'oracle') {
    return `CREATE TABLE CSSUSERGROUPS (
  GROUPID   NUMBER(10) GENERATED ALWAYS AS IDENTITY,
  GROUPNAME VARCHAR2(30),
  USERROLES VARCHAR2(250)
)`;
  }
  if (db === 'mssql') {
    return `IF OBJECT_ID(N'cssusergroups', N'U') IS NULL
CREATE TABLE [cssusergroups] (
  [groupid]   INT IDENTITY(1,1),
  [groupname] NVARCHAR(30),
  [userroles] NVARCHAR(250)
)`;
  }
  // mysql
  return `CREATE TABLE IF NOT EXISTS \`cssusergroups\` (
  \`groupid\`   INT AUTO_INCREMENT PRIMARY KEY,
  \`groupname\` VARCHAR(30),
  \`userroles\` VARCHAR(250)
)`;
}

function sqlCssconnections(adapter) {
  return buildCreate(adapter, 'cssconnections', [
    ['logintime',   'timestamp_now', NN],
    ['username',    'varchar(50)',   NN],
    ['usergroup',   'varchar(250)',  NUL],
    ['currentpage', 'varchar(200)',  NUL],
  ]);
}

function sqlCssfilldatas(adapter) {
  return buildCreate(adapter, 'cssfilldatas', [
    ['tscreen',     'varchar(6)',   NN],
    ['name',        'varchar(60)',  NN],
    ['caption',     'varchar(100)', NN],
    ['sql',         'text',         NN],
    ['datamap',     'text',         NN],
    ['tardcno',     'numeric',      NN],
    ['tardcname',   'varchar(5)',   NN],
    ['mselect',     'boolean',      NN],
    ['autofill',    'boolean',      NN],
    ['exeonsave',   'boolean',      NN],
    ['loadoption',  'varchar(25)',  NN],
    ['flllaction',  'varchar(250)', NN],
  ]);
}

function sqlCssfilldatamaps(adapter) {
  return buildCreate(adapter, 'cssfilldatamaps', [
    ['tscreen',  'varchar(6)',   NN],
    ['fdname',   'varchar(60)',  NN],
    ['srcfld',   'varchar(60)',  NN],
    ['tarfld',   'varchar(60)',  NN],
    ['caption',  'varchar(60)',  NN],
    ['footer',   'varchar(255)', NUL],
  ]);
}

function sqlCssiviews(adapter) {
  return buildCreate(adapter, 'cssiviews', [
    ['iviewid',      'serial_pk',    ''],
    ['rname',        'varchar(255)', NN, 'UNIQUE'],
    ['rcaption',     'varchar(255)', NN, 'UNIQUE'],
    ['sqldata',      'text',         NUL],
    ['columnname',   'text',         NUL],
    ['paramdata',    'text',         NUL],
    ['groupdata',    'text',         NUL],
    ['actiondata',   'text',         NUL],
    ['taskdata',     'text',         NUL],
    ['summarydata',  'text',         NUL],
    ['props',        'text',         NUL],
    ['grandtotal',   'boolean',      NUL],
    ['hiddencbox',   'boolean',      NUL],
    ['rowheight',    'numeric',      NUL],
    ['loadformdata', 'varchar(255)', NUL],
    ['createdby',    'varchar(255)', NUL],
    ['createdon',    'timestamp',    NUL],
    ['updateby',     'varchar(255)', NUL],
    ['updateon',     'timestamp',    NUL],
  ]);
}

function sqlCssdashboards(adapter) {
  return buildCreate(adapter, 'cssdashboards', [
    ['dashid',   'varchar(20)',  NN],
    ['appname',  'varchar(100)', NN],
    ['dashdata', 'text',         NN],
    ['updateon', 'timestamp_now', NUL],
  ]);
}

function sqlCsscardpermissions(adapter) {
  return buildCreate(adapter, 'csscardpermissions', [
    ['cardpermid', 'serial_pk',    ''],
    ['cardname',   'varchar(255)', NUL],
    ['rolename',   'varchar(255)', NUL],
  ]);
}

function sqlNotificationTable(adapter) {
  return buildCreate(adapter, 'notification_table', [
    ['notification_id', 'serial_pk',     ''],
    ['user_id',         'varchar(100)',   NUL],
    ['title',           'varchar(200)',   NN],
    ['message',         'varchar(1000)',  NN],
    ['type',            'varchar(20)',    NUL],
    ['priority',        'varchar(20)',    NUL],
    ['link',            'varchar(500)',   NUL],
    ['linktype',        'varchar(50)',    NUL],
    ['linkvalue',       'varchar(500)',   NUL],
    ['url',             'varchar(1000)',  NUL],
    ['imgpath',         'varchar(500)',   NUL],
    ['status',          'varchar(20)',    NUL],
    ['show_from',       'timestamp',      NUL],
    ['show_until',      'timestamp',      NUL],
    ['created_date',    'timestamp_now',  NUL],
    ['created_by',      'varchar(100)',   NUL],
    ['read_date',       'timestamp',      NUL],
    ['read_by',         'varchar(100)',   NUL],
    ['refpage',         'varchar(5)',     NUL],
  ]);
}

function sqlCssauditlog(adapter) {
  return buildCreate(adapter, 'cssauditlog', [
    ['id',           'bigserial_pk',  ''],
    ['appname',      'varchar(100)',  NN],
    ['formname',     'varchar(200)',  NN],
    ['fieldname',    'varchar(200)',  NN],
    ['fieldcaption', 'varchar(200)',  NUL],
    ['oldvalue',     'text',          NUL],
    ['newvalue',     'text',          NUL],
    ['username',     'varchar(200)',  NN],
    ['loggedon',     'timestamp_now', NUL],
    ['recid',        'varchar(500)',  NUL],
  ]);
}

function sqlChatRoom(adapter) {
  return buildCreate(adapter, 'chat_room', [
    ['room_id',      'serial_pk',    ''],
    ['room_name',    'varchar(200)',  NUL],
    ['room_type',    'varchar(20)',   NUL],
    ['created_by',   'varchar(100)',  NUL],
    ['created_date', 'timestamp_now', NUL],
  ]);
}

function sqlChatMember(adapter) {
  const db = adapter.cfg.dbtype || 'postgres';
  // FK to chat_room — keep only if supported
  const fk = db !== 'oracle'
    ? ', UNIQUE (room_id, username)'
    : '';
  return buildCreate(adapter, 'chat_member', [
    ['member_id', 'serial_pk',    ''],
    ['room_id',   'integer',      NUL],
    ['username',  'varchar(100)', NUL],
    ['joined_at', 'timestamp_now', NUL],
    ['last_seen', 'timestamp',    NUL],
  ]) + fk;
}

function sqlChatMessage(adapter) {
  return buildCreate(adapter, 'chat_message', [
    ['message_id',   'serial_pk',    ''],
    ['room_id',      'integer',      NUL],
    ['sender',       'varchar(100)', NUL],
    ['message',      'text',         NUL],
    ['msg_type',     'varchar(20)',  NUL],
    ['file_url',     'varchar(500)', NUL],
    ['status',       'varchar(20)',  NUL],
    ['created_date', 'timestamp_now', NUL],
    ['edited_at',    'timestamp',    NUL],
    ['deleted_at',   'timestamp',    NUL],
  ]);
}

function sqlChatRead(adapter) {
  return buildCreate(adapter, 'chat_read', [
    ['room_id',   'integer',      NUL],
    ['username',  'varchar(100)', NUL],
    ['last_read', 'timestamp_now', NUL],
  ]);
}

function sqlCsschatbot(adapter) {
  return buildCreate(adapter, 'csschatbot', [
    ['id',        'serial_pk',    ''],
    ['appname',   'varchar(100)', NN, 'UNIQUE'],
    ['config',    'text',         NN],
    ['updatedon', 'timestamp_now', NUL],
  ]);
}

function sqlDpdpAuditLog(adapter) {
  return buildCreate(adapter, 'dpdp_audit_log', [
    ['id',         'bigserial_pk',  ''],
    ['event_type', 'varchar(20)',   NN],
    ['screen',     'varchar(50)',   NUL],
    ['record_id',  'varchar(100)',  NUL],
    ['pii_fields', 'text',          NUL],
    ['username',   'varchar(100)',  NUL],
    ['ip_address', 'varchar(50)',   NUL],
    ['purpose',    'varchar(200)',  NUL],
    ['outcome',    'varchar(20)',   NUL],
    ['logged_on',  'timestamp_now', NUL],
    ['extra',      'text',          NUL],
  ]);
}

function sqlDpdpConsentLog(adapter) {
  return buildCreate(adapter, 'dpdp_consent_log', [
    ['id',          'bigserial_pk',  ''],
    ['record_id',   'varchar(100)',  NUL],
    ['screen',      'varchar(50)',   NUL],
    ['username',    'varchar(100)',  NUL],
    ['consent_for', 'varchar(200)',  NUL],
    ['granted',     'boolean',       NUL],
    ['granted_on',  'timestamp_now', NUL],
    ['expires_on',  'timestamp',     NUL],
    ['notes',       'text',          NUL],
  ]);
}

function sqlDpdpDataRequests(adapter) {
  return buildCreate(adapter, 'dpdp_data_requests', [
    ['id',            'bigserial_pk',  ''],
    ['request_type',  'varchar(30)',   NUL],
    ['requester',     'varchar(100)',  NUL],
    ['record_id',     'varchar(100)',  NUL],
    ['screen',        'varchar(50)',   NUL],
    ['status',        'varchar(20)',   NUL],
    ['requested_on',  'timestamp_now', NUL],
    ['completed_on',  'timestamp',     NUL],
    ['handled_by',    'varchar(100)',  NUL],
    ['notes',         'text',          NUL],
  ]);
}

module.exports = {
  sqlCssforms,
  sqlCssdocuments,
  sqlCssdcfields,
  sqlCsspages,
  sqlCssusers,
  sqlCssuseraccess,
  sqlCssusergroups,
  sqlCssconnections,
  sqlCssfilldatas,
  sqlCssfilldatamaps,
  sqlCssiviews,
  sqlCssdashboards,
  sqlCsscardpermissions,
  sqlNotificationTable,
  sqlCssauditlog,
  sqlChatRoom,
  sqlChatMember,
  sqlChatMessage,
  sqlChatRead,
  sqlCsschatbot,
  sqlDpdpAuditLog,
  sqlDpdpConsentLog,
  sqlDpdpDataRequests,
  // helper exposed for tests
  buildCreate,
  colType,
};