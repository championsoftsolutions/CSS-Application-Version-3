/**
 * application.js  —  src/routes/application.js
 * Handles new application (schema) creation.
 */

const express = require('express');
const router  = express.Router();
const fs      = require('fs');
const path    = require('path');

const { createDBDefTable } = require('../builder/defTable');  // multi-DB router (Oracle/MSSQL/MySQL/PG)
const { addInstance }      = require('../services/instanceManager');
const { authenticate }     = require('../middleware/auth');
const { isLicenceValid, getLicenceMessage, getLicencefile } = require('./validateLicence');

const fname     = path.join((process.env.APP_ROOT || process.cwd()), 'data/databases.json');
const scriptDir = path.join((process.env.APP_ROOT || process.cwd()), 'Webservicefiles');

// ── DB-type helpers ───────────────────────────────────────────────────────────
function buildConnString(body) {
  const dt  = (body.dbtype || 'postgres').toLowerCase();
  const def = dt==='oracle'?'1521':dt==='mssql'?'1433':dt==='mysql'?'3306':'5432';
  const p   = body.port || def;
  // All DB types use the same key=value format (parsed by each adapter)
  return `host=${body.server} port=${p} dbname=${body.service}`;
}

function buildDisplayEntry(body, userField, extra = {}) {
  const dt = (body.dbtype || 'postgres').toLowerCase();
  const entry = {
    lable:    body.lable,
    server:   body.server,
    service:  body.service,
    user:     userField,
    password: '',
    status:   'ok',
    dbtype:   dt,
    ...extra,
  };
  // Store port for non-default ports (Oracle/MSSQL)
  if (dt !== 'postgres') entry.port = body.port || (dt==='oracle'?'1521':dt==='mssql'?'1433':'3306');
  return entry;
}

/**
 * POST /v3/app/testconnection
 * Test DB connection without creating anything.
 * Returns { success, message } — used by admin UI before Create Application.
 */
router.post('/testconnection', authenticate, async (req, res) => {
  const body = req.body
  const { server, service, port, user, password, dbtype = 'postgres' } = body
  if (!server || !service || !user || !password) {
    return res.status(400).json({ success: false, message: 'server, service, user and password are required' })
  }
  const dt  = dbtype.toLowerCase()
  const defPort = dt==='oracle'?1521:dt==='mssql'?1433:dt==='mysql'?3306:5432
  const p   = parseInt(port || defPort, 10)

  try {
    if (dt === 'postgres') {
      const { Pool } = require('pg')
      const pool = new Pool({ host: server, port: p, database: service, user, password, connectionTimeoutMillis: 5000 })
      const client = await pool.connect()
      await client.query('SELECT 1')
      client.release()
      await pool.end()

    } else if (dt === 'oracle') {
      const oracledb = require('oracledb')
      const connStr  = `${server}:${p}/${service}`
      const conn     = await oracledb.getConnection({ user, password, connectString: connStr })
      await conn.execute('SELECT 1 FROM DUAL')

      await conn.close()

    } else if (dt === 'mssql') {
      const sql  = require('mssql')
      const pool = await sql.connect({ server, port: p, database: service, user, password,
        options: { trustServerCertificate: true }, connectionTimeout: 5000 })
      await pool.request().query('SELECT 1')
      await pool.close()

    } else if (dt === 'mysql') {
      const mysql = require('mysql2/promise')
      const conn  = await mysql.createConnection({ host: server, port: p, database: service, user, password, connectTimeout: 5000 })
      await conn.execute('SELECT 1')
      await conn.end()

    } else {
      return res.status(400).json({ success: false, message: `Unsupported DB type: ${dbtype}` })
    }

    return res.json({ success: true, message: `Connected to ${dbtype.toUpperCase()} successfully` })

  } catch (err) {
    const msg = err.message || err.toString()
    return res.status(200).json({ success: false, message: `Connection failed: ${msg}` })
  }
})

/**
 * GET /v3/app/list
 * Returns all apps from databases.json for the app selector
 */
router.get('/list', authenticate, (req, res) => {
  try {
    const dbData = JSON.parse(fs.readFileSync(fname, 'utf8'))
    // databases.json format: { display: [{lable, user, dbtype, server, ...}], database: [...] }
    const displayArr = dbData.display ?? dbData
    const apps = Array.isArray(displayArr)
      ? displayArr.map(d => ({ lable: d.lable, user: d.user, dbtype: d.dbtype || 'postgres', server: d.server || '' }))
      : Object.keys(displayArr).map(k => ({ lable: k, user: displayArr[k].user, dbtype: displayArr[k].dbtype || 'postgres' }))
    return res.json({ apps })
  } catch (err) {
    return res.status(500).json({ apps: [], message: err.message })
  }
})

/**
 * POST /v3/app/queryolddb
 * Execute a SQL on an external (old) DB using supplied credentials.
 * Used by css-admin Old Application page to fetch tstructs screen list.
 */
router.post('/queryolddb', authenticate, async (req, res) => {
  const { dbtype = 'oracle', server, port, service, connectString, user, password, sql } = req.body
  if (!sql) return res.status(400).json({ success: false, message: 'sql is required' })
  try {
    const dt = dbtype.toLowerCase()
    let rows = []

    if (dt === 'oracle') {
      const oracledb   = require('oracledb')
      const connStr    = connectString || `${server}:${port || 1521}/${service}`
      const conn       = await oracledb.getConnection({ user, password, connectString: connStr })
      oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT
      const result     = await conn.execute(sql)
      rows = result.rows ?? []
      await conn.close()

    } else if (dt === 'postgres') {
      const { Pool } = require('pg')
      const pool = new Pool({ host: server, port: parseInt(port||'5432',10), database: service, user, password, connectionTimeoutMillis: 5000 })
      const client = await pool.connect()
      const result = await client.query(sql)
      rows = result.rows
      client.release(); await pool.end()

    } else if (dt === 'mssql') {
      const mssql = require('mssql')
      const pool  = await mssql.connect({ server, port: parseInt(port||'1433',10), database: service, user, password, options: { trustServerCertificate: true } })
      const result = await pool.request().query(sql)
      rows = result.recordset
      await pool.close()

    } else if (dt === 'mysql') {
      const mysql = require('mysql2/promise')
      const conn  = await mysql.createConnection({ host: server, port: parseInt(port||'3306',10), database: service, user, password })
      const [result] = await conn.execute(sql)
      rows = result; await conn.end()
    }

    // Normalise to lowercase keys
    const normalised = rows.map(r => {
      const out = {}
      for (const [k, v] of Object.entries(r)) out[k.toLowerCase()] = v
      return out
    })
    return res.json({ success: true, rows: normalised })
  } catch (err) {
    return res.status(200).json({ success: false, rows: [], message: err.message || String(err) })
  }
})

/**
 * POST /v3/app/previewoldscreen
 * Preview old screen structure (DCs + fields) without linking.
 */
router.post('/previewoldscreen', authenticate, async (req, res) => {
  const { dbtype = 'oracle', server, port, service, user, password, screenName } = req.body
  if (!screenName) return res.status(400).json({ success: false, message: 'screenName required' })
  try {
    const sql = `SELECT A1.DCNO,A1.DNAME,A1.TABLENAME,A1.ASGRID,A1.CAPTION DCCAPTION,
      A2.FNAME,A2.CAPTION FLDCAPTION,A2.DATATYPE,A2.DATAWIDTH,A2.FLDDECIMAL,
      CASE WHEN A2.MODEOFENTRY IN ('calculate','accept') THEN 'input' ELSE A2.MODEOFENTRY END MODEOFENTRY,
      A2.HIDDEN,A2.READONLY,NVL(A2.ALLOWEMPTY,'T') ALLOWEMPTY,A2.LISTVALUES,A2.FLDSQL,A2.SRCKEY ISREFERENCE
      FROM TSTRUCTS A,AXPDC A1,AXPFLDS A2
      WHERE A.NAME=A1.TSTRUCT AND A1.TSTRUCT=A2.TSTRUCT AND A1.DNAME=A2.DCNAME AND A.NAME=:sname
      ORDER BY A1.DCNO,A2.ORDNO`
    let rows = []
    if (dbtype.toLowerCase() === 'oracle') {
      const oracledb = require('oracledb')
      oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT
      const cs   = server && service ? `${server}:${port||1521}/${service}` : server
      const conn = await oracledb.getConnection({ user, password, connectString: cs })
      const r2   = await conn.execute(sql, { sname: screenName })
      rows = r2.rows ?? []; await conn.close()
    }
    const normalised = rows.map(r => {
      const out = {}
      for (const [k,v] of Object.entries(r)) out[k.toLowerCase()] = v
      return out
    })
    return res.json({ success: true, rows: normalised })
  } catch(err) {
    return res.status(200).json({ success: false, rows: [], message: err.message })
  }
})

/**
 * POST /v3/app/linkoldapp
 * Read old Oracle screen definition via tstructs/axpdc/axpflds
 * and register it as a new CSS app entry in databases.json.
 */
router.post('/linkoldapp', authenticate, async (req, res) => {
  const { lable, dbtype = 'oracle', server, port, service, user, password, screenName, convertOnly } = req.body
  if (!screenName) return res.status(400).json({ success: false, message: 'screenName required' })
  if (!lable && !convertOnly) return res.status(400).json({ success: false, message: 'lable required' })

  try {
    // ── 1. Fetch screen structure from old DB ────────────────────────────────
    const sql = `
      SELECT A.NAME, A.CAPTION,
             A1.DCNO, A1.DNAME, A1.TABLENAME, A1.ASGRID, A1.CAPTION DCCAPTION,
             A2.FNAME, A2.CAPTION FLDCAPTION, A2.DATATYPE, A2.DATAWIDTH, A2.FLDDECIMAL,
             CASE WHEN A2.MODEOFENTRY IN ('calculate','accept') THEN 'input' ELSE A2.MODEOFENTRY END MODEOFENTRY,
             A2.HIDDEN, A2.READONLY,
             NVL(A2.ALLOWEMPTY,'T') ALLOWEMPTY,
             A2.ALLOWDUPLICATE, A2.ONLYPOSITIVE,
             A2.LISTVALUES, A2.FLDSQL,
             A2.SRCKEY ISREFERENCE,
             CASE WHEN A2.SRCKEY='T' THEN LOWER(A2.SRCTF)||'id' END SOURCEFIELD,
             A2.LINKFIELD FILLSOURCE,
             UPPER(A2.SRCFLD) FILLTARGET,
             A2.AUTOSELECT, A2.EXPRESSION,
             A2.SAVEVALUE SAVECONTROL,
             A2.VALEXPR
      FROM TSTRUCTS A, AXPDC A1, AXPFLDS A2
      WHERE A.NAME = A1.TSTRUCT
        AND A1.TSTRUCT = A2.TSTRUCT
        AND A1.DNAME = A2.DCNAME
        AND A.NAME = :sname
      ORDER BY A1.DCNO, A2.ORDNO`

    let rows = []
    if (dbtype.toLowerCase() === 'oracle') {
      const oracledb = require('oracledb')
      oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT
      const cs   = server && service ? `${server}:${port || 1521}/${service}` : (server || service)
      const conn = await oracledb.getConnection({ user, password, connectString: cs })
      const res2 = await conn.execute(sql, { sname: screenName })
      rows = res2.rows ?? []
      // NOTE: conn is kept open so we can introspect SELECT field metadata below
    }

    if (!rows.length) return res.json({ success: false, message: 'No screen data found for: ' + screenName })

    // Debug: log first row keys to verify Oracle column names
    console.log('[linkoldapp] first row keys:', Object.keys(rows[0]))
    console.log('[linkoldapp] first row sample:', JSON.stringify(rows[0]).slice(0, 300))

    // ── 1b. Pre-fetch column metadata for every unique SELECT SQL ────────────
    // Run each unique field SQL as "SELECT ... WHERE 1=0" to get column names.
    // This populates sql.fields (popup columns), sourceField, searchFields, displayField.
    // Strip Oracle outer joins (+) and dynamic placeholders before running.
    const sqlMetaCache = {}   // raw sql string -> string[] of column names
    if (dbtype.toLowerCase() === 'oracle' && typeof conn !== 'undefined') {
      const uniqueSqls = [...new Set(rows
        .map(r => (r.FLDSQL ?? r.fldsql ?? '').trim())
        .filter(s => s && s.length > 5 && /select/i.test(s))
      )]
      for (const rawSql of uniqueSqls) {
        try {
          // Build a safe introspection query:
          // 1. Strip {dynamicfilter ...} and {taxcode*} style template placeholders
          // 2. Replace :paramname with NULL so Oracle can parse the query
          // 3. Add WHERE 1=0 if no WHERE exists, else AND 1=0 to get zero rows
          let probe = rawSql
            .replace(/\{[^}]*\}/g, 'NULL')         // {dynamicfilter ...} -> NULL
            .replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, 'NULL') // :param -> NULL
          // Wrap as subquery so ORDER BY is fine: SELECT * FROM (...) WHERE ROWNUM=0
          probe = `SELECT * FROM (\n${probe}\n) WHERE ROWNUM = 0`
          const metaRes = await conn.execute(probe, [])
          const cols = (metaRes.metaData ?? []).map(m => m.name)
          sqlMetaCache[rawSql] = cols
        } catch (metaErr) {
          console.warn('[linkoldapp] meta probe failed:', metaErr.message?.slice(0, 100))
          sqlMetaCache[rawSql] = []
        }
      }
      await conn.close()
    }

    // ── 2. Convert rows -> CSS scheme documents ───────────────────────────────
    const formName    = rows[0].NAME    ?? rows[0].name
    const formCaption = rows[0].CAPTION ?? rows[0].caption ?? formName

    const dcMap = {}  // dcName -> doc definition

    for (const r of rows) {
      const dcName  = (r.DNAME      ?? r.dname      ?? '').toLowerCase()
      const tblName = (r.TABLENAME  ?? r.tablename  ?? '').toLowerCase()
      const asGrid  = (r.ASGRID     ?? r.asgrid     ?? 'F') === 'T'
      const dcCap   = r.DCCAPTION   ?? r.dccaption  ?? dcName
      const dcNo    = parseInt(r.DCNO ?? r.dcno ?? 0, 10)

      if (!dcMap[dcName]) {
        dcMap[dcName] = {
          name: dcName, caption: dcCap, tableName: tblName,
          dcNo, asGrid, asPopGrid: false, asAutoOpen: false,
          allowChanges: true, allowDelRow: true, allowEmpty: true, allowNewRow: true,
          noofCol: 2, readonly: false, hidden: false, height: 300,
          showTitle: asGrid, showTotal: false, fields: [], groups: [], events: {}
        }
      }

      const fName   = (r.FNAME      ?? r.fname      ?? '').toLowerCase()
      if (!fName) continue   // skip rows where field name is empty (DC-only rows)
      const fCap    = r.FLDCAPTION  ?? r.fldcaption ?? fName
      const dType   = (r.DATATYPE   ?? r.datatype   ?? 'character').toLowerCase()
      const width   = parseInt(r.DATAWIDTH ?? r.datawidth ?? 100, 10)
      const dec     = parseInt(r.FLDDECIMAL ?? r.flddecimal ?? 0, 10)
      const mode    = (r.MODEOFENTRY ?? r.modeofentry ?? 'input').toLowerCase()
      const hidden  = (r.HIDDEN     ?? r.hidden     ?? 'F') === 'T'
      const ro      = (r.READONLY   ?? r.readonly   ?? 'F') === 'T'
      const empty2  = (r.ALLOWEMPTY ?? r.allowempty ?? 'T') === 'T'
      const dup     = (r.ALLOWDUPLICATE ?? r.allowduplicate ?? 'T') === 'T'
      const listVal = r.LISTVALUES  ?? r.listvalues ?? ''
      const fldSql  = r.FLDSQL      ?? r.fldsql     ?? ''
      const isRef   = (r.ISREFERENCE ?? r.isreference ?? 'F') === 'T'
      const srcFld  = (r.SOURCEFIELD ?? r.sourcefield ?? '').toUpperCase()
      const fillSrc = r.FILLSOURCE  ?? r.fillsource ?? ''
      const fillTar = r.FILLTARGET  ?? r.filltarget ?? ''
      const autoSel = (r.AUTOSELECT ?? r.autoselect ?? 'F') === 'T'
      const expr      = r.EXPRESSION   ?? r.expression   ?? ''
      const saveCtrl  = (r.SAVECONTROL ?? r.savecontrol ?? 'T') !== 'F'
      const valExpr   = r.VALEXPR      ?? r.valexpr      ?? ''

      // Convert BSS Oracle valexpr -> CSS JS expression.
      const convertValExpr = (bssExpr) => {
        if (!bssExpr || !bssExpr.trim()) return ''
        let js = bssExpr.trim()

        // Step 1: Lowercase everything outside single-quoted Oracle string literals.
        const lowerOutside = (s) => {
          const out = []
          let i = 0
          while (i < s.length) {
            if (s[i] === "'") {
              let j = i + 1
              while (j < s.length) {
                if (s[j] === "'" && (j + 1 >= s.length || s[j + 1] !== "'")) { j++; break }
                else if (s[j] === "'" && s[j + 1] === "'") j += 2
                else j++
              }
              out.push(s.slice(i, j))
              i = j
            } else {
              out.push(s[i].toLowerCase())
              i++
            }
          }
          return out.join('')
        }
        js = lowerOutside(js)

        // Step 2: Stash {curly message literals} so operators don't corrupt message text.
        // Restored as the very last step, AFTER all operator substitutions.
        const stash = []
        js = js.replace(/\{([^}]*)\}/g, (_, msg) => {
          stash.push(msg)
          return '\x00S' + (stash.length - 1) + '\x00'
        })

        // Step 3: Oracle function rewrites (all lowercase after Step 1)
        js = js.replace(/\bto_number\s*\(/g,  'Number(')
        js = js.replace(/\bto_char\s*\(/g,    'String(')
        js = js.replace(/\bnvl\s*\(\s*([^,]+),\s*([^)]+)\)/g, (_, a, b) => '(' + a.trim() + ' ?? ' + b.trim() + ')')
        js = js.replace(/\bupper\s*\(\s*([^)]+)\s*\)/g,  (_, a) => a.trim() + '.toUpperCase()')
        js = js.replace(/\blower\s*\(\s*([^)]+)\s*\)/g,  (_, a) => a.trim() + '.toLowerCase()')
        js = js.replace(/\btrim\s*\(\s*([^)]+)\s*\)/g,   (_, a) => a.trim() + '.trim()')
        js = js.replace(/\blength\s*\(\s*([^)]+)\s*\)/g, (_, a) => a.trim() + '.length')
        js = js.replace(/\bsubstr\s*\(\s*([^,]+),\s*([^,)]+)(?:,\s*([^)]+))?\s*\)/g,
          (_, x, s2, l) => l
            ? x.trim() + '.substring(' + s2.trim() + '-1,' + s2.trim() + '-1+' + l.trim() + ')'
            : x.trim() + '.substring(' + s2.trim() + '-1)')
        js = js.replace(/\bround\s*\(/g, 'Math.round(')
        js = js.replace(/\btrunc\s*\(/g, 'Math.trunc(')
        js = js.replace(/\babs\s*\(/g,   'Math.abs(')

        // Step 4: Multi-char comparisons (before single =)
        js = js.replace(/is\s+not\s+null/g, '!== null')
        js = js.replace(/is\s+null/g,        '=== null')
        js = js.replace(/<>/g,                ' !== ')

        // Step 5: Oracle string concat || -> JS +
        js = js.replace(/\|\|/g, ' + ')

        // Step 6: Single bitwise | -> ||  and  & -> &&  (BSS logical operators)
        js = js.replace(/(?<![|])\|(?![|])/g, ' || ')
        js = js.replace(/(?<!&)&(?!&)/g,       ' && ')

        // Step 7: Single = -> ===
        js = js.replace(/(?<![!<>=])=(?!=)/g, ' === ')

        // Step 8: iif(cond, trueVal, falseVal) -> (cond) ? trueVal : falseVal
        const expandIif = (s) => {
          const re = /\biif\s*\(/gi
          let m
          while ((m = re.exec(s)) !== null) {
            const start = m.index
            let depth = 0, i2 = m.index + m[0].length - 1
            while (i2 < s.length) {
              if (s[i2] === '(') depth++
              else if (s[i2] === ')') { if (--depth === 0) break }
              i2++
            }
            const inner = s.slice(m.index + m[0].length, i2)
            const parts = []
            let cur2 = '', d2 = 0
            for (const c of inner) {
              if (c === '(') { d2++; cur2 += c }
              else if (c === ')') { d2--; cur2 += c }
              else if (c === ',' && d2 === 0 && parts.length < 2) { parts.push(cur2.trim()); cur2 = '' }
              else cur2 += c
            }
            parts.push(cur2.trim())
            if (parts.length >= 3) {
              const [cond, tv, fv] = parts
              s = s.slice(0, start) + '(' + cond + ') ? ' + tv + ' : ' + fv + s.slice(i2 + 1)
              re.lastIndex = start
            } else break
          }
          return s
        }
        js = expandIif(js)

        // Step 9: Logical word operators (already lowercase from Step 1)
        js = js.replace(/\band\b/g, '&&')
        js = js.replace(/\bor\b/g,  '||')
        js = js.replace(/\bnot\b/g, '!')

        // Step 10: Restore stashed {curly literals} — LAST, after all word-operator substitutions.
        // {t} -> true,  {f} -> false,  {message} -> "message"
        // BSS uses || as word separator in messages — convert to ' or ' (not JS ||)
        js = js.replace(/\x00S(\d+)\x00/g, (_, idx) => {
          const msg = stash[+idx]
          if (/^t$/i.test(msg)) return 'true'
          if (/^f$/i.test(msg)) return 'false'
          const text = msg.replace(/\|\|/g, ' or ').replace(/\s{2,}/g, ' ').trim()
          return '"' + text.replace(/"/g, '\\"') + '"'
        })

        // Step 11: Normalize whitespace
        js = js.replace(/\s{2,}/g, ' ').trim()

        return js
      }
      const valExprJS = convertValExpr(valExpr)

      // Map old field type to CSS fieldType
      // BSS stores single-char codes: n=numeric, c=character, d=date
      // Some older BSS versions store full words — handle both
      const fieldType = (dType === 'n' || dType === 'numeric' || dType === 'number' || dType === 'integer' || dType === 'float' || dType === 'decimal') ? 'numeric'
        : (dType === 'd' || dType === 'date')                                      ? 'date'
        : (dType === 'dt' || dType === 'datetime' || dType === 'timestamp')        ? 'datetime'
        : (dType === 'b' || dType === 'binary' || dType === 'boolean')             ? 'binary'
        : 'character'

      // Map old modeOfEntry — BSS sends all-lowercase values
      // 'fill' = field filled automatically from a select field's result columns
      const modeOfEntry = (mode === 'select' || mode === 'search')               ? 'Select'
        : mode === 'fill'                                                          ? 'Fill'
        : mode === 'image'                                                         ? 'Image'
        : mode === 'attachment'                                                    ? 'Attachment'
        : (mode === 'autogenerate' || mode === 'autogen')                         ? 'AutoGenerate'
        : (mode === 'calculation' || mode === 'calculate' || mode === 'calc')     ? 'Calculation'
        : mode === 'radio'                                                         ? 'Radio'
        : 'Input'

      // Build select SQL config — lowercase keywords/identifiers but preserve string literals
      // e.g. 'F', 'T', '/IDU' inside quotes must NOT be lowercased (Oracle is case-sensitive for literals)
      const fldSqlLower = (() => {
        if (typeof fldSql !== 'string') return ''
        // Walk character by character; preserve content inside single-quoted literals unchanged
        const out = []
        let i = 0
        while (i < fldSql.length) {
          if (fldSql[i] === "'") {
            // Scan to closing quote, handling escaped '' pairs
            let j = i + 1
            while (j < fldSql.length) {
              if (fldSql[j] === "'" && (j + 1 >= fldSql.length || fldSql[j + 1] !== "'")) { j++; break }
              else if (fldSql[j] === "'" && fldSql[j + 1] === "'") j += 2
              else j++
            }
            out.push(fldSql.slice(i, j)) // literal preserved as-is
            i = j
          } else {
            out.push(fldSql[i].toLowerCase())
            i++
          }
        }
        return out.join('')
      })()
      // Extract column metadata from cache (keyed by raw SQL before lowercasing)
      const sqlCols = sqlMetaCache[fldSql] ?? []
      // Params: extracted from the lowercased SQL (already lowercase)
      const sqlParams = fldSqlLower
        ? [...new Set((fldSqlLower.match(/:([a-z_][a-z0-9_]*)/g) ?? []).map(p => p.slice(1)))]
        : []

      // sourceField: prefer the value from BSS (srcFld = EXPORTMASID etc.)
      // If not set but we have cols, pick the first col as the ID column
      const resolvedSourceField = srcFld || (sqlCols.length > 0 ? sqlCols[0] : '')

      // searchFields: pick text-looking columns (not the first/ID col)
      // displayField: same as searchFields by default
      const displayCols = sqlCols.length > 1 ? sqlCols.slice(1) : sqlCols

      const sqlConfig = {
        sql: fldSqlLower,
        sourceField: resolvedSourceField,
        sourceFieldTSID: '',
        dispalyCaption: '',
        popUpheight: 400,
        popUpwidth: 600,
        sourceTable: '',
        searchFields: displayCols,
        displayField: displayCols,
        fields: sqlCols,        // all columns returned by the SELECT
        autoSelect: autoSel,
        params: sqlParams,
        autoref: false,
        allowNull: empty2,
      }

      // Build validation array from valexpr if present
      const validation = valExprJS
        ? [{ id: 'validation1', name: 'validation1', triggerType: 'onBlur', expression: valExprJS, message: '' }]
        : []

      const field = {
        name: fName, caption: fCap,
        fieldType, fieldWidth: width, fieldDecimal: dec,
        modeOfEntry, defaultValue: fieldType === 'numeric' ? 0 : '',
        hidden, readonly: ro,
        allowEmpty: empty2, allowDuplicate: dup, allowPos: !!(r.ONLYPOSITIVE ?? r.onlypositive),
        tableName: tblName, dcname: dcName, tScreen: formName,
        saveControl: saveCtrl,
        selectMode: fldSql ? 'sql' : listVal ? 'list' : 'list',
        isReference: isRef,
        listValue: listVal || '',
        fillSource: fillSrc, fillTarget: fillTar,
        sql: sqlConfig,
        expression: expr || '',
        exprMode: expr ? 'expr' : 'none',
        validation,
        relations: [], relatedFields: [],
        events: {}, colWith: 2,
      }

      dcMap[dcName].fields.push(field)
    }

    const documents = Object.values(dcMap).sort((a, b) => a.dcNo - b.dcNo)

    // ── 3. Build minimal scheme JSON ─────────────────────────────────────────
    const scheme = {
      name: formName.toLowerCase(), caption: formCaption,
      version: '1.0.0', layout: 'default', viewMode: 'page',
      documents,
      action: [], tables: [], sdPost: [], sdMap: [], fillData: [],
      buttons: { showNew:true, showSave:true, showDelete:true, showSearch:true, showListView:true, showPrint:false, showAttachment:false, showTask:false },
      variables: [], prints: [], events: {}, dcfillData: [], relations: [], functions: [],
      styles: '', createdby: req.user?.username || 'admin',
      createdon: new Date().toISOString(), updateby: req.user?.username || 'admin',
      updateon: new Date().toISOString(),
    }

    // ── 4. Register or save scheme ───────────────────────────────────────────
    const { targetApp } = req.body

    // convertOnly=true -> just return scheme JSON, don't touch databases.json or cssforms
    // Used by css-dev BSS import to open scheme directly in Form Designer
    if (convertOnly) {
      return res.json({ success: true, scheme, documentCount: documents.length, fieldCount: documents.reduce((s, d) => s + d.fields.length, 0), message: 'Converted successfully' })
    }

    if (!targetApp) {
      // Register as new app in databases.json
      const dbData = JSON.parse(fs.readFileSync(fname, 'utf8'))
      const cs     = server && service ? `${server}:${port || 1521}/${service}` : server
      dbData.push({
        lable, dbtype, server, port: port || '1521', service,
        user, status: 'active', connectString: cs,
        schema: user.toLowerCase(),
      })
      fs.writeFileSync(fname, JSON.stringify(dbData, null, 2))
    } else {
      // Save scheme JSON to target app's cssforms table
      try {
        const { appQuery } = require('../services/db')
        const schemeStr = JSON.stringify(scheme)
        // Upsert into cssforms
        await appQuery(targetApp,
          `INSERT INTO cssforms (name, caption, datafile, createdby, createdon, updateby, updateon)
           VALUES ($1,$2,$3,$4,NOW(),$4,NOW())
           ON CONFLICT (name) DO UPDATE SET caption=$2, datafile=$3, updateby=$4, updateon=NOW()`,
          [formName.toLowerCase(), formCaption, schemeStr, req.user?.username || 'admin']
        )
      } catch (dbErr) {
        console.warn('[linkoldapp] cssforms save failed:', dbErr.message)
        // Return scheme for manual import even if DB save fails
      }
    }

    // ── 5. Save scheme to CSS forms table (via queryolddb pattern) ───────────
    // Store the converted scheme in the target app's cssforms table
    // For now return the scheme for inspection — client can import via css-dev
    return res.json({
      success: true,
      message: `Screen "${screenName}" converted and app "${lable}" registered`,
      scheme,
      documentCount: documents.length,
      fieldCount: documents.reduce((s, d) => s + d.fields.length, 0),
    })

  } catch (err) {
    console.error('[linkoldapp]', err)
    return res.status(500).json({ success: false, message: err.message || String(err) })
  }
})

/**
 * POST /v3/app/createdb
 */
router.post('/createdb', async (req, res) => {
  const body = req.body;
  const required = ['lable', 'server', 'service', 'user', 'password', 'newUser', 'NewPassword'];
  const missing  = required.filter(k => !body[k]);
  if (missing.length) {
    return res.status(400).json({ success: false, message: `Missing required fields: ${missing.join(', ')}` });
  }

  try {
    const licFile = getLicencefile('Application') || {};
    const maxApps = parseInt(licFile.noOfApplications || '0', 10);
    if (maxApps > 0) {
      let current = { display: [] };
      if (fs.existsSync(fname)) current = JSON.parse(fs.readFileSync(fname, 'utf8'));
      if ((current.display || []).length >= maxApps) {
        return res.status(403).json({ success: false, message: `Application limit reached. Your licence allows a maximum of ${maxApps} application${maxApps > 1 ? 's' : ''}.` });
      }
    }

    const connString = buildConnString(body);

    fs.mkdirSync(path.dirname(fname), { recursive: true });
    fs.mkdirSync(scriptDir,           { recursive: true });

    let JsonData1 = { display: [], database: [] };
    if (fs.existsSync(fname)) JsonData1 = JSON.parse(fs.readFileSync(fname, 'utf8'));

    JsonData1.display.push(buildDisplayEntry(body, body.newUser));
    JsonData1.database.push({ user: body.newUser, password: body.NewPassword, connectString: connString });
    fs.writeFileSync(fname, JSON.stringify(JsonData1, null, 3));

    fs.writeFileSync(path.join(scriptDir, `${body.lable}.cssjs`), '');
    fs.writeFileSync(path.join(scriptDir, `${body.lable}_appprops.json`), JSON.stringify({
      company: { name: '' }, general: { applicationTitle: body.lable }, parameters: [], version: '2.0.0',
    }, null, 2));

    const result = await createDBDefTable(body);
    if (result !== 'Create Db') return res.status(422).json({ success: false, message: result });

    await addInstance(body.lable);
    return res.status(200).json({ success: true, message: 'New Application Created Successfully' });

  } catch (error) {
    console.error('[POST /createdb]', error);
    return res.status(500).json({ success: false, message: error.toString() });
  }
});

/**
 * POST /api/v3/app/linkdb
 */
router.post('/linkdb', async (req, res) => {
  const body = req.body;
  const required = ['lable', 'server', 'service', 'user', 'password', 'schema', 'schemaPassword'];
  const missing  = required.filter(k => !body[k]);
  if (missing.length) {
    return res.status(400).json({ success: false, message: `Missing required fields: ${missing.join(', ')}` });
  }

  try {
    const licFile = getLicencefile('Application') || {};
    const maxApps = parseInt(licFile.noOfApplications || '0', 10);
    if (maxApps > 0) {
      let current = { display: [] };
      if (fs.existsSync(fname)) current = JSON.parse(fs.readFileSync(fname, 'utf8'));
      if ((current.display || []).length >= maxApps) {
        return res.status(403).json({ success: false, message: `Application limit reached. Your licence allows a maximum of ${maxApps} application${maxApps > 1 ? 's' : ''}.` });
      }
    }

    const connString = buildConnString(body);

    fs.mkdirSync(path.dirname(fname), { recursive: true });
    fs.mkdirSync(scriptDir,           { recursive: true });

    let JsonData1 = { display: [], database: [] };
    if (fs.existsSync(fname)) JsonData1 = JSON.parse(fs.readFileSync(fname, 'utf8'));
    if ((JsonData1.display || []).some(d => d.lable === body.lable)) {
      return res.status(409).json({ success: false, message: `Application "${body.lable}" already exists` });
    }

    JsonData1.display.push(buildDisplayEntry(body, body.schema, { linked: true }));
    JsonData1.database.push({ user: body.schema, password: body.schemaPassword, connectString: connString });
    fs.writeFileSync(fname, JSON.stringify(JsonData1, null, 3));

    const cssjsPath = path.join(scriptDir, `${body.lable}.cssjs`);
    if (!fs.existsSync(cssjsPath)) fs.writeFileSync(cssjsPath, '');
    const propsPath = path.join(scriptDir, `${body.lable}_appprops.json`);
    if (!fs.existsSync(propsPath)) {
      fs.writeFileSync(propsPath, JSON.stringify({
        company: { name: '' }, general: { applicationTitle: body.lable }, parameters: [], version: '2.0.0',
      }, null, 2));
    }

    const result = await createDBDefTable({
      lable: body.lable, server: body.server, port: body.port, service: body.service,
      user: body.user, password: body.password, newUser: body.schema, NewPassword: body.schemaPassword,
      dbtype: body.dbtype || 'postgres',
    });
    if (result !== 'Create Db') return res.status(422).json({ success: false, message: result });

    await addInstance(body.lable);
    return res.status(200).json({ success: true, message: `Application linked to schema "${body.schema}"` });
  } catch (error) {
    console.error('[POST /linkdb]', error);
    return res.status(500).json({ success: false, message: error.toString() });
  }
});

/**
 * GET /api/v3/app/apps
 */
router.get('/apps', (req, res) => {
  try {
    const { getLicencefile, isLicenceValid } = require('./validateLicence');
    const licFile = getLicencefile('Application') || {};
    const { databaseType, dbid, appType, expDate, parent, appServerIP, ...safeLic } = licFile;

    if (!fs.existsSync(fname)) return res.json({ apps: [], licData: safeLic });
    const { display } = JSON.parse(fs.readFileSync(fname, 'utf8'));
    const apps = (display || []).map(d => ({
      lable:   d.lable,
      server:  d.server,
      service: d.service,
      user:    d.user,
      status:  d.status || 'ok',
      dbtype:  d.dbtype || 'postgres',
      schema:  d.user,
    }));
    res.json({ apps, licData: safeLic });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/apps/:type', (req, res) => {
  try {
    const id = req.params.type;
    const licence = getLicencefile(id) || {};
    const { databaseType, dbid, appType, expDate, parent, appServerIP, ...safeLicence } = licence;

    if (!isLicenceValid(id)) {
      return res.status(403).json({ status: false, message: getLicenceMessage(id), licData: safeLicence });
    }
    if (!fs.existsSync(fname)) return res.json({ apps: [], licData: safeLicence });
    const { display } = JSON.parse(fs.readFileSync(fname, 'utf8'));
    const apps = (display || []).map(d => ({
      lable: d.lable, server: d.server, service: d.service, user: d.user,
      status: d.status || 'ok', dbtype: d.dbtype || 'postgres', licData: safeLicence,
    }));
    res.json({ apps, licData: safeLicence });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

/**
 * GET /api/v3/app/licinfo
 */
router.get('/licinfo', authenticate, (req, res) => {
  try {
    const devLic = getLicencefile('Developer')   || {};
    const appLic = getLicencefile('Application') || {};
    const strip  = ({ databaseType, dbid, appType, parent, appServerIP, ...safe }) => safe;
    res.json({ developer: strip(devLic), application: strip(appLic) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

/**
 * GET/PUT /api/v3/app/appsetting
 */
const settingPath = path.join((process.env.APP_ROOT || process.cwd()), 'data/app.setting.json');

router.get('/appsetting', (req, res) => {
  try {
    const appName = req.query.app || '';
    const appSettingPath = appName ? path.join((process.env.APP_ROOT || process.cwd()), `data/${appName}_app.setting.json`) : null;
    let settings = {};
    const resolvedPath = appSettingPath && fs.existsSync(appSettingPath) ? appSettingPath : settingPath;
    if (fs.existsSync(resolvedPath)) settings = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));

    const appLicence = isLicenceValid('Application');
    const licFile    = getLicencefile('Application') || {};
    const { clientName } = licFile;
    const safeLic = clientName ? { clientName } : {};

    return res.json({
      status: appLicence, message: appLicence ? 'Licence valid' : getLicenceMessage('Application'),
      licData: safeLic,
      settings: { ...settings, licence: appLicence, licenceMSG: appLicence ? '' : getLicenceMessage('Application'), licData: safeLic },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.put('/appsetting', authenticate, (req, res) => {
  try {
    const appName = req.query.app || '';
    const { licence, licenceMSG, licData, status, message, ...cleanBody } = req.body;
    const dataDir = path.join((process.env.APP_ROOT || process.cwd()), 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const savePath = appName ? path.join(dataDir, `${appName}_app.setting.json`) : settingPath;
    fs.writeFileSync(savePath, JSON.stringify(cleanBody, null, 4));
    res.json({ success: true, message: 'App settings saved.' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

/**
 * GET/PUT /api/v3/app/appprops/:lable
 */
router.get('/appprops/:lable', authenticate, (req, res) => {
  try {
    const filePath = path.join(scriptDir, `${req.params.lable}_appprops.json`);
    if (!fs.existsSync(filePath)) return res.status(404).json({ message: 'App props not found.' });
    res.json({ appprops: JSON.parse(fs.readFileSync(filePath, 'utf8')) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.put('/appprops/:lable', authenticate, (req, res) => {
  try {
    const filePath = path.join(scriptDir, `${req.params.lable}_appprops.json`);
    if (!fs.existsSync(path.dirname(filePath))) fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(req.body, null, 2));
    res.json({ success: true, message: 'Settings saved successfully.' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

/**
 * GET/PUT /api/v3/app/cssjs/:lable
 */
router.get('/cssjs/:lable', authenticate, (req, res) => {
  try {
    const filePath = path.join(scriptDir, `${req.params.lable}.cssjs`);
    if (!fs.existsSync(filePath)) return res.json({ content: '' });
    res.json({ content: fs.readFileSync(filePath, 'utf8') });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.put('/cssjs/:lable', authenticate, (req, res) => {
  try {
    const { content = '' } = req.body;
    const filePath = path.join(scriptDir, `${req.params.lable}.cssjs`);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf8');
    res.json({ success: true, message: `${req.params.lable}.cssjs saved.` });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

/**
 * POST /api/v3/app/migrate-seq/:lable
 */
router.post('/migrate-seq/:lable', authenticate, async (req, res) => {
  const { lable } = req.params;
  let cfg;
  try {
    if (!fs.existsSync(fname)) return res.status(404).json({ success: false, message: 'databases.json not found.' });
    const { display, database } = JSON.parse(fs.readFileSync(fname, 'utf8'));
    const idx = display.findIndex(d => d.lable === lable);
    if (idx === -1) return res.status(404).json({ success: false, message: `App "${lable}" not found.` });
    const conn = database[idx];
    const parts = {};
    (conn.connectString || '').split(' ').forEach(pair => { const [k, v] = pair.split('='); if (k && v) parts[k] = v; });
    cfg = { schemaName: display[idx].user, host: parts.host || 'localhost', port: parseInt(parts.port || '5432'), database: parts.dbname || 'postgres', user: conn.user, password: conn.password };
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }

  const { Pool } = require('pg');
  const pool   = new Pool({ host: cfg.host, port: cfg.port, database: cfg.database, user: cfg.user, password: cfg.password });
  const client = await pool.connect();
  const SYSTEM_PREFIXES = ['css', 'notification'];
  const results = [], skipped = [], errors = [];

  try {
    await client.query(`SET search_path TO "${cfg.schemaName}", public`);
    const { rows: tables } = await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE' ORDER BY table_name`, [cfg.schemaName]);

    for (const { table_name } of tables) {
      if (SYSTEM_PREFIXES.some(p => table_name.toLowerCase().startsWith(p))) { skipped.push({ table: table_name, reason: 'system table' }); continue; }
      const pkCol = `${table_name}id`;
      const { rows: colRows } = await client.query(`SELECT column_name, column_default FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = $3`, [cfg.schemaName, table_name, pkCol]);
      if (!colRows.length) { skipped.push({ table: table_name, reason: `no "${pkCol}" column` }); continue; }
      if ((colRows[0].column_default || '').includes('css_recid_seq')) { skipped.push({ table: table_name, reason: 'already using css_recid_seq' }); continue; }
      const { rows: seqRows } = await client.query(`SELECT pg_get_serial_sequence($1, $2) AS seq_name`, [`"${cfg.schemaName}"."${table_name}"`, pkCol]);
      const privateSeq = seqRows[0]?.seq_name || null;
      try {
        await client.query(`ALTER TABLE "${table_name}" ALTER COLUMN "${pkCol}" DROP DEFAULT`);
        await client.query(`ALTER TABLE "${table_name}" ALTER COLUMN "${pkCol}" SET DEFAULT nextval('css_recid_seq')`);
        await client.query(`ALTER TABLE "${table_name}" ALTER COLUMN "${pkCol}" TYPE BIGINT`);
        if (privateSeq) { const bareSeq = privateSeq.split('.').pop().replace(/^"|"$/g, ''); await client.query(`DROP SEQUENCE IF EXISTS "${bareSeq}"`); }
        results.push({ table: table_name, pkCol, droppedSeq: privateSeq || 'none' });
      } catch (err) { errors.push({ table: table_name, error: err.message }); }
    }
    res.json({ success: true, app: lable, schema: cfg.schemaName, migrated: results, skipped, errors, summary: `${results.length} migrated, ${skipped.length} skipped, ${errors.length} errors` });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  } finally {
    client.release();
    await pool.end();
  }
});

/**
 * POST /api/v3/app/grant-shared-views/:lable
 */
router.post('/grant-shared-views/:lable', authenticate, async (req, res) => {
  const { lable } = req.params;
  const { user: adminUser, password: adminPassword } = req.body;
  if (!adminUser || !adminPassword) return res.status(400).json({ success: false, message: 'Superuser user and password are required.' });

  try {
    if (!fs.existsSync(fname)) return res.status(404).json({ success: false, message: 'databases.json not found.' });
    const { display, database } = JSON.parse(fs.readFileSync(fname, 'utf8'));
    const idx = display.findIndex(d => d.lable === lable);
    if (idx === -1) return res.status(404).json({ success: false, message: `App "${lable}" not found.` });
    const conn = database[idx];
    const parts = {};
    (conn.connectString || '').split(' ').forEach(pair => { const [k, v] = pair.split('='); if (k && v) parts[k] = v; });

    const { Pool } = require('pg');
    const adminPool = new Pool({ host: parts.host || 'localhost', port: parseInt(parts.port || '5432'), database: parts.dbname || 'postgres', user: adminUser, password: adminPassword });
    const adminClient = await adminPool.connect();
    const roleIdent = `"${conn.user}"`;
    const results = [];
    try {
      for (const view of ['user_voucher_type_list']) {
        try { await adminClient.query(`GRANT SELECT ON ${view} TO ${roleIdent}`); results.push({ view, status: 'granted' }); }
        catch (err) { results.push({ view, status: 'skipped', reason: err.message }); }
      }
    } finally { adminClient.release(); await adminPool.end(); }
    res.json({ success: true, lable, role: conn.user, results });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});


/**
 * POST /api/v3/app/queryoldiviews
 * List all views from old Oracle IVIEWS table
 */
router.post('/queryoldiviews', authenticate, async (req, res) => {
  const { dbtype = 'oracle', server, port, service, user, password } = req.body
  try {
    let rows = []
    if (dbtype.toLowerCase() === 'oracle') {
      const oracledb = require('oracledb')
      oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT
      const cs   = server && service ? `${server}:${port||1521}/${service}` : server
      const conn = await oracledb.getConnection({ user, password, connectString: cs })
      const r    = await conn.execute(`SELECT RNAME, RCAPTION FROM IVIEWS ORDER BY RCAPTION`)
      rows = r.rows ?? []; await conn.close()
    } else {
      return res.status(400).json({ success: false, message: 'Only Oracle supported for IVIEWS migration' })
    }
    const normalised = rows.map(r => {
      const out = {}
      for (const [k,v] of Object.entries(r)) out[k.toLowerCase()] = v
      return out
    })
    return res.json({ success: true, rows: normalised })
  } catch(err) {
    return res.status(200).json({ success: false, rows: [], message: err.message })
  }
})

/**
 * POST /api/v3/app/previewoldiview
 * Fetch full IVIEWS record for a given rname and convert to CSS cView schema
 */
router.post('/previewoldiview', authenticate, async (req, res) => {
  const { dbtype = 'oracle', server, port, service, user, password, rname } = req.body
  if (!rname) return res.status(400).json({ success: false, message: 'rname required' })
  try {
    let row = null
    if (dbtype.toLowerCase() === 'oracle') {
      const oracledb = require('oracledb')
      oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT
      const cs   = server && service ? `${server}:${port||1521}/${service}` : server
      const conn = await oracledb.getConnection({ user, password, connectString: cs })
      const r    = await conn.execute(
        `SELECT * FROM IVIEWS WHERE TRIM(RNAME) = :rname AND ROWNUM <= 1`,
        { rname: rname.trim() }
      )
      if (r.rows?.length) {
        row = {}
        for (const [k,v] of Object.entries(r.rows[0])) row[k.toLowerCase()] = v
      }
      await conn.close()
    }
    if (!row) return res.json({ success: false, message: 'View not found' })

    // Parse COLUMNNAME JSON / text into CSS cView columnname format
    let columndata = []
    try { columndata = JSON.parse(row.columnname || '[]') } catch { columndata = [] }

    // Build minimal CSS cView (cssiviews) schema
    const cviewSchema = {
      rname:     row.rname,
      rcaption:  row.rcaption,
      sqldata:   row.sqldata   || '',
      columnname: row.columnname || '[]',
      paramdata:  row.paramdata  || '[]',
      groupdata:  row.groupdata  || '[]',
      actiondata: row.actiondata || '[]',
      taskdata:   row.taskdata   || '[]',
      summarydata: row.summarydata || '[]',
      props:      row.props      || '{}',
      grandtotal: row.grandtotal === 'T' || row.grandtotal === true,
      hiddencbox: row.hiddencbox === 'T' || row.hiddencbox === true,
    }

    return res.json({ success: true, row, cviewSchema })
  } catch(err) {
    return res.status(200).json({ success: false, message: err.message })
  }
})

/**
 * POST /api/v3/app/importoldiview
 * Save an old IVIEWS record as a new cssiviews row in the target CSS app
 */
router.post('/importoldiview', authenticate, async (req, res) => {
  const { dbtype = 'oracle', server, port, service, user, password, rname, targetApp } = req.body
  if (!rname || !targetApp) return res.status(400).json({ success: false, message: 'rname and targetApp required' })
  try {
    // 1. Fetch from old Oracle DB
    let row = null
    if (dbtype.toLowerCase() === 'oracle') {
      const oracledb = require('oracledb')
      oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT
      const cs   = server && service ? `${server}:${port||1521}/${service}` : server
      const conn = await oracledb.getConnection({ user, password, connectString: cs })
      const r    = await conn.execute(
        `SELECT * FROM IVIEWS WHERE TRIM(RNAME) = :rname AND ROWNUM <= 1`,
        { rname: rname.trim() }
      )
      if (r.rows?.length) {
        row = {}
        for (const [k,v] of Object.entries(r.rows[0])) row[k.toLowerCase()] = v
      }
      await conn.close()
    }
    if (!row) return res.json({ success: false, message: 'View not found in source DB' })

    // 2. Save to target CSS app cssiviews
    const { getAdapter } = require('../services/db')
    const targetAdapter   = await getAdapter(targetApp)
    const dt = targetAdapter.constructor.name.toLowerCase()

    // Check if already exists
    const existCheck = dt.includes('oracle')
      ? `SELECT rname FROM cssiviews WHERE TRIM(rname) = :b1 AND ROWNUM <= 1`
      : `SELECT rname FROM cssiviews WHERE TRIM(rname) = $1 LIMIT 1`
    const existRows = await targetAdapter.query(existCheck, [row.rname?.trim()])
    if (existRows.rows?.length) {
      // Update existing
      const upd = dt.includes('oracle')
        ? `UPDATE cssiviews SET rcaption=:b1, sqldata=:b2, columnname=:b3, paramdata=:b4, groupdata=:b5, actiondata=:b6, taskdata=:b7, summarydata=:b8, props=:b9, grandtotal=:b10, hiddencbox=:b11, updateon=SYSDATE WHERE TRIM(rname)=:b12`
        : `UPDATE cssiviews SET rcaption=$1, sqldata=$2, columnname=$3, paramdata=$4, groupdata=$5, actiondata=$6, taskdata=$7, summarydata=$8, props=$9, grandtotal=$10, hiddencbox=$11, updateon=NOW() WHERE TRIM(rname)=$12`
      await targetAdapter.query(upd, [
        row.rcaption, row.sqldata, row.columnname, row.paramdata,
        row.groupdata, row.actiondata, row.taskdata, row.summarydata, row.props,
        row.grandtotal === 'T' || row.grandtotal === true,
        row.hiddencbox === 'T' || row.hiddencbox === true,
        row.rname?.trim(),
      ])
      return res.json({ success: true, message: `View "${row.rcaption}" updated in ${targetApp}`, action: 'updated' })
    } else {
      // Insert new
      const ins = dt.includes('oracle')
        ? `INSERT INTO cssiviews (rname, rcaption, sqldata, columnname, paramdata, groupdata, actiondata, taskdata, summarydata, props, grandtotal, hiddencbox, createdon) VALUES (:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10,:b11,:b12,SYSDATE)`
        : `INSERT INTO cssiviews (rname, rcaption, sqldata, columnname, paramdata, groupdata, actiondata, taskdata, summarydata, props, grandtotal, hiddencbox, createdon) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())`
      await targetAdapter.query(ins, [
        row.rname, row.rcaption, row.sqldata, row.columnname, row.paramdata,
        row.groupdata, row.actiondata, row.taskdata, row.summarydata, row.props,
        row.grandtotal === 'T' || row.grandtotal === true,
        row.hiddencbox === 'T' || row.hiddencbox === true,
      ])
      return res.json({ success: true, message: `View "${row.rcaption}" imported to ${targetApp}`, action: 'created' })
    }
  } catch(err) {
    console.error('[importoldiview]', err)
    return res.status(500).json({ success: false, message: err.message })
  }
})



// ── TSTRUCTS PROPS parser ────────────────────────────────────────────────────
// PROPS = 4-byte LE length + zlib-compressed XML
// XML format:
//   <root name="..." caption="...">
//     <dc1 cat="dc"><a1>name</a1><a2>caption</a2><a5>tableName</a5><a6>asgrid</a6>...</dc1>
//     <fieldname cat="field"><a1>name</a1><a2>caption</a2><a3>type</a3>
//       <a4>width</a4><a5>decimal</a5><a6>modeOfEntry</a6>
//       <a7>...<a22>...<l>SQL line 1</l><l>SQL line 2</l></a22>...</a7>
//       <a8>hidden</a8><a9>readonly</a9><a10>allowempty</a10>
//     </fieldname>
//     <dc2 cat="dc">...</dc2>
//     <nextfield cat="field">...</nextfield>
//   </root>
// Fields appear AFTER their DC in document order — sequential grouping.


// Clean old-app expression syntax → CSS-app syntax
function cleanExpr(expr) {
  if (!expr) return expr
  return expr
    .replace(/&amp;/g,  '&&')
    .replace(/&gt;/g,   '>')
    .replace(/&lt;/g,   '<')
    .replace(/&nbsp;/g, ' ')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\{([^{}]*)\}/g, (_, v) => {
      if (v.trim() === 'T' || v.trim() === 't') return 'true'
      if (v.trim() === 'F' || v.trim() === 'f') return 'false'
      return `'${v}'`
    })
    .replace(/\biif\b/gi, 'if')
    .replace(/([^><!=#])=(?!=|>)/g, '$1===')
}

// Convert old-app iif(cond,{T},{error}) validator → CSS ternary format
function convertValidator(raw, idx) {
  let expr = raw
    .replace(/&amp;/g, '&&').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&nbsp;/g, ' ')
  expr = expr.replace(/\{([^{}]*)\}/g, (_, v) => {
    if (v.trim()==='T'||v.trim()==='t') return 'true'
    if (v.trim()==='F'||v.trim()==='f') return 'false'
    return `'${v}'`
  })
  expr = expr.replace(/\biif\b/gi, 'if')
  expr = expr.replace(/([^><!=#])=(?!=|>)/g, '$1===')
  const m1 = expr.match(/^if\(([\\s\\S]+),\s*true,\s*'([\\s\\S]+)'\)\s*$/)
  if (m1) return { id:`validation${idx+1}`,name:`validation${idx+1}`,triggerType:'onBlur',expression:`${m1[1].trim()} ? true : "${m1[2]}"`,message:'' }
  const m2 = expr.match(/^if\(([\\s\\S]+),\s*'([\\s\\S]+)',\s*true\)\s*$/)
  if (m2) return { id:`validation${idx+1}`,name:`validation${idx+1}`,triggerType:'onBlur',expression:`!(${m2[1].trim()}) ? true : "${m2[2]}"`,message:'' }
  return { id:`validation${idx+1}`,name:`validation${idx+1}`,triggerType:'onBlur',expression:expr,message:'' }
}

// Parse SELECT column names/aliases from a SQL string
function parseSqlFields(sql) {
  const sel = sql.match(/SELECT\s+([\s\S]*?)\s+FROM\b/i)
  if (!sel) return []
  const colsStr = sel[1]
  const parts = []
  let depth = 0, cur = ''
  for (const ch of colsStr) {
    if (ch === '(') { depth++; cur += ch }
    else if (ch === ')') { depth--; cur += ch }
    else if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = '' }
    else cur += ch
  }
  if (cur.trim()) parts.push(cur.trim())
  return parts.map(col => {
    col = col.trim()
    const words = col.split(/\s+/)
    if (words.length >= 2) return words[words.length - 1].toUpperCase()
    return col.split('.').pop().replace(/[^A-Z0-9_]/gi, '').toUpperCase()
  }).filter(Boolean)
}

// ── BLOB reader: RAWTOHEX(DBMS_LOB.SUBSTR) in chunks (works in Thin mode) ────
async function readOracleBlob(conn, screenName, blobNo, blobSize) {
  const totalSize = Number(blobSize)
  if (!Number.isFinite(totalSize) || totalSize <= 0) throw new Error(`Invalid BLOB size: ${blobSize}`)
  const chunkSize = 1900
  const chunks = []
  for (let offset = 1; offset <= totalSize; offset += chunkSize) {
    const amount = Math.min(chunkSize, totalSize - offset + 1)
    const result = await conn.execute(
      `SELECT RAWTOHEX(DBMS_LOB.SUBSTR(PROPS,:amount,:offset)) AS HEXDATA FROM TSTRUCTS WHERE TRIM(NAME)=:name AND BLOBNO=:blobno`,
      { amount, offset, name: screenName.trim(), blobno: blobNo }
    )
    const row = result.rows?.[0]
    let hex = row?.HEXDATA ?? row?.hexdata
    if (!hex) throw new Error(`Empty BLOB chunk at offset ${offset}`)
    if (Buffer.isBuffer(hex)) hex = hex.toString('ascii')
    else hex = String(hex)
    hex = hex.replace(/\s+/g, '')
    if (hex.length % 2 !== 0) throw new Error(`Invalid HEX data at offset ${offset}`)
    chunks.push(Buffer.from(hex, 'hex'))
  }
  const buffer = Buffer.concat(chunks)
  console.log('[readOracleBlob] Oracle size=', totalSize, 'Node size=', buffer.length)
  if (buffer.length !== totalSize) throw new Error(`BLOB size mismatch. Oracle=${totalSize}, Node=${buffer.length}`)
  return buffer
}

// ── parseTstructsProps helpers ────────────────────────────────────────────────
function tryParseJsonBuffer(buf) {
  if (!Buffer.isBuffer(buf)) return null
  for (const enc of ['utf8', 'utf16le']) {
    let text = buf.toString(enc)
    if (!text) continue
    text = text.replace(/^\uFEFF/, '')
    const objectPos = text.indexOf('{'), arrayPos = text.indexOf('[')
    let start = -1
    if (objectPos >= 0 && arrayPos >= 0) start = Math.min(objectPos, arrayPos)
    else if (objectPos >= 0) start = objectPos
    else if (arrayPos >= 0) start = arrayPos
    if (start < 0) continue
    const jsonText = text.slice(start).trim()
    try { return JSON.parse(jsonText) } catch {}
    const end = Math.max(jsonText.lastIndexOf('}'), jsonText.lastIndexOf(']'))
    if (end >= 0) { try { return JSON.parse(jsonText.slice(0, end + 1)) } catch {} }
  }
  return null
}

function findZlibPositions(buf) {
  const positions = []
  for (let i = 0; i < buf.length - 1; i++) {
    const cmf = buf[i], flg = buf[i + 1]
    if (cmf !== 0x78) continue
    if (((cmf * 256 + flg) % 31) !== 0) continue
    positions.push(i)
  }
  return positions
}

function tryDecompressAt(buf, offset) {
  const compressed = buf.slice(offset)
  console.log('[parseTstructsProps] trying zlib offset=', offset, 'length=', compressed.length)
  try {
    const output = require('zlib').inflateSync(compressed)
    console.log('[parseTstructsProps] inflate SUCCESS offset=', offset, 'output=', output.length)
    return { output, method: 'inflate', offset }
  } catch (err) {
    console.log('[parseTstructsProps] inflate failed: offset=', offset, 'error=', err.message)
  }
  try {
    const output = require('zlib').inflateRawSync(compressed)
    console.log('[parseTstructsProps] inflateRaw SUCCESS offset=', offset, 'output=', output.length)
    return { output, method: 'inflateRaw', offset }
  } catch (err) {
    console.log('[parseTstructsProps] inflateRaw failed: offset=', offset, 'error=', err.message)
  }
  return null
}


// ── XML → CSS scheme parser ───────────────────────────────────────────────────
function parseXmlToScheme(xml) {
  if (!xml || !xml.includes('cat=')) return null
  const get = (body, n) => {
    const open = '<a' + n + '>', close = '</a' + n + '>'
    const s = body.indexOf(open); if (s < 0) return ''
    const e = body.indexOf(close, s); if (e < 0) return ''
    return body.slice(s + open.length, e).trim()
  }
  const documents = []
  let currentDoc = null
  let pos = 0
  while (pos < xml.length) {
    const catIdx = xml.indexOf(' cat="', pos)
    if (catIdx < 0) break
    const catEnd = xml.indexOf('"', catIdx + 6)
    if (catEnd < 0) break
    const catVal = xml.slice(catIdx + 6, catEnd)
    if (catVal !== 'dc' && catVal !== 'field') { pos = catIdx + 6; continue }
    const tagStart = xml.lastIndexOf('<', catIdx)
    if (tagStart < 0) { pos = catIdx + 6; continue }
    const tagNameMatch = xml.slice(tagStart + 1, catIdx).match(/^(\w+)/)
    if (!tagNameMatch) { pos = catIdx + 6; continue }
    const tagName = tagNameMatch[1]
    const bodyStart = xml.indexOf('>', catIdx) + 1
    const closeTag = '</' + tagName + '>'
    const bodyEnd = xml.indexOf(closeTag, bodyStart)
    if (bodyEnd < 0) { pos = catIdx + 6; continue }
    const body = xml.slice(bodyStart, bodyEnd)
    pos = bodyEnd + closeTag.length
    if (catVal === 'dc') {
      const asGridVal = get(body, '6').toLowerCase()
      currentDoc = { name: get(body,'1')||tagName, caption: get(body,'2')||tagName, tableName: get(body,'5').toLowerCase(), asGrid: asGridVal==='true'||asGridVal==='t', asPopGrid:false, allowNewRow:true, allowDelRow:true, showTotal:false, fields:[] }
      // Generate default layout group containing all fields
      const groupId = `g_${Math.floor(Math.random()*90000)+10000}`
      currentDoc.groups = [{
        id: groupId, title: 'Default Group', showTitle: false,
        collapsible: true, type: 'group', cols: 4, styles: '', items: []
      }]
      documents.push(currentDoc)
    } else if (catVal === 'field' && currentDoc) {
      const name = get(body,'1')||tagName, caption = get(body,'2')||name
      const rawType = get(body,'3').toLowerCase(), width = parseInt(get(body,'4'))||100, decimal = parseInt(get(body,'5'))||0
      const rawMode = get(body,'6').toLowerCase(), hidden = get(body,'8').toLowerCase()==='true'
      // a9=readonly: 'accept'/'calculate' fields may have readonly=true in old app
      // but in CSS-app they should be editable (accept=user input, calculate=auto-compute)
      const rdOnlyRaw = get(body,'9').toLowerCase()==='true'
      const rdonly = rdOnlyRaw && rawMode !== 'accept' && rawMode !== 'calculate'
      const allowEmpty = get(body,'10').toLowerCase()!=='false', allowDup = get(body,'11').toLowerCase()==='true', saveCtrl = get(body,'12').toLowerCase()!=='false'
      const defVal = get(body,'13'), valExpr = get(body,'14'), isRef67 = get(body,'67').toLowerCase()==='true'
      const fieldType = rawType==='numeric'?'numeric':rawType==='date'||rawType==='date/time'?'date':rawType==='datetime'?'datetime':rawType==='binary'?'binary':'character'
      const modeOfEntry = rawMode==='select'?'Select':(rawMode==='calculate'||rawMode==='accept')?'Input':rawMode==='fill'?'Fill':rawMode==='switch'?'Switch':rawMode==='image'?'Image':'Input'
      let sqlStr='',fireSql=false,autoSelect=false,sourceTable='',sourceField='',selectStype='sql',fillFromA27='',fillColA28=''
      const a7s=body.indexOf('<a7>'),a7e=body.indexOf('</a7>',a7s)
      if(a7s>=0&&a7e>=0){
        const a7body=body.slice(a7s,a7e)
        const a22m=a7body.match(/<a22([^>]*)>/)
        if(a22m){const attrs=a22m[1];const fsM=attrs.match(/firesql="([^"]*)"/i);fireSql=fsM?fsM[1].toLowerCase()==='true':false}
        const lines=[];let lp=0
        while(true){const ls=a7body.indexOf('<l>',lp);if(ls<0)break;const le=a7body.indexOf('</l>',ls);if(le<0)break;const line=a7body.slice(ls+3,le).trim();if(line)lines.push(line);lp=le+4}
        sqlStr=lines.join(' ')
        const a23s=a7body.indexOf('<a23>'),a23e=a7body.indexOf('</a23>',a23s)
        if(a23s>=0&&a23e>=0)autoSelect=a7body.slice(a23s+5,a23e).trim().toLowerCase()==='true'
        const a26m=a7body.match(/<a26([^>]*)>([^<]*)<\/a26>/)
        if(a26m){const a26a=a26m[1];const tblM=a26a.match(/table="([^"]*)"/);const stypeM=a26a.match(/stype="([^"]*)"/);sourceTable=tblM?tblM[1]:'';selectStype=stypeM?stypeM[1]:'sql';if(sourceTable)sourceField=sourceTable+'id'}
        const a27s=a7body.indexOf('<a27>'),a27e=a7body.indexOf('</a27>',a27s)
        const a28s=a7body.indexOf('<a28>'),a28e=a7body.indexOf('</a28>',a28s)
        if(a27s>=0&&a27e>=0)fillFromA27=a7body.slice(a27s+5,a27e).trim()
        if(a28s>=0&&a28e>=0)fillColA28=a7body.slice(a28s+5,a28e).trim()
      }
      const fieldId = Math.floor(Math.random()*90000)+10000
      const field = { key:`f_${fieldId}`,id:fieldId+1,name,caption,fieldType,fieldWidth:width,fieldDecimal:decimal,modeOfEntry,defaultValue:fieldType==='numeric'?0:'',hidden,readonly:rdonly,allowEmpty,allowDuplicate:allowDup,allowPos:false,validation:'',isNew:true,multiLine:false,wrap:false,camera:false,imgUpload:false,liveDate:false,liveSearch:false,radioGroupList:[],tableName:currentDoc.tableName||'',dcname:currentDoc.name||'',tScreen:'',saveControl:saveCtrl,selectMode:'list',relations:[],relatedFields:[],sql:{sql:'',sourceField:'',sourceFieldTSID:'',dispalyCaption:'',popUpheight:400,popUpwidth:600,sourceTable:'',searchFields:[],displayField:[],fields:[],autoSelect:false,params:[],autoref:false,allowNull:true},events:{},popevents:{},status:'new',colWith:1,isReference:false,isCalculated:false }
      if(defVal){field.exprMode='expr';field.expression=cleanExpr(defVal);field.isCalculated=rawMode==='calculate'}else{field.exprMode='none'}
      if(valExpr){const ve=convertValidator(valExpr,0);ve.triggerType='onBlur';field.validation=[ve]}
      if(autoSelect){field.autoSelect=true;field.sql.autoSelect=true}
      if(rawMode==='fill'){if(fillFromA27){
        field.fillSource=fillFromA27;field.fillTarget=fillColA28||name.toUpperCase();field.isCalculated=true
        // type:'fl' — Fill field relation (used by FormService)
        field.relations.push({id:0,srcForm:currentDoc.name,srcField:name,srcFieldId:field.id,mapField:fillFromA27,mapForm:currentDoc.name,mapFieldId:'',srcDC:'',mapDC:'',type:'fl'})
      }}
      if(rawMode==='select'&&fillColA28){field._fillTargetNames=fillColA28.split(',').map(s=>s.trim()).filter(Boolean)}
      if(rawMode==='select'){
        if(selectStype==='list'&&sqlStr){field.selectMode='list';field.listValue=sqlStr.trim().split(/\s+/).join(',')}
        else if(sqlStr||sourceTable){field.selectMode='sql';field.sql.sql=sqlStr;field.sql.sourceTable=sourceTable;field.sql.sourceField=sourceField;field.sql.autoSelect=autoSelect;field.sql.allowNull=allowEmpty;const sqlFields=parseSqlFields(sqlStr);if(sqlFields.length)field.sql.fields=sqlFields;const pm=[...sqlStr.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)];field.sql.params=[...new Set(pm.map(p=>p[1]))];field.sql.params.forEach(p=>{field.relations.push({id:0,srcForm:currentDoc.name,srcField:name,srcFieldId:field.id,mapField:p,mapForm:currentDoc.name,mapFieldId:'',srcDC:'',mapDC:'',type:'xp'})})}
        if(autoSelect)field.autoSelect=true
      }else if(sqlStr){field.sql.sql=sqlStr;field.sql.allowNull=allowEmpty;const pm=[...sqlStr.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)];field.sql.params=[...new Set(pm.map(p=>p[1]))];if(rawMode==='accept'||rawMode==='input')field.exprMode='sql'}
      field.isReference=rawMode==='select'&&!!sourceField
      if(field.isReference)field.allowClear=true
      // a59 is Purpose tab only — skip
      // Store _fillTargetNames for cleanup
      if(rawMode==='select'&&field._fillTargetNames){}
      currentDoc.fields.push(field)
      // Add to default group items
      if (currentDoc.groups?.[0]) {
        currentDoc.groups[0].items.push({
          id: field.key, name: field.name,
          type: field.fieldType === 'binary' ? 'switch' : field.modeOfEntry === 'Select' ? 'select' : 'text',
          field
        })
      }
    }
  }
  if(!documents.length)return null
  // Cleanup temp props
  for(const doc of documents){for(const f of doc.fields)delete f._fillTargetNames}
  const rootM=xml.match(/<root\s+([^>]*)>/)
  const rootAttr=(k)=>{const m=(rootM?rootM[1]:'').match(new RegExp(k+'="([^"]*)"'));return m?m[1]:''}
  return {
    name: rootAttr('name'), caption: rootAttr('caption'),
    version: '1.0.0', tscId: 0, layout: '', viewMode: '', filterData: '',
    mparent: '', isSaveAs: false, advancedMode: false,
    documents,
    relations: [], action: [], tables: documents.map(d => ({ tableName: d.tableName, isGrid: d.asGrid, fields: d.fields })),
    sdPost: '', sdMap: '', fillData: [], buttons: [], variables: [], prints: [],
    events: {}, dcfillData: [], createdby: '', createdon: '', updateby: '', updateon: '', styles: {}
  }
}

// ── TSTRUCTS PROPS parser ─────────────────────────────────────────────────────
function parseTstructsProps(blob) {
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob)
  console.log('[parseTstructsProps] length=', buf.length, 'first64=', buf.slice(0,64).toString('hex'))

  // Try direct JSON
  const directJson = tryParseJsonBuffer(buf)
  if (directJson !== null) {
    console.log('[parseTstructsProps] direct JSON SUCCESS')
    return { propsJson: directJson, method: 'direct-json', error: null }
  }

  // Find zlib positions
  const zlibPositions = findZlibPositions(buf)
  console.log('[parseTstructsProps] zlib positions=', zlibPositions)
  const candidates = []
  // Standard format: 4-byte LE size header then zlib
  if (buf.length >= 6) candidates.push(4)
  for (const p of zlibPositions) { if (!candidates.includes(p)) candidates.push(p) }

  for (const offset of candidates) {
    const result = tryDecompressAt(buf, offset)
    if (!result) continue
    const xml = result.output.toString('utf8')
    console.log('[parseTstructsProps] xml first50=', xml.slice(0,50))
    // Parse XML to CSS scheme
    const scheme = parseXmlToScheme(xml)
    if (scheme) {
      console.log('[parseTstructsProps] XML parse SUCCESS docs=', scheme.documents.length)
      return { propsJson: scheme, method: result.method, offset, error: null }
    }
    // Try JSON in decompressed data
    const json = tryParseJsonBuffer(result.output)
    if (json) return { propsJson: json, method: result.method, offset, error: null }
  }

  console.log('[parseTstructsProps] No valid zlib stream found')
  return { propsJson: null, method: null, offset: null, outputLength: 0, error: 'No valid zlib stream / JSON found' }
}


// ── Fallback: AXPDC/AXPFLDS join → CSS scheme (for corrupt PROPS blobs) ───────
function axpRowsToScheme(rows, screenName) {
  if (!rows || !rows.length) return null
  const documents = []
  const dcMap = {}

  for (const r of rows) {
    const dcname    = (r.DNAME    ?? r.dname    ?? '').toLowerCase()
    const tableName = (r.TABLENAME ?? r.tablename ?? '').toLowerCase()
    const isGrid    = (r.ASGRID   ?? r.asgrid    ?? 'F') === 'T'
    const dcCaption = r.DCCAPTION ?? r.dccaption ?? dcname

    if (!dcMap[dcname]) {
      const gId = `g_${Math.floor(Math.random()*90000)+10000}`
      const doc = { name: dcname, caption: dcCaption, tableName, asGrid: isGrid, asPopGrid: false, allowNewRow: true, allowDelRow: true, showTotal: false, fields: [],
        groups: [{ id: gId, title: 'Default Group', showTitle: false, collapsible: true, type: 'group', cols: 4, styles: '', items: [] }] }
      dcMap[dcname] = doc
      documents.push(doc)
    }

    const fname      = (r.FNAME        ?? r.fname        ?? '').toLowerCase()
    const caption    = r.FLDCAPTION    ?? r.fldcaption   ?? fname
    const rawType    = (r.DATATYPE     ?? r.datatype     ?? 'character').toLowerCase()
    const width      = parseInt(r.DATAWIDTH    ?? r.datawidth    ?? 100) || 100
    const decimal    = parseInt(r.FLDDECIMAL   ?? r.flddecimal   ?? 0)   || 0
    const rawMode    = (r.MODEOFENTRY  ?? r.modeofentry  ?? 'input').toLowerCase()
    const hidden     = (r.HIDDEN       ?? r.hidden       ?? 'F') === 'T'
    // accept/calculate mode fields should not be readonly in CSS-app (user can input)
    const rdOnlyRaw  = (r.READONLY     ?? r.readonly     ?? 'F') === 'T'
    const rdonly     = rdOnlyRaw && rawMode !== 'accept' && rawMode !== 'calculate'
    const allowEmpty = (r.ALLOWEMPTY   ?? r.allowempty   ?? 'T') !== 'F'
    const allowDup   = (r.ALLOWDUPLICATE ?? r.allowduplicate ?? 'T') === 'T'  // default: allow duplicates
    const saveCtrl   = (r.SAVEVALUE    ?? r.savevalue    ?? 'T') !== 'F'
    const isRef      = (r.ISREFERENCE  ?? r.isreference  ?? 'F') === 'T'
    const listVals   = r.LISTVALUES    ?? r.listvalues   ?? ''
    const sqlStr     = (r.FLDSQL ?? r.fldsql ?? '').trim().replace(/^[\r\n\s]+$/, '')
    const srcTable   = (r.SOURCETABLE ?? r.sourcetable ?? '').toLowerCase()
    const exprRaw    = r.EXPRESSION    ?? r.expression   ?? ''
    const valExprRaw = r.VALEXPR       ?? r.valexpr      ?? ''
    // LINKFIELD = which Select triggers this Fill field (fillSource on Fill fields)
    // SRCFLD = which column to copy (fillTarget on Fill fields)
    // On Select field rows, these describe what it fills INTO other fields — skip on Select
    const fillSource = rawMode === 'fill' ? (r.FILLSOURCE ?? r.fillsource ?? '') : ''
    const fillTarget = rawMode === 'fill' ? (r.FILLTARGET ?? r.filltarget ?? '') : ''
    const applyComma = (r.APPLYCOMMA   ?? r.applycomma   ?? 'F') === 'T'
    const onlyPos    = (r.ONLYPOSITIVE ?? r.onlypositive ?? 'F') === 'T'

    const fieldType   = rawType === 'numeric' ? 'numeric' : rawType === 'date' ? 'date' : rawType === 'datetime' ? 'datetime' : 'character'
    const modeOfEntry = rawMode === 'select' ? 'Select' : rawMode === 'fill' ? 'Fill' : rawMode === 'switch' ? 'Switch' : 'Input'

    // selectMode
    const selectMode = listVals ? 'list' : sqlStr ? 'sql' : 'list'

    // expression (AXPFLDS.EXPRESSION = calculate/default expression)
    const exprMode  = exprRaw ? 'expr' : sqlStr && rawMode === 'input' ? 'sql' : 'none'
    const isCalc    = rawMode === 'calculate'  // only calculate mode = always recompute

    // sourceField = sourceTable + 'id'
    const sourceField = srcTable ? (srcTable + 'id').toUpperCase() : ''

    const fieldId = Math.floor(Math.random() * 90000) + 10000
    const field = {
      key: `f_${fieldId}`, id: fieldId + 1, name: fname, caption,
      fieldType, fieldWidth: width, fieldDecimal: decimal, modeOfEntry,
      defaultValue: fieldType === 'numeric' ? 0 : '',
      hidden, readonly: rdonly, allowEmpty, allowDuplicate: allowDup,
      allowPos: false, validation: '', isNew: true, multiLine: false,
      wrap: false, camera: false, imgUpload: false, liveDate: false,
      liveSearch: false, radioGroupList: [],
      tableName: dcMap[dcname].tableName, dcname, tScreen: screenName || '',
      saveControl: saveCtrl, selectMode,
      relations: [], relatedFields: [],
      sql: {
        sql: sqlStr.trim(), sourceField, sourceFieldTSID: '', dispalyCaption: '',
        popUpheight: 400, popUpwidth: 600, sourceTable: srcTable,
        searchFields: [], displayField: [], fields: parseSqlFields(sqlStr),
        autoSelect: false, params: [], autoref: false, allowNull: allowEmpty
      },
      events: {}, popevents: {}, status: 'new', colWith: 1,
      isReference: isRef, isCalculated: isCalc, exprMode,
    }

    // expression (EXPRESSION col = compute expression for any mode)
    if (exprRaw) {
      field.expression   = cleanExpr(exprRaw)
      field.exprMode     = 'expr'
      field.isCalculated = isCalc  // only 'calculate' mode = true
    }

    // validation from VALEXPR
    if (valExprRaw) {
      const ve = convertValidator(valExprRaw, 0)
      ve.triggerType = 'onBlur'
      field.validation = [ve]
    }

    // fillSource / fillTarget (LINKFIELD / SRCFLD)
    if (fillSource) field.fillSource = fillSource
    if (fillTarget) field.fillTarget = fillTarget
    if (fillSource || fillTarget) {
      field.isCalculated = true  // Fill fields are auto-populated
      // type:'fl' — Fill field relation (used by FormService to cascade fill)
      if (fillSource) field.relations.push({ id:0, srcForm:dcname, srcField:fname, srcFieldId:field.id, mapField:fillSource, mapForm:dcname, mapFieldId:'', srcDC:'', mapDC:'', type:'fl' })
    }

    // applyComma / onlyPositive
    if (onlyPos)    field.allowPos = true  // onlyPositive → allowPos in CSS-app

    // listValue
    if (listVals) field.listValue = listVals.replace(/\s+/g, ',')

    // sql params
    if (sqlStr) {
      const pm = [...sqlStr.matchAll(/:([a-zA-Z_][a-zA-Z0-9_]*)/g)]
      field.sql.params = [...new Set(pm.map(p => p[1]))]
      // type:'svr' — SQL re-executes when param field changes
      field.sql.params.forEach(p => {
        field.relations.push({ id:0, srcForm:dcname, srcField:fname, srcFieldId:field.id, mapField:p, mapForm:dcname, mapFieldId:'', srcDC:'', mapDC:'', type:'svr' })
      })
    }

    dcMap[dcname].fields.push(field)
    if (dcMap[dcname].groups?.[0]) {
      dcMap[dcname].groups[0].items.push({
        id: field.key, name: field.name,
        type: field.fieldType === 'binary' ? 'switch' : field.modeOfEntry === 'Select' ? 'select' : 'text',
        field
      })
    }
  }

  const firstRow = rows[0]
  return {
    name: (firstRow?.FORMNAME ?? firstRow?.formname ?? screenName),
    caption: (firstRow?.CAPTION ?? firstRow?.caption ?? screenName),
    version: '1.0.0', tscId: 0, layout: '', viewMode: '', filterData: '',
    mparent: '', isSaveAs: false, advancedMode: false,
    documents,
    relations: [], action: [], tables: documents.map(d => ({ tableName: d.tableName, isGrid: d.asGrid, fields: d.fields })),
    sdPost: '', sdMap: '', fillData: [], buttons: [], variables: [], prints: [],
    events: {}, dcfillData: [], createdby: '', createdon: '', updateby: '', updateon: '', styles: {}
  }
}

/**
 * POST /api/v3/app/previewtstructs
 * Read TSTRUCTS.PROPS (BLOB) for a screen — returns raw props buffer
 * as base64 + screen list ordered by CREATEDON.
 * NEW route — does NOT touch previewoldscreen (used by css-dev).
 */
router.post('/previewtstructs', authenticate, async (req, res) => {
  const { dbtype = 'oracle', server, port, service, user, password, screenName } = req.body
  try {
    const oracledb = require('oracledb')
    oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT
    // Fetch all BLOBs as Buffer automatically (no size limit from oracledb side)
    oracledb.fetchAsBuffer = [oracledb.BLOB]
    const cs   = server && service ? `${server}:${port || 1521}/${service}` : server
    const conn = await oracledb.getConnection({ user, password, connectString: cs })
    // Set stmtCacheSize=0 to avoid any caching issues with LOB reads


    if (screenName) {
      // Single screen — fetch PROPS BLOB via Lob stream
      const r = await conn.execute(
        `SELECT NAME, CAPTION, BLOBNO, DBMS_LOB.GETLENGTH(PROPS) AS BLOBSIZE, PROPS FROM TSTRUCTS WHERE TRIM(NAME) = :nm ORDER BY BLOBNO DESC`,
        { nm: screenName.trim() },

      )
      const rows = r.rows ?? []
      if (!rows.length) { await conn.close(); return res.json({ success: false, message: 'Screen not found' }) }
      console.log('[previewtstructs] found', rows.length, 'rows for', screenName)
      const row = rows[0]
      console.log('[previewtstructs] row0 keys:', Object.keys(row))
      console.log('[previewtstructs] PROPS type:', typeof row.PROPS, row.PROPS?.constructor?.name, 'BLOBSIZE=', row.BLOBSIZE ?? row.blobsize)

      // Read BLOB via Lob stream (NJS-119 fix — cannot cast BLOB to VARCHAR directly)
      // Try each BLOBNO (DESC order) using RAWTOHEX(DBMS_LOB.SUBSTR) — works in Thin mode
      let propsJson = null
      for (const tryRow of rows) {
        const blobSize = tryRow.BLOBSIZE ?? tryRow.blobsize ?? 0
        const blobNo   = tryRow.BLOBNO   ?? tryRow.blobno
        console.log('[previewtstructs] trying BLOBNO=', blobNo, 'blobSize=', blobSize)
        if (!blobSize || blobSize <= 0) continue
        try {
          const rawBuf = await readOracleBlob(conn, screenName, blobNo, blobSize)
          // Sanity check: 4-byte LE header tells us expected uncompressed size
          // If stored blob is smaller than a reasonable compressed ratio, it's truncated
          if (rawBuf.length >= 6) {
            const expectedUncompressed = rawBuf.readUInt32LE(0)
            const magic = rawBuf[4] === 0x78
            if (magic && expectedUncompressed > rawBuf.length * 20) {
              console.warn('[previewtstructs] BLOBNO=', blobNo, 'likely truncated: header says', expectedUncompressed, 'bytes uncompressed but only', rawBuf.length, 'bytes stored')
              continue  // skip truncated blob
            }
          }
          const result = parseTstructsProps(rawBuf)
          if (result?.propsJson) { propsJson = result.propsJson; break }
        } catch(e) {
          console.warn('[previewtstructs] BLOBNO=', blobNo, 'failed:', e.message)
        }
      }

      // Fallback: if PROPS blob corrupt/truncated, use AXPDC/AXPFLDS join
      if (!propsJson) {
        console.log('[previewtstructs] PROPS failed — trying AXPDC/AXPFLDS fallback')
        try {
          const fbR = await conn.execute(
            `SELECT DISTINCT A.NAME FORMNAME, A.CAPTION,
             A1.DCNO, A1.DNAME, A1.TABLENAME, A1.ASGRID, A1.CAPTION DCCAPTION,
             A2.FNAME, A2.CAPTION FLDCAPTION, A2.DATATYPE, A2.DATAWIDTH, A2.FLDDECIMAL,
             CASE WHEN A2.MODEOFENTRY IN ('calculate','accept') THEN 'input' ELSE A2.MODEOFENTRY END MODEOFENTRY,
             A2.HIDDEN, A2.READONLY, NVL(A2.ALLOWEMPTY,'T') ALLOWEMPTY,
             A2.ALLOWDUPLICATE, A2.APPLYCOMMA, A2.ONLYPOSITIVE, A2.SAVEVALUE,
             DBMS_LOB.SUBSTR(A2.LISTVALUES,4000,1) LISTVALUES,
             DBMS_LOB.SUBSTR(A2.FLDSQL,4000,1) FLDSQL,
             A2.SRCKEY ISREFERENCE,
             CASE WHEN A2.SRCKEY='T' THEN A2.SRCTF END SOURCETABLE,
             A2.EXPRESSION, A2.VALEXPR,
             A2.LINKFIELD FILLSOURCE, A2.SRCFLD FILLTARGET,
             A2.ORDNO
             FROM TSTRUCTS A, AXPDC A1, AXPFLDS A2
             WHERE A.NAME=A1.TSTRUCT AND A1.TSTRUCT=A2.TSTRUCT AND A1.DNAME=A2.DCNAME AND A.NAME=:sname
             ORDER BY A1.DCNO, A2.ORDNO`,
            { sname: screenName.trim() }
          )
          if (fbR.rows?.length) {
            propsJson = axpRowsToScheme(fbR.rows, screenName)
            console.log('[previewtstructs] AXPFLDS fallback OK, fields=', fbR.rows.length)
          }
        } catch(fbErr) {
          console.warn('[previewtstructs] AXPFLDS fallback failed:', fbErr.message)
        }
      }

      await conn.close()

      return res.json({
        success: true,
        name:        row.NAME    ?? row.name,
        caption:     row.CAPTION ?? row.caption,
        propsJson,
        propsError: !propsJson ? `PROPS blob could not be parsed — AXPFLDS fallback also failed` : null,
      })

    } else {
      // No screenName — return full list ordered by CREATEDON
      const r = await conn.execute(
        `SELECT NAME, CAPTION, MAX(CREATEDON) AS CREATEDON FROM TSTRUCTS GROUP BY NAME, CAPTION ORDER BY CREATEDON`
      )
      await conn.close()
      const rows = (r.rows ?? []).map(row => ({
        name:      row.NAME      ?? row.name      ?? '',
        caption:   row.CAPTION   ?? row.caption   ?? '',
        createdon: row.CREATEDON ?? row.createdon ?? '',
      }))
      return res.json({ success: true, rows })
    }

  } catch (err) {
    console.error('[previewtstructs]', err.message)
    return res.status(200).json({ success: false, message: err.message })
  }
})


/**
 * POST /api/v3/app/saveschemefromprops
 * Save a parsed CSS scheme (from previewtstructs propsJson) to a target CSS app
 */
router.post('/saveschemefromprops', authenticate, async (req, res) => {
  const { lable, scheme } = req.body
  if (!lable)  return res.status(400).json({ success: false, message: 'lable required' })
  if (!scheme) return res.status(400).json({ success: false, message: 'scheme required' })

  try {
    const { getAdapter } = require('../services/db')
    const adapter  = await getAdapter(lable)
    const dbt      = adapter.constructor.name.toLowerCase()
    const isOracle = dbt.includes('oracle')
    const user     = req.user?.username || 'admin'
    const formName = (scheme.name || '').trim().toLowerCase()
    const caption  = (scheme.caption || formName).trim()
    const layout   = scheme.layout || 'default'
    const documents = scheme.documents || []
    const datafile = JSON.stringify({ ...scheme, caption, name: formName })
    const now      = isOracle ? 'SYSDATE' : 'NOW()'

    const documentCount = documents.length
    const fieldCount    = documents.reduce((s, d) => s + (d.fields || []).length, 0)

    // 1. cssforms upsert
    const exists = await adapter.query(
      isOracle ? `SELECT name FROM cssforms WHERE TRIM(name)=:b1 AND ROWNUM<=1`
               : `SELECT name FROM cssforms WHERE TRIM(name)=$1 LIMIT 1`,
      [formName]
    )
    if (exists.rows?.length) {
      await adapter.query(
        isOracle ? `UPDATE cssforms SET caption=:b1,layout=:b2,datafile=:b3,updateby=:b4,updateon=${now} WHERE TRIM(name)=:b5`
                 : `UPDATE cssforms SET caption=$1,layout=$2,datafile=$3,updateby=$4,updateon=${now} WHERE TRIM(name)=$5`,
        [caption, layout, datafile, user, formName]
      )
    } else {
      await adapter.query(
        isOracle ? `INSERT INTO cssforms(name,caption,layout,datafile,createdby,createdon,updateby,updateon) VALUES(:b1,:b2,:b3,:b4,:b5,${now},:b5,${now})`
                 : `INSERT INTO cssforms(name,caption,layout,datafile,createdby,createdon,updateby,updateon) VALUES($1,$2,$3,$4,$5,${now},$5,${now})`,
        [formName, caption, layout, datafile, user]
      )
    }

    // 2. Delete old cssdocuments + cssdcfields
    await adapter.query(isOracle ? `DELETE FROM cssdcfields  WHERE TRIM(tscreen)=:b1` : `DELETE FROM cssdcfields  WHERE TRIM(tscreen)=$1`, [formName]).catch(()=>{})
    await adapter.query(isOracle ? `DELETE FROM cssdocuments WHERE TRIM(tscreen)=:b1` : `DELETE FROM cssdocuments WHERE TRIM(tscreen)=$1`, [formName]).catch(()=>{})

    // 3. Get tscid
    const tscRow = await adapter.query(
      isOracle ? `SELECT tscid FROM cssforms WHERE TRIM(name)=:b1 AND ROWNUM<=1`
               : `SELECT tscid FROM cssforms WHERE TRIM(name)=$1 LIMIT 1`,
      [formName]
    )
    const tscid = tscRow.rows?.[0]?.TSCID ?? tscRow.rows?.[0]?.tscid ?? 0

    // Update datafile with tscId so css-dev PUT route can identify the form
    const datafileWithId = JSON.stringify({ ...scheme, caption, name: formName, tscId: tscid, layout })
    await adapter.query(
      isOracle ? `UPDATE cssforms SET datafile=:b1 WHERE TRIM(name)=:b2`
               : `UPDATE cssforms SET datafile=$1 WHERE TRIM(name)=$2`,
      [datafileWithId, formName]
    ).catch(() => {})

    // 4. Insert cssdocuments + cssdcfields
    for (let di = 0; di < documents.length; di++) {
      const doc = documents[di]
      const docName = (doc.name || '').trim()
      const dcInsQ = isOracle
          ? `INSERT INTO cssdocuments(tscreen,name,caption,tablename,asgrid,allowchanges,allowempty,allownewrow,allowdelrow,popup,dcno) VALUES(:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10,:b11)`
          : `INSERT INTO cssdocuments(tscreen,name,caption,tablename,asgrid,allowchanges,allowempty,allownewrow,allowdelrow,popup,dcno) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`
      await adapter.query(dcInsQ,
        [formName, docName, doc.caption||docName, (doc.tableName||'').toLowerCase(), isOracle?(doc.asGrid?'T':'F'):!!doc.asGrid, isOracle?'T':true, isOracle?'T':true, isOracle?(doc.allowNewRow!==false?'T':'F'):doc.allowNewRow!==false, isOracle?(doc.allowDelRow!==false?'T':'F'):doc.allowDelRow!==false, isOracle?(doc.asPopGrid?'T':'F'):!!doc.asPopGrid, di+1]
      )
      const docRow = await adapter.query(
        isOracle ? `SELECT tsdocid FROM cssdocuments WHERE TRIM(tscreen)=:b1 AND TRIM(name)=:b2 AND ROWNUM<=1`
                 : `SELECT tsdocid FROM cssdocuments WHERE TRIM(tscreen)=$1 AND TRIM(name)=$2 LIMIT 1`,
        [formName, docName]
      )
      const tsdocid = docRow.rows?.[0]?.TSDOCID ?? docRow.rows?.[0]?.tsdocid ?? 0
      const fields = doc.fields || []
      for (let fi = 0; fi < fields.length; fi++) {
        const f = fields[fi]
        const fldInsQ = isOracle
            ? `INSERT INTO cssdcfields(name,caption,tscreen,dcname,modeofentry,fieldtype,fieldwidth,fielddecimal,allowduplicate,allowempty,savecontrol,formid,documenttsdocid,tablename) VALUES(:b1,:b2,:b3,:b4,:b5,:b6,:b7,:b8,:b9,:b10,:b11,:b12,:b13,:b14)`
            : `INSERT INTO cssdcfields(name,caption,tscreen,dcname,modeofentry,fieldtype,fieldwidth,fielddecimal,allowduplicate,allowempty,savecontrol,formid,documenttsdocid,tablename) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`
        await adapter.query(fldInsQ,
          [f.name, f.caption||f.name, formName, docName, f.modeOfEntry||'Input', f.fieldType||'character', f.fieldWidth||100, f.fieldDecimal||0, isOracle?(f.allowDuplicate!==false?'T':'F'):f.allowDuplicate!==false, isOracle?(f.allowEmpty!==false?'T':'F'):f.allowEmpty!==false, isOracle?(f.saveControl!==false?'T':'F'):f.saveControl!==false, String(tscid), tsdocid, (f.tableName||doc.tableName||'').toLowerCase()]
        ).catch(e => console.warn('[saveschemefromprops] cssdcfields:', e.message))
      }
    }

    // 5. Create form tables with default columns (recid/audit cols)
    const tables = scheme.tables || documents.map(d => ({ tableName: d.tableName, isGrid: d.asGrid, fields: d.fields }))
    const masterDoc   = documents.find(d => !d.asGrid) || documents[0]
    const masterTable = masterDoc?.tableName || formName

    const oraType = (f) => {
      if (f.fieldType === 'numeric') return `NUMBER(${f.fieldWidth||18},${f.fieldDecimal||0})`
      if (f.fieldType === 'date' || f.fieldType === 'datetime') return 'DATE'
      if (f.fieldType === 'binary') return 'VARCHAR2(1)'
      return `VARCHAR2(${f.fieldWidth||100})`
    }
    const pgType = (f) => {
      if (f.fieldType === 'numeric') return `NUMERIC(${f.fieldWidth||18},${f.fieldDecimal||0})`
      if (f.fieldType === 'date') return 'DATE'
      if (f.fieldType === 'datetime') return 'TIMESTAMP'
      if (f.fieldType === 'binary') return 'VARCHAR(1)'
      return `VARCHAR(${f.fieldWidth||100})`
    }

    for (const tbl of tables) {
      if (!tbl.tableName) continue
      try {
        const tblName  = (tbl.tableName || '').toLowerCase()
        const isGrid   = !!tbl.isGrid
        const dbFields = (tbl.fields || []).filter(f => f.saveControl !== false && f.name !== 'recid')
        if (!dbFields.length) continue
        const U = (s) => String(s).toUpperCase()

        // Check if table exists
        const tblCheck = isOracle
          ? await adapter.query(`SELECT table_name FROM user_tables WHERE UPPER(table_name)=UPPER(:b1)`, [tblName]).catch(()=>({rows:[]}))
          : await adapter.query(`SELECT table_name FROM information_schema.tables WHERE table_name=$1 AND table_schema=current_schema()`, [tblName]).catch(()=>({rows:[]}))

        if (!tblCheck.rows?.length) {
          // ── CREATE TABLE ───────────────────────────────────────────────────
          if (isOracle) {
            const oraColDef = (f) => {
              // isReference fields store FK integer ID regardless of fieldType
              const t = f.isReference && f.sql?.sourceField ? 'NUMBER(19)' : oraType(f)
              const notNull = f.allowEmpty === false ? ' NOT NULL' : ''
              return `${U(f.name)} ${t}${notNull}`
            }
            const oraGridCols = isGrid ? [
              `${U(masterTable)}ID NUMBER(19)`, `SOURCEDETID NUMBER(19)`,
              `TABLE_ROW NUMBER(10)`, `SRCDC VARCHAR2(6)`
            ] : []
            const oraAuditCols = isGrid ? [] : [
              `TSID VARCHAR2(6)`, `CANCEL VARCHAR2(1)`, `SOURCEID NUMBER(19)`,
              `MAPNAME VARCHAR2(25)`, `POSTNAME VARCHAR2(25)`, `USERNAME VARCHAR2(25)`,
              `CREATEDBY VARCHAR2(60)`, `CREATEDON TIMESTAMP DEFAULT SYSDATE`,
              `UPDATEBY VARCHAR2(60)`, `UPDATEON TIMESTAMP DEFAULT SYSDATE`
            ]
            const oraCols = [
              `${U(tblName)}ID NUMBER(19) DEFAULT CSS_RECID_SEQ.NEXTVAL PRIMARY KEY`,
              ...dbFields.map(oraColDef),
              ...oraGridCols, ...oraAuditCols
            ].join(', ')
            await adapter.query(
              `BEGIN EXECUTE IMMEDIATE q'[CREATE TABLE ${U(tblName)} (${oraCols})]'; EXCEPTION WHEN OTHERS THEN IF SQLCODE=-955 THEN NULL; ELSE RAISE; END IF; END;`, []
            ).catch(e => console.warn('[saveschemefromprops] CREATE TABLE', tblName, e.message))
          } else {
            const colDef = (f) => {
              const t = f.isReference && f.sql?.sourceField ? 'BIGINT' : pgType(f)
              const notNull = f.allowEmpty === false ? ' NOT NULL' : ''
              return `"${f.name}" ${t}${notNull}`
            }
            const gridCols = isGrid ? [
              `"${masterTable}id" BIGINT`, `"sourcedetid" BIGINT`,
              `"table_row" INTEGER`, `"srcdc" VARCHAR(6)`
            ] : []
            const auditCols = isGrid ? [] : [
              `"tsid" VARCHAR(6)`, `"cancel" VARCHAR(1)`, `"sourceid" BIGINT`,
              `"mapname" VARCHAR(25)`, `"postname" VARCHAR(25)`, `"username" VARCHAR(25)`,
              `"createdby" VARCHAR(60)`, `"createdon" TIMESTAMP DEFAULT NOW()`,
              `"updateby" VARCHAR(60)`, `"updateon" TIMESTAMP DEFAULT NOW()`
            ]
            const cols = [
              `"${tblName}id" BIGINT DEFAULT nextval('css_recid_seq') PRIMARY KEY`,
              ...dbFields.map(colDef), ...gridCols, ...auditCols
            ].join(', ')
            await adapter.query(`CREATE TABLE IF NOT EXISTS "${tblName}" (${cols})`, [])
              .catch(e => console.warn('[saveschemefromprops] CREATE TABLE', tblName, e.message))
          }
          console.log('[saveschemefromprops] CREATE TABLE', tblName, 'isGrid=', isGrid)

          // ── Grid FK → master table ─────────────────────────────────────────
          if (isGrid && masterTable && masterTable !== tblName) {
            const fkName = `CSS_FK_${tblName}_${masterTable}`.toUpperCase().substring(0, 30)
            const fkTbl  = isOracle ? U(tblName) : `"${tblName}"`
            const fkRef  = isOracle ? U(masterTable) : `"${masterTable}"`
            const fkCol  = isOracle ? `${U(masterTable)}ID` : `"${masterTable}id"`
            const fkCon  = isOracle ? fkName : `"${fkName.toLowerCase()}"`
            await adapter.query(
              `ALTER TABLE ${fkTbl} ADD CONSTRAINT ${fkCon} FOREIGN KEY (${fkCol}) REFERENCES ${fkRef} (${fkCol})`, []
            ).catch(e => console.warn('[saveschemefromprops] FK skipped:', e.message))
          }
        }

        // ── UNIQUE + FK constraints for reference fields (always apply) ──────
        for (const f of dbFields) {
          // UNIQUE constraint
          if (f.allowDuplicate === false && !isGrid) {
            const uqName = `CSS_U_${formName}_${f.name}`.toUpperCase().substring(0, 30)
            const uqTbl  = isOracle ? U(tblName) : `"${tblName}"`
            const uqCol  = isOracle ? U(f.name)  : `"${f.name}"`
            const uqCon  = isOracle ? uqName : `"${uqName.toLowerCase()}"`
            await adapter.query(
              `ALTER TABLE ${uqTbl} ADD CONSTRAINT ${uqCon} UNIQUE (${uqCol})`, []
            ).catch(() => {})
          }
          // FK for reference (Select) fields — column stores FK integer ID
          if (f.isReference && f.sql?.sourceTable) {
            const refTbl  = (f.sql.sourceTable || '').toLowerCase()
            // sourceField = PK column of referenced table (e.g. EXPORTMASID)
            const refPkCol = f.sql.sourceField
              ? (isOracle ? f.sql.sourceField.toUpperCase() : f.sql.sourceField.toLowerCase())
              : (isOracle ? U(refTbl)+'ID' : refTbl+'id')
            const fkName2 = `CSS_FK_${tblName}_${f.name}`.toUpperCase().substring(0, 30)
            const fkTbl2  = isOracle ? U(tblName) : `"${tblName}"`
            const fkRef2  = isOracle ? U(refTbl)  : `"${refTbl}"`
            const fkCol2  = isOracle ? U(f.name)  : `"${f.name}"`
            const fkCon2  = isOracle ? fkName2    : `"${fkName2.toLowerCase()}"`
            await adapter.query(
              `ALTER TABLE ${fkTbl2} ADD CONSTRAINT ${fkCon2} FOREIGN KEY (${fkCol2}) REFERENCES ${fkRef2} (${refPkCol})`, []
            ).catch(e => console.warn('[saveschemefromprops] ref FK skipped:', f.name, '->', refTbl, e.message))
          }
        }
      } catch(te) { console.warn('[saveschemefromprops] table error:', te.message) }
    }

    // 6. csspages - register form as a page
    try {
      const pgCheck = isOracle
        ? await adapter.query(`SELECT name FROM csspages WHERE TRIM(name)=:b1 AND ROWNUM<=1`, [`page${formName}`]).catch(()=>({rows:[]}))
        : await adapter.query(`SELECT name FROM csspages WHERE TRIM(name)=$1 LIMIT 1`, [`page${formName}`]).catch(()=>({rows:[]}))
      if (!pgCheck.rows?.length) {
        const pgOrd = (await adapter.query(isOracle ? `SELECT NVL(MAX(pageord),0)+1 AS ORD FROM csspages` : `SELECT COALESCE(MAX(pageord),0)+1 AS ord FROM csspages`).catch(()=>({rows:[{ORD:1,ord:1}]}))).rows?.[0]
        const pgOrdVal = pgOrd?.ORD ?? pgOrd?.ord ?? 1
        await adapter.query(
          isOracle
            ? `INSERT INTO csspages(name,caption,visible,type,parent,levelno,pageord,createdby,createdon,updateby,updateon,pagetype,pagecat) VALUES(:b1,:b2,'T','p',NULL,:b3,:b4,:b5,SYSDATE,:b5,SYSDATE,'Screen',:b6)`
            : `INSERT INTO csspages(name,caption,visible,type,parent,levelno,pageord,createdby,createdon,updateby,updateon,pagetype,pagecat) VALUES($1,$2,'T','p',NULL,$3,$4,$5,NOW(),$5,NOW(),'Screen',$6)`,
          [`page${formName}`, caption, 1, pgOrdVal, user, formName]
        ).catch(e => console.warn('[saveschemefromprops] csspages:', e.message))
      }
    } catch(pe) { console.warn('[saveschemefromprops] csspages error:', pe.message) }

    return res.json({ success: true, action: exists.rows?.length ? 'updated' : 'created', formName, documentCount, fieldCount, message: `Form "${caption}" saved to "${lable}" (${documentCount} DCs, ${fieldCount} fields)` })
  } catch (err) {
    console.error('[saveschemefromprops]', err.message)
    return res.status(500).json({ success: false, message: err.message })
  }
})

module.exports = router;

/**
 * DELETE /api/v3/app/delete/:lable
 */
router.delete('/delete/:lable', authenticate, async (req, res) => {
  const { lable } = req.params;
  const { user: superUser, password: superPassword } = req.body;
  if (!superUser || !superPassword) return res.status(400).json({ success: false, message: 'Superuser user and password are required.' });

  try {
    if (!fs.existsSync(fname)) return res.status(404).json({ success: false, message: 'databases.json not found.' });
    let dbJson = JSON.parse(fs.readFileSync(fname, 'utf8'));
    const idx = (dbJson.display || []).findIndex(d => d.lable === lable);
    if (idx === -1) return res.status(404).json({ success: false, message: `Application "${lable}" not found.` });

    const display = dbJson.display[idx];
    const conn    = dbJson.database[idx];
    const schemaName = display.user;
    const parts = {};
    (conn.connectString || '').split(' ').forEach(pair => { const [k, v] = pair.split('='); if (k && v) parts[k] = v; });
    const host     = parts.host   || 'localhost';
    const port     = parseInt(parts.port || '5432');
    const database = parts.dbname || 'postgres';
    const steps    = [];
    const dbtype   = (display.dbtype || 'postgres').toLowerCase();

    try {
      if (dbtype === 'oracle') {
        const oracledb = require('oracledb');
        const connStr  = `${host}:${port}/${database}`;
        const oConn    = await oracledb.getConnection({ user: superUser, password: superPassword, connectString: connStr });
        try {
          let sessionRows = [];
          try {
            const sessions = await oConn.execute(`SELECT sid, serial# FROM v$session WHERE username = UPPER(:1)`, [schemaName], { outFormat: oracledb.OUT_FORMAT_ARRAY });
            sessionRows = sessions.rows || [];
          } catch(e) {}
          for (const row of sessionRows) {
            await oConn.execute(`ALTER SYSTEM KILL SESSION '${row[0]},${row[1]}' IMMEDIATE`).catch(() => {});
          }
          await oConn.execute(`DROP USER "${schemaName.toUpperCase()}" CASCADE`);
          steps.push('Oracle user + all objects dropped');
        } finally { await oConn.close(); }

      } else if (dbtype === 'mssql') {
        const sql  = require('mssql');
        const pool = await sql.connect({ server: host, port, database, user: superUser, password: superPassword, options: { trustServerCertificate: true } });
        await pool.request().query(`DROP SCHEMA IF EXISTS [${schemaName}]`);
        await pool.request().query(`IF EXISTS (SELECT * FROM sys.database_principals WHERE name = '${schemaName}') DROP USER [${schemaName}]`);
        steps.push('MSSQL schema + user dropped');
        await pool.close();

      } else {
        const { Pool: PgPool } = require('pg');
        const adminPool   = new PgPool({ host, port, database, user: superUser, password: superPassword, max: 1 });
        const adminClient = await adminPool.connect();
        try {
          await adminClient.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
          steps.push('Schema dropped');
          try {
            await adminClient.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1 AND pid <> pg_backend_pid()`, [schemaName]);
            await adminClient.query(`REVOKE ALL PRIVILEGES ON DATABASE "${database}" FROM "${schemaName}"`).catch(() => {});
            await adminClient.query(`ALTER DEFAULT PRIVILEGES REVOKE ALL ON TABLES FROM "${schemaName}"`).catch(() => {});
            await adminClient.query(`ALTER DEFAULT PRIVILEGES REVOKE ALL ON SEQUENCES FROM "${schemaName}"`).catch(() => {});
            await adminClient.query(`REASSIGN OWNED BY "${schemaName}" TO "${superUser}"`).catch(() => {});
            await adminClient.query(`DROP OWNED BY "${schemaName}"`).catch(() => {});
            await adminClient.query(`DROP ROLE IF EXISTS "${schemaName}"`);
            steps.push('Role dropped');
          } catch (roleErr) { steps.push(`Role drop warn: ${roleErr.message}`); }
        } finally { adminClient.release(); await adminPool.end(); }
      }
    } catch (err) {
      return res.status(500).json({ success: false, message: `DB error: ${err.message}`, steps });
    }

    const filesToDelete = [`${lable}.cssjs`, `${lable}_appprops.json`];
    for (const f of filesToDelete) {
      const fpath = path.join(scriptDir, f);
      if (fs.existsSync(fpath)) { fs.rmSync(fpath); steps.push(`Deleted: Webservicefiles/${f}`); }
    }

    dbJson.display.splice(idx, 1);
    dbJson.database.splice(idx, 1);
    fs.writeFileSync(fname, JSON.stringify(dbJson, null, 3));
    steps.push('Removed from databases.json');

    res.json({ success: true, message: `Application "${lable}" deleted successfully.`, steps });
  } catch (err) {
    console.error('[delete-app]', err);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * PUT /api/v3/app/rename
 */
router.put('/rename', authenticate, (req, res) => {
  const { oldLable, newLable } = req.body;
  if (!oldLable || !newLable) return res.status(400).json({ success: false, message: 'oldLable and newLable are required.' });
  if (oldLable === newLable) return res.status(400).json({ success: false, message: 'New name is the same as the current name.' });
  if (!/^[A-Za-z0-9_\-]+$/.test(newLable)) return res.status(400).json({ success: false, message: 'Name may only contain letters, numbers, hyphens and underscores.' });

  try {
    if (!fs.existsSync(fname)) return res.status(404).json({ success: false, message: 'databases.json not found.' });
    const dbJson = JSON.parse(fs.readFileSync(fname, 'utf8'));
    const idx = (dbJson.display || []).findIndex(d => d.lable === oldLable);
    if (idx === -1) return res.status(404).json({ success: false, message: `Application "${oldLable}" not found.` });
    if (dbJson.display.some((d, i) => i !== idx && d.lable === newLable)) return res.status(409).json({ success: false, message: `Application "${newLable}" already exists.` });

    const steps = [];
    dbJson.display[idx].lable = newLable;
    fs.writeFileSync(fname, JSON.stringify(dbJson, null, 3));
    steps.push(`databases.json updated: "${oldLable}" -> "${newLable}"`);

    for (const suffix of ['.cssjs', '_appprops.json']) {
      const oldFile = path.join(scriptDir, oldLable + suffix);
      const newFile = path.join(scriptDir, newLable + suffix);
      if (fs.existsSync(oldFile)) { fs.renameSync(oldFile, newFile); steps.push(`Renamed: ${oldLable}${suffix} -> ${newLable}${suffix}`); }
    }

    res.json({ success: true, message: `Application renamed to "${newLable}".`, steps });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * POST /api/v3/app/licence/upload
 */
const multer = require('multer');
const os     = require('os');
const { validateLicence } = require('./validateLicence');
const licUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 1 * 1024 * 1024 } });

router.post('/licence/upload', authenticate, licUpload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded.' });
  const tmpPath = req.file.path;
  const licPath = path.join((process.env.APP_ROOT || process.cwd()), 'data', 'licence.json');
  try {
    const raw    = fs.readFileSync(tmpPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('licence.json must be a JSON array.');
    if (fs.existsSync(licPath)) fs.copyFileSync(licPath, licPath + '.bak');
    fs.mkdirSync(path.dirname(licPath), { recursive: true });
    fs.writeFileSync(licPath, raw, 'utf8');
    fs.rmSync(tmpPath, { force: true });
    await validateLicence('Developer');
    await validateLicence('Application');
    const { getLicencefile, isLicenceValid, getLicenceMessage } = require('./validateLicence');
    const strip = ({ databaseType, dbid, parent, appServerIP, ...safe }) => safe;
    res.json({
      success: true, message: 'Licence updated successfully.',
      developer:   { valid: isLicenceValid('Developer'),   message: isLicenceValid('Developer')   ? '' : getLicenceMessage('Developer'),   data: strip(getLicencefile('Developer')   || {}) },
      application: { valid: isLicenceValid('Application'), message: isLicenceValid('Application') ? '' : getLicenceMessage('Application'), data: strip(getLicencefile('Application') || {}) },
    });
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    res.status(400).json({ success: false, message: err.message });
  }
});

/**
 * GET /api/v3/app/licence/status
 */
router.get('/licence/status', authenticate, (req, res) => {
  try {
    const { getLicencefile, isLicenceValid, getLicenceMessage } = require('./validateLicence');
    const strip = ({ databaseType, dbid, parent, appServerIP, ...safe }) => safe;
    res.json({
      developer:   { valid: isLicenceValid('Developer'),   message: getLicenceMessage('Developer'),   data: strip(getLicencefile('Developer')   || {}) },
      application: { valid: isLicenceValid('Application'), message: getLicenceMessage('Application'), data: strip(getLicencefile('Application') || {}) },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});