/**
 * services/webtel/index.js
 *
 * Port of the old "webtel" plugin (e-Invoice IRN + e-Way bill via Webtel API)
 * into CSS V3. The struct/*.json templates and the {COLUMN} placeholder engine
 * (parseObject / parseValue) are carried over unchanged. Differences vs the old
 * plugin:
 *   • knex  → PostgreSQL pool (parameterised queries, identifiers validated)
 *   • Oracle returned UPPERCASE column names; PG returns lowercase, so every DB
 *     row has its keys upper-cased before template substitution (templates use
 *     {TAXSCH}, {QTY}, … exactly as before).
 *   • axios → Node global fetch (no extra dependency).
 *
 * Credentials per GSTIN live in ./key.json on the Server (as in the old plugin).
 */
const fs   = require('fs');
const path = require('path');

// ── tiny self-contained helpers (no lodash dependency) ────────────────────────
function get(obj, p) {
  if (obj == null) return undefined;
  const parts = String(p).split('.');
  let cur = obj;
  for (const k of parts) { if (cur == null) return undefined; cur = cur[k]; }
  return cur;
}
function isObject(v) { return v !== null && typeof v === 'object'; }
function pick(obj, keys) {
  const out = {};
  if (!obj) return out;
  for (const k of keys) if (k in obj) out[k] = obj[k];
  return out;
}

// ── credential field set pulled from key.json into the API payload ────────────
const CREDENT_FIELDS = [
  'CDKey', 'EInvUserName', 'EInvPassword', 'EFUserName', 'EFPassword',
  'GSTIN', 'GetQRImg', 'GetSignedInvoice',
];

function getKey(keyName) {
  const keys = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'key.json')).toString());
  return keys[keyName];
}
function readStruct(name) {
  return JSON.parse(fs.readFileSync(path.resolve(__dirname, 'struct', name)).toString());
}

// ── {COLUMN} placeholder engine (unchanged from the old plugin) ───────────────
function parseValue(text, data) {
  const matchUrlPattern = /\{\w.+\}/g;
  const r = String(text).replace(matchUrlPattern, (value) => value.substring(1, value.length - 1));
  if (String(text).startsWith('{')) return get(data, r) ?? null;
  return text;
}
function parseObject(value, data) {
  return Object.keys(value).reduce((pv, key) => {
    const cvalue = value[key];
    if (Array.isArray(cvalue)) {
      if (cvalue.length > 0) {
        const dataKey = cvalue[0].key;
        const struct  = cvalue[0].data;
        const dataValue = data[String(dataKey).toLowerCase()] ?? [];
        pv[key] = Array.from(dataValue).map((x) => parseObject(struct, x));
      }
    } else if (isObject(cvalue)) {
      pv[key] = parseObject(cvalue, { ...data });
    } else {
      pv[key] = parseValue(cvalue, data);
    }
    return pv;
  }, {});
}

// ── helpers ───────────────────────────────────────────────────────────────────
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
function safeIdent(name, label) {
  const s = String(name || '').trim();
  if (!IDENT.test(s)) throw new Error(`Invalid ${label || 'identifier'}: ${name}`);
  return s;                       // unquoted → PG folds to lowercase (CSS V3 convention)
}
const PG_INT_MAX = 2147483647;
function pgSafe(v) {
  if (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) > PG_INT_MAX) return String(v);
  return v;
}
// Oracle-style: upper-case every column key so {TAXSCH} etc. resolve against PG rows
function upper(row) {
  const out = {};
  for (const k of Object.keys(row || {})) out[k.toUpperCase()] = row[k];
  return out;
}
async function postJson(url, body) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await resp.text();
  try { return JSON.parse(text); } catch { return text; }
}

async function fetchHeader(pool, table, idCol, id) {
  const t = safeIdent(table, 'header table');
  const c = safeIdent(idCol, 'id column');
  const { rows } = await pool.query(`SELECT * FROM ${t} WHERE ${c} = $1 LIMIT 1`, [pgSafe(id)]);
  return rows[0] ? upper(rows[0]) : null;
}
async function fetchHeaderRows(pool, table, idCol, id) {
  const t = safeIdent(table, 'header table');
  const c = safeIdent(idCol, 'id column');
  const { rows } = await pool.query(`SELECT * FROM ${t} WHERE ${c} = $1`, [pgSafe(id)]);
  return rows.map(upper);
}
async function fetchDetails(pool, table, idCol, id) {
  const t = safeIdent(table, 'detail table');
  const c = safeIdent(idCol, 'id column');
  // old plugin ordered details by the 2nd selected column (ordinal position 2)
  const { rows } = await pool.query(`SELECT * FROM ${t} WHERE ${c} = $1 ORDER BY 2`, [pgSafe(id)]);
  return rows.map(upper);
}

// ── EINVOICE.GENIRN / EINVOICE.DOWNLOAD ───────────────────────────────────────
// params: { id, key(=GSTIN keyName), header, details, withEway, jsonOnly, idColumn? }
async function generateInvoice(pool, params = {}) {
  const { id, key: gst, header, details, withEway, jsonOnly, idColumn = 'id' } = params;
  if (!gst)    return { status: false, message: 'GST Not Valid', data: [] };
  if (!id)     return { status: false, message: 'Invoice No Not Valid', data: [] };
  if (!header || !details) return { status: false, message: 'header/details table required', data: [] };

  let keyObj;
  try { keyObj = getKey(gst); } catch { return { status: false, message: 'GST Not Found', data: [] }; }
  if (!keyObj) return { status: false, message: 'GST Not Valid', data: [] };

  let credent = { CDKey: null, EInvUserName: null, EInvPassword: null, EFUserName: null,
    EFPassword: null, GSTIN: null, GetQRImg: '0', GetSignedInvoice: '0' };
  credent = { ...credent, ...pick(keyObj, CREDENT_FIELDS) };

  const struct = readStruct(withEway ? 'invoiceWEway.json' : 'invoice.json');
  const data = await fetchHeader(pool, header, idColumn, id);
  if (!data) return { status: false, message: 'Invoice header not found', data: [] };
  data['details'] = await fetchDetails(pool, details, idColumn, id);

  const r = parseObject(struct, data);
  if (jsonOnly) return { status: true, data: [r] };

  const d = await postJson(`${keyObj.host}${keyObj.GenIRN2}`, { ...credent, ...r });
  const row = Array.isArray(d) && d.length ? d[0] : (d || {});
  if (row && row.Status === '1') return { status: true, data: [row] };
  return { status: false, data: [row], message: row?.ErrorMessage || 'IRN generation failed' };
}

// ── EWAY.GENERATE / EWAY.DOWNLOAD ─────────────────────────────────────────────
// params: { id, key(=GSTIN keyName), header, jsonOnly, idColumn? (default dcmasid) }
async function GenEWay(pool, params = {}) {
  const { id, key: gst, header, jsonOnly, idColumn = 'dcmasid' } = params;
  if (!gst)    return { status: false, message: 'GST Not Valid', data: [] };
  if (!id)     return { status: false, message: 'Invoice No Not Valid', data: [] };
  if (!header) return { status: false, message: 'header table required', data: [] };

  let key;
  try { key = getKey(gst); } catch { return { status: false, message: 'GST Not Found', data: [] }; }
  if (!key) return { status: false, message: 'GST Not Valid', data: [] };

  const credent = { ...pick(key, ['CDKey', 'EFUserName', 'EFPassword']) };
  const struct = readStruct('eway.json');
  const headerRows = await fetchHeaderRows(pool, header, idColumn, id);
  if (!headerRows.length) return { status: false, message: 'E-Way data not found', data: [] };

  const rData = headerRows.map((row) => parseObject(struct, { ...row, ...key }));

  if (jsonOnly) {
    return { Push_Data_List: [rData], Year: rData[0]['Year'], Month: rData[0]['Month'] };
  }
  const postData = { ...credent, Push_Data_List: rData, Year: rData[0]['Year'], Month: rData[0]['Month'] };
  const out = await postJson(key.ewayHost || key.host, postData);
  const arr = Array.isArray(out) ? out : (out ? [out] : []);
  return arr.length ? arr[0] : [];
}

// ── EINVOICE cancel IRN ───────────────────────────────────────────────────────
// params: { irn, gstin, reason, remarks }
async function cancelIRN(params = {}) {
  const irn = params.irn, gstin = params.gstin, cnlRsn = params.reason, cnlRem = params.remarks;
  if (!irn)    return { status: false, message: 'IRN Required.' };
  if (!gstin)  return { status: false, message: 'GSTIN No Required.' };
  if (String(irn).length !== 64)   return { status: false, message: 'CNIRN:2 ,IRN Not Valid.' };
  if (String(gstin).length !== 15) return { status: false, message: 'CNIRN:3 ,GSTIN not valid length.' };
  if (!cnlRem) return { status: false, message: 'Cancel Remarks Required.' };
  if (!cnlRsn) return { status: false, message: 'Cancel Reason Required.' };
  if (!/^[0-9]{2}[0-9A-Z]{13}$/.test(gstin)) return { status: false, message: 'CNIRN:4 ,GSTIN format not valid.' };
  if (!['1', '2', '3', '4'].includes(String(cnlRsn))) return { status: false, message: 'CNIRN:5 ,Cancel Reason not valid.' };

  let key;
  try { key = getKey(gstin); } catch { return { status: false, message: 'GST Not Found' }; }
  if (!key) return { status: false, message: 'GST Not Valid' };
  const secret = pick(key, CREDENT_FIELDS);

  const cancelReqData = { Irn: irn, GSTIN: gstin, CnlRsn: cnlRsn, CnlRem: cnlRem, ...secret };
  const out = await postJson(`${key.host}${key.CanIRN}`, { Push_Data_List: { Data: [cancelReqData] } });
  const arr = Array.isArray(out) ? out : (out ? [out] : []);
  if (arr.length) return { status: true, data: arr[0] };
  return { status: false, message: 'Data parse Error. Please contact administrator' };
}

// ── Generate E-Way bill by existing IRN ───────────────────────────────────────
// params: { irn, gstin, id, header, details, idColumn? }
async function generateEwayByIRN(pool, params = {}) {
  const irn = params.irn, gstin = params.gstin, idColumn = params.idColumn || 'id';
  if (!irn)   return { status: false, message: 'IRN Required.' };
  if (!gstin) return { status: false, message: 'GSTIN No Required.' };
  if (String(irn).length !== 64)   return { status: false, message: 'CNIRN:2 ,IRN Not Valid.' };
  if (String(gstin).length !== 15) return { status: false, message: 'CNIRN:3 ,GSTIN not valid length.' };

  let key;
  try { key = getKey(gstin); } catch { return { status: false, message: 'GST Not Found' }; }
  if (!key) return { status: false, message: 'GST Not Valid' };
  const secret = pick(key, CREDENT_FIELDS);

  const struct = readStruct('IRNeway.json');
  const data = await fetchHeader(pool, params.header, idColumn, params.id);
  if (!data) return { status: false, message: 'E-Way header not found' };
  data['details'] = await fetchDetails(pool, params.details, idColumn, params.id);

  const structData = parseObject(struct, data);
  const ewayReqData = { Irn: irn, GSTIN: gstin, ...structData, ...secret };
  const out = await postJson(`${key.host}${key.GenEWaybyIRN}`, { Push_Data_List: { Irn: [ewayReqData] } });
  const arr = Array.isArray(out) ? out : (out ? [out] : []);
  if (arr.length) return { status: true, data: arr[0] };
  return { status: false, message: 'Data parse Error. Please contact administrator' };
}

module.exports = { generateInvoice, GenEWay, cancelIRN, generateEwayByIRN };
