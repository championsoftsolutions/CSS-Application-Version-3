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
    const apps = Array.isArray(dbData)
      ? dbData.map(d => ({ lable: d.lable, user: d.user, dbtype: d.dbtype || 'postgres' }))
      : Object.keys(dbData).map(k => ({ lable: k, user: dbData[k].user, dbtype: dbData[k].dbtype || 'postgres' }))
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