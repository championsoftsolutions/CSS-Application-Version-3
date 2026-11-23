/**
 * CSSAccounts database objects.
 *
 *   node Server/tools/cssaccounts/db.js pre    → helper functions (run BEFORE importing forms)
 *   node Server/tools/cssaccounts/db.js post   → seed data, triggers, posting views (run AFTER forms created the tables)
 *
 * Connects with the postgres admin login from Server/.env to database `postgres` (schema cssaccounts, like the other apps)
 * and acts as role `cssaccounts` so every object is owned by the app schema.
 */
'use strict'
const path = require('path')
require(path.join(__dirname, '../../node_modules/dotenv')).config({ path: path.join(__dirname, '../../.env') })
const { Pool } = require(path.join(__dirname, '../../node_modules/pg'))

const SCHEMA = 'cssaccounts'

// ── Helper functions (plpgsql: tables resolved at call time) ─────────────────
const PRE = `
CREATE OR REPLACE FUNCTION cssacc_keygroup(p_group bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE g bigint := p_group; nm text; par bigint; i int := 0;
BEGIN
  WHILE g IS NOT NULL AND i < 20 LOOP
    SELECT upper(groupname), undergroup INTO nm, par FROM acgroup WHERE acgroupid = g;
    IF nm IS NULL THEN RETURN NULL; END IF;
    IF nm IN ('SUNDRY DEBTORS','SUNDRY CREDITORS','CASH-IN-HAND','BANK ACCOUNTS','BANK OD A/C',
              'SALES ACCOUNTS','PURCHASE ACCOUNTS','DUTIES & TAXES') OR par IS NULL THEN RETURN nm; END IF;
    g := par; i := i + 1;
  END LOOP;
  RETURN nm;
END $$;

-- kept for the dropdown SQL in the voucher forms
CREATE OR REPLACE FUNCTION cssacc_primary_under(p_group bigint) RETURNS text LANGUAGE sql STABLE AS
$$ SELECT cssacc_keygroup(p_group) $$;

CREATE OR REPLACE FUNCTION cssacc_rootgroup(p_group bigint) RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE g bigint := p_group; par bigint; i int := 0;
BEGIN
  LOOP
    SELECT undergroup INTO par FROM acgroup WHERE acgroupid = g;
    IF par IS NULL OR i > 20 THEN RETURN g; END IF;
    g := par; i := i + 1;
  END LOOP;
END $$;

-- Voucher number prefix: <branchcode>/<fycode>/<voucher prefix>/   e.g. HO/2627/PAY/
CREATE OR REPLACE FUNCTION cssacc_prefix(p_company text, p_branch text, p_vtype text, p_date date)
RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE r text;
BEGIN
  IF p_company IS NULL OR p_branch IS NULL OR p_vtype IS NULL OR p_date IS NULL THEN RETURN NULL; END IF;
  SELECT upper(b.branchcode) || '/' || f.fycode || '/' || upper(v.prefix) || '/' INTO r
    FROM company c
    JOIN branch b  ON b.company = c.companyid AND b.branchname = p_branch
    JOIN finyear f ON f.company = c.companyid AND p_date BETWEEN f.fromdate AND f.todate
    JOIN vouchertype v ON v.vtname = p_vtype
   WHERE c.compname = p_company
   LIMIT 1;
  RETURN r;
END $$;

-- 'Y' when place of supply differs from the branch state (→ IGST)
CREATE OR REPLACE FUNCTION cssacc_interstate(p_company text, p_branch text, p_pos text)
RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE st text;
BEGIN
  IF coalesce(p_pos,'') = '' THEN RETURN 'N'; END IF;
  SELECT s.statename INTO st FROM company c
    JOIN branch b ON b.company = c.companyid AND b.branchname = p_branch
    JOIN statemaster s ON s.statemasterid = b.state
   WHERE c.compname = p_company LIMIT 1;
  IF st IS NULL THEN RETURN 'N'; END IF;
  RETURN CASE WHEN upper(st) = upper(p_pos) THEN 'N' ELSE 'Y' END;
END $$;
`

// ── Seed data ────────────────────────────────────────────────────────────────
const STATES = [
  ['01','JAMMU AND KASHMIR'],['02','HIMACHAL PRADESH'],['03','PUNJAB'],['04','CHANDIGARH'],['05','UTTARAKHAND'],
  ['06','HARYANA'],['07','DELHI'],['08','RAJASTHAN'],['09','UTTAR PRADESH'],['10','BIHAR'],['11','SIKKIM'],
  ['12','ARUNACHAL PRADESH'],['13','NAGALAND'],['14','MANIPUR'],['15','MIZORAM'],['16','TRIPURA'],['17','MEGHALAYA'],
  ['18','ASSAM'],['19','WEST BENGAL'],['20','JHARKHAND'],['21','ODISHA'],['22','CHHATTISGARH'],['23','MADHYA PRADESH'],
  ['24','GUJARAT'],['26','DADRA AND NAGAR HAVELI AND DAMAN AND DIU'],['27','MAHARASHTRA'],['29','KARNATAKA'],['30','GOA'],
  ['31','LAKSHADWEEP'],['32','KERALA'],['33','TAMIL NADU'],['34','PUDUCHERRY'],['35','ANDAMAN AND NICOBAR ISLANDS'],
  ['36','TELANGANA'],['37','ANDHRA PRADESH'],['38','LADAKH'],['97','OTHER TERRITORY'],
]
// [name, parent, nature, affectsGrossProfit]
const GROUPS = [
  ['CAPITAL ACCOUNT', null, 'Liabilities', false], ['LOANS (LIABILITY)', null, 'Liabilities', false],
  ['CURRENT LIABILITIES', null, 'Liabilities', false], ['FIXED ASSETS', null, 'Assets', false],
  ['INVESTMENTS', null, 'Assets', false], ['CURRENT ASSETS', null, 'Assets', false],
  ['BRANCH / DIVISIONS', null, 'Liabilities', false], ['MISC. EXPENSES (ASSET)', null, 'Assets', false],
  ['SUSPENSE A/C', null, 'Liabilities', false],
  ['SALES ACCOUNTS', null, 'Income', true], ['PURCHASE ACCOUNTS', null, 'Expenses', true],
  ['DIRECT INCOMES', null, 'Income', true], ['INDIRECT INCOMES', null, 'Income', false],
  ['DIRECT EXPENSES', null, 'Expenses', true], ['INDIRECT EXPENSES', null, 'Expenses', false],
  ['RESERVES & SURPLUS', 'CAPITAL ACCOUNT', 'Liabilities', false],
  ['BANK OD A/C', 'LOANS (LIABILITY)', 'Liabilities', false], ['SECURED LOANS', 'LOANS (LIABILITY)', 'Liabilities', false],
  ['UNSECURED LOANS', 'LOANS (LIABILITY)', 'Liabilities', false],
  ['DUTIES & TAXES', 'CURRENT LIABILITIES', 'Liabilities', false], ['PROVISIONS', 'CURRENT LIABILITIES', 'Liabilities', false],
  ['SUNDRY CREDITORS', 'CURRENT LIABILITIES', 'Liabilities', false],
  ['BANK ACCOUNTS', 'CURRENT ASSETS', 'Assets', false], ['CASH-IN-HAND', 'CURRENT ASSETS', 'Assets', false],
  ['DEPOSITS (ASSET)', 'CURRENT ASSETS', 'Assets', false], ['LOANS & ADVANCES (ASSET)', 'CURRENT ASSETS', 'Assets', false],
  ['STOCK-IN-HAND', 'CURRENT ASSETS', 'Assets', false], ['SUNDRY DEBTORS', 'CURRENT ASSETS', 'Assets', false],
]
const VTYPES = [
  ['PAYMENT','Payment','PAY'],['RECEIPT','Receipt','RCT'],['CONTRA','Contra','CON'],['JOURNAL','Journal','JV'],
  ['SALES','Sales','SAL'],['PURCHASE','Purchase','PUR'],['CREDIT NOTE','Credit Note','CN'],['DEBIT NOTE','Debit Note','DN'],
]
const GSTRATES = [['GST 0%',0],['GST 5%',5],['GST 12%',12],['GST 18%',18],['GST 28%',28]]
const TDS = [
  ['194C','PAYMENT TO CONTRACTORS',1,2,30000],['194J','FEES FOR PROFESSIONAL / TECHNICAL SERVICES',10,10,50000],
  ['194H','COMMISSION OR BROKERAGE',2,2,20000],['194I(A)','RENT - PLANT & MACHINERY',2,2,50000],
  ['194I(B)','RENT - LAND, BUILDING, FURNITURE',10,10,50000],['194A','INTEREST OTHER THAN SECURITIES',10,10,10000],
  ['194Q','PURCHASE OF GOODS',0.1,0.1,5000000],
]
// System ledgers created for every company: [name, group]
const SYS_LEDGERS = [
  ['CASH','CASH-IN-HAND'],['SALES','SALES ACCOUNTS'],['PURCHASE','PURCHASE ACCOUNTS'],
  ['OUTPUT CGST','DUTIES & TAXES'],['OUTPUT SGST','DUTIES & TAXES'],['OUTPUT IGST','DUTIES & TAXES'],
  ['INPUT CGST','DUTIES & TAXES'],['INPUT SGST','DUTIES & TAXES'],['INPUT IGST','DUTIES & TAXES'],
  ['TDS PAYABLE','DUTIES & TAXES'],['ROUND OFF','INDIRECT EXPENSES'],
]

const POST = `
-- one ledger name per company, one branch name / FY per company, one voucher no per company
CREATE UNIQUE INDEX IF NOT EXISTS ux_ledger_comp_name ON ledger (company, upper(ledgername));
CREATE UNIQUE INDEX IF NOT EXISTS ux_branch_comp_name ON branch (company, upper(branchname));
CREATE UNIQUE INDEX IF NOT EXISTS ux_branch_comp_code ON branch (company, upper(branchcode));
CREATE UNIQUE INDEX IF NOT EXISTS ux_finyear_comp_name ON finyear (company, fyname);
CREATE UNIQUE INDEX IF NOT EXISTS ux_vchhdr_vno ON vchhdr (company, vno);
CREATE UNIQUE INDEX IF NOT EXISTS ux_salehdr_vno ON salehdr (company, vno);
CREATE UNIQUE INDEX IF NOT EXISTS ux_purhdr_vno ON purhdr (company, vno);
CREATE UNIQUE INDEX IF NOT EXISTS ux_usercompany ON usercompany (appuser, company, coalesce(branch,0));

-- New company → create its system ledgers
CREATE OR REPLACE FUNCTION cssacc_company_init() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO ledger (company, ledgername, acgroup, opbal, opdrcr, sysledger, createdby, tsid)
  SELECT NEW.companyid, s.nm, g.acgroupid, 0, 'Dr', true, coalesce(NEW.createdby,'system'), 'ledgr'
    FROM (VALUES ${SYS_LEDGERS.map(([n, g]) => `('${n}','${g}')`).join(',')}) AS s(nm, grp)
    JOIN acgroup g ON upper(g.groupname) = s.grp
   WHERE NOT EXISTS (SELECT 1 FROM ledger l WHERE l.company = NEW.companyid AND upper(l.ledgername) = s.nm);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_cssacc_company_init ON company;
CREATE TRIGGER trg_cssacc_company_init AFTER INSERT ON company FOR EACH ROW EXECUTE FUNCTION cssacc_company_init();

-- Ledger with its group classification
CREATE OR REPLACE VIEW cssacc_ledger AS
SELECT l.ledgerid, l.company, l.ledgername, g.groupname, rg.groupname AS primarygroup,
       cssacc_keygroup(l.acgroup) AS keygroup, rg.nature, coalesce(rg.affectsgp, false) AS affectsgp
  FROM ledger l
  JOIN acgroup g  ON g.acgroupid = l.acgroup
  JOIN acgroup rg ON rg.acgroupid = cssacc_rootgroup(l.acgroup);

-- Every accounting effect, one row per ledger line (amt > 0 = Debit)
CREATE OR REPLACE VIEW cssacc_gl_raw AS
-- opening balances (company level)
SELECT l.company, NULL::bigint AS branch, c.booksfrom AS vdate, 'OPENING' AS vtname, 'Opening' AS basetype,
       '' AS vno, 'ledgr' AS tsid, l.ledgerid AS docid, l.ledgerid,
       CASE WHEN l.opdrcr = 'Cr' THEN -l.opbal ELSE l.opbal END AS amt, 'Opening Balance' AS narration
  FROM ledger l JOIN company c ON c.companyid = l.company
 WHERE coalesce(l.opbal,0) <> 0
UNION ALL
-- payment / receipt / contra / journal
SELECT h.company, h.branch, h.vdate, v.vtname, v.basetype, h.vno, 'acvch', h.vchhdrid, d.ledger,
       coalesce(d.dramount,0) - coalesce(d.cramount,0), coalesce(nullif(d.linenarr,''), h.narration)
  FROM vchhdr h JOIN vchdtl d ON d.vchhdrid = h.vchhdrid JOIN vouchertype v ON v.vouchertypeid = h.vtype
 WHERE coalesce(h.cancel,'F') <> 'T'
UNION ALL
-- sales / credit note
SELECT h.company, h.branch, h.vdate, v.vtname, v.basetype, h.vno, 'slinv', h.salehdrid, x.ledgerid,
       x.amt * CASE WHEN v.basetype = 'Credit Note' THEN -1 ELSE 1 END, h.narration
  FROM salehdr h JOIN vouchertype v ON v.vouchertypeid = h.vtype
  CROSS JOIN LATERAL (VALUES
      (h.party, coalesce(h.netamount,0)),
      -- Item Invoice: taxable value to the one sales ledger (Accounting Invoice: per line, below)
      (h.acctledger, CASE WHEN h.invmode = 'Accounting Invoice' THEN 0 ELSE -coalesce(h.tottaxable,0) END),
      ((SELECT ledgerid FROM ledger WHERE company = h.company AND ledgername = 'OUTPUT CGST'), -coalesce(h.totcgst,0)),
      ((SELECT ledgerid FROM ledger WHERE company = h.company AND ledgername = 'OUTPUT SGST'), -coalesce(h.totsgst,0)),
      ((SELECT ledgerid FROM ledger WHERE company = h.company AND ledgername = 'OUTPUT IGST'), -coalesce(h.totigst,0)),
      ((SELECT ledgerid FROM ledger WHERE company = h.company AND ledgername = 'ROUND OFF'), -coalesce(h.roundoff,0))
  ) AS x(ledgerid, amt)
 WHERE coalesce(h.cancel,'F') <> 'T' AND x.amt <> 0
UNION ALL
-- sales / credit note — Accounting Invoice lines
SELECT h.company, h.branch, h.vdate, v.vtname, v.basetype, h.vno, 'slinv', h.salehdrid, a.aledger,
       -coalesce(a.aamount,0) * CASE WHEN v.basetype = 'Credit Note' THEN -1 ELSE 1 END,
       coalesce(nullif(a.adesc,''), h.narration)
  FROM salehdr h JOIN vouchertype v ON v.vouchertypeid = h.vtype JOIN saleacc a ON a.salehdrid = h.salehdrid
 WHERE coalesce(h.cancel,'F') <> 'T' AND h.invmode = 'Accounting Invoice' AND a.aledger IS NOT NULL AND coalesce(a.aamount,0) <> 0
UNION ALL
-- purchase / debit note
SELECT h.company, h.branch, h.vdate, v.vtname, v.basetype, h.vno, 'puinv', h.purhdrid, x.ledgerid,
       x.amt * CASE WHEN v.basetype = 'Debit Note' THEN -1 ELSE 1 END, h.narration
  FROM purhdr h JOIN vouchertype v ON v.vouchertypeid = h.vtype
  CROSS JOIN LATERAL (VALUES
      (h.party, -(coalesce(h.netamount,0) - coalesce(h.tdsamount,0))),
      (h.acctledger, CASE WHEN h.invmode = 'Accounting Invoice' THEN 0 ELSE coalesce(h.tottaxable,0) END),
      ((SELECT ledgerid FROM ledger WHERE company = h.company AND ledgername = 'INPUT CGST'), coalesce(h.totcgst,0)),
      ((SELECT ledgerid FROM ledger WHERE company = h.company AND ledgername = 'INPUT SGST'), coalesce(h.totsgst,0)),
      ((SELECT ledgerid FROM ledger WHERE company = h.company AND ledgername = 'INPUT IGST'), coalesce(h.totigst,0)),
      ((SELECT ledgerid FROM ledger WHERE company = h.company AND ledgername = 'ROUND OFF'), coalesce(h.roundoff,0)),
      ((SELECT ledgerid FROM ledger WHERE company = h.company AND ledgername = 'TDS PAYABLE'), -coalesce(h.tdsamount,0))
  ) AS x(ledgerid, amt)
 WHERE coalesce(h.cancel,'F') <> 'T' AND x.amt <> 0
UNION ALL
-- purchase / debit note — Accounting Invoice lines
SELECT h.company, h.branch, h.vdate, v.vtname, v.basetype, h.vno, 'puinv', h.purhdrid, a.aledger,
       coalesce(a.aamount,0) * CASE WHEN v.basetype = 'Debit Note' THEN -1 ELSE 1 END,
       coalesce(nullif(a.adesc,''), h.narration)
  FROM purhdr h JOIN vouchertype v ON v.vouchertypeid = h.vtype JOIN puracc a ON a.purhdrid = h.purhdrid
 WHERE coalesce(h.cancel,'F') <> 'T' AND h.invmode = 'Accounting Invoice' AND a.aledger IS NOT NULL AND coalesce(a.aamount,0) <> 0;

CREATE OR REPLACE VIEW cssacc_gl AS
SELECT r.company, c.compname, r.branch, b.branchname, r.vdate, r.vtname, r.basetype, r.vno, r.tsid, r.docid,
       r.ledgerid, cl.ledgername, cl.groupname, cl.primarygroup, cl.keygroup, cl.nature, cl.affectsgp,
       CASE WHEN r.amt > 0 THEN r.amt ELSE 0 END AS dr,
       CASE WHEN r.amt < 0 THEN -r.amt ELSE 0 END AS cr,
       r.narration
  FROM cssacc_gl_raw r
  JOIN company c ON c.companyid = r.company
  LEFT JOIN branch b ON b.branchid = r.branch
  JOIN cssacc_ledger cl ON cl.ledgerid = r.ledgerid;

-- ── Bill-wise (Tally "Bill-wise details") ────────────────────────────────────
-- Every bill movement of a party: kind 'New' creates a bill, 'Agst' settles one.
-- amt > 0 = Dr (receivable side), < 0 = Cr (payable side).
CREATE OR REPLACE VIEW cssacc_bill_txn AS
-- opening bills
SELECT h.company, NULL::bigint AS branch, h.ledger AS ledgerid, d.billref, 'New'::text AS kind,
       d.billdate AS vdate, coalesce(d.duedate, d.billdate + coalesce(l.creditdays,0)::int) AS duedate,
       CASE WHEN d.obdrcr = 'Cr' THEN -coalesce(d.obamount,0) ELSE coalesce(d.obamount,0) END AS amt,
       'OPENING'::varchar AS vno, 'billop'::varchar AS tsid
  FROM billopening h JOIN billopdtl d ON d.billopeningid = h.billopeningid JOIN ledger l ON l.ledgerid = h.ledger
 WHERE coalesce(h.cancel,'F') <> 'T'
UNION ALL
-- sales invoice = new bill; credit note = against a bill (or a new reference)
SELECT h.company, h.branch, h.party,
       CASE WHEN v.basetype = 'Credit Note' AND coalesce(h.agstbill,'') <> '' THEN h.agstbill ELSE h.vno END,
       CASE WHEN v.basetype = 'Credit Note' AND coalesce(h.agstbill,'') <> '' THEN 'Agst' ELSE 'New' END,
       h.vdate, h.vdate + coalesce(l.creditdays,0)::int,
       coalesce(h.netamount,0) * CASE WHEN v.basetype = 'Credit Note' THEN -1 ELSE 1 END, h.vno, 'slinv'
  FROM salehdr h JOIN vouchertype v ON v.vouchertypeid = h.vtype JOIN ledger l ON l.ledgerid = h.party
 WHERE coalesce(h.cancel,'F') <> 'T'
UNION ALL
-- purchase invoice = new bill (supplier invoice no as the ref); debit note = against a bill
SELECT h.company, h.branch, h.party,
       CASE WHEN v.basetype = 'Debit Note' AND coalesce(h.agstbill,'') <> '' THEN h.agstbill
            WHEN v.basetype = 'Debit Note' THEN h.vno ELSE coalesce(nullif(h.refno,''), h.vno) END,
       CASE WHEN v.basetype = 'Debit Note' AND coalesce(h.agstbill,'') <> '' THEN 'Agst' ELSE 'New' END,
       h.vdate, h.vdate + coalesce(l.creditdays,0)::int,
       CASE WHEN v.basetype = 'Debit Note' THEN coalesce(h.netamount,0)
            ELSE -(coalesce(h.netamount,0) - coalesce(h.tdsamount,0)) END, h.vno, 'puinv'
  FROM purhdr h JOIN vouchertype v ON v.vouchertypeid = h.vtype JOIN ledger l ON l.ledgerid = h.party
 WHERE coalesce(h.cancel,'F') <> 'T'
UNION ALL
-- payment / receipt / journal allocations; Dr or Cr follows the party's line in the voucher
SELECT h.company, h.branch, a.bledger,
       CASE a.reftype WHEN 'Agst Ref' THEN a.agstbill WHEN 'On Account' THEN 'ON ACCOUNT'
                      ELSE coalesce(nullif(a.newref,''), h.vno) END,
       CASE WHEN a.reftype = 'Agst Ref' THEN 'Agst' ELSE 'New' END,
       h.vdate, h.vdate,
       coalesce(a.bamount,0) * sign(coalesce((SELECT sum(coalesce(d.dramount,0) - coalesce(d.cramount,0))
                                                FROM vchdtl d WHERE d.vchhdrid = h.vchhdrid AND d.ledger = a.bledger), 0)),
       h.vno, 'acvch'
  FROM vchhdr h JOIN vchbill a ON a.vchhdrid = h.vchhdrid
 WHERE coalesce(h.cancel,'F') <> 'T' AND a.bledger IS NOT NULL AND coalesce(a.bamount,0) <> 0;

-- Current position of every bill (pending > 0 = receivable, < 0 = payable)
CREATE OR REPLACE VIEW cssacc_bill_os AS
SELECT t.company, c.compname, t.ledgerid, l.ledgername, cssacc_keygroup(l.acgroup) AS keygroup, t.billref,
       coalesce(min(t.vdate) FILTER (WHERE t.kind = 'New'), min(t.vdate)) AS billdate,
       coalesce(min(t.duedate) FILTER (WHERE t.kind = 'New'), min(t.duedate)) AS duedate,
       coalesce(sum(t.amt) FILTER (WHERE t.kind = 'New'), 0) AS billamt,
       sum(t.amt) AS pending
  FROM cssacc_bill_txn t JOIN company c ON c.companyid = t.company JOIN ledger l ON l.ledgerid = t.ledgerid
 GROUP BY t.company, c.compname, t.ledgerid, l.ledgername, l.acgroup, t.billref;

-- GST register (credit / debit notes negative)
CREATE OR REPLACE VIEW cssacc_gst_register AS
SELECT 'OUTWARD' AS regtype, c.compname, b.branchname, h.vdate, h.vno, h.refno, v.vtname, l.ledgername AS party,
       h.partygstin, h.placeofsupply, h.interstate, s.k * h.tottaxable AS taxable, s.k * h.totcgst AS cgst,
       s.k * h.totsgst AS sgst, s.k * h.totigst AS igst, s.k * h.netamount AS netamount
  FROM salehdr h JOIN company c ON c.companyid = h.company JOIN branch b ON b.branchid = h.branch
  JOIN vouchertype v ON v.vouchertypeid = h.vtype JOIN ledger l ON l.ledgerid = h.party
  CROSS JOIN LATERAL (SELECT CASE WHEN v.basetype = 'Credit Note' THEN -1 ELSE 1 END AS k) s
 WHERE coalesce(h.cancel,'F') <> 'T'
UNION ALL
SELECT 'INWARD', c.compname, b.branchname, h.vdate, h.vno, h.refno, v.vtname, l.ledgername,
       h.partygstin, h.placeofsupply, h.interstate, s.k * h.tottaxable, s.k * h.totcgst,
       s.k * h.totsgst, s.k * h.totigst, s.k * h.netamount
  FROM purhdr h JOIN company c ON c.companyid = h.company JOIN branch b ON b.branchid = h.branch
  JOIN vouchertype v ON v.vouchertypeid = h.vtype JOIN ledger l ON l.ledgerid = h.party
  CROSS JOIN LATERAL (SELECT CASE WHEN v.basetype = 'Debit Note' THEN -1 ELSE 1 END AS k) s
 WHERE coalesce(h.cancel,'F') <> 'T';
`

async function seed(c) {
  const ins = async (table, cols, rows, conflictCol) => {
    let n = 0
    for (const r of rows) {
      const ph = cols.map((_, i) => '$' + (i + 1)).join(',')
      const res = await c.query(
        `INSERT INTO ${table} (${cols.join(',')}, createdby, tsid) SELECT ${ph}, 'system', $${cols.length + 1}
          WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE upper(${conflictCol}::text) = upper($${cols.length + 2}::text))`,
        [...r, table === 'statemaster' ? 'stmas' : table === 'vouchertype' ? 'vtype' : table === 'gstrate' ? 'gstrt' : 'tdsec', String(r[0])])
      n += res.rowCount
    }
    return n
  }
  // first column of each row must be the uniqueness key
  console.log('states     +', await ins('statemaster', ['statename', 'statecode'], STATES.map(([a, b]) => [b, a]), 'statename'))
  console.log('vchtypes   +', await ins('vouchertype', ['vtname', 'basetype', 'prefix', 'active'], VTYPES.map(v => [...v, true]), 'vtname'))
  console.log('gst rates  +', await ins('gstrate', ['taxname', 'gstrate', 'cgstrate', 'sgstrate', 'cess'], GSTRATES.map(([n, r]) => [n, r, r / 2, r / 2, 0]), 'taxname'))
  console.log('tds        +', await ins('tdssection', ['section', 'nature', 'rateind', 'rateoth', 'threshold'], TDS, 'section'))
  let g = 0
  for (const [name, parent, nature, gp] of GROUPS) {
    const r = await c.query(
      `INSERT INTO acgroup (groupname, undergroup, nature, affectsgp, sysgroup, createdby, tsid)
       SELECT $1::varchar, (SELECT acgroupid FROM acgroup WHERE upper(groupname) = $2::varchar), $3::varchar, $4::boolean, true, 'system', 'acgrp'
        WHERE NOT EXISTS (SELECT 1 FROM acgroup WHERE upper(groupname) = $1::varchar)`, [name, parent, nature, gp])
    g += r.rowCount
  }
  console.log('groups     +', g)
}

async function demoCompany(c) {
  const ex = await c.query('SELECT count(*)::int n FROM company')
  if (ex.rows[0].n > 0) { console.log('company    already present — demo company skipped'); return }
  const st = await c.query("SELECT statemasterid FROM statemaster WHERE statename = 'TAMIL NADU'")
  const co = await c.query(
    `INSERT INTO company (compname, mailname, state, gstregtype, booksfrom, currency, createdby, tsid)
     VALUES ('CSS DEMO COMPANY', 'CSS DEMO COMPANY', $1, 'Regular', DATE '2026-04-01', 'INR', 'system', 'cmpny') RETURNING companyid`,
    [st.rows[0].statemasterid])
  const id = co.rows[0].companyid
  await c.query(
    `INSERT INTO branch (company, branchname, branchcode, state, createdby, tsid) VALUES ($1, 'HEAD OFFICE', 'HO', $2, 'system', 'brnch')`,
    [id, st.rows[0].statemasterid])
  await c.query(
    `INSERT INTO finyear (company, fyname, fycode, fromdate, todate, closed, createdby, tsid)
     VALUES ($1, '2026-27', '2627', DATE '2026-04-01', DATE '2027-03-31', false, 'system', 'finyr')`, [id])
  const l = await c.query('SELECT count(*)::int n FROM ledger WHERE company = $1', [id])
  console.log(`demo company CSS DEMO COMPANY / HEAD OFFICE / 2026-27 created (${l.rows[0].n} system ledgers)`)
}

;(async () => {
  const phase = process.argv[2]
  if (!['pre', 'post'].includes(phase)) { console.error('usage: db.js pre|post'); process.exit(2) }
  const pool = new Pool({ host: process.env.DB_HOST || 'localhost', port: +(process.env.DB_PORT || 5432),
    database: 'postgres', user: process.env.DB_USER, password: process.env.DB_PASSWORD })
  const c = await pool.connect()
  try {
    await c.query(`SET ROLE ${SCHEMA}`)
    await c.query(`SET search_path TO ${SCHEMA}`)
    await c.query('BEGIN')
    if (phase === 'pre') {
      await c.query(PRE)
      console.log('helper functions created')
    } else {
      await seed(c)
      await c.query(POST)
      console.log('indexes, company trigger, posting views created')
      await demoCompany(c)
    }
    await c.query('COMMIT')
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    console.error('ERROR:', e.message)
    process.exitCode = 1
  } finally {
    c.release(); await pool.end()
  }
})()
