/**
 * CSSAccounts — Tally-style multi-company / multi-branch accounting app.
 * Generates the app definition bundle (forms, reports, menu, app parameters)
 * consumed by import-in-browser (see README.md).
 *
 *   node Server/tools/cssaccounts/defs.js   →  writes bundle.json next to this file
 */
'use strict'
const fs = require('fs')
const path = require('path')

// ─────────────────────────────────────────────────────────────────────────────
// Field builders
// ─────────────────────────────────────────────────────────────────────────────
let _k = 0
const key = () => 'ca' + (++_k).toString(36).padStart(8, '0')

const EVENTS = {
  onFieldInit: '', onFieldInputValueChange: '', onFieldValueChange: '', onFieldInitialValueChange: '',
  onFieldMount: '', onFieldUnmount: '', onFieldValidateStart: '', onFieldValidateSuccess: '',
  onFieldValidateFailed: '', onFieldValidateEnd: '',
}
const emptySql = () => ({
  sql: '', sourceField: '', sourceFieldTSID: '', dispalyCaption: '', popUpheight: 400, popUpwidth: 600,
  sourceTable: '', searchFields: [], displayField: [], fields: [], autoSelect: true, params: [],
  autoref: false, allowNull: true,
})

function base(name, caption, o = {}) {
  const { sql, ...rest } = o
  return {
    key: key(), id: 0, name, caption,
    fieldType: 'character', fieldWidth: 100, fieldDecimal: 0,
    modeOfEntry: 'Input', defaultValue: '', hidden: false, readonly: false,
    allowEmpty: true, allowDuplicate: true, allowPos: true, validation: '',
    isNew: true, multiLine: false, wrap: false, camera: false, imgUpload: false,
    liveDate: false, liveSearch: false, radioGroupList: [],
    tableName: '', dcname: '', tScreen: '', saveControl: true, selectMode: 'sql',
    relations: [], relatedFields: [],
    sql: { ...emptySql(), ...(sql || {}) },
    events: { ...EVENTS }, popevents: {}, status: 'new', isReference: false,
    exprMode: 'none', expression: '', listValue: '', colWith: 1,
    textCase: 'upper', isCalculated: true, displayTotal: false,
    ...rest,
  }
}
const sqlCols = (sql) => {
  // column list of the outer SELECT → UPPER aliases (value col first, label second)
  const m = sql.match(/^\s*select\s+([\s\S]+?)\s+from\s/i)
  if (!m) return []
  let depth = 0, cur = '', out = []
  for (const ch of m[1]) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) { out.push(cur); cur = '' } else cur += ch
  }
  out.push(cur)
  return out.map(c => {
    c = c.trim()
    const as = c.match(/\s+as\s+([a-z_][a-z0-9_]*)\s*$/i) || c.match(/\s([a-z_][a-z0-9_]*)\s*$/i)
    const nm = as ? as[1] : c.split('.').pop()
    return nm.toUpperCase()
  })
}
const bindParams = (sql) => [...new Set([...sql.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)].map(m => m[1]))]

const txt  = (n, c, w = 100, o = {}) => base(n, c, { fieldWidth: w, ...o })
const num  = (n, c, w = 15, d = 2, o = {}) => base(n, c, { fieldType: 'numeric', fieldWidth: w, fieldDecimal: d, textCase: '', defaultValue: '0', ...o })
const dt   = (n, c, o = {}) => base(n, c, { fieldType: 'date', fieldWidth: 10, dateMode: 'date', textCase: '', ...o })
const chk  = (n, c, o = {}) => base(n, c, { fieldType: 'binary', fieldWidth: 1, trueCaption: 'Yes', falseCaption: 'No', defaultValue: 'false', textCase: '', ...o })
const lst  = (n, c, list, o = {}) => base(n, c, { modeOfEntry: 'Select', selectMode: 'list', listValue: list, fieldWidth: 30, textCase: '', ...o })
/** SQL dropdown that stores the FK id (first column) and shows the second. */
const ref  = (n, c, table, sql, o = {}) => {
  const cols = sqlCols(sql)
  return base(n, c, {
    modeOfEntry: 'Select', selectMode: 'sql', isReference: true, textCase: '',
    sql: { sql, sourceField: cols[0], sourceTable: table, fields: cols, params: bindParams(sql) },
    ...o,
  })
}
/** SQL dropdown that stores the text value (no FK). */
const pick = (n, c, sql, o = {}) => {
  const cols = sqlCols(sql)
  return base(n, c, {
    modeOfEntry: 'Select', selectMode: 'sql', textCase: '',
    sql: { sql, fields: cols, params: bindParams(sql) }, ...o,
  })
}
/** Value computed by SQL (re-runs when a :param field changes). */
const sqlv = (n, c, sql, o = {}) => base(n, c, {
  exprMode: 'sql', readonly: true, textCase: '',
  sql: { sql, fields: sqlCols(sql), params: bindParams(sql) }, ...o,
})
const calc = (n, c, expr, o = {}) => base(n, c, {
  modeOfEntry: 'Calculation', expression: expr, fieldType: 'numeric', fieldWidth: 15, fieldDecimal: 2,
  readonly: true, textCase: '', defaultValue: '0', ...o,
})
/** Grid-row calculation: exprMode 'expr' so header fields (e.g. interstate) are in scope. */
const rcalc = (n, c, expr, o = {}) => calc(n, c, expr, { exprMode: 'expr', ...o })
const fill = (n, c, src, target, o = {}) => base(n, c, {
  modeOfEntry: 'Fill', fillSource: src, fillTarget: target.toUpperCase(), readonly: true, textCase: '', ...o,
})
const auto = (n, c, prefixField, len = 4, o = {}) => base(n, c, {
  modeOfEntry: 'AutoGenerate', sourceColumn: prefixField, seqColumn: prefixField, agNumLength: len,
  readonly: true, textCase: '', fieldWidth: 40, ...o,
})
const recid = () => base('recid', 'recid', { fieldType: 'numeric', fieldWidth: 16, hidden: true, saveControl: false, defaultValue: 0, textCase: '' })

const PAT = {
  gstin: { pattern: '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$', message: 'Invalid GSTIN (15 characters, e.g. 33ABCDE1234F1Z5)' },
  pan:   { pattern: '^[A-Z]{5}[0-9]{4}[A-Z]$', message: 'Invalid PAN (e.g. ABCDE1234F)' },
  email: { pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$', message: 'Invalid e-mail address' },
}
let _vid = 1000
const vpat = (p) => [{ id: ++_vid, name: 'v' + _vid, expression: '', message: p.message, triggerType: 'onBlur', pattern: p.pattern }]
const vexpr = (expression, message = '') => [{ id: ++_vid, name: 'v' + _vid, expression, message, triggerType: 'onSave', pattern: '' }]

// Common SQL sources (Select fields send display text for :params)
const SQL = {
  company: 'select companyid, compname from company order by 2',
  branch:  'select b.branchid, b.branchname from branch b join company c on b.company = c.companyid where c.compname = :company order by 2',
  state:   'select statemasterid, statename from statemaster order by 2',
  group:   'select acgroupid, groupname from acgroup order by 2',
  ledger:  'select l.ledgerid, l.ledgername from ledger l join company c on l.company = c.companyid where c.compname = :company order by 2',
  ledgerBw: "select l.ledgerid, l.ledgername, case when coalesce(l.billwise,false) then 'Y' else 'N' end as bw from ledger l join company c on l.company = c.companyid where c.compname = :company order by 2",
  ledgerBwOnly: 'select l.ledgerid, l.ledgername from ledger l join company c on l.company = c.companyid where c.compname = :company and coalesce(l.billwise,false) order by 2',
  /** pending bills of the party in field `partyField` (value = bill ref, label shows date and balance) */
  pendingBills: (partyField) =>
    `select b.billref as bref, b.billref || '  (' || to_char(b.billdate,'DD-MM-YYYY') || ', bal ' || ` +
    `to_char(abs(b.pending),'FM9999999990.00') || case when b.pending > 0 then ' Dr' else ' Cr' end || ')' as blabel ` +
    `from cssacc_bill_os b where b.compname = :company and b.ledgername = :${partyField} and round(b.pending,2) <> 0 order by b.billdate, b.billref`,
  tdssec:  "select tdssectionid, section || ' - ' || nature as secname from tdssection order by 2",
  gstrate: "select gstrateid, taxname, gstrate from gstrate order by gstrate",
}
const companyF = (o = {}) => ref('company', 'Company', 'company', SQL.company, { exprMode: 'expr', expression: 'login_company', allowEmpty: false, ...o })
const branchF  = (o = {}) => ref('branch', 'Branch', 'branch', SQL.branch, { exprMode: 'expr', expression: 'login_branch', allowEmpty: false, ...o })

// ─────────────────────────────────────────────────────────────────────────────
// Form assembly
// ─────────────────────────────────────────────────────────────────────────────
function syncRelations(form) {
  const all = form.documents.flatMap(d => d.fields.map(f => ({ f, dc: d.name })))
  const names = new Set(all.map(x => x.f.name))
  const dcOf = {}
  for (const x of all) if (!(x.f.name in dcOf)) dcOf[x.f.name] = x.dc
  const exprVars = (e) => [...new Set((String(e).match(/[a-zA-Z_][a-zA-Z0-9_.]*/g) || [])
    .filter(v => !/^(today|true|false|null|roundTo|toNum|total|if)$/.test(v)))]
  for (const { f, dc } of all) {
    const rel = (type, vars) => vars.map(v => {
      const [a, b] = v.split('.')
      return { id: 0, srcForm: dc, srcField: f.name, srcFieldId: f.id, mapField: b || a, mapForm: b ? a : (dcOf[a] || dc), mapFieldId: '', srcDC: '', mapDC: '', type }
    })
    const xp = f.exprMode === 'expr' && f.expression ? exprVars(f.expression).filter(v => names.has(v) || v.startsWith('login_')) : []
    const isSql = ((f.modeOfEntry === 'Input' || f.modeOfEntry === 'Calculation') && f.exprMode === 'sql') ||
                  (f.modeOfEntry === 'Select' && f.selectMode === 'sql')
    const svr = isSql ? bindParams(f.sql.sql || '').filter(p => names.has(p)) : []
    let fl = []
    if (f.modeOfEntry === 'Fill' && f.fillSource) fl = [f.fillSource]
    if (f.modeOfEntry === 'AutoGenerate' && f.sourceColumn) fl = [...new Set([f.sourceColumn, f.seqColumn])]
    f.relations = [...rel('xp', xp), ...rel('svr', svr), ...rel('fl', fl)]
  }
  for (const { f } of all) {
    f.relatedFields = all.flatMap(x => x.f.relations).filter(r => r.mapField === f.name)
  }
}

/**
 * docs: [{ name:'dc1', caption, table, grid?, fields:[...], noofCol?, showTotal?, height? }]
 */
function form(name, caption, mparent, docs, extra = {}) {
  if (name.length > 6) throw new Error('form name > 6: ' + name)
  let id = 0
  const documents = docs.map((d, i) => {
    const fields = (d.grid ? d.fields : [recid(), ...d.fields]).map(f => ({
      ...f, id: ++id, tableName: d.table, dcname: d.name, tScreen: name,
    }))
    return {
      id: key(), rowControl: '', deleteControl: '', popOpenControl: '', popOkControl: '', popFooter: '',
      name: d.name, caption: d.caption || d.name, tScreen: name, tableName: d.table, dcNo: i,
      // grids may be empty: invoices use one of two line grids; vouchers check totals instead
      allowChanges: true, allowDelRow: !!d.grid, allowEmpty: true, allowNewRow: !!d.grid,
      asGrid: !!d.grid, asPopGrid: false, asAutoOpen: false, popSRCDC: '',
      noofCol: d.noofCol || (d.grid ? 3 : 3), readonly: false, hidden: false,
      height: d.height || 300, showTitle: !!d.showTitle, showTotal: !!d.showTotal,
      dbTriggers: [], events: {}, fields,
    }
  })
  const f = {
    name, caption, version: '1.7.0', layout: 'default', viewMode: 'page', readonlyCtrl: 'false',
    filterData: '', mparent, isSaveAs: false, advancedMode: false,
    documents, relations: [], action: [], sdPost: [], sdMap: [], fillData: [], dcfillData: [],
    variables: [], prints: [], events: {},
    buttons: { showNew: true, showSave: true, showDelete: true, showSearch: true, showListView: true, showPrint: false, showAttachment: false, showTask: false },
    allowCancel: !!extra.allowCancel,
    ...extra,
  }
  syncRelations(f)
  // tables[] — merged per table, header first
  const byTable = new Map()
  for (const d of documents) {
    const t = byTable.get(d.tableName) || { tableName: d.tableName, fields: [], isGrid: d.asGrid }
    t.fields.push(...d.fields)
    byTable.set(d.tableName, t)
  }
  f.tables = [...byTable.values()]
  return f
}

// ─────────────────────────────────────────────────────────────────────────────
// Menu groups
// ─────────────────────────────────────────────────────────────────────────────
const G = {
  setup:  { name: 'grp_cas_setup',  caption: 'Company Setup',   ordno: 1, icon: 'building' },
  master: { name: 'grp_cas_master', caption: 'Masters',         ordno: 2, icon: 'database' },
  trans:  { name: 'grp_cas_trans',  caption: 'Vouchers',        ordno: 3, icon: 'receipt' },
  report: { name: 'grp_cas_report', caption: 'Reports',         ordno: 4, icon: 'balance' },
  gst:    { name: 'grp_cas_gst',    caption: 'GST & TDS',       ordno: 5, icon: 'percent' },
}

// ─────────────────────────────────────────────────────────────────────────────
// Masters
// ─────────────────────────────────────────────────────────────────────────────
const forms = []

forms.push(form('cmpny', 'Company', G.setup.name, [{ name: 'dc1', table: 'company', fields: [
  txt('compname', 'Company Name', 100, { allowEmpty: false, allowDuplicate: false }),
  txt('mailname', 'Mailing Name', 150),
  txt('address', 'Address', 300, { multiLine: true, textCase: '' }),
  ref('state', 'State', 'statemaster', SQL.state, { allowEmpty: false }),
  txt('pincode', 'Pincode', 10),
  txt('phone', 'Phone', 30, { textCase: '' }),
  txt('email', 'E-mail', 100, { textCase: 'lower', validation: vpat(PAT.email) }),
  lst('gstregtype', 'GST Registration', 'Regular,Composition,Unregistered', { defaultValue: 'Regular' }),
  txt('gstin', 'GSTIN', 15, { validation: vpat(PAT.gstin) }),
  txt('pan', 'PAN', 10, { validation: vpat(PAT.pan) }),
  txt('tan', 'TAN', 10),
  txt('cin', 'CIN', 25),
  dt('booksfrom', 'Books Beginning From', { allowEmpty: false }),
  txt('currency', 'Currency', 5, { defaultValue: 'INR' }),
] }]))

forms.push(form('brnch', 'Branch', G.setup.name, [{ name: 'dc1', table: 'branch', fields: [
  companyF(),
  txt('branchname', 'Branch Name', 100, { allowEmpty: false }),
  txt('branchcode', 'Branch Code (voucher prefix)', 10, { allowEmpty: false }),
  ref('state', 'State', 'statemaster', SQL.state, { allowEmpty: false }),
  txt('address', 'Address', 300, { multiLine: true, textCase: '' }),
  txt('gstin', 'GSTIN', 15, { validation: vpat(PAT.gstin) }),
  txt('phone', 'Phone', 30, { textCase: '' }),
  txt('email', 'E-mail', 100, { textCase: 'lower', validation: vpat(PAT.email) }),
] }]))

forms.push(form('finyr', 'Financial Year', G.setup.name, [{ name: 'dc1', table: 'finyear', fields: [
  companyF(),
  txt('fyname', 'Financial Year (e.g. 2026-27)', 10, { allowEmpty: false }),
  txt('fycode', 'Short Code (e.g. 2627)', 6, { allowEmpty: false }),
  dt('fromdate', 'From Date', { allowEmpty: false }),
  dt('todate', 'To Date', { allowEmpty: false, validation: vexpr("!fromdate || !todate || new Date(todate) > new Date(fromdate) ? true : 'To Date must be after From Date'") }),
  chk('closed', 'Closed (no more entries)'),
] }]))

forms.push(form('usrcmp', 'User Company Access', G.setup.name, [{ name: 'dc1', table: 'usercompany', fields: [
  pick('appuser', 'User', 'select username as uname, username from cssusers order by 1', { allowEmpty: false }),
  ref('company', 'Company', 'company', SQL.company, { allowEmpty: false }),
  ref('branch', 'Branch (blank = all branches)', 'branch', SQL.branch),
] }]))

forms.push(form('stmas', 'State', G.master.name, [{ name: 'dc1', table: 'statemaster', fields: [
  txt('statecode', 'GST State Code', 2, { allowEmpty: false, allowDuplicate: false }),
  txt('statename', 'State Name', 60, { allowEmpty: false, allowDuplicate: false }),
] }]))

forms.push(form('acgrp', 'Account Group', G.master.name, [{ name: 'dc1', table: 'acgroup', fields: [
  txt('groupname', 'Group Name', 100, { allowEmpty: false, allowDuplicate: false }),
  ref('undergroup', 'Under (blank = Primary)', 'acgroup', SQL.group),
  lst('nature', 'Nature', 'Assets,Liabilities,Income,Expenses', { allowEmpty: false }),
  chk('affectsgp', 'Affects Gross Profit'),
  chk('sysgroup', 'System Group', { readonly: true }),
] }]))

/**
 * Form actions — css-app runs scripts from here (field.events are not loaded at runtime).
 * event: 0 form init, 3 record loaded, 10 field value change, 23 user changed the field
 */
function actions(formName, specs) {
  return specs.map(([caption, event, targetField, expression], i) => ({
    key: `act_${formName}_${i + 1}`, name: String(i + 1).padStart(2, '0'), caption, type: 'none', event, targetField,
    commands: [{ key: `cmd_${formName}_${i + 1}`, type: 'expression', title: 'EXPRESSION', name: 'expression', commands: [], expression }],
  }))
}

forms.push(form('ledgr', 'Ledger', G.master.name, [
  { name: 'dc1', table: 'ledger', noofCol: 3, fields: [
    companyF(),
    txt('ledgername', 'Ledger Name', 150, { allowEmpty: false }),
    txt('alias', 'Alias', 100),
    ref('acgroup', 'Under Group', 'acgroup', SQL.group, { allowEmpty: false }),
    num('opbal', 'Opening Balance'),
    lst('opdrcr', 'Dr / Cr', 'Dr,Cr', { defaultValue: 'Dr', fieldWidth: 2 }),
    chk('billwise', 'Maintain Bill-wise'),
    num('creditdays', 'Credit Days', 5, 0),
    chk('sysledger', 'System Ledger', { readonly: true }),
  ] },
  { name: 'dc2', table: 'ledger', caption: 'Address & Statutory', showTitle: true, noofCol: 3, fields: [
    txt('address', 'Address', 300, { multiLine: true, textCase: '' }),
    ref('state', 'State', 'statemaster', SQL.state),
    txt('pincode', 'Pincode', 10),
    txt('phone', 'Phone', 30, { textCase: '' }),
    txt('email', 'E-mail', 100, { textCase: 'lower', validation: vpat(PAT.email) }),
    lst('gstregtype', 'GST Registration', 'Regular,Composition,Unregistered,Consumer', { defaultValue: 'Unregistered' }),
    txt('gstin', 'GSTIN', 15, { validation: vpat(PAT.gstin) }),
    txt('pan', 'PAN', 10, { validation: vpat(PAT.pan) }),
    chk('tdsapplicable', 'TDS Applicable'),
    ref('tdssection', 'TDS Section', 'tdssection', SQL.tdssec),
    txt('bankname', 'Bank Name', 100),
    txt('accountno', 'Bank Account No', 30),
    txt('ifsc', 'IFSC', 11),
  ] },
], {
  // Like Tally: parties under Sundry Debtors / Creditors are bill-wise by default
  action: actions('ledgr', [[
    'Bill-wise for parties', 23, 'acgroup',
    "var g = acgroup ? acgroup.value : null;\n" +
    "var lbl = (g && typeof g === 'object') ? (g.label || g.GROUPNAME || g.groupname) : g;\n" +
    "if (/SUNDRY (DEBTORS|CREDITORS)/i.test(String(lbl || ''))) { billwise.value = true; if (!Number(creditdays.value)) creditdays.value = 30; }",
  ]]),
}))

// Opening bills of a bill-wise ledger (must add up to the ledger's opening balance)
forms.push(form('billop', 'Bill-wise Opening', G.master.name, [
  { name: 'dc1', table: 'billopening', noofCol: 3, fields: [
    companyF({ readonly: true }),
    ref('ledger', 'Party Ledger (bill-wise)', 'ledger',
      "select l.ledgerid, l.ledgername, case when l.opdrcr = 'Cr' then -coalesce(l.opbal,0) else coalesce(l.opbal,0) end as opsigned, coalesce(l.creditdays,0) as cdays " +
      'from ledger l join company c on l.company = c.companyid where c.compname = :company and coalesce(l.billwise,false) order by 2',
      { allowEmpty: false, allowDuplicate: false }),
    fill('ledopening', 'Ledger Opening (+Dr / -Cr)', 'ledger', 'OPSIGNED', { fieldType: 'numeric', fieldWidth: 15, fieldDecimal: 2, defaultValue: '0' }),
    fill('cdays', 'Credit Days', 'ledger', 'CDAYS', { fieldType: 'numeric', fieldWidth: 5, defaultValue: '0', hidden: true }),
  ] },
  { name: 'dc2', table: 'billopdtl', grid: true, caption: 'Opening Bills', showTotal: true, height: 300, fields: [
    txt('billref', 'Bill Ref / Invoice No', 60, { textCase: '', allowEmpty: false }),
    dt('billdate', 'Bill Date', { allowEmpty: false }),
    dt('duedate', 'Due Date (blank = bill date + credit days)'),
    num('obamount', 'Amount', 15, 2, { displayTotal: true }),
    lst('obdrcr', 'Dr / Cr', 'Dr,Cr', { defaultValue: 'Dr', fieldWidth: 2 }),
    rcalc('obsigned', 'Signed', "String(obdrcr||'')==='Cr' ? -toNum(obamount) : toNum(obamount)", { hidden: true }),
  ] },
  { name: 'dc3', table: 'billopening', noofCol: 3, fields: [
    calc('totbills', 'Total of Bills (+Dr / -Cr)', 'total(dc2.obsigned)', {
      validation: vexpr("roundTo(toNum(totbills),2) === roundTo(toNum(ledopening),2) ? true : 'Opening bills (' + roundTo(toNum(totbills),2) + ') must equal the ledger opening balance (' + roundTo(toNum(ledopening),2) + ')'"),
    }),
  ] },
]))

forms.push(form('vtype', 'Voucher Type', G.master.name, [{ name: 'dc1', table: 'vouchertype', fields: [
  txt('vtname', 'Voucher Type Name', 60, { allowEmpty: false, allowDuplicate: false }),
  lst('basetype', 'Type of Voucher', 'Payment,Receipt,Contra,Journal,Sales,Purchase,Credit Note,Debit Note', { allowEmpty: false }),
  txt('prefix', 'Numbering Prefix', 10, { allowEmpty: false }),
  chk('active', 'Active', { defaultValue: 'true' }),
] }]))

forms.push(form('gstrt', 'GST Rate', G.gst.name, [{ name: 'dc1', table: 'gstrate', fields: [
  txt('taxname', 'Tax Name (e.g. GST 18%)', 30, { allowEmpty: false, allowDuplicate: false }),
  num('gstrate', 'GST Rate %', 5, 2, { allowEmpty: false }),
  calc('cgstrate', 'CGST %', 'roundTo(toNum(gstrate)/2, 3)', { fieldWidth: 6, fieldDecimal: 3 }),
  calc('sgstrate', 'SGST %', 'roundTo(toNum(gstrate)/2, 3)', { fieldWidth: 6, fieldDecimal: 3 }),
  num('cess', 'Cess %', 5, 2),
] }]))

forms.push(form('itmas', 'Item / Service', G.master.name, [{ name: 'dc1', table: 'itemmaster', fields: [
  txt('itemname', 'Item / Service Name', 150, { allowEmpty: false, allowDuplicate: false }),
  lst('itemtype', 'Type', 'Goods,Services', { defaultValue: 'Goods' }),
  txt('hsncode', 'HSN / SAC', 10),
  lst('unit', 'Unit', 'NOS,PCS,KGS,MTR,LTR,BOX,SET,HRS,DAYS,OTH', { defaultValue: 'NOS', fieldWidth: 10 }),
  ref('gstrate', 'GST Rate', 'gstrate', SQL.gstrate, { allowEmpty: false }),
  num('salerate', 'Sales Rate'),
  num('purrate', 'Purchase Rate'),
] }]))

forms.push(form('tdsec', 'TDS Section', G.gst.name, [{ name: 'dc1', table: 'tdssection', fields: [
  txt('section', 'Section (e.g. 194C)', 10, { allowEmpty: false, allowDuplicate: false }),
  txt('nature', 'Nature of Payment', 150, { allowEmpty: false }),
  num('rateind', 'Rate % (Individual / HUF)', 5, 2),
  num('rateoth', 'Rate % (Others)', 5, 2),
  num('threshold', 'Threshold Limit'),
] }]))

// ─────────────────────────────────────────────────────────────────────────────
// Vouchers
// ─────────────────────────────────────────────────────────────────────────────
const vtypeSql = (types) =>
  `select vouchertypeid, vtname, basetype from vouchertype where coalesce(active,true) and basetype in (${types.map(t => `'${t}'`).join(',')}) order by 2`
const voucherHead = (types) => [
  companyF({ readonly: true }),
  branchF(),
  ref('vtype', 'Voucher Type', 'vouchertype', vtypeSql(types), { allowEmpty: false }),
  fill('basetype', 'Type', 'vtype', 'BASETYPE', { fieldWidth: 20 }),
  dt('vdate', 'Date', { exprMode: 'expr', expression: 'today()', allowEmpty: false }),
  sqlv('finyear', 'Financial Year',
    'select f.fyname from finyear f join company c on f.company = c.companyid where c.compname = :company and cast(:vdate as date) between f.fromdate and f.todate and not coalesce(f.closed,false)',
    { fieldWidth: 10, allowEmpty: false }),
  sqlv('vprefix', 'Prefix', 'select cssacc_prefix(:company, :branch, :vtype, cast(:vdate as date)) as pfx', { hidden: true, fieldWidth: 30 }),
  auto('vno', 'Voucher No', 'vprefix', 4),
]

forms.push(form('acvch', 'Accounting Voucher (Payment / Receipt / Contra / Journal)', G.trans.name, [
  { name: 'dc1', table: 'vchhdr', noofCol: 4, fields: [
    ...voucherHead(['Payment', 'Receipt', 'Contra', 'Journal']),
    txt('refno', 'Reference No', 40, { textCase: '' }),
    dt('refdate', 'Reference Date'),
    txt('narration', 'Narration', 500, { multiLine: true, textCase: '' }),
  ] },
  { name: 'dc2', table: 'vchdtl', grid: true, caption: 'Particulars', showTotal: true, height: 320, fields: [
    ref('ledger', 'Ledger', 'ledger', SQL.ledgerBw, { allowEmpty: false, colWith: 3 }),
    fill('lbw', 'Bill-wise?', 'ledger', 'BW', { fieldWidth: 1, hidden: true }),
    num('dramount', 'Debit', 15, 2, { displayTotal: true }),
    num('cramount', 'Credit', 15, 2, { displayTotal: true }),
    txt('chequeno', 'Cheque / Ref', 30, { textCase: '' }),
    txt('linenarr', 'Line Narration', 200, { textCase: '' }),
    // amount that must be allocated to bills (bill-wise ledgers only)
    rcalc('lbwamt', 'Bill-wise Amount', "String(lbw||'').toUpperCase()==='Y' ? toNum(dramount)+toNum(cramount) : 0", { hidden: true }),
  ] },
  { name: 'dc3', table: 'vchbill', grid: true, caption: 'Bill Allocations (bill-wise ledgers)', showTitle: true, showTotal: true, height: 220, fields: [
    ref('bledger', 'Party Ledger', 'ledger', SQL.ledgerBwOnly, { colWith: 2 }),
    lst('reftype', 'Type of Ref', 'Agst Ref,New Ref,Advance,On Account', { defaultValue: 'Agst Ref', fieldWidth: 12 }),
    pick('agstbill', 'Against Bill (pending)', SQL.pendingBills('bledger'), { fieldWidth: 60, colWith: 2 }),
    txt('newref', 'New Ref / Advance Name', 60, { textCase: '' }),
    num('bamount', 'Amount', 15, 2, { displayTotal: true }),
  ] },
  { name: 'dc4', table: 'vchhdr', noofCol: 4, fields: [
    calc('totdr', 'Total Debit', 'total(dc2.dramount)'),
    calc('totcr', 'Total Credit', 'total(dc2.cramount)', {
      validation: vexpr("toNum(totdr) > 0 && roundTo(toNum(totdr),2) === roundTo(toNum(totcr),2) ? true : 'Total Debit and Total Credit must be equal (and not zero)'"),
    }),
    calc('bwneed', 'Bill-wise Ledger Total', 'total(dc2.lbwamt)', { hidden: true }),
    calc('totbill', 'Allocated to Bills', 'total(dc3.bamount)', {
      validation: vexpr("roundTo(toNum(bwneed),2) === roundTo(toNum(totbill),2) ? true : 'Bill allocations (' + roundTo(toNum(totbill),2) + ') must equal the bill-wise ledger amounts (' + roundTo(toNum(bwneed),2) + ')'"),
    }),
  ] },
], { allowCancel: true }))

function invoiceForm(kind) {
  const sale = kind === 'sale'
  const name = sale ? 'slinv' : 'puinv'
  const hdr = sale ? 'salehdr' : 'purhdr'
  const dtl = sale ? 'saledtl' : 'purdtl'
  const partyGroups = sale ? "'SUNDRY DEBTORS','CASH-IN-HAND','BANK ACCOUNTS'" : "'SUNDRY CREDITORS','CASH-IN-HAND','BANK ACCOUNTS'"
  const partySql =
    `select l.ledgerid, l.ledgername, l.gstin, s.statename, l.gstregtype, ` +
    `coalesce(t.section,'') as tdssec, ` +
    `case when coalesce(l.tdsapplicable,false) then (case when substr(coalesce(l.pan,''),4,1) in ('P','H') then t.rateind else t.rateoth end) else 0 end as tdsrate ` +
    `from ledger l join company c on l.company = c.companyid left join statemaster s on l.state = s.statemasterid ` +
    `left join tdssection t on l.tdssection = t.tdssectionid ` +
    `where c.compname = :company and cssacc_primary_under(l.acgroup) in (${partyGroups}) order by 2`
  const acctSql =
    `select l.ledgerid, l.ledgername from ledger l join company c on l.company = c.companyid ` +
    `where c.compname = :company and cssacc_primary_under(l.acgroup) = '${sale ? 'SALES ACCOUNTS' : 'PURCHASE ACCOUNTS'}' order by 2`
  const itemSql =
    `select i.itemmasterid, i.itemname, i.hsncode, i.unit, g.gstrate, ${sale ? 'i.salerate' : 'i.purrate'} as rate, ` +
    `cssacc_interstate(:company, :branch, :placeofsupply) as ist, ` +
    `case when i.itemtype = 'Services' then 'Y' else 'N' end as tdsyn ` +
    `from itemmaster i left join gstrate g on i.gstrate = g.gstrateid order by 2`

  // Accounting Invoice lines: any ledger except parties, cash/bank and duties & taxes
  const lineLedgerSql =
    `select l.ledgerid, l.ledgername, cssacc_interstate(:company, :branch, :placeofsupply) as ist ` +
    `from ledger l join company c on l.company = c.companyid ` +
    `where c.compname = :company and cssacc_keygroup(l.acgroup) not in ` +
    `('SUNDRY DEBTORS','SUNDRY CREDITORS','CASH-IN-HAND','BANK ACCOUNTS','BANK OD A/C','DUTIES & TAXES') order by 2`
  const ledgerCaption = sale ? 'Sales Ledger' : 'Purchase Ledger'

  // Item Invoice ↔ Accounting Invoice (Tally "Change Mode"): show one line grid, hide the other.
  // On a user change the other grid is emptied so its rows are not saved.
  // css-app runs scripts from form actions (field.events are not loaded at runtime).
  // event codes: 0 = form init, 3 = record loaded, 10 = field value change, 23 = user changed field
  const modeJs = (clearOther) => [
    'var _m = invmode ? invmode.value : null;',
    "var acc = String((_m && typeof _m === 'object') ? (_m.value || _m.label) : (_m || '')).indexOf('Accounting') >= 0;",
    'dc2.setHidden(acc); dc3.setHidden(!acc);',
    'acctledger.hidden = acc;',
    clearOther ? 'if (acc) { dc2.clear(); } else { dc3.clear(); }' : '',
  ].join('\n')
  let _ak = 0
  const act = (caption, event, targetField, expression) => ({
    key: `act_${name}_${++_ak}`, name: String(_ak).padStart(2, '0'), caption, type: 'none', event, targetField,
    commands: [{ key: `cmd_${name}_${_ak}`, type: 'expression', title: 'EXPRESSION', name: 'expression', commands: [], expression }],
  })
  const modeActions = [
    act('Mode on open', 0, null, modeJs(false)),
    act('Mode on load', 3, null, modeJs(false)),
    act('Mode change', 10, 'invmode', modeJs(false)),
    act('Mode user change', 23, 'invmode', modeJs(true)),
  ]

  const head = [
    ...voucherHead(sale ? ['Sales', 'Credit Note'] : ['Purchase', 'Debit Note']),
    lst('invmode', 'Mode', 'Item Invoice,Accounting Invoice', {
      defaultValue: 'Item Invoice', allowEmpty: false,
    }),
    ref('party', sale ? 'Party (Customer)' : 'Party (Supplier)', 'ledger', partySql, { allowEmpty: false }),
    fill('partygstin', 'Party GSTIN', 'party', 'GSTIN', { fieldWidth: 15 }),
    // Credit / Debit Note: settle against a pending bill (blank = new reference)
    pick('agstbill', `Against Bill (${sale ? 'Credit' : 'Debit'} Note)`, SQL.pendingBills('party'), { fieldWidth: 60 }),
    fill('placeofsupply', 'Place of Supply', 'party', 'STATENAME', { fieldWidth: 60 }),
    sqlv('interstate', 'Inter-State (IGST)',
      "select cssacc_interstate(:company, :branch, :placeofsupply) as ist", { fieldWidth: 1, hidden: false }),
    ref('acctledger', ledgerCaption, 'ledger', acctSql, {
      validation: vexpr(`String(invmode || '').indexOf('Accounting') >= 0 || (acctledger && (acctledger.value || acctledger)) ? true : '${ledgerCaption} is required'`),
    }),
    txt('refno', sale ? 'Order / Ref No' : 'Supplier Invoice No', 40, { textCase: '', allowEmpty: sale }),
    dt('refdate', sale ? 'Order / Ref Date' : 'Supplier Invoice Date'),
    txt('narration', 'Narration', 500, { multiLine: true, textCase: '' }),
  ]
  if (!sale) {
    head.push(fill('tdssec', 'TDS Section', 'party', 'TDSSEC', { fieldWidth: 10 }))
    head.push(fill('tdsrate', 'TDS Rate %', 'party', 'TDSRATE', { fieldType: 'numeric', fieldWidth: 5, fieldDecimal: 2, defaultValue: '0' }))
  }
  // Grid formulas only see the row's own fields, so the inter-state flag is
  // carried into each line by the item dropdown (computed from the header).
  const ist = "String(ist||'').toUpperCase()==='Y'"
  const lines = [
    ref('item', 'Item / Service', 'itemmaster', itemSql, { allowEmpty: false, colWith: 3 }),
    fill('ist', 'IGST?', 'item', 'IST', { fieldWidth: 1, hidden: true }),
    fill('hsncode', 'HSN/SAC', 'item', 'HSNCODE', { fieldWidth: 10 }),
    fill('unit', 'Unit', 'item', 'UNIT', { fieldWidth: 10 }),
    num('qty', 'Qty', 15, 3, { defaultValue: '1' }),
    fill('rate', 'Rate', 'item', 'RATE', { fieldType: 'numeric', fieldWidth: 15, fieldDecimal: 2, readonly: false, defaultValue: '0' }),
    rcalc('amount', 'Amount', 'roundTo(toNum(qty)*toNum(rate),2)'),
    num('discount', 'Discount'),
    rcalc('taxable', 'Taxable Value', 'roundTo(toNum(amount)-toNum(discount),2)', { displayTotal: true }),
    fill('gstrate', 'GST %', 'item', 'GSTRATE', { fieldType: 'numeric', fieldWidth: 5, fieldDecimal: 2, defaultValue: '0' }),
    rcalc('cgst', 'CGST', `${ist} ? 0 : roundTo(toNum(taxable)*toNum(gstrate)/200,2)`, { displayTotal: true }),
    rcalc('sgst', 'SGST', `${ist} ? 0 : roundTo(toNum(taxable)*toNum(gstrate)/200,2)`, { displayTotal: true }),
    rcalc('igst', 'IGST', `${ist} ? roundTo(toNum(taxable)*toNum(gstrate)/100,2) : 0`, { displayTotal: true }),
    rcalc('linetotal', 'Line Total', 'roundTo(toNum(taxable)+toNum(cgst)+toNum(sgst)+toNum(igst),2)', { displayTotal: true }),
  ]
  // Purchase: TDS only on service lines (Y from item type Services; editable)
  if (!sale) lines.push(
    fill('tdsyn', 'TDS? (Y/N)', 'item', 'TDSYN', { fieldWidth: 1, readonly: false, textCase: 'upper',
      validation: [{ id: ++_vid, name: 'v' + _vid, expression: '', message: 'Enter Y or N', triggerType: 'onBlur', pattern: '^[YNyn]?$' }] }),
    rcalc('ltdsbase', 'TDS Base', "String(tdsyn||'').toUpperCase()==='Y' ? toNum(taxable) : 0", { displayTotal: true }),
  )
  // Accounting Invoice lines (field names differ from the item grid — names are form-wide)
  const aist = "String(aist||'').toUpperCase()==='Y'"
  const acclines = [
    ref('aledger', 'Ledger', 'ledger', lineLedgerSql, { colWith: 3 }),
    fill('aist', 'IGST?', 'aledger', 'IST', { fieldWidth: 1, hidden: true }),
    txt('adesc', 'Description', 200, { textCase: '' }),
    num('aamount', 'Amount (Taxable)', 15, 2, { displayTotal: true }),
    lst('agstrate', 'GST %', '0,5,12,18,28', { fieldType: 'numeric', fieldWidth: 5, fieldDecimal: 2, defaultValue: '18' }),
    rcalc('acgst', 'CGST', `${aist} ? 0 : roundTo(toNum(aamount)*toNum(agstrate)/200,2)`, { displayTotal: true }),
    rcalc('asgst', 'SGST', `${aist} ? 0 : roundTo(toNum(aamount)*toNum(agstrate)/200,2)`, { displayTotal: true }),
    rcalc('aigst', 'IGST', `${aist} ? roundTo(toNum(aamount)*toNum(agstrate)/100,2) : 0`, { displayTotal: true }),
    rcalc('alinetotal', 'Line Total', 'roundTo(toNum(aamount)+toNum(acgst)+toNum(asgst)+toNum(aigst),2)', { displayTotal: true }),
  ]
  if (!sale) acclines.push(
    lst('atdsyn', 'TDS?', 'Y,N', { defaultValue: 'Y', fieldWidth: 1 }),
    rcalc('atdsbase', 'TDS Base', "String(atdsyn||'').toUpperCase()==='Y' ? toNum(aamount) : 0", { displayTotal: true }),
  )
  // Totals add both grids — only the grid of the chosen mode has rows
  const T = (itemCol, accCol) => `(total(dc2.${itemCol}) + total(dc3.${accCol}))`
  const gross = T('linetotal', 'alinetotal')
  const foot = [
    calc('tottaxable', 'Taxable Value', T('taxable', 'aamount')),
    calc('totcgst', 'CGST', T('cgst', 'acgst')),
    calc('totsgst', 'SGST', T('sgst', 'asgst')),
    calc('totigst', 'IGST', T('igst', 'aigst')),
    calc('roundoff', 'Round Off', `roundTo(Math.round(${gross}) - ${gross}, 2)`),
    calc('netamount', 'Invoice Total', `Math.round(${gross})`, {
      validation: vexpr("toNum(netamount) > 0 ? true : 'Invoice total must be greater than zero'"),
    }),
  ]
  if (!sale) {
    // TDS on service lines only (TDS Base), excluding GST
    foot.push(calc('tdsbase', 'TDS Base (service value)', `basetype === 'Debit Note' ? 0 : ${T('ltdsbase', 'atdsbase')}`))
    foot.push(calc('tdsamount', 'TDS Amount', `basetype === 'Debit Note' ? 0 : Math.round(${T('ltdsbase', 'atdsbase')} * toNum(tdsrate) / 100)`))
    foot.push(calc('netpayable', 'Net Payable to Supplier', `Math.round(${gross}) - toNum(tdsamount)`))
  }
  return form(name, sale ? 'Sales Invoice / Credit Note' : 'Purchase Invoice / Debit Note', G.trans.name, [
    { name: 'dc1', table: hdr, noofCol: 4, fields: head },
    { name: 'dc2', table: dtl, grid: true, caption: 'Items (Item Invoice)', showTotal: true, height: 320, fields: lines },
    { name: 'dc3', table: sale ? 'saleacc' : 'puracc', grid: true, caption: 'Ledgers (Accounting Invoice)', showTotal: true, height: 320, fields: acclines },
    { name: 'dc4', table: hdr, noofCol: 4, fields: foot },
  ], { allowCancel: true, action: modeActions })
}
forms.push(invoiceForm('sale'))
forms.push(invoiceForm('purchase'))

// ─────────────────────────────────────────────────────────────────────────────
// Reports (iViews)
// ─────────────────────────────────────────────────────────────────────────────
const col = (cname, caption, o = {}) => ({
  cname, caption, dataType: 'character', colWith: 150, colDecimal: 0, alignment: 'left', hidden: false,
  allowSort: true, allowFilter: true, runningTotal: false, displayToatl: false, cindex: 0,
  colLink: { lname: '', ltype: '', lcate: 'open', popUp: false, mapFields: [] }, format: null, ...o,
})
const ncol = (cname, caption, o = {}) => col(cname, caption, { dataType: 'numeric', colDecimal: 2, alignment: 'right', colWith: 130, displayToatl: true, ...o })
const dcol = (cname, caption, o = {}) => col(cname, caption, { dataType: 'date', colWith: 100, ...o })

const P = {
  company: { paramName: 'pcompany', paramCaption: 'Company', paramDataType: 'character', paramModeOfEntry: 'Select', paramExpression: 'login_company', paramHidden: false, paramSql: 'select compname from company order by 1', listType: 'sql', paramType: 'sql' },
  branch:  { paramName: 'pbranch', paramCaption: 'Branch', paramDataType: 'character', paramModeOfEntry: 'Select', paramExpression: "'ALL'", paramHidden: false, paramSql: "select 'ALL' as branchname union all select * from (select b.branchname from branch b join company c on b.company=c.companyid where c.compname=:pcompany order by 1) x", listType: 'sql', paramType: 'sql' },
  from:    { paramName: 'pfrom', paramCaption: 'From Date', paramDataType: 'date', paramModeOfEntry: 'Input', paramExpression: 'login_fyfrom', paramHidden: false, paramSql: '', listType: '', paramType: '' },
  to:      { paramName: 'pto', paramCaption: 'To Date', paramDataType: 'date', paramModeOfEntry: 'Input', paramExpression: 'today()', paramHidden: false, paramSql: '', listType: '', paramType: '' },
  asOn:    { paramName: 'pto', paramCaption: 'As On Date', paramDataType: 'date', paramModeOfEntry: 'Input', paramExpression: 'today()', paramHidden: false, paramSql: '', listType: '', paramType: '' },
  ledger:  { paramName: 'pledger', paramCaption: 'Ledger', paramDataType: 'character', paramModeOfEntry: 'Select', paramExpression: '', paramHidden: false, paramSql: 'select l.ledgername from ledger l join company c on l.company=c.companyid where c.compname=:pcompany order by 1', listType: 'sql', paramType: 'sql' },
}
const params = (...ps) => ps.map((p, i) => ({ ...p, pindex: i }))
// Common WHERE on cssacc_gl (alias g)
const GLW = "g.compname = :pcompany and (:pbranch = 'ALL' or g.branchname = :pbranch)"

function report(rname, rcaption, sqlData, column, paramData, extra = {}) {
  return {
    rname, rcaption, sqlData, column: column.map((c, i) => ({ ...c, cindex: i })), paramData,
    groups: [], actions: [], tasks: [], summary: [], grandTotal: true, hiddenCBox: true, rowHeight: 32, loadFormData: false,
    title1: rcaption + ' — {pcompany}', paraminheader: true, paramheaderlayout: 'top', columnSearch: true,
    defaultView: 'table', pagination: true, perPageCount: 50,
    menuParent: extra.parent || G.report.name, ...extra,
  }
}

// ── Bill-wise outstanding / ageing ───────────────────────────────────────────
// Bills as on :pto, from cssacc_bill_txn (k = +1 receivable side, -1 payable side)
const billsCte = (k) => `with b as (
   select t.ledgerid, t.billref,
          coalesce(min(t.vdate) filter (where t.kind = 'New'), min(t.vdate)) as billdate,
          coalesce(min(t.duedate) filter (where t.kind = 'New'), min(t.duedate)) as duedate,
          ${k} * coalesce(sum(t.amt) filter (where t.kind = 'New'), 0) as billamt,
          ${k} * sum(t.amt) as pending
     from cssacc_bill_txn t join company c on c.companyid = t.company
    where c.compname = :pcompany and t.vdate <= cast(:pto as date)
    group by t.ledgerid, t.billref)`
const sideWhere = (grp) => `cssacc_keygroup(l.acgroup) = '${grp}' and round(b.pending, 2) <> 0 and (:pparty = 'ALL' or l.ledgername = :pparty)`
const partyParam = (grp) => ({ paramName: 'pparty', paramCaption: 'Party', paramDataType: 'character', paramModeOfEntry: 'Select', paramExpression: "'ALL'", paramHidden: false,
  paramSql: `select 'ALL' as ledgername union all select * from (select l.ledgername from ledger l join company c on l.company = c.companyid where c.compname = :pcompany and cssacc_keygroup(l.acgroup) = '${grp}' order by 1) x`,
  listType: 'sql', paramType: 'sql' })
const ageByParam = { paramName: 'pageby', paramCaption: 'Age By', paramDataType: 'character', paramModeOfEntry: 'Select', paramExpression: "'Bill Date'", paramHidden: false,
  paramSql: '', listType: 'list', paramList: 'Bill Date,Due Date', paramType: 'list' }

function billsReport(rname, caption, grp, k) {
  return report(rname, caption,
    `${billsCte(k)}
     select l.ledgername as party, b.billref, b.billdate, b.duedate, b.billamt, b.pending,
            cast(:pto as date) - b.billdate as agedays,
            greatest(cast(:pto as date) - b.duedate, 0) as overdue
       from b join ledger l on l.ledgerid = b.ledgerid
      where ${sideWhere(grp)}
      order by l.ledgername, b.billdate, b.billref`,
    [col('party', 'Party', { colWith: 240 }), col('billref', 'Bill Ref', { colWith: 170 }), dcol('billdate', 'Bill Date'), dcol('duedate', 'Due Date'),
     ncol('billamt', 'Bill Amount'), ncol('pending', 'Pending'), ncol('agedays', 'Age (days)', { colDecimal: 0, displayToatl: false }),
     ncol('overdue', 'Overdue (days)', { colDecimal: 0, displayToatl: false })],
    params(P.company, partyParam(grp), P.asOn))
}
function ageingReport(rname, caption, grp, k) {
  const d = "(cast(:pto as date) - case when :pageby = 'Due Date' then b.duedate else b.billdate end)"
  // advances / on-account amounts (bill created on the opposite side) are not aged
  const isAdv = "(b.billref = 'ON ACCOUNT' or b.billamt < 0)"
  const bucket = (cond) => `sum(case when not ${isAdv} and ${cond} then b.pending else 0 end)`
  return report(rname, caption,
    `${billsCte(k)}
     select l.ledgername as party,
            ${bucket(`${d} < 0`)} as notdue,
            ${bucket(`${d} between 0 and 30`)} as d0_30,
            ${bucket(`${d} between 31 and 60`)} as d31_60,
            ${bucket(`${d} between 61 and 90`)} as d61_90,
            ${bucket(`${d} between 91 and 180`)} as d91_180,
            ${bucket(`${d} > 180`)} as d180,
            sum(case when ${isAdv} then b.pending else 0 end) as onaccount,
            sum(b.pending) as total
       from b join ledger l on l.ledgerid = b.ledgerid
      where ${sideWhere(grp)}
      group by l.ledgername
      order by sum(b.pending) desc`,
    [col('party', 'Party', { colWith: 240 }), ncol('notdue', 'Not Due'), ncol('d0_30', '0-30 days'), ncol('d31_60', '31-60 days'),
     ncol('d61_90', '61-90 days'), ncol('d91_180', '91-180 days'), ncol('d180', 'Above 180'), ncol('onaccount', 'On Account / Advance'), ncol('total', 'Total')],
    params(P.company, partyParam(grp), P.asOn, ageByParam))
}

const reports = [
  billsReport('blrec', 'Bills Receivable (Bill-wise)', 'SUNDRY DEBTORS', 1),
  billsReport('blpay', 'Bills Payable (Bill-wise)', 'SUNDRY CREDITORS', -1),
  ageingReport('agrec', 'Receivables Ageing', 'SUNDRY DEBTORS', 1),
  ageingReport('agpay', 'Payables Ageing', 'SUNDRY CREDITORS', -1),
  report('daybk', 'Day Book',
    `select g.vdate, g.vtname, g.vno, g.ledgername, g.dr, g.cr, g.narration, g.branchname
       from cssacc_gl g
      where ${GLW} and g.vdate between cast(:pfrom as date) and cast(:pto as date) and g.basetype <> 'Opening'
      order by g.vdate, g.vno, g.dr desc`,
    [dcol('vdate', 'Date'), col('vtname', 'Voucher Type'), col('vno', 'Voucher No', { colWith: 170 }), col('ledgername', 'Particulars', { colWith: 260 }),
     ncol('dr', 'Debit'), ncol('cr', 'Credit'), col('narration', 'Narration', { colWith: 260 }), col('branchname', 'Branch')],
    params(P.company, P.branch, P.from, P.to)),

  report('ledst', 'Ledger Statement',
    `with t as (
       select cast(:pfrom as date) as vdate, 'Opening Balance' as vtname, '' as vno, '' as narration,
              case when sum(g.dr - g.cr) > 0 then sum(g.dr - g.cr) else 0 end as dr,
              case when sum(g.dr - g.cr) < 0 then -sum(g.dr - g.cr) else 0 end as cr, 0 as ord
         from cssacc_gl g
        where ${GLW} and g.ledgername = :pledger and (g.basetype = 'Opening' or g.vdate < cast(:pfrom as date))
       union all
       select g.vdate, g.vtname, g.vno, g.narration, g.dr, g.cr, 1
         from cssacc_gl g
        where ${GLW} and g.ledgername = :pledger and g.basetype <> 'Opening'
          and g.vdate between cast(:pfrom as date) and cast(:pto as date))
     select vdate, vtname, vno, narration, dr, cr,
            abs(sum(dr - cr) over (order by ord, vdate, vno rows unbounded preceding)) as balance,
            case when sum(dr - cr) over (order by ord, vdate, vno rows unbounded preceding) >= 0 then 'Dr' else 'Cr' end as drcr
       from t order by ord, vdate, vno`,
    [dcol('vdate', 'Date'), col('vtname', 'Voucher Type'), col('vno', 'Voucher No', { colWith: 170 }), col('narration', 'Narration', { colWith: 280 }),
     ncol('dr', 'Debit'), ncol('cr', 'Credit'), ncol('balance', 'Balance', { displayToatl: false }), col('drcr', 'Dr/Cr', { colWith: 60 })],
    params(P.company, P.branch, P.ledger, P.from, P.to)),

  report('trbal', 'Trial Balance',
    `select x.primarygroup, x.groupname, x.ledgername,
            case when x.bal > 0 then x.bal else 0 end as debit,
            case when x.bal < 0 then -x.bal else 0 end as credit
       from (select g.primarygroup, g.groupname, g.ledgername, sum(g.dr - g.cr) as bal
               from cssacc_gl g
              where ${GLW} and (g.basetype = 'Opening' or g.vdate <= cast(:pto as date))
              group by g.primarygroup, g.groupname, g.ledgername) x
      where round(x.bal, 2) <> 0
      order by x.primarygroup, x.groupname, x.ledgername`,
    [col('primarygroup', 'Primary Group', { colWith: 200 }), col('groupname', 'Group', { colWith: 200 }), col('ledgername', 'Ledger', { colWith: 260 }),
     ncol('debit', 'Debit'), ncol('credit', 'Credit')],
    params(P.company, P.branch, P.asOn)),

  report('pnlac', 'Profit & Loss A/c',
    `with b as (
       select g.nature, g.affectsgp, g.primarygroup, g.ledgername, sum(g.dr - g.cr) as bal
         from cssacc_gl g
        where ${GLW} and g.nature in ('Income','Expenses') and g.basetype <> 'Opening'
          and g.vdate between cast(:pfrom as date) and cast(:pto as date)
        group by g.nature, g.affectsgp, g.primarygroup, g.ledgername)
     select case when affectsgp then '1. Trading' else '2. Profit & Loss' end as section,
            nature, primarygroup, ledgername,
            case when nature = 'Expenses' then bal else 0 end as expense,
            case when nature = 'Income' then -bal else 0 end as income
       from b where round(bal,2) <> 0
     union all
     select '3. Result', case when sum(-bal) >= 0 then 'Net Profit' else 'Net Loss' end, '', '',
            case when sum(-bal) >= 0 then sum(-bal) else 0 end, case when sum(-bal) < 0 then -sum(-bal) else 0 end
       from b
      order by 1, 2, 3, 4`,
    [col('section', 'Section', { colWith: 140 }), col('nature', 'Nature', { colWith: 110 }), col('primarygroup', 'Group', { colWith: 200 }),
     col('ledgername', 'Ledger', { colWith: 240 }), ncol('expense', 'Expenses (Dr)'), ncol('income', 'Income (Cr)')],
    params(P.company, P.branch, P.from, P.to)),

  report('balsh', 'Balance Sheet',
    `with b as (
       select g.nature, g.primarygroup, g.ledgername, sum(g.dr - g.cr) as bal
         from cssacc_gl g
        where ${GLW} and (g.basetype = 'Opening' or g.vdate <= cast(:pto as date))
        group by g.nature, g.primarygroup, g.ledgername)
     select case when nature = 'Assets' then 'Assets' else 'Liabilities' end as side, primarygroup, ledgername,
            case when nature = 'Assets' then bal else -bal end as amount
       from b where nature in ('Assets','Liabilities') and round(bal,2) <> 0
     union all
     select 'Liabilities', 'PROFIT & LOSS A/C', 'Current period profit / (loss)', coalesce(sum(-bal),0)
       from b where nature in ('Income','Expenses')
      order by 1 desc, 2, 3`,
    [col('side', 'Side', { colWith: 110 }), col('primarygroup', 'Group', { colWith: 220 }), col('ledgername', 'Ledger', { colWith: 280 }), ncol('amount', 'Amount')],
    params(P.company, P.branch, P.asOn)),

  report('osrec', 'Outstanding Receivables',
    `select g.ledgername as party, max(l.phone) as phone, sum(g.dr - g.cr) as balance,
            max(case when g.dr > 0 and g.basetype <> 'Opening' then g.vdate end) as lastbill,
            cast(:pto as date) - max(case when g.dr > 0 and g.basetype <> 'Opening' then g.vdate end) as days
       from cssacc_gl g join ledger l on l.ledgerid = g.ledgerid
      where ${GLW} and g.keygroup = 'SUNDRY DEBTORS' and (g.basetype = 'Opening' or g.vdate <= cast(:pto as date))
      group by g.ledgername having round(sum(g.dr - g.cr),2) <> 0 order by 3 desc`,
    [col('party', 'Party', { colWith: 280 }), col('phone', 'Phone'), ncol('balance', 'Balance (Dr)'), dcol('lastbill', 'Last Bill'), ncol('days', 'Days', { colDecimal: 0, displayToatl: false })],
    params(P.company, P.branch, P.asOn)),

  report('ospay', 'Outstanding Payables',
    `select g.ledgername as party, max(l.phone) as phone, sum(g.cr - g.dr) as balance,
            max(case when g.cr > 0 and g.basetype <> 'Opening' then g.vdate end) as lastbill,
            cast(:pto as date) - max(case when g.cr > 0 and g.basetype <> 'Opening' then g.vdate end) as days
       from cssacc_gl g join ledger l on l.ledgerid = g.ledgerid
      where ${GLW} and g.keygroup = 'SUNDRY CREDITORS' and (g.basetype = 'Opening' or g.vdate <= cast(:pto as date))
      group by g.ledgername having round(sum(g.cr - g.dr),2) <> 0 order by 3 desc`,
    [col('party', 'Party', { colWith: 280 }), col('phone', 'Phone'), ncol('balance', 'Balance (Cr)'), dcol('lastbill', 'Last Bill'), ncol('days', 'Days', { colDecimal: 0, displayToatl: false })],
    params(P.company, P.branch, P.asOn)),

  report('gstsr', 'GST Sales Register (GSTR-1)',
    `select r.vdate, r.vno, r.vtname, r.party, r.partygstin, r.placeofsupply,
            case when coalesce(r.partygstin,'') <> '' then 'B2B' when r.interstate = 'Y' and r.netamount > 250000 then 'B2CL' else 'B2CS' end as category,
            r.taxable, r.cgst, r.sgst, r.igst, r.netamount
       from cssacc_gst_register r
      where r.regtype = 'OUTWARD' and r.compname = :pcompany and (:pbranch = 'ALL' or r.branchname = :pbranch)
        and r.vdate between cast(:pfrom as date) and cast(:pto as date)
      order by r.vdate, r.vno`,
    [dcol('vdate', 'Date'), col('vno', 'Invoice No', { colWith: 170 }), col('vtname', 'Type'), col('party', 'Party', { colWith: 240 }), col('partygstin', 'GSTIN', { colWith: 150 }),
     col('placeofsupply', 'Place of Supply'), col('category', 'Category', { colWith: 80 }),
     ncol('taxable', 'Taxable'), ncol('cgst', 'CGST'), ncol('sgst', 'SGST'), ncol('igst', 'IGST'), ncol('netamount', 'Invoice Value')],
    params(P.company, P.branch, P.from, P.to), { parent: G.gst.name }),

  report('gstpr', 'GST Purchase Register',
    `select r.vdate, r.vno, r.refno, r.vtname, r.party, r.partygstin, r.placeofsupply,
            r.taxable, r.cgst, r.sgst, r.igst, r.netamount
       from cssacc_gst_register r
      where r.regtype = 'INWARD' and r.compname = :pcompany and (:pbranch = 'ALL' or r.branchname = :pbranch)
        and r.vdate between cast(:pfrom as date) and cast(:pto as date)
      order by r.vdate, r.vno`,
    [dcol('vdate', 'Date'), col('vno', 'Voucher No', { colWith: 170 }), col('refno', 'Supplier Inv No', { colWith: 150 }), col('vtname', 'Type'), col('party', 'Party', { colWith: 240 }),
     col('partygstin', 'GSTIN', { colWith: 150 }), col('placeofsupply', 'Place of Supply'),
     ncol('taxable', 'Taxable'), ncol('cgst', 'CGST'), ncol('sgst', 'SGST'), ncol('igst', 'IGST'), ncol('netamount', 'Invoice Value')],
    params(P.company, P.branch, P.from, P.to), { parent: G.gst.name }),

  report('gst3b', 'GSTR-3B Summary',
    `select case r.regtype when 'OUTWARD' then '3.1 Outward taxable supplies' else '4. Eligible ITC (inward supplies)' end as particulars,
            sum(r.taxable) as taxable, sum(r.igst) as igst, sum(r.cgst) as cgst, sum(r.sgst) as sgst,
            sum(r.igst + r.cgst + r.sgst) as totaltax
       from cssacc_gst_register r
      where r.compname = :pcompany and (:pbranch = 'ALL' or r.branchname = :pbranch)
        and r.vdate between cast(:pfrom as date) and cast(:pto as date)
      group by r.regtype
     union all
     select '6. Net tax payable (Output - ITC)', null,
            sum(case when r.regtype='OUTWARD' then r.igst else -r.igst end),
            sum(case when r.regtype='OUTWARD' then r.cgst else -r.cgst end),
            sum(case when r.regtype='OUTWARD' then r.sgst else -r.sgst end),
            sum(case when r.regtype='OUTWARD' then 1 else -1 end * (r.igst + r.cgst + r.sgst))
       from cssacc_gst_register r
      where r.compname = :pcompany and (:pbranch = 'ALL' or r.branchname = :pbranch)
        and r.vdate between cast(:pfrom as date) and cast(:pto as date)
      order by 1`,
    [col('particulars', 'Particulars', { colWith: 320 }), ncol('taxable', 'Taxable Value', { displayToatl: false }), ncol('igst', 'IGST', { displayToatl: false }),
     ncol('cgst', 'CGST', { displayToatl: false }), ncol('sgst', 'SGST', { displayToatl: false }), ncol('totaltax', 'Total Tax', { displayToatl: false })],
    params(P.company, P.branch, P.from, P.to), { parent: G.gst.name, grandTotal: false }),

  report('tdsrg', 'TDS Register',
    `select h.vdate, h.vno, l.ledgername as party, l.pan, h.tdssec as section, coalesce(h.tdsbase, h.tottaxable) as taxable, h.tdsrate, h.tdsamount, b.branchname
       from purhdr h join company c on h.company = c.companyid join branch b on h.branch = b.branchid
       join ledger l on h.party = l.ledgerid
      where c.compname = :pcompany and (:pbranch = 'ALL' or b.branchname = :pbranch) and coalesce(h.cancel,'F') <> 'T'
        and coalesce(h.tdsamount,0) <> 0 and h.vdate between cast(:pfrom as date) and cast(:pto as date)
      order by h.tdssec, h.vdate`,
    [dcol('vdate', 'Date'), col('vno', 'Voucher No', { colWith: 170 }), col('party', 'Deductee', { colWith: 240 }), col('pan', 'PAN', { colWith: 110 }),
     col('section', 'Section', { colWith: 80 }), ncol('taxable', 'Amount Paid / Credited'), ncol('tdsrate', 'Rate %', { displayToatl: false }), ncol('tdsamount', 'TDS'), col('branchname', 'Branch')],
    params(P.company, P.branch, P.from, P.to), { parent: G.gst.name }),
]

// ─────────────────────────────────────────────────────────────────────────────
// App parameters (login choices + derived variables)
// ─────────────────────────────────────────────────────────────────────────────
const appParams = [
  { id: 'p_cas_company', name: 'login_company', title: 'Company', type: 'parameter', valueType: 'Query', hidden: false,
    value: "select c.compname from company c where not exists (select 1 from usercompany u where u.appuser = '{username}') or exists (select 1 from usercompany u where u.appuser = '{username}' and u.company = c.companyid) order by 1" },
  { id: 'p_cas_branch', name: 'login_branch', title: 'Branch', type: 'parameter', valueType: 'Query', hidden: false,
    value: "select b.branchname from branch b join company c on b.company = c.companyid where c.compname = :login_company and (not exists (select 1 from usercompany u where u.appuser = '{username}' and u.company = c.companyid and u.branch is not null) or exists (select 1 from usercompany u where u.appuser = '{username}' and u.company = c.companyid and u.branch = b.branchid)) order by 1" },
  { id: 'p_cas_finyear', name: 'login_finyear', title: 'Financial Year', type: 'parameter', valueType: 'Query', hidden: false,
    value: 'select f.fyname from finyear f join company c on f.company = c.companyid where c.compname = :login_company order by f.fromdate desc' },
  { id: 'p_cas_fyfrom', name: 'login_fyfrom', title: 'FY From', type: 'variable', valueType: 'Query', hidden: true,
    value: "select to_char(f.fromdate,'YYYY-MM-DD') from finyear f join company c on f.company = c.companyid where c.compname = :login_company and f.fyname = :login_finyear" },
  { id: 'p_cas_fyto', name: 'login_fyto', title: 'FY To', type: 'variable', valueType: 'Query', hidden: true,
    value: "select to_char(f.todate,'YYYY-MM-DD') from finyear f join company c on f.company = c.companyid where c.compname = :login_company and f.fyname = :login_finyear" },
  { id: 'p_cas_theme', name: 'customTheme', title: 'customTheme', type: 'variable', valueType: 'Value', value: 'true', hidden: false },
]

const bundle = {
  app: 'CSSAccounts',
  groups: Object.values(G),
  forms,
  reports,
  appprops: {
    company: { name: '' },
    general: { applicationTitle: 'CSSAccounts :- {login_company} / {login_branch} ({login_finyear})' },
    parameters: appParams,
    version: '2.0.0',
  },
}

if (require.main === module) {
  const out = path.join(__dirname, 'bundle.json')
  fs.writeFileSync(out, JSON.stringify(bundle))
  console.log(`bundle.json: ${forms.length} forms, ${reports.length} reports, ${bundle.groups.length} menu groups`)
}
module.exports = bundle
