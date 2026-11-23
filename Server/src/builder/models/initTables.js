/**
 * initTables.js
 * All table creation functions using raw pg client.
 * Converted from Sequelize model definitions.
 * Each function receives a pg client (already inside a transaction).
 */

// ── cssforms ─────────────────────────────────────────────────────────────────
async function initForm(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS cssforms (
      tscid     SERIAL        PRIMARY KEY,
      name        CHARACTER(6)  NOT NULL UNIQUE,
      caption     CHARACTER(255)  NOT NULL,
      layout      CHARACTER(255)  NOT NULL,
      datafile    TEXT          NOT NULL,
      createdby   CHARACTER(50),
      createdon   TIMESTAMPTZ,
      updateby    CHARACTER(50),
      updateon    TIMESTAMPTZ
    )
  `);
}

// ── cssdocuments ─────────────────────────────────────────────────────────────
async function initDocument(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS cssdocuments (
      tsdocid       SERIAL        PRIMARY KEY,
      tscreen       CHARACTER(6)  NOT NULL,
      name             CHARACTER(6)  NOT NULL,
      caption         CHARACTER(100)  NOT NULL,
      tablename       CHARACTER(100)  NOT NULL,
      asgrid          BOOLEAN       NOT NULL,
      allowchanges   BOOLEAN       NOT NULL,
      allowempty    BOOLEAN       NOT NULL,
      allownewrow   BOOLEAN       NOT NULL,
      allowdelRow   BOOLEAN       NOT NULL,
      popup           BOOLEAN,
      dcno         INTEGER       NOT NULL
    )
  `);
}

// ── cssdcfields ──────────────────────────────────────────────────────────────
async function initField(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS cssdcfields (
      tscid           SERIAL        PRIMARY KEY,
      name              CHARACTER(100),
      caption           CHARACTER(150),
      tscreen           CHARACTER(6),
      dcname            CHARACTER(6),
      modeofentry       CHARACTER(100),
      fieldtype       CHARACTER(100),
      fieldwidth      NUMERIC,
      fielddecimal    NUMERIC,
      allowduplicate   BOOLEAN,
      allowempty      BOOLEAN,
      formid         CHARACTER(6),
      savecontrol     BOOLEAN,
      documenttsdocid integer,
      tablename       CHARACTER(100)
    )
  `);
  // Add tablename to existing databases that were created before this column existed
  await client.query(`
    ALTER TABLE cssdcfields ADD COLUMN IF NOT EXISTS tablename CHARACTER(100)
  `).catch(() => {});
}

// ── csspages ─────────────────────────────────────────────────────────────────
async function initPage(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS csspages (
      id          SERIAL        PRIMARY KEY,
      name        VARCHAR(255)  NOT NULL UNIQUE,
      caption     VARCHAR(255),
      visible     VARCHAR(255),
      type        VARCHAR(255),
      parent      VARCHAR(255),
      pageord     INTEGER,
      levelno     NUMERIC,
      createdby   VARCHAR(255),
      createdon   TIMESTAMPTZ,
      updateby    VARCHAR(255),
      updateon    TIMESTAMPTZ,
      pagetype    VARCHAR(255),
      pagecat     VARCHAR(255),
      url       VARCHAR(255),
      pagedata    TEXT,
      orientation VARCHAR(20),
      icon        VARCHAR(20)
    )
  `);
  // Backfill for schemas created before these columns existed (idempotent)
  await client.query(`ALTER TABLE csspages ADD COLUMN IF NOT EXISTS pagedata TEXT`);
  await client.query(`ALTER TABLE csspages ADD COLUMN IF NOT EXISTS orientation VARCHAR(20)`);
  await client.query(`ALTER TABLE csspages ADD COLUMN IF NOT EXISTS icon VARCHAR(20)`);
}

// ── cssusers ─────────────────────────────────────────────────────────────────
async function initUserTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS cssusers (
      username    VARCHAR(255)  NOT NULL UNIQUE,
      password    VARCHAR(255),
      userrole    VARCHAR(255)  DEFAULT 'default',
      rollno      NUMERIC,
      build       VARCHAR(255),
      email       VARCHAR(255),
      reportingto VARCHAR(255),
      usergroup   VARCHAR(255),
      sms         VARCHAR(255)  DEFAULT 'F',
      captcha     VARCHAR(255)  DEFAULT 'F',
      application  VARCHAR(255) DEFAULT 'F',
      loginsession VARCHAR(255) DEFAULT 'F',
      skiplogincontrol VARCHAR(255) DEFAULT 'F',
      pwdchgdt     DATE          DEFAULT CURRENT_DATE,
      isactive     VARCHAR(1)    DEFAULT 'T',
      chat         VARCHAR(1)    DEFAULT 'F',
      chatbot      VARCHAR(1)    DEFAULT 'F',
      debug        VARCHAR(1)    DEFAULT 'F',
      defaultpage  VARCHAR(255)  DEFAULT '',
      appmfa       VARCHAR(1)    DEFAULT 'F'
    )
  `);
  // Backfill for schemas created before these columns existed (idempotent)
  await client.query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS sms VARCHAR(255) DEFAULT 'F'`);
  await client.query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS appmfa VARCHAR(1) DEFAULT 'F'`);   // 2FA for css-app
  await client.query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS captcha VARCHAR(255) DEFAULT 'F'`);
  await client.query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS application VARCHAR(255) DEFAULT 'F'`);
  await client.query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS loginsession VARCHAR(255) DEFAULT 'F'`);
  await client.query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS skiplogincontrol VARCHAR(255) DEFAULT 'F'`);
  await client.query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS pwdchgdt DATE DEFAULT CURRENT_DATE`);
  await client.query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS isactive VARCHAR(1) DEFAULT 'T'`);
  await client.query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS chat VARCHAR(1) DEFAULT 'F'`);
  await client.query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS chatbot VARCHAR(1) DEFAULT 'F'`);
  await client.query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS debug VARCHAR(1) DEFAULT 'F'`);
  await client.query(`ALTER TABLE cssusers ADD COLUMN IF NOT EXISTS defaultpage VARCHAR(255) DEFAULT ''`);
}

// ── cssfilldatas ─────────────────────────────────────────────────────────────
async function initFillData(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS cssfilldatas (
      tscreen    CHARACTER(6)    NOT NULL,
      name         CHARACTER(60)   NOT NULL,
      caption      VARCHAR(100)  NOT NULL,
      sql          TEXT          NOT NULL,
      datamap    TEXT          NOT NULL,
      tardcno    NUMERIC(10)   NOT NULL,
      tardcname  VARCHAR(5)    NOT NULL,
      mselect    BOOLEAN       NOT NULL,
      autofill   BOOLEAN       NOT NULL,
      exeonsave  BOOLEAN       NOT NULL,
      loadoption  VARCHAR(25)   NOT NULL,
      flllaction VARCHAR(250)  NOT NULL
    )
  `);
}

// ── cssfilldatamaps ───────────────────────────────────────────────────────────
async function initFillDataMap(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS cssfilldatamaps (
      tscreen  VARCHAR(6)   NOT NULL,
      fdname   VARCHAR(60)  NOT NULL,
      srcfld   VARCHAR(60)  NOT NULL,
      tarfld   VARCHAR(60)  NOT NULL,
      caption    VARCHAR(60)  NOT NULL,
      footer     VARCHAR(255)
    )
  `);
}

// ── cssiviews ─────────────────────────────────────────────────────────────────
async function initIViewData(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS cssiviews (
      iviewid     SERIAL        PRIMARY KEY,
      rname         VARCHAR(255)  NOT NULL UNIQUE,
      rcaption      VARCHAR(255)  NOT NULL UNIQUE,
      sqldata     TEXT,
      columnname  TEXT,
      paramdata   TEXT,
      groupdata   TEXT,
      actiondata  TEXT,
      taskdata    TEXT,
      summarydata  TEXT,
      props         TEXT,
      grandtotal  BOOLEAN,
      hiddencbox  BOOLEAN,
      rowheight   NUMERIC,
      loadformdata  VARCHAR(255),
      createdby     VARCHAR(255),
      createdon     TIMESTAMPTZ,
      updateby      VARCHAR(255),
      updateon      TIMESTAMPTZ
    )
  `);
}

// ── cssdashboards ─────────────────────────────────────────────────────────────
async function initDashBoard(client) {
  // Create with new schema if not exists
  // Check if old schema (cardid SERIAL) exists and drop it
  const cols = await client.query(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = current_schema()
    AND table_name = 'cssdashboards'
  `);
  const colNames = cols.rows.map(r => r.column_name);
  if (colNames.includes('cardid') || (colNames.length > 0 && !colNames.includes('dashdata'))) {
    await client.query(`DROP TABLE cssdashboards`);
  }
  await client.query(`
    CREATE TABLE IF NOT EXISTS cssdashboards (
      dashid   VARCHAR(20)   NOT NULL,
      appname  VARCHAR(100)  NOT NULL DEFAULT '',
      dashdata TEXT          NOT NULL,
      updateon TIMESTAMP     DEFAULT NOW()
    )
  `);
}

// ── csscardpermissions ────────────────────────────────────────────────────────
async function initUserRoleDashboard(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS csscardpermissions (
      cardpermid  SERIAL        PRIMARY KEY,
      cardname    VARCHAR(255),
      rolename    VARCHAR(255)
    )
  `);
}

// ── cssupdatemaps ─────────────────────────────────────────────────────────────
async function initUpdateMap(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS cssupdatemaps (
      tscreen    VARCHAR(6)    NOT NULL,
      name         VARCHAR(60)   NOT NULL,
      caption      VARCHAR(60)   NOT NULL,
      srctscreen   VARCHAR(10)   NOT NULL,
      srcfld       VARCHAR(60)   NOT NULL,
      tarfld       VARCHAR(60)   NOT NULL,
      srcmapfld    VARCHAR(60)   NOT NULL,
      tarmapfld    VARCHAR(60)   NOT NULL,
      tartable     VARCHAR(60)   NOT NULL,
      updatetype   VARCHAR(60)   NOT NULL,
      confldexp    VARCHAR(500)
    )
  `);
}

async function initNotificationTable(client) {
  // Add new columns to notification_table for existing databases
  const cols = [
    `ALTER TABLE IF EXISTS notification_table ADD COLUMN IF NOT EXISTS linktype  VARCHAR(50)`,
    `ALTER TABLE IF EXISTS notification_table ADD COLUMN IF NOT EXISTS linkvalue VARCHAR(500)`,
    `ALTER TABLE IF EXISTS notification_table ADD COLUMN IF NOT EXISTS url       VARCHAR(1000)`,
    `ALTER TABLE IF EXISTS notification_table ADD COLUMN IF NOT EXISTS imgpath   VARCHAR(500)`,
  ];
  for (const sql of cols) {
    await client.query(sql).catch(() => {});
  }
}

module.exports = {
  initForm,
  initDocument,
  initField,
  initPage,
  initUserTable,
  initFillData,
  initFillDataMap,
  initIViewData,
  initDashBoard,
  initUserRoleDashboard,
  initUpdateMap,
  initNotificationTable,
  initChatTables,
  initChatbotTable,
  initAuditLog,
};
async function initAuditLog(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS cssauditlog (
      id           BIGSERIAL     PRIMARY KEY,
      appname      VARCHAR(100)  NOT NULL,
      formname     VARCHAR(200)  NOT NULL,
      fieldname    VARCHAR(200)  NOT NULL,
      fieldcaption VARCHAR(200),
      oldvalue     TEXT,
      newvalue     TEXT,
      username     VARCHAR(200)  NOT NULL,
      loggedon     TIMESTAMPTZ   DEFAULT NOW(),
      recid        VARCHAR(500)
    )
  `).catch(() => {});
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_cssaudit_app_form ON cssauditlog(appname, formname)
  `).catch(() => {});
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_cssaudit_loggedon ON cssauditlog(loggedon DESC)
  `).catch(() => {});
}
async function initChatbotTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS csschatbot (
      id        SERIAL        PRIMARY KEY,
      appname   VARCHAR(100)  NOT NULL UNIQUE,
      config    TEXT          NOT NULL DEFAULT '{}',
      updatedon TIMESTAMPTZ   DEFAULT NOW()
    )
  `).catch(() => {});
}
async function initChatTables(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS chat_room (
      room_id      SERIAL PRIMARY KEY,
      room_name    VARCHAR(200),
      room_type    VARCHAR(20)  DEFAULT 'direct',
      created_by   VARCHAR(100),
      created_date TIMESTAMPTZ  DEFAULT NOW()
    )
  `).catch(() => {});
  await client.query(`
    CREATE TABLE IF NOT EXISTS chat_member (
      member_id  SERIAL PRIMARY KEY,
      room_id    INT REFERENCES chat_room(room_id) ON DELETE CASCADE,
      username   VARCHAR(100),
      joined_at  TIMESTAMPTZ DEFAULT NOW(),
      last_seen  TIMESTAMPTZ,
      UNIQUE(room_id, username)
    )
  `).catch(() => {});
  await client.query(`
    CREATE TABLE IF NOT EXISTS chat_message (
      message_id   SERIAL  PRIMARY KEY,
      room_id      INT     REFERENCES chat_room(room_id) ON DELETE CASCADE,
      sender       VARCHAR(100),
      message      TEXT,
      msg_type     VARCHAR(20)  DEFAULT 'text',
      file_url     VARCHAR(500),
      status       VARCHAR(20)  DEFAULT 'sent',
      created_date TIMESTAMPTZ  DEFAULT NOW(),
      edited_at    TIMESTAMPTZ,
      deleted_at   TIMESTAMPTZ
    )
  `).catch(() => {});
  await client.query(`
    CREATE TABLE IF NOT EXISTS chat_read (
      room_id    INT,
      username   VARCHAR(100),
      last_read  TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (room_id, username)
    )
  `).catch(() => {});
}