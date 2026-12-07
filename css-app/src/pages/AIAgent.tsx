import { useState, useRef, useEffect, lazy, Suspense } from 'react'
import toast from 'react-hot-toast'
import { apiInstance } from '../api'
import FormPreview from '../form/FormPreview'
// the cView viewer is large — loaded only when a dashboard preview opens
const CViewPreview = lazy(() => import('./cview').then(m => ({ default: m.CViewPreview })))

interface AIAgentProps { primary?: string; app?: string }

// ── Load admin-configured mappings from server API ────────────────────────────
async function loadAdminMappings(app: string): Promise<{ mappings: any[]; templates: any[] }> {
  try {
    // apiInstance sends the login token — the server needs it (Build Access users only)
    const { data } = await apiInstance.get(`/api/ai/mappings/${app}`)
    return { mappings: data?.mappings || [], templates: data?.templates || [] }
  } catch {
    return { mappings: [], templates: [] }
  }
}

// ── Field SQL lookup map (fallback defaults) ──────────────────────────────────
const FIELD_SQL_MAP: Record<string, { sql: string; sourceField: string; displayField?: string; fields?: string[] }> = {
  company:     { sql: 'select companyid,companyname,companycode from company order by 2', sourceField: 'companyname', fields: ['companyid','companyname','companycode'] },
  branch:      { sql: 'select branchid,branchname,branchcode from branch a,company a1 where a.company=a1.companyid and a1.companyname=:company order by 2', sourceField: 'branchname', fields: ['branchid','branchname','branchcode'] },
  finyear:     { sql: 'select fyid,fyname from finyear order by 2', sourceField: 'fyname', fields: ['fyid','fyname'] },
  party:       { sql: 'select partyid,partyname,partycode from party order by 2', sourceField: 'partyname', fields: ['partyid','partyname','partycode'] },
  supplier:    { sql: 'select supplierid,suppliername,suppliercode from supplier order by 2', sourceField: 'suppliername', fields: ['supplierid','suppliername','suppliercode'] },
  customer:    { sql: 'select customerid,customername,customercode from customer order by 2', sourceField: 'customername', fields: ['customerid','customername','customercode'] },
  item:        { sql: 'select itemid,itemname,itemcode,uom from item order by 2', sourceField: 'itemname', fields: ['itemid','itemname','itemcode','uom'] },
  uom:         { sql: 'select uomid,uomname,uomcode from uom order by 2', sourceField: 'uomname', fields: ['uomid','uomname','uomcode'] },
  taxcode:     { sql: 'select taxcodeid,taxcodename,taxpct from taxcode order by 2', sourceField: 'taxcodename', fields: ['taxcodeid','taxcodename','taxpct'] },
  currency:    { sql: 'select currencyid,currencyname,currencycode from currency order by 2', sourceField: 'currencyname', fields: ['currencyid','currencyname','currencycode'] },
  department:  { sql: 'select deptid,deptname from department order by 2', sourceField: 'deptname', fields: ['deptid','deptname'] },
  category:    { sql: 'select categoryid,categoryname from category order by 2', sourceField: 'categoryname', fields: ['categoryid','categoryname'] },
  warehouse:   { sql: 'select warehouseid,warehousename from warehouse order by 2', sourceField: 'warehousename', fields: ['warehouseid','warehousename'] },
  employee:    { sql: 'select empid,empname,empcode from employee order by 2', sourceField: 'empname', fields: ['empid','empname','empcode'] },
  account:     { sql: 'select accountid,accountname,accountcode from accounts order by 2', sourceField: 'accountname', fields: ['accountid','accountname','accountcode'] },
}

// Check if field name matches admin-configured OR default lookup
const getFieldMapping = (name: string, adminMappings: any[]): any | null => {
  const n = name.toLowerCase().replace(/[_\s]/g,'')
  // Check admin mappings first (higher priority) — exact or suffix match only
  for (const m of adminMappings) {
    const k = (m.key||'').toLowerCase().replace(/[_\s]/g,'')  // normalize key too
    if (n === k || n === k+'name' || n === k+'id' || n === k+'code' || n === k+'no') {
      return m
    }
  }
  // Fallback to default SQL map ONLY if no admin mappings configured at all
  if (adminMappings.length === 0) {
    for (const [key, val] of Object.entries(FIELD_SQL_MAP)) {
      if (n === key || n === key+'name' || n === key+'id' || n === key+'code' || n === key+'no') {
        return { modeofentry:'Select', sql:(val as any).sql, sourceField:(val as any).sourceField, autoselect:false, readonly:false, hidden:false }
      }
    }
  }
  return null
}

// Legacy wrapper - only used when no admin mappings
const getFieldSQL = (name: string): typeof FIELD_SQL_MAP[string] | null => {
  const n = name.toLowerCase().replace(/[_\s]/g,'')
  for (const [key, val] of Object.entries(FIELD_SQL_MAP)) {
    if (n === key || n === key+'name' || n === key+'id' || n === key+'code' || n === key+'no') return val
  }
  return null
}

// ── Prompt parser → Form JSON ─────────────────────────────────────────────────
const parsePromptToForm = (prompt: string, adminMappings: any[] = []) => {
  const NL = String.fromCharCode(10)

  // Extract form name
  const nameMatch = prompt.match(/(?:create\s+)?([A-Za-z][A-Za-z\s]+?)(?:\s+with|\s+form|\s+having|\s+in\s+header|$)/i)
  const rawName = nameMatch ? nameMatch[1].trim() : prompt.split(/\s+/).slice(0,3).join(' ')
  const formCaption = rawName.replace(/\w/g, (c: string) => c.toUpperCase())

  // Short name: abbreviate common words → max 10 chars
  const ABBR: Record<string,string> = {
    'general':'gen', 'purchase':'po', 'order':'ord', 'sales':'sal',
    'invoice':'inv', 'payment':'pay', 'voucher':'vch', 'request':'req',
    'register':'reg', 'master':'mst', 'details':'det', 'summary':'sum',
    'employee':'emp', 'supplier':'sup', 'customer':'cust', 'receipt':'rcpt',
    'delivery':'del', 'transfer':'trn', 'journal':'jnl', 'account':'acc',
    'service':'svc', 'product':'prod', 'material':'mat', 'asset':'ast',
  }
  const words = rawName.toLowerCase().split(/\s+/)
  const shortWords = words.map((w: string) => ABBR[w] || w)
  const formName = shortWords.join('').replace(/[^a-z0-9]/g,'').slice(0, 6)
  const tableName = formName + 'a'
  const tableNameB = formName + 'b'

  // ── Parse sections: header / grid / footer ─────────────────────────────────
  // Split prompt into sections first
  const headerIdx = prompt.search(/\bin\s+[Hh]eader\b|\b[Hh]eader\b/i)
  const gridIdx   = prompt.search(/\bin\s+[Gg]rid\b(?!\s*2)/i)
  const grid2Idx  = prompt.search(/\bin\s+[Gg]rid\s*2\b/i)
  const footerIdx = prompt.search(/\bin\s+[Ff]ooter\b|\b[Ff]ooter\b/i)

  const getSection = (start: number | null, end: number | null) => {
    if (start === null || start < 0) return ''
    const slice = (end !== null && end > 0 && end > start) ? prompt.slice(start, end) : prompt.slice(start)
    const m = slice.match(/(?:in\s+)?(?:[Hh]eader|[Gg]rid\s*2?|[Ff]ooter)\s+([\s\S]+)/i)
    return m ? m[1].trim() : ''
  }

  // Determine section boundaries
  const allIdx = [headerIdx, gridIdx, grid2Idx, footerIdx].filter(i => i >= 0).sort((a,b) => a-b)
  const nextAfter = (idx: number) => allIdx.find(i => i > idx) ?? -1

  const headerSection = getSection(headerIdx, nextAfter(headerIdx))
  const gridSection   = getSection(gridIdx,   nextAfter(gridIdx))
  const grid2Section  = getSection(grid2Idx,  nextAfter(grid2Idx))
  const footerSection = getSection(footerIdx, nextAfter(footerIdx))

  const headerMatch = headerSection ? [null, headerSection] : null
  const gridMatch   = gridSection   ? [null, gridSection]   : null
  const grid2Match  = grid2Section  ? [null, grid2Section]  : null
  const footerMatch = footerSection ? [null, footerSection] : null

  const parseFieldList = (str: string) =>
    str.replace(/\s+and\s*$/i,'').split(/,|\s+and\s+/).map(s => s.trim().replace(/\s+and\s*$/i,'')).filter(s => s.length > 0 && s.length < 50)

  const headerFields = headerMatch ? parseFieldList(headerMatch[1] || '') : []
  const gridFields   = gridMatch   ? parseFieldList(gridMatch[1]   || '') : []
  const grid2Fields  = grid2Match  ? parseFieldList(grid2Match[1]  || '') : []
  const footerFields = footerMatch ? parseFieldList(footerMatch[1] || '') : []

  // If no sections found, try plain "with X,Y,Z" format
  const hasGridOrFooter = headerFields.length > 0 || gridFields.length > 0
  let plainFields: string[] = []
  if (!hasGridOrFooter) {
    const withMatch = prompt.match(/with\s+([^.]+)/i)
    if (withMatch) plainFields = parseFieldList(withMatch[1])
    if (plainFields.length === 0) plainFields = ['Code','Name','Date','Amount','Status','Remarks']
  }

  // Build a field item from name
  let _fid = 0
  const buildItem = (name: string, dc: string, table: string, screen: string) => {
    _fid++
    const fieldName = name.toLowerCase().replace(/\s+/g,'_').replace(/[^a-z0-9_]/g,'')
    const n = name.toLowerCase()
    const isDate    = /date|dt$|day/.test(n) && !/update|create/.test(n)
    const isNumeric = /qty|quantity|amount|amt|price|cost|rate|total|value|balance|tax|disc|pct|percent/.test(n)
    const isText    = /^(remarks|notes|description|narration|address|terms|comment|reason|remark|note)$/.test(n)
    // Check admin mappings first, then default
    const adminMap  = getFieldMapping(name, adminMappings)
    // Use default SQL only when no admin mappings configured
    const sqlLookup = adminMap || (adminMappings.length === 0 ? getFieldSQL(name) : null)
    const isSelect  = adminMap?.modeofentry === 'Select' || (!adminMap && !!sqlLookup)
    const isFill    = adminMap?.modeofentry === 'Fill'
    const isAuto    = adminMap?.modeofentry === 'AutoGenerate'
    const isCalc    = adminMap?.modeofentry === 'Calculation'
    const col       = isText ? 12 : /name|description|desc|party|company|supplier|customer|branch/.test(n) ? 6 : 3
    const sqlParams = sqlLookup ? ((sqlLookup.sql.match(/:[a-z_]+/g) || []).map((p: string, pi: number) => ({
      id: pi + 1, fieldname: p.slice(1), type: 'field'
    }))) : []
    const fkey = 'f_' + String(_fid).padStart(3,'0')
    return {
      id: fkey, name: fieldName,
      type: isDate ? 'date' : isNumeric ? 'number' : isText ? 'textarea' : isSelect ? 'select' : 'text',
      field: {
        key: fkey, id: _fid,
        name: fieldName, caption: adminMap?.caption || name.replace(/\b\w/g, (c: string) => c.toUpperCase()),
        fieldType: isDate ? 'date' : isNumeric ? 'numeric' : 'character',
        fieldWidth: 100, fieldDecimal: isNumeric ? 2 : 0,
        defaultValue: '',
        hidden: adminMap?.hidden || false, readonly: adminMap?.readonly || false, allowEmpty: true, allowDuplicate: true,
        saveControl: true, tableName: table, dcname: dc, tScreen: screen, colWith: col,
        relations: [], relatedFields: [],
        agSourceType: isAuto ? 'Field' : undefined,
        sourceColumn: isAuto ? (adminMap?.sourcecolumn || '') : undefined,
        seqColumn: isAuto ? (adminMap?.seqcolumn || '') : undefined,
        agNumLength: isAuto ? 4 : undefined,
        exprMode: isCalc ? 'expr' : (adminMap?.exp && adminMap.modeofentry === 'Input') ? 'expr' : (adminMap?.sql && !isSelect) ? 'sql' : 'none',
        expression: isCalc ? (adminMap?.exp || '') : (adminMap?.exp && adminMap.modeofentry === 'Input') ? (adminMap.exp || '') : '',
        modeOfEntry: isAuto ? 'AutoGenerate' : isFill ? 'Fill' : (isCalc || (adminMap?.sql && !isSelect)) ? 'Input' : isSelect ? 'Select' : 'Input',
        sql: ((isSelect || adminMap?.sql) && sqlLookup) ? (() => {
          const sqlStr = adminMap?.sql || (sqlLookup as any)?.sql || ''
          // Extract field names from SQL: select f1,f2,f3 from table
          const sqlFields = sqlStr.match(/select\s+([\s\S]+?)\s+from/i)?.[1]
            ?.split(',').map((f: string) => {
              const col = f.trim().split(/\s+/).pop() || ''
              // Remove table alias prefix (e.g. a.partymasid → PARTYMASID)
              return col.includes('.') ? col.split('.').pop()!.toUpperCase() : col.toUpperCase()
            }) || []
          // sourceField: reffield (if reference) > adminMap.sourceField > first SQL field
          const srcField = (adminMap?.reffield || adminMap?.sourceField || (sqlLookup as any)?.sourceField || sqlFields[0] || '').toUpperCase()
          const srcTable = adminMap?.reftable || sqlStr.match(/from\s+(\w+)/i)?.[1] || ''
          return {
            sql: sqlStr,
            sourceField: srcField,
            sourceFieldTSID: '',
            dispalyCaption: '',
            popUpheight: 400,
            popUpwidth: 600,
            sourceTable: srcTable,
            searchFields: [],
            displayField: [],
            fields: sqlFields,
            autoSelect: adminMap?.autoselect || false,
            params: sqlParams,
            autoref: false,
            allowNull: true
          }
        })() : { sql:'', sourceField:'', params:[], fields:[], autoSelect:false, allowNull:true },
        events:{}, status:'none',
        multiLine: isText, wrap: isText,
        liveSearch: false,
        selectMode: isSelect ? 'sql' : 'none',
        isCalculated: isSelect || isCalc || isAuto || !!(adminMap?.exp && adminMap.modeofentry === 'Input'),
        isReference: isSelect ? (adminMap?.isreference || true) : false,
        fillSource: isFill ? (adminMap?.fillsource || '') : undefined,
        fillTarget: isFill ? (adminMap?.filltarget || '') : undefined,
      }
    }
  }

  const hasMultipleDC = gridFields.length > 0 || grid2Fields.length > 0 || headerFields.length > 0

  // ── Build documents ────────────────────────────────────────────────────────
  const docs: any[] = []
  const tables: any[] = [{ tableName, primaryKey: tableName + 'id' }]
  const relations: any[] = []
  let sql = ''

  if (!hasMultipleDC) {
    // Single DC — plain form
    const items = plainFields.map((f: any) => buildItem(f, 'dc1', tableName, formName))
    const groups = [{ id:'g_1', title: formCaption + ' Details', showTitle:true, collapsible:true, type:'group', cols:12, items }]
    docs.push({ id:'dc1', name:'dc1', caption:formCaption, tableName, dcNo:1, noofCol:12, asGrid:false, allowEmpty:false, allowChanges:true, fields:items.map((i:any)=>i.field), groups, dbTriggers:[], events:{} })
    sql = `CREATE TABLE ${tableName} (
  ${tableName}id BIGSERIAL PRIMARY KEY,
${items.map((i:any) => {
      const f = i.field
      if (f.fieldType==='date') return `  ${f.name} DATE`
      if (f.fieldType==='numeric') return `  ${f.name} NUMERIC(14,2) DEFAULT 0`
      if (f.multiLine) return `  ${f.name} TEXT`
      return `  ${f.name} VARCHAR(100)`
    }).join(',' + NL)},
  created_by VARCHAR(100), created_on TIMESTAMPTZ DEFAULT NOW(),
  updated_by VARCHAR(100), updated_on TIMESTAMPTZ DEFAULT NOW()
);`
  } else {
    // Multi DC: header + grid + optional footer
    // DC1 — Header
    const allHeaderF = [...headerFields, ...(footerFields.length === 0 ? [] : [])]
    const headerItems = allHeaderF.map((f: any) => buildItem(f, 'dc1', tableName, formName))
    const dc1Groups = [{ id:'g_header', title:'Header Details', showTitle:true, collapsible:true, type:'group', cols:12, items:headerItems }]
    docs.push({ id:'dc1', name:'dc1', caption:formCaption, tableName, dcNo:1, noofCol:12, asGrid:false, allowEmpty:false, allowChanges:true, fields:headerItems.map((i:any)=>i.field), groups:dc1Groups, dbTriggers:[], events:{} })

    // DC2 — Grid 1 (only if grid fields specified)
    let nextDcNo = 2
    let gridItems: any[] = []
    if (gridFields.length > 0) {
      tables.push({ tableName: tableNameB, primaryKey: tableNameB + 'id' })
      relations.push({ parentDC:'dc1', childDC:'dc2', parentField: tableName+'id', childField: tableName+'id' })
      gridItems = gridFields.map((f: any) => buildItem(f, 'dc2', tableNameB, formName))
      const dc2Groups = [{ id:'g_grid', title:'Line Items', showTitle:true, collapsible:true, type:'group', cols:12, items:gridItems }]
      docs.push({ id:'dc2', name:'dc2', caption:'Line Items', tableName:tableNameB, dcNo:2, noofCol:12, asGrid:true, allowEmpty:true, allowChanges:true, allowNewRow:true, allowDelRow:true, fields:gridItems.map((i:any)=>i.field), groups:dc2Groups, dbTriggers:[], events:{} })
      nextDcNo = 3
    }
    if (grid2Fields.length > 0) {
      const dc3Id = 'dc' + nextDcNo
      const tableNameG2 = formName + 'c'
      tables.push({ tableName: tableNameG2, primaryKey: tableNameG2 + 'id' })
      relations.push({ parentDC:'dc1', childDC:dc3Id, parentField: tableName+'id', childField: tableName+'id' })
      const grid2Items = grid2Fields.map((f: any) => buildItem(f, dc3Id, tableNameG2, formName))
      const dc3GGroups = [{ id:'g_grid2', title:'Grid 2', showTitle:true, collapsible:true, type:'group', cols:12, items:grid2Items }]
      docs.push({ id:dc3Id, name:dc3Id, caption:'Grid 2', tableName:tableNameG2, dcNo:nextDcNo, noofCol:12, asGrid:true, allowEmpty:true, allowChanges:true, allowNewRow:true, allowDelRow:true, fields:grid2Items.map((i:any)=>i.field), groups:dc3GGroups, dbTriggers:[], events:{} })
      nextDcNo++
    }

    // DCx — Footer (if exists)
    const footerDcId = 'dc' + nextDcNo

    // DCx — Footer (if exists)
    if (footerFields.length > 0) {
      const tableNameC = formName + (nextDcNo === 4 ? 'd' : 'c')
      tables.push({ tableName: tableNameC, primaryKey: tableNameC + 'id' })
      relations.push({ parentDC:'dc1', childDC:footerDcId, parentField: tableName+'id', childField: tableName+'id' })
      const footerItems = footerFields.map((f: any) => buildItem(f, footerDcId, tableNameC, formName))
      const footerGroups = [{ id:'g_footer', title:'Footer / Summary', showTitle:true, collapsible:true, type:'group', cols:12, items:footerItems }]
      docs.push({ id:footerDcId, name:footerDcId, caption:'Summary', tableName:tableNameC, dcNo:nextDcNo, noofCol:12, asGrid:false, allowEmpty:true, allowChanges:true, fields:footerItems.map((i:any)=>i.field), groups:footerGroups, dbTriggers:[], events:{} })

      sql = `CREATE TABLE ${tableName} (
  ${tableName}id BIGSERIAL PRIMARY KEY,
${headerItems.map((i:any)=>{const f=i.field;if(f.fieldType==='date')return '  '+f.name+' DATE';if(f.fieldType==='numeric')return '  '+f.name+' NUMERIC(14,2) DEFAULT 0';if(f.multiLine)return '  '+f.name+' TEXT';return '  '+f.name+' VARCHAR(100)'}).join(',' + NL)},
  created_by VARCHAR(100), created_on TIMESTAMPTZ DEFAULT NOW(),
  updated_by VARCHAR(100), updated_on TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE ${tableNameB} (
  ${tableNameB}id BIGSERIAL PRIMARY KEY,
  ${tableName}id BIGINT REFERENCES ${tableName}(${tableName}id) ON DELETE CASCADE,
${gridItems.map((i:any)=>{const f=i.field;if(f.fieldType==='date')return '  '+f.name+' DATE';if(f.fieldType==='numeric')return '  '+f.name+' NUMERIC(14,2) DEFAULT 0';if(f.multiLine)return '  '+f.name+' TEXT';return '  '+f.name+' VARCHAR(100)'}).join(',' + NL)}
);

CREATE TABLE ${tableNameC} (
  ${tableNameC}id BIGSERIAL PRIMARY KEY,
  ${tableName}id BIGINT REFERENCES ${tableName}(${tableName}id) ON DELETE CASCADE,
${footerItems.map((i:any)=>{const f=i.field;if(f.fieldType==='date')return '  '+f.name+' DATE';if(f.fieldType==='numeric')return '  '+f.name+' NUMERIC(14,2) DEFAULT 0';return '  '+f.name+' TEXT'}).join(',' + NL)}
);`
    } else {
      sql = `CREATE TABLE ${tableName} (
  ${tableName}id BIGSERIAL PRIMARY KEY,
${headerItems.map((i:any)=>{const f=i.field;if(f.fieldType==='date')return '  '+f.name+' DATE';if(f.fieldType==='numeric')return '  '+f.name+' NUMERIC(14,2) DEFAULT 0';return '  '+f.name+' VARCHAR(100)'}).join(',' + NL)},
  created_by VARCHAR(100), created_on TIMESTAMPTZ DEFAULT NOW(),
  updated_by VARCHAR(100), updated_on TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE ${tableNameB} (
  ${tableNameB}id BIGSERIAL PRIMARY KEY,
  ${tableName}id BIGINT REFERENCES ${tableName}(${tableName}id) ON DELETE CASCADE,
${gridItems.map((i:any)=>{const f=i.field;if(f.fieldType==='date')return '  '+f.name+' DATE';if(f.fieldType==='numeric')return '  '+f.name+' NUMERIC(14,2) DEFAULT 0';return '  '+f.name+' VARCHAR(100)'}).join(',' + NL)}
);`
    }
  }

  const fieldNames = [...headerFields, ...gridFields, ...grid2Fields, ...footerFields, ...plainFields]

  const form = {
    name: formName, caption: formCaption, version:'1.7.0', layout:'default', viewMode:'form',
    tables, relations,
    buttons:{ showNew:true, showSave:true, showDelete:true, showSearch:true, showListView:true },
    action:[], sdPost:[], sdMap:[], fillData:[], dcfillData:[], variables:[], prints:[], events:{},
    documents: docs
  }

  return { form, sql, formCaption, fieldNames }
}

// Report SQL generator
const parsePromptToReport = (prompt: string) => {
  const p = prompt.toLowerCase()
  let sql = '-- Report SQL\nSELECT\n'
  let from = 'your_table'
  let caption = 'Report'

  if (/sales/.test(p)) {
    caption = 'Sales Report'
    sql = `-- Sales Summary Report\nSELECT\n  customer_name,\n  product_name,\n  SUM(quantity) AS total_qty,\n  SUM(amount) AS total_amount\nFROM sales_detail\nWHERE sale_date BETWEEN :from_date AND :to_date\nGROUP BY customer_name, product_name\nORDER BY total_amount DESC;`
  } else if (/stock|inventory/.test(p)) {
    caption = 'Stock Ledger'
    sql = `-- Stock Ledger Report\nSELECT\n  item_code, item_name, uom,\n  SUM(CASE WHEN type='IN' THEN qty ELSE 0 END) AS receipts,\n  SUM(CASE WHEN type='OUT' THEN qty ELSE 0 END) AS issues,\n  SUM(CASE WHEN type='IN' THEN qty ELSE -qty END) AS closing_qty\nFROM stock_ledger\nWHERE txn_date BETWEEN :from_date AND :to_date\nGROUP BY item_code, item_name, uom\nORDER BY item_code;`
  } else if (/receivable|outstanding|aged/.test(p)) {
    caption = 'Aged Receivables'
    sql = `-- Aged Receivables Report\nSELECT\n  customer_name,\n  SUM(CASE WHEN CURRENT_DATE - invoice_date <= 30 THEN balance ELSE 0 END) AS "0-30 Days",\n  SUM(CASE WHEN CURRENT_DATE - invoice_date BETWEEN 31 AND 60 THEN balance ELSE 0 END) AS "31-60 Days",\n  SUM(CASE WHEN CURRENT_DATE - invoice_date > 60 THEN balance ELSE 0 END) AS "60+ Days",\n  SUM(balance) AS total\nFROM ar_invoices WHERE status != 'PAID'\nGROUP BY customer_name ORDER BY total DESC;`
  } else if (/purchase/.test(p)) {
    caption = 'Purchase Report'
    sql = `-- Purchase Summary Report\nSELECT\n  supplier_name,\n  COUNT(*) AS po_count,\n  SUM(total_amount) AS total_purchase\nFROM purchase_orders\nWHERE po_date BETWEEN :from_date AND :to_date\nGROUP BY supplier_name\nORDER BY total_purchase DESC;`
  } else {
    // Extract table name from prompt
    const tMatch = prompt.match(/from\s+(\w+)/i)
    from = tMatch ? tMatch[1] : 'your_table'
    const colMatch = prompt.match(/(?:show|with|columns?:?|fields?:?)\s+([^.]+)/i)
    const cols = colMatch ? colMatch[1].split(/,|and/).map(s => s.trim().replace(/\s+/g,'_').toLowerCase()).slice(0,6) : ['id', 'name', 'amount', 'date', 'status']
    sql = `-- ${caption}\nSELECT\n${cols.map(c => `  ${c}`).join(',\n')}\nFROM ${from}\nWHERE created_on BETWEEN :from_date AND :to_date\nORDER BY created_on DESC;`
  }
  return { sql, caption }
}

// ── Design Panel ─────────────────────────────────────────────────────────────
// ── Design Mode — Foamily-style Left Tree with drag/drop ──────────────────────
function DesignPanelLeft({ form, sel, onSel, onFieldSel, onDcSel, onUpdate, adminMappings, onFormSel }: {
  form: any; sel: any; adminMappings: any[]
  onSel: (s: any) => void
  onFieldSel: (dcName: string, fieldName: string) => void
  onDcSel: (dcName: string) => void
  onUpdate: (f: any) => void
  onFormSel: () => void
}) {
  const docs: any[] = form?.documents ?? []
  const [dragOver, setDragOver] = useState<{dcName:string;idx:number}|null>(null)
  const [addingField, setAddingField] = useState<string|null>(null)
  const [addMode, setAddMode] = useState<'manual'|'key'>('manual')
  const [newFieldName, setNewFieldName] = useState('')
  const [selKey, setSelKey] = useState('')
  const [selGroup, setSelGroup] = useState<string>('')  // target group id for add

  const treeItem = (active: boolean, indent: number = 0): any => ({
    display:'flex', alignItems:'center', gap:6, padding:'5px 8px', paddingLeft: 8 + indent*16,
    cursor:'pointer', borderRadius:4, marginBottom:2,
    background: active ? '#eff6ff' : 'transparent',
    color: active ? '#1d4ed8' : '#374151',
    fontSize: indent > 0 ? 11 : 12,
    fontWeight: active ? 600 : 400,
    border: active ? '1px solid #bfdbfe' : '1px solid transparent'
  })

  const onDragStart = (e: any, dcName: string, idx: number) => {
    e.dataTransfer.setData('text/plain', JSON.stringify({ dcName, idx }))
    e.dataTransfer.effectAllowed = 'move'
  }

  const onDrop = (e: any, dcName: string, dropIdx: number) => {
    e.preventDefault()
    setDragOver(null)
    try {
      const { dcName: fromDc, idx: fromIdx } = JSON.parse(e.dataTransfer.getData('text/plain'))
      if (fromDc !== dcName) return  // cross-DC drag not supported yet
      if (fromIdx === dropIdx) return
      const newForm = JSON.parse(JSON.stringify(form))
      const dc = newForm.documents?.find((d:any) => d.name === dcName)
      if (!dc) return
      // Reorder fields array
      const fields = [...(dc.fields ?? [])]
      const [moved] = fields.splice(fromIdx, 1)
      fields.splice(dropIdx, 0, moved)
      dc.fields = fields
      // Reorder groups items too
      dc.groups?.forEach((g:any) => {
        const items = [...(g.items ?? [])]
        const fi = items.findIndex((it:any) => it.field?.name === moved.name || it.name === moved.name)
        const ti = dropIdx < fromIdx ? dropIdx : dropIdx
        if (fi >= 0) {
          const [movedItem] = items.splice(fi, 1)
          items.splice(ti, 0, movedItem)
          g.items = items
        }
      })
      onUpdate(newForm)
    } catch {}
  }

  const addField = (dcName: string, keyOverride?: string) => {
    const isKey = addMode === 'key'
    const resolvedKey = keyOverride ?? selKey
    const keyMap = isKey ? adminMappings.find((m:any) => m.key === resolvedKey) : null
    const rawName = isKey ? (newFieldName.trim() || resolvedKey) : newFieldName.trim()
    if (!rawName) return
    const fname = rawName.toLowerCase().replace(/\s+/g,'_').replace(/[^a-z0-9_]/g,'')
    const caption = (isKey ? keyMap?.caption : null) || rawName.replace(/_/g,' ').replace(/\b\w/g,(c:string)=>c.toUpperCase())

    const newForm = JSON.parse(JSON.stringify(form))

    // Check duplicate across ALL DCs
    const allFieldNames = (newForm.documents ?? []).flatMap((d:any) => (d.fields ?? []).map((f:any) => f.name))
    if (allFieldNames.includes(fname)) {
      alert(`Field "${fname}" already exists in this form`)
      return
    }
    const dc = newForm.documents?.find((d:any) => d.name === dcName)
    if (!dc) return
    const newId = Date.now()
    const fkey = 'f_' + String(newId).slice(-6)
    const isSelect = keyMap?.modeofentry === 'Select'
    const sqlStr = keyMap?.sql || ''
    const sqlFields = sqlStr ? sqlStr.match(/select\s+([\s\S]+?)\s+from/i)?.[1]?.split(',').map((f:string)=>f.trim().split(/\s+/).pop()?.toUpperCase()||'') || [] : []
    const newField: any = {
      key: fkey, id: newId, name: fname, caption,
      fieldType: 'character', fieldWidth:100, fieldDecimal:0,
      modeOfEntry: keyMap?.modeofentry || 'Input',
      defaultValue: '', hidden: keyMap?.hidden||false, readonly: keyMap?.readonly||false,
      allowEmpty:true, allowDuplicate:true, saveControl:true,
      tableName: dc.tableName, dcname: dc.id||dc.name, tScreen: form.name,
      colWith:3, relations:[], relatedFields:[],
      sql: isSelect ? { sql:sqlStr, sourceField:(keyMap?.reffield||sqlFields[0]||'').toUpperCase(), sourceTable:keyMap?.reftable||'', params:(sqlStr.match(/:[a-z_]+/g)||[]).map((p:string,pi:number)=>({id:pi+1,fieldname:p.slice(1),type:'field'})), fields:sqlFields, autoSelect:keyMap?.autoselect||false, allowNull:true, searchFields:[], displayField:[] } : {sql:'',sourceField:'',params:[],fields:[],autoSelect:false,allowNull:true},
      events:{}, status:'none',
      exprMode: keyMap?.exp ? 'expr' : 'none',
      expression: keyMap?.exp || '',
      isCalculated: isSelect, isReference: isSelect,
      selectMode: isSelect ? 'sql' : 'none',
    }
    dc.fields = [...(dc.fields ?? []), newField]
    // Ensure group exists
    if (!dc.groups || dc.groups.length === 0) {
      dc.groups = [{ id:'g_1', title: dc.caption || 'Details', showTitle:true, collapsible:true, type:'group', cols:12, items:[] }]
    }
    // Add to selected group or first group
    const grp = selGroup ? dc.groups.find((g:any) => g.id === selGroup) : dc.groups[0]
    const targetGrp = grp || dc.groups[0]
    if (targetGrp) targetGrp.items = [...(targetGrp.items ?? []), { id: fkey, name: fname, type: isSelect?'select':'text', field: newField }]
    onUpdate(newForm)
    setNewFieldName(''); setSelKey(''); setAddingField(null)
    onFieldSel(dcName, fname)
  }

  const deleteField = (dcName: string, fieldName: string) => {
    if (!confirm(`Delete field "${fieldName}"?`)) return
    const newForm = JSON.parse(JSON.stringify(form))
    const dc = newForm.documents?.find((d:any) => d.name === dcName)
    if (!dc) return
    dc.fields = (dc.fields ?? []).filter((f:any) => f.name !== fieldName)
    dc.groups?.forEach((g:any) => {
      g.items = (g.items ?? []).filter((it:any) => it.name !== fieldName && it.field?.name !== fieldName)
    })
    onUpdate(newForm)
    if (sel?.type === 'field' && sel.fieldName === fieldName) onSel(null)
  }

  const deleteDc = (dcName: string) => {
    if ((form?.documents ?? []).length <= 1) { alert('Cannot delete the only DC'); return }
    if (!confirm(`Delete DC "${dcName}" and all its fields?`)) return
    const newForm = JSON.parse(JSON.stringify(form))
    newForm.documents = newForm.documents.filter((d:any) => d.name !== dcName)
    onUpdate(newForm)
    if (sel?.dcName === dcName) onSel(null)
  }

  const startAdd = (dcName: string, groupId?: string) => {
    const dc = docs.find((d:any) => d.name === dcName)
    setAddingField(dcName); setAddMode('manual'); setNewFieldName(''); setSelKey('')
    setSelGroup(groupId || dc?.groups?.[0]?.id || '')
  }

  return (
    <div style={{ width:210, flexShrink:0, background:'#fafafa', display:'flex', flexDirection:'column', overflowY:'auto' }}>
      <div style={{ padding:'8px 12px', borderBottom:'1px solid #e5e7eb', fontWeight:700, fontSize:11, color:'#374151', background:'#f3f4f6', textTransform:'uppercase' as const, letterSpacing:'0.05em' }}>
        Structure
      </div>
      <div style={{ padding:6, flex:1, overflowY:'auto' }}>
        {/* Form root */}
        <div onClick={()=>{ onSel({type:'form'}); onFormSel() }} style={treeItem(sel?.type==='form')}>
          <span>📋</span> <span>{form?.caption||'Form'}</span>
        </div>

        {/* DCs */}
        {docs.map((dc:any)=>(
          <div key={dc.name}>
            {/* DC header */}
            <div style={{ display:'flex', alignItems:'center' }}>
              <div onClick={()=>onDcSel(dc.name)} style={{ ...treeItem(sel?.type==='dc'&&sel.dcName===dc.name, 1), flex:1 }}>
                <span>{dc.asGrid?'☰':'▤'}</span> <span>{dc.caption||dc.name}</span>
              </div>
              <button onClick={()=>startAdd(dc.name)}
                title='Add field' style={{ border:'none', background:'none', cursor:'pointer', color:'#9ca3af', fontSize:14, padding:'0 4px', lineHeight:1 }}>+</button>
              <button onClick={()=>deleteDc(dc.name)}
                title='Delete DC' style={{ border:'none', background:'none', cursor:'pointer', color:'#fca5a5', fontSize:12, padding:'0 4px', lineHeight:1 }}>🗑</button>
            </div>

            {/* Add field panel */}
            {addingField===dc.name && (
              <div style={{ paddingLeft:16, paddingRight:6, marginBottom:6 }}>
                {/* Target group indicator */}
                {!dc.asGrid && selGroup && (
                  <div style={{ fontSize:9, color:'#6b7280', marginBottom:4 }}>
                    Adding to: <b>{dc.groups?.find((g:any)=>g.id===selGroup)?.title||selGroup}</b>
                  </div>
                )}
                {/* Mode toggle */}
                <div style={{ display:'flex', gap:4, marginBottom:6 }}>
                  {(['manual','key'] as const).map(m=>(
                    <button key={m} onClick={()=>setAddMode(m)}
                      style={{ flex:1, border:`1px solid ${addMode===m?'#3b82f6':'#e5e7eb'}`, borderRadius:4, padding:'3px 0', fontSize:10, fontWeight:600, cursor:'pointer', background: addMode===m?'#eff6ff':'#fff', color: addMode===m?'#1d4ed8':'#6b7280', fontFamily:'inherit' }}>
                      {m==='manual'?'✏ Manual':'🗂 Key List'}
                    </button>
                  ))}
                </div>
                {addMode==='manual' && (
                  <div style={{ display:'flex', gap:4 }}>
                    <input autoFocus value={newFieldName} onChange={(e:any)=>setNewFieldName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g,''))}
                      onKeyDown={(e:any)=>{ if(e.key==='Enter') addField(dc.name); if(e.key==='Escape') setAddingField(null) }}
                      placeholder='field name' style={{ flex:1, padding:'3px 6px', border:'1px solid #93c5fd', borderRadius:4, fontSize:11, fontFamily:'monospace', outline:'none' }} />
                    <button onClick={()=>addField(dc.name)} style={{ border:'none', background:'#1d4ed8', color:'#fff', borderRadius:4, padding:'2px 8px', fontSize:11, cursor:'pointer' }}>✓</button>
                    <button onClick={()=>setAddingField(null)} style={{ border:'1px solid #e5e7eb', background:'#fff', borderRadius:4, padding:'2px 6px', fontSize:11, cursor:'pointer' }}>✕</button>
                  </div>
                )}
                {addMode==='key' && (
                  <div>
                    {adminMappings.length===0 ? (
                      <div style={{ fontSize:10, color:'#9ca3af', padding:'4px 0' }}>No mappings in css-admin</div>
                    ) : selKey ? (
                      // Step 2: confirm/change name
                      <div style={{ display:'flex', flexDirection:'column', gap:4 }}>
                        <div style={{ fontSize:10, color:'#6b7280', marginBottom:2 }}>Field Name (editable):</div>
                        <input autoFocus value={newFieldName} onChange={(e:any)=>setNewFieldName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g,''))}
                          onKeyDown={(e:any)=>{ if(e.key==='Enter') addField(dc.name, selKey); if(e.key==='Escape'){ setSelKey(''); setNewFieldName('') } }}
                          style={{ padding:'4px 6px', border:'1px solid #93c5fd', borderRadius:4, fontSize:11, fontFamily:'monospace', outline:'none' }} />
                        <div style={{ display:'flex', gap:4 }}>
                          <button onClick={()=>addField(dc.name, selKey)} style={{ flex:1, border:'none', background:'#1d4ed8', color:'#fff', borderRadius:4, padding:'4px', fontSize:11, cursor:'pointer', fontFamily:'inherit' }}>✓ Add</button>
                          <button onClick={()=>{ setSelKey(''); setNewFieldName('') }} style={{ border:'1px solid #e5e7eb', background:'#fff', borderRadius:4, padding:'4px 8px', fontSize:11, cursor:'pointer' }}>← Back</button>
                        </div>
                      </div>
                    ) : (
                      // Step 1: pick key
                      <div style={{ display:'flex', flexDirection:'column', gap:3, maxHeight:150, overflowY:'auto' }}>
                        {adminMappings.map((m:any)=>(
                          <div key={m.key} onClick={()=>{ setSelKey(m.key); setNewFieldName(m.key) }}
                            style={{ display:'flex', alignItems:'center', gap:6, padding:'4px 6px', borderRadius:4, cursor:'pointer', background:'#fff', border:'1px solid #e5e7eb', fontSize:11 }}>
                            <span style={{ fontWeight:600, color:'#374151' }}>{m.caption||m.key}</span>
                            <span style={{ color:'#9ca3af', fontSize:10, marginLeft:'auto' }}>{m.modeofentry}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    <button onClick={()=>setAddingField(null)} style={{ marginTop:4, border:'1px solid #e5e7eb', background:'#fff', borderRadius:4, padding:'2px 8px', fontSize:11, cursor:'pointer', width:'100%', fontFamily:'inherit' }}>✕ Cancel</button>
                  </div>
                )}
              </div>
            )}

            {/* Fields/Groups — asGrid=false shows groups, asGrid=true shows fields directly */}
            {dc.asGrid ? (
              // Grid DC: fields directly
              dc.fields?.map((f:any, fi:number)=>(
                <div key={f.name}
                  draggable
                  onDragStart={(e:any)=>onDragStart(e, dc.name, fi)}
                  onDragOver={(e:any)=>{ e.preventDefault(); setDragOver({dcName:dc.name,idx:fi}) }}
                  onDragLeave={()=>setDragOver(null)}
                  onDrop={(e:any)=>onDrop(e, dc.name, fi)}
                  onClick={()=>onFieldSel(dc.name, f.name)}
                  style={{
                    ...treeItem(sel?.type==='field'&&sel.dcName===dc.name&&sel.fieldName===f.name, 2),
                    borderTop: (dragOver?.dcName===dc.name&&dragOver?.idx===fi) ? '2px solid #3b82f6' : '2px solid transparent',
                    userSelect:'none' as const,
                  }}>
                  <span style={{ color:'#d1d5db', cursor:'grab', fontSize:10 }}>⠿</span>
                  <span style={{ color:'#9ca3af', fontSize:9 }}>⊟</span>
                  <span style={{ flex:1, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' as const }}>{f.caption||f.name}</span>
                  <button onClick={(e:any)=>{ e.stopPropagation(); deleteField(dc.name, f.name) }}
                    style={{ border:'none', background:'none', cursor:'pointer', color:'#fca5a5', fontSize:10, padding:'0 2px', opacity:0, lineHeight:1 }}
                    onMouseEnter={(e:any)=>e.currentTarget.style.opacity='1'}
                    onMouseLeave={(e:any)=>e.currentTarget.style.opacity='0'}>🗑</button>
                </div>
              ))
            ) : (
              // Header DC: groups → fields inside
              (dc.groups||[]).map((grp:any) => {
                const grpFields: any[] = (grp.items||[]).map((it:any) =>
                  dc.fields?.find((f:any) => f.name === it.name || String(f.key) === String(it.id))
                ).filter(Boolean)
                return (
                  <div key={grp.id}>
                    {/* Group row */}
                    <div style={{ display:'flex', alignItems:'center', paddingLeft:24, marginBottom:2 }}>
                      <div style={{ flex:1, fontSize:10, fontWeight:700, color:'#6b7280', padding:'3px 4px', textTransform:'uppercase' as const, letterSpacing:'0.04em', cursor:'default' }}>
                        ▸ {grp.title||grp.id}
                      </div>
                      <button onClick={()=>startAdd(dc.name, grp.id)}
                        title={`Add field to ${grp.title}`}
                        style={{ border:'none', background:'none', cursor:'pointer', color:'#9ca3af', fontSize:12, padding:'0 4px', lineHeight:1 }}>+</button>
                    </div>
                    {/* Fields in this group */}
                    {grpFields.map((f:any, fi:number) => {
                      const absIdx = dc.fields?.findIndex((x:any) => x.name === f.name) ?? fi
                      return (
                        <div key={f.name}
                          draggable
                          onDragStart={(e:any)=>onDragStart(e, dc.name, absIdx)}
                          onDragOver={(e:any)=>{ e.preventDefault(); setDragOver({dcName:dc.name,idx:absIdx}) }}
                          onDragLeave={()=>setDragOver(null)}
                          onDrop={(e:any)=>onDrop(e, dc.name, absIdx)}
                          onClick={()=>onFieldSel(dc.name, f.name)}
                          style={{
                            ...treeItem(sel?.type==='field'&&sel.dcName===dc.name&&sel.fieldName===f.name, 3),
                            borderTop: (dragOver?.dcName===dc.name&&dragOver?.idx===absIdx) ? '2px solid #3b82f6' : '2px solid transparent',
                            userSelect:'none' as const,
                          }}>
                          <span style={{ color:'#d1d5db', cursor:'grab', fontSize:10 }}>⠿</span>
                          <span style={{ color:'#9ca3af', fontSize:9 }}>⊟</span>
                          <span style={{ flex:1, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' as const }}>{f.caption||f.name}</span>
                          <button onClick={(e:any)=>{ e.stopPropagation(); deleteField(dc.name, f.name) }}
                            style={{ border:'none', background:'none', cursor:'pointer', color:'#fca5a5', fontSize:10, padding:'0 2px', opacity:0, lineHeight:1 }}
                            onMouseEnter={(e:any)=>e.currentTarget.style.opacity='1'}
                            onMouseLeave={(e:any)=>e.currentTarget.style.opacity='0'}>🗑</button>
                        </div>
                      )
                    })}
                  </div>
                )
              })
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Group Manager (for asGrid=false DCs) ─────────────────────────────────────
function GroupManager({ dcName, form, onUpdate, primary }: { dcName: string; form: any; onUpdate: (f: any) => void; primary: string }) {
  const [adding, setAdding] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [editId, setEditId] = useState<string|null>(null)
  const [editTitle, setEditTitle] = useState('')

  const dc = form?.documents?.find((d:any) => d.name === dcName)
  const groups: any[] = dc?.groups ?? []

  const [editCols, setEditCols] = useState<number>(12)
  const [editShowTitle, setEditShowTitle] = useState<boolean>(true)

  const addGroup = () => {
    if (!newTitle.trim()) return
    const newForm = JSON.parse(JSON.stringify(form))
    const d = newForm.documents?.find((x:any) => x.name === dcName)
    if (!d) return
    const gid = 'g_' + Date.now().toString().slice(-6)
    d.groups = [...(d.groups ?? []), { id: gid, title: newTitle.trim(), showTitle: true, collapsible: true, type: 'group', cols: 12, items: [] }]
    onUpdate(newForm)
    setNewTitle(''); setAdding(false)
  }

  const renameGroup = (gid: string) => {
    if (!editTitle.trim()) return
    const newForm = JSON.parse(JSON.stringify(form))
    const d = newForm.documents?.find((x:any) => x.name === dcName)
    const g = d?.groups?.find((x:any) => x.id === gid)
    if (g) { g.title = editTitle.trim(); g.cols = editCols; g.showTitle = editShowTitle }
    onUpdate(newForm)
    setEditId(null)
  }

  const deleteGroup = (gid: string) => {
    if (groups.length <= 1) { alert('At least one group required'); return }
    const newForm = JSON.parse(JSON.stringify(form))
    const d = newForm.documents?.find((x:any) => x.name === dcName)
    // Move items to first group before deleting
    const delGrp = d?.groups?.find((x:any) => x.id === gid)
    const firstGrp = d?.groups?.find((x:any) => x.id !== gid)
    if (delGrp && firstGrp) firstGrp.items = [...(firstGrp.items ?? []), ...(delGrp.items ?? [])]
    if (d) d.groups = d.groups.filter((x:any) => x.id !== gid)
    onUpdate(newForm)
  }

  const inp: any = { padding:'4px 7px', border:'1px solid #d1d5db', borderRadius:4, fontSize:11, fontFamily:'inherit', width:'100%', boxSizing:'border-box', background:'#fff', color:'#111' }

  return (
    <div style={{ marginBottom:14 }}>
      <div style={{ fontSize:11, fontWeight:700, color:'#6b7280', textTransform:'uppercase' as const, letterSpacing:'0.04em', marginBottom:6, display:'flex', alignItems:'center', justifyContent:'space-between' }}>
        Groups
        <button onClick={()=>{ setAdding(true); setNewTitle('') }}
          style={{ border:'none', background:primary, color:'#fff', borderRadius:4, padding:'2px 8px', fontSize:10, cursor:'pointer', fontFamily:'inherit' }}>+ Add</button>
      </div>

      {/* Existing groups */}
      {groups.map((g:any) => (
        <div key={g.id} style={{ background:'#f9fafb', border:'1px solid #e5e7eb', borderRadius:5, padding:'6px 8px', marginBottom:5 }}>
          {editId === g.id ? (
            <div style={{ display:'flex', flexDirection:'column', gap:4 }}>
              <input autoFocus value={editTitle} onChange={(e:any)=>setEditTitle(e.target.value)}
                onKeyDown={(e:any)=>{ if(e.key==='Enter') renameGroup(g.id); if(e.key==='Escape') setEditId(null) }}
                placeholder='group title' style={inp} />
              <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                <label style={{ fontSize:10, color:'#6b7280', whiteSpace:'nowrap' as const }}>Columns:</label>
                <select value={editCols} onChange={(e:any)=>setEditCols(Number(e.target.value))} style={{ ...inp, marginBottom:0, flex:1 }}>
                  {[4,6,8,12].map(n=><option key={n} value={n}>{n}</option>)}
                </select>
              </div>
              <div style={{ display:'flex', alignItems:'center', gap:8, padding:'4px 0' }}>
                <input type='checkbox' id='showTitleChk' checked={editShowTitle} onChange={(e:any)=>setEditShowTitle(e.target.checked)} style={{ cursor:'pointer', width:14, height:14 }} />
                <label htmlFor='showTitleChk' style={{ fontSize:11, color:'#374151', cursor:'pointer', userSelect:'none' as const, flex:1 }}>
                  Show Group Title in Preview
                </label>
                <span style={{ fontSize:10, fontWeight:600, color: editShowTitle ? '#16a34a' : '#9ca3af', background: editShowTitle ? '#f0fdf4' : '#f3f4f6', padding:'1px 6px', borderRadius:10 }}>
                  {editShowTitle ? 'ON' : 'OFF'}
                </span>
              </div>
              <div style={{ display:'flex', gap:4 }}>
                <button onClick={()=>renameGroup(g.id)} style={{ flex:1, border:'none', background:'#16a34a', color:'#fff', borderRadius:4, padding:'3px 7px', fontSize:11, cursor:'pointer' }}>✓ Save</button>
                <button onClick={()=>setEditId(null)} style={{ border:'1px solid #e5e7eb', background:'#fff', borderRadius:4, padding:'3px 5px', fontSize:11, cursor:'pointer' }}>✕</button>
              </div>
            </div>
          ) : (
            <div style={{ display:'flex', alignItems:'center', gap:6 }}>
              <span style={{ flex:1, fontSize:11, fontWeight:600, color:'#374151', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' as const }}>{g.title || g.id}</span>
              <span style={{ fontSize:9, fontWeight:600, color: g.showTitle!==false?'#16a34a':'#9ca3af', background: g.showTitle!==false?'#f0fdf4':'#f3f4f6', padding:'1px 5px', borderRadius:8 }}>
                {g.showTitle!==false?'Title ON':'Title OFF'}
              </span>
              <span style={{ fontSize:10, color:'#9ca3af' }}>{g.cols||12}col</span>
              <button onClick={()=>{ setEditId(g.id); setEditTitle(g.title||''); setEditCols(g.cols||12); setEditShowTitle(g.showTitle!==false) }}
                style={{ border:'none', background:'none', cursor:'pointer', color:'#9ca3af', fontSize:11, padding:'1px 4px' }}>✏</button>
              <button onClick={()=>deleteGroup(g.id)}
                style={{ border:'none', background:'none', cursor:'pointer', color:'#ef4444', fontSize:11, padding:'1px 4px' }}>🗑</button>
            </div>
          )}
        </div>
      ))}

      {/* Add group input */}
      {adding && (
        <div style={{ display:'flex', gap:4, marginTop:4 }}>
          <input autoFocus value={newTitle} onChange={(e:any)=>setNewTitle(e.target.value)}
            onKeyDown={(e:any)=>{ if(e.key==='Enter') addGroup(); if(e.key==='Escape') setAdding(false) }}
            placeholder='group title' style={inp} />
          <button onClick={addGroup} style={{ border:'none', background:primary, color:'#fff', borderRadius:4, padding:'2px 8px', fontSize:11, cursor:'pointer' }}>✓</button>
          <button onClick={()=>setAdding(false)} style={{ border:'1px solid #e5e7eb', background:'#fff', borderRadius:4, padding:'2px 5px', fontSize:11, cursor:'pointer' }}>✕</button>
        </div>
      )}
    </div>
  )
}

// ── Design Mode — Foamily-style Right Props ───────────────────────────────────
function DesignPanelRight({ sel, patch, setPatch, form, onUpdate, primary }: {
  sel: any; patch: Record<string,any>; setPatch: (p: any) => void
  form: any; onUpdate: (f: any) => void; primary: string
}) {
  const inp: any = { padding:'5px 8px', border:'1px solid #d1d5db', borderRadius:4, fontSize:12, fontFamily:'inherit', width:'100%', boxSizing:'border-box', background:'#fff', color:'#111' }
  const lbl = (text: string) => <label style={{ fontSize:11, fontWeight:600, color:'#6b7280', display:'block', marginBottom:3, textTransform:'uppercase' as const, letterSpacing:'0.04em' }}>{text}</label>
  const row = (children: any) => <div style={{ marginBottom:14 }}>{children}</div>

  const apply = () => {
    if (!sel) return
    const newForm = JSON.parse(JSON.stringify(form))
    if (sel.type === 'form') {
      Object.assign(newForm, patch)
    } else if (sel.type === 'dc') {
      const d = newForm.documents?.find((x:any)=>x.name===sel.dcName)
      if (d) Object.assign(d, patch)
    } else if (sel.type === 'field') {
      const d = newForm.documents?.find((x:any)=>x.name===sel.dcName)
      if (d) {
        const fi = d.fields?.findIndex((x:any)=>x.name===sel.fieldName)
        if (fi>=0) {
          const { sqlStr, ...rest } = patch
          Object.assign(d.fields[fi], rest)
          if (sqlStr !== undefined && d.fields[fi].sql) d.fields[fi].sql.sql = sqlStr
        }
        d.groups?.forEach((g:any)=>g.items?.forEach((it:any)=>{
          if (it.field?.name===sel.fieldName) {
            const { sqlStr: _s, ...rest } = patch
            Object.assign(it.field, rest)
            if (_s !== undefined && it.field.sql) it.field.sql.sql = _s
          }
        }))
      }
    }
    onUpdate(newForm)
  }

  return (
    <div style={{ width:260, flexShrink:0, background:'#fff', display:'flex', flexDirection:'column', overflowY:'auto' }}>
      <div style={{ padding:'8px 14px', borderBottom:'1px solid #e5e7eb', fontWeight:700, fontSize:11, color:'#374151', background:'#f3f4f6', textTransform:'uppercase', letterSpacing:'0.05em' }}>
        Property Settings
      </div>
      {!sel ? (
        <div style={{ padding:20, color:'#9ca3af', fontSize:12, textAlign:'center', marginTop:30 }}>
          ← Select a component to edit
        </div>
      ) : (
        <div style={{ padding:14, flex:1, overflowY:'auto' }}>
          {/* breadcrumb */}
          <div style={{ fontSize:10, color:'#9ca3af', marginBottom:14, fontWeight:600, letterSpacing:'0.04em' }}>
            {sel.type==='form'?'FORM':sel.type==='dc'?`FORM › ${sel.dcName}`:`FORM › ${sel.dcName} › ${sel.fieldName}`}
          </div>

          {sel.type==='form'&&(<>
            {row(<>{lbl('Form Caption')}<input value={patch.caption??''} onChange={(e:any)=>setPatch((p:any)=>({...p,caption:e.target.value}))} style={inp}/></>)}
            {row(<>{lbl('Form Name')}<input value={patch.name??''} onChange={(e:any)=>setPatch((p:any)=>({...p,name:e.target.value}))} style={inp}/></>)}
          </>)}

          {sel.type==='dc'&&(<>
            {row(<>{lbl('Caption')}<input value={patch.caption??''} onChange={(e:any)=>setPatch((p:any)=>({...p,caption:e.target.value}))} style={inp}/></>)}
            {row(<>{lbl('Table Name')}<input value={patch.tableName??''} onChange={(e:any)=>setPatch((p:any)=>({...p,tableName:e.target.value}))} style={inp}/></>)}

            {/* Group management — only for asGrid=false DCs */}
            {!form?.documents?.find((d:any)=>d.name===sel.dcName)?.asGrid && (
              <GroupManager dcName={sel.dcName} form={form} onUpdate={onUpdate} primary={primary} />
            )}
          </>)}

          {sel.type==='field'&&(<>
            {row(<>{lbl('Name')}<input value={sel.fieldName} disabled style={{...inp,background:'#f9fafb',color:'#9ca3af'}}/></>)}
            {row(<>{lbl('Caption')}<input value={patch.caption??''} onChange={(e:any)=>setPatch((p:any)=>({...p,caption:e.target.value}))} style={inp}/></>)}
            {row(<>{lbl('Display State')}<select value={patch.hidden?'Hidden':'Visible'} onChange={(e:any)=>setPatch((p:any)=>({...p,hidden:e.target.value==='Hidden'}))} style={inp}>
              <option>Visible</option><option>Hidden</option>
            </select></>)}
            {row(<>{lbl('UI Pattern')}<select value={patch.readonly?'Readonly':'Editable'} onChange={(e:any)=>setPatch((p:any)=>({...p,readonly:e.target.value==='Readonly'}))} style={inp}>
              <option>Editable</option><option>Readonly</option>
            </select></>)}
            {row(<>{lbl('Mode of Entry')}<select value={patch.modeOfEntry??'Input'} onChange={(e:any)=>setPatch((p:any)=>({...p,modeOfEntry:e.target.value}))} style={inp}>
              {['Input','Select','Fill','AutoGenerate','Calculation'].map(m=><option key={m}>{m}</option>)}
            </select></>)}
            {row(<>{lbl('Field Type')}<select value={patch.fieldType??'character'} onChange={(e:any)=>setPatch((p:any)=>({...p,fieldType:e.target.value}))} style={inp}>
              <option value='character'>Character</option>
              <option value='numeric'>Numeric</option>
              <option value='date'>Date</option>
            </select></>)}
            {row(<>{lbl('Column Width (1–12)')}<input type='number' min={1} max={12} value={patch.colWith??3} onChange={(e:any)=>setPatch((p:any)=>({...p,colWith:Number(e.target.value)}))} style={inp}/></>)}
            {row(<>{lbl('Default Value')}<input value={patch.defaultValue??''} onChange={(e:any)=>setPatch((p:any)=>({...p,defaultValue:e.target.value}))} style={inp}/></>)}
            {row(<>{lbl('Expression')}<input value={patch.expression??''} onChange={(e:any)=>setPatch((p:any)=>({...p,expression:e.target.value,exprMode:e.target.value?'expr':'none'}))} style={inp} placeholder='e.g. today()'/></>)}
            {patch.modeOfEntry==='Select' && row(<>{lbl('SQL Query')}<textarea value={patch.sqlStr??''} rows={4} onChange={(e:any)=>setPatch((p:any)=>({...p,sqlStr:e.target.value}))} style={{...inp,fontFamily:'monospace',fontSize:11,resize:'vertical'}} placeholder='select id,name from table order by 2'/></>)}
          </>)}

          <button onClick={apply} style={{ width:'100%', border:'none', borderRadius:6, padding:'8px', background:primary, color:'#fff', fontSize:13, fontWeight:700, cursor:'pointer', fontFamily:'inherit' }}>
            ✓ Apply Changes
          </button>
        </div>
      )}
    </div>
  )
}

// ── Old unified DesignPanel (unused) ─────────────────────────────────────────

// AI (API) → Report answer: notes, parameters, a preview grid of the dry-run rows, the SQL, Save.
function AIReportCard({ data, primary, saving, isLatest, onSave }: { data: any; primary: string; saving: boolean; isLatest: boolean; onSave: () => void }) {
  const rep = data.report || {}
  const cols = (rep.column || []).filter((c: any) => !c.hidden)
  const rows: any[] = data.preview?.rows || []
  const fmt = (v: any, c: any) => {
    if (v === null || v === undefined || v === '') return ''
    if (c.dataType === 'date') { const d = new Date(v); return isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('en-GB') }
    if (c.dataType === 'numeric') { const n = Number(v); return isNaN(n) ? String(v) : n.toLocaleString('en-IN', { minimumFractionDigits: c.colDecimal || 0, maximumFractionDigits: c.colDecimal || 0 }) }
    return String(v)
  }
  const sample = data.sampleParams || {}
  return (
    <div style={{display:'flex',flexDirection:'column',gap:8,minWidth:0}}>
      <div style={{display:'flex',alignItems:'baseline',gap:8,flexWrap:'wrap'}}>
        <span style={{fontWeight:700,fontSize:14}}>📊 {rep.rcaption}</span>
        <span style={{fontSize:11,color:'#6b7280',fontFamily:'monospace'}}>{rep.rname}</span>
      </div>
      {data.notes&&<div style={{color:'#374151'}}>{data.notes}</div>}
      <div style={{display:'flex',flexWrap:'wrap',gap:6}}>
        {(rep.paramData||[]).map((p: any)=>(
          <span key={p.paramName} title={p.paramExpression?`Default: ${p.paramExpression}`:undefined} style={{background:'#eef2ff',color:'#3730a3',borderRadius:999,padding:'2px 8px',fontSize:11}}>
            {p.paramCaption}{sample[p.paramName]!==undefined?`: ${sample[p.paramName]}`:''}
          </span>
        ))}
      </div>
      <div style={{fontSize:11,color:'#6b7280'}}>Preview with the values above — first {rows.length} row{rows.length===1?'':'s'}</div>
      <div style={{overflow:'auto',maxHeight:320,border:'1px solid #e5e7eb',borderRadius:6}}>
        <table style={{borderCollapse:'collapse',fontSize:12,width:'100%'}}>
          <thead><tr>{cols.map((c: any)=><th key={c.cname} style={{position:'sticky',top:0,background:'#f3f4f6',padding:'6px 8px',textAlign:c.alignment==='right'?'right':'left',whiteSpace:'nowrap',borderBottom:'1px solid #e5e7eb',fontWeight:600}}>{c.caption}{c.displayToatl?' Σ':''}</th>)}</tr></thead>
          <tbody>
            {rows.length===0&&<tr><td colSpan={cols.length||1} style={{padding:10,color:'#6b7280'}}>No rows for these sample values. The report still works; try other parameter values after saving.</td></tr>}
            {rows.map((r: any,i: number)=><tr key={i} style={{background:i%2?'#fafafa':'#fff'}}>{cols.map((c: any)=><td key={c.cname} style={{padding:'4px 8px',textAlign:c.alignment==='right'?'right':'left',whiteSpace:'nowrap',borderBottom:'1px solid #f3f4f6'}}>{fmt(r[c.cname],c)}</td>)}</tr>)}
          </tbody>
        </table>
      </div>
      <details>
        <summary style={{cursor:'pointer',fontSize:12,color:'#6b7280'}}>SQL</summary>
        <pre style={{background:'#1e1e2e',color:'#cdd6f4',padding:'8px 10px',borderRadius:6,fontSize:11,overflow:'auto',maxHeight:260,margin:'6px 0 0'}}>{rep.sqlData}</pre>
      </details>
      <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
        <button onClick={onSave} disabled={saving||!isLatest} title={isLatest?undefined:'A newer version is below; save that one.'} style={{border:'none',borderRadius:6,padding:'6px 14px',fontSize:12,fontWeight:600,cursor:saving||!isLatest?'default':'pointer',background:saving||!isLatest?'#e5e7eb':primary,color:saving||!isLatest?'#6b7280':'#fff',fontFamily:'inherit'}}>
          {saving?'Saving…':'Save report'}
        </button>
        {data.usage&&<span style={{fontSize:11,color:'#9ca3af'}}>{data.usage.rounds} AI step{data.usage.rounds===1?'':'s'}</span>}
      </div>
    </div>
  )
}

// AI (API) → Form (editing a saved form) answer: notes, the list of changes, anything
// that makes saving unsafe, Preview and Save.
function AIFormEditCard({ data, primary, saving, isLatest, onSave, onPreview }: { data: any; primary: string; saving: boolean; isLatest: boolean; onSave: () => void; onPreview: () => void }) {
  const summary: string[] = data.summary || []
  const problems: string[] = data.problems || []
  const blocked = saving || !isLatest || problems.length > 0 || summary.length === 0
  return (
    <div style={{display:'flex',flexDirection:'column',gap:8,minWidth:0}}>
      <div style={{display:'flex',alignItems:'baseline',gap:8,flexWrap:'wrap'}}>
        <span style={{fontWeight:700,fontSize:14}}>📋 {data.form?.caption}</span>
        <span style={{fontSize:11,color:'#6b7280',fontFamily:'monospace'}}>{String(data.form?.name || '').trim()}</span>
      </div>
      {data.notes&&<div style={{color:'#374151'}}>{data.notes}</div>}
      <div style={{fontSize:12,fontWeight:600,color:'#374151'}}>Changes</div>
      {summary.length===0
        ? <div style={{fontSize:12,color:'#6b7280'}}>No change to save.</div>
        : <ul style={{margin:0,paddingLeft:18,fontSize:12,color:'#111'}}>{summary.map((s,i)=><li key={i}>{s}</li>)}</ul>}
      {problems.length>0&&<div role="alert" style={{background:'#fef2f2',border:'1px solid #fecaca',borderRadius:6,padding:'6px 10px',fontSize:12,color:'#991b1b'}}>
        <div style={{fontWeight:600,marginBottom:2}}>Not saved — this form's table does not match the form, so saving would change existing columns:</div>
        <ul style={{margin:0,paddingLeft:18}}>{problems.map((p,i)=><li key={i}>{p}</li>)}</ul>
        <div style={{marginTop:2}}>Fix the form in css-dev → Forms first.</div>
      </div>}
      <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
        <button onClick={onPreview} style={{border:'1px solid #d1d5db',borderRadius:6,padding:'6px 12px',fontSize:12,fontWeight:600,cursor:'pointer',background:'#fff',color:'#374151',fontFamily:'inherit'}}>👁 Preview form</button>
        <button onClick={onSave} disabled={blocked} title={!isLatest?'A newer version is below; save that one.':undefined} style={{border:'none',borderRadius:6,padding:'6px 14px',fontSize:12,fontWeight:600,cursor:blocked?'default':'pointer',background:blocked?'#e5e7eb':primary,color:blocked?'#6b7280':'#fff',fontFamily:'inherit'}}>
          {saving?'Saving…':'Save form'}
        </button>
        {data.usage&&<span style={{fontSize:11,color:'#9ca3af'}}>{data.usage.rounds} AI step{data.usage.rounds===1?'':'s'}</span>}
      </div>
    </div>
  )
}

// AI (API) → Form (a new form) answer: title and code, notes, its sections and fields, Preview and Save
// (Save creates the form and its tables, as css-dev does; a code or table that is already used is refused).
function AIFormNewCard({ data, primary, saving, isLatest, onSave, onPreview }: { data: any; primary: string; saving: boolean; isLatest: boolean; onSave: () => void; onPreview: () => void }) {
  const docs: any[] = data.form?.documents || []
  const blocked = saving || !isLatest
  const kind = (f: any) => f.modeOfEntry === 'Select' ? 'list' : f.fieldType === 'numeric' ? `number${f.fieldDecimal ? ` (${f.fieldDecimal} dec)` : ''}` : f.fieldType === 'date' ? 'date' : f.fieldType === 'binary' ? 'yes / no' : f.multiLine ? 'long text' : 'text'
  return (
    <div style={{display:'flex',flexDirection:'column',gap:8,minWidth:0}}>
      <div style={{display:'flex',alignItems:'baseline',gap:8,flexWrap:'wrap'}}>
        <span style={{fontWeight:700,fontSize:14}}>📋 {data.form?.caption}</span>
        <span style={{fontSize:11,color:'#6b7280',fontFamily:'monospace'}}>{data.form?.name}</span>
        <span style={{fontSize:11,color:'#6b7280'}}>· new form · table{docs.length>1?'s':''} {docs.map(d=>d.tableName).join(', ')}</span>
      </div>
      {data.notes&&<div style={{color:'#374151'}}>{data.notes}</div>}
      {docs.map((d,i)=>(
        <div key={i} style={{border:'1px solid #e5e7eb',borderRadius:6,overflow:'hidden'}}>
          <div style={{background:'#f9fafb',padding:'4px 10px',fontSize:12,fontWeight:600,color:'#374151',borderBottom:'1px solid #e5e7eb'}}>{d.caption}{d.asGrid?' — rows':''} <span style={{fontWeight:400,color:'#9ca3af'}}>({d.fields.length} field{d.fields.length===1?'':'s'})</span></div>
          <div style={{display:'flex',flexWrap:'wrap',gap:6,padding:'6px 10px'}}>
            {d.fields.map((f: any)=>(
              <span key={f.key} title={f.modeOfEntry==='Select'?`Choices: ${f.listValue}`:`${f.name}`} style={{fontSize:12,border:'1px solid #e5e7eb',borderRadius:4,padding:'1px 6px',background:'#fff'}}>
                {f.caption}{f.allowEmpty===false&&<span style={{color:'#dc2626'}}> *</span>} <span style={{color:'#9ca3af',fontSize:11}}>{kind(f)}</span>
              </span>
            ))}
          </div>
        </div>
      ))}
      <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
        <button onClick={onPreview} style={{border:'1px solid #d1d5db',borderRadius:6,padding:'6px 12px',fontSize:12,fontWeight:600,cursor:'pointer',background:'#fff',color:'#374151',fontFamily:'inherit'}}>👁 Preview form</button>
        <button onClick={onSave} disabled={blocked} title={!isLatest?'A newer version is below; save that one.':'Creates the form and its tables in this app'} style={{border:'none',borderRadius:6,padding:'6px 14px',fontSize:12,fontWeight:600,cursor:blocked?'default':'pointer',background:blocked?'#e5e7eb':primary,color:blocked?'#6b7280':'#fff',fontFamily:'inherit'}}>
          {saving?'Saving…':'💾 Save form'}
        </button>
        {data.usage&&<span style={{fontSize:11,color:'#9ca3af'}}>{data.usage.rounds} AI step{data.usage.rounds===1?'':'s'}</span>}
      </div>
    </div>
  )
}

// AI (API) → Dashboard answer: notes, filters, KPI values and each chart's top values
// (worked out from the dataset rows the way the cView viewer does), the SQL, Save.
function AIDashCard({ data, primary, saving, isLatest, onSave, onPreview }: { data: any; primary: string; saving: boolean; isLatest: boolean; onSave: (viewname: string, viewcaption: string) => void; onPreview: (viewname: string, viewcaption: string) => void }) {
  const view = data.view || {}
  // name / caption are asked before Save; they start with the AI's values
  const [vname, setVname] = useState<string>(String(view.viewname || ''))
  const [vcap, setVcap] = useState<string>(String(view.viewcaption || ''))
  const cleanName = vname.trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30)
  const nameOk = /^[a-z][a-z0-9_]{1,29}$/.test(cleanName) && vcap.trim().length > 0
  const filters: any[] = view.viewconfig?.filters || []
  const preview: any[] = data.preview || []
  const fmt = (v: any, p: any) => {
    const n = Number(v); if (v === null || v === undefined || isNaN(n)) return String(v ?? '')
    const f = p.numFormat || 'auto', a = Math.abs(n)
    const s = f === 'Cr' || (f === 'auto' && a >= 1e7) ? (n / 1e7).toFixed(2) + ' Cr'
      : f === 'L' || (f === 'auto' && a >= 1e5) ? (n / 1e5).toFixed(2) + ' L'
      : f === 'K' ? (n / 1e3).toFixed(1) + ' K' : n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
    return (p.prefix || '') + s
  }
  const kpis = preview.filter(p => p.type === 'kpi')
  const charts = preview.filter(p => p.type !== 'kpi' && p.type !== 'table')
  const tables = preview.filter(p => p.type === 'table')
  const typeName: Record<string, string> = { bar: 'Bar', hbar: 'Bar (horizontal)', line: 'Line', area: 'Area', pie: 'Pie', donut: 'Donut' }
  return (
    <div style={{display:'flex',flexDirection:'column',gap:8,minWidth:0}}>
      <div style={{display:'flex',alignItems:'baseline',gap:8,flexWrap:'wrap'}}>
        <span style={{fontWeight:700,fontSize:14}}>📈 {view.viewcaption}</span>
        <span style={{fontSize:11,color:'#6b7280',fontFamily:'monospace'}}>{view.viewname}</span>
      </div>
      {data.notes&&<div style={{color:'#374151'}}>{data.notes}</div>}
      {filters.length>0&&<div style={{display:'flex',flexWrap:'wrap',gap:6,alignItems:'center'}}>
        <span style={{fontSize:11,color:'#6b7280'}}>Filters:</span>
        {filters.map((f: any)=><span key={f.id} style={{background:'#eef2ff',color:'#3730a3',borderRadius:999,padding:'2px 8px',fontSize:11}}>{f.label}{f.type==='daterange'?` (${f.defaultPreset||'range'})`:''}</span>)}
      </div>}
      <div style={{fontSize:11,color:'#6b7280'}}>Preview from {data.rowCount} row{data.rowCount===1?'':'s'}{data.truncated?' (first 5,000 only)':''}, all dates, before filters</div>
      {kpis.length>0&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(150px,1fr))',gap:8}}>
        {kpis.map(p=><div key={p.id} style={{border:'1px solid #e5e7eb',borderRadius:8,padding:'8px 10px',background:'#fff'}}>
          <div style={{fontSize:11,color:'#6b7280'}}>{p.title}</div>
          <div style={{fontSize:18,fontWeight:700,color:primary}}>{fmt(p.data?.[0]?.value,p)}</div>
        </div>)}
      </div>}
      {charts.length>0&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(260px,1fr))',gap:8}}>
        {charts.map(p=>{ const d: any[] = p.data || []; const max = Math.max(1, ...d.map(x => Math.abs(Number(x.value) || 0)))
          return <div key={p.id} style={{border:'1px solid #e5e7eb',borderRadius:8,padding:'8px 10px',background:'#fff',minWidth:0}}>
            <div style={{display:'flex',justifyContent:'space-between',gap:6}}><span style={{fontSize:12,fontWeight:600}}>{p.title}</span><span style={{fontSize:10,color:'#9ca3af'}}>{typeName[p.type]||p.type}</span></div>
            {d.length===0&&<div style={{fontSize:11,color:'#9ca3af',padding:'6px 0'}}>No data</div>}
            {d.slice(0,8).map((x: any,i: number)=><div key={i} style={{display:'flex',alignItems:'center',gap:6,fontSize:11,marginTop:4}}>
              <span style={{width:90,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',color:'#374151'}} title={x.label}>{x.label}</span>
              <div style={{flex:1,background:'#f3f4f6',borderRadius:3,height:8}}><div style={{width:`${Math.abs(Number(x.value)||0)/max*100}%`,background:primary,height:8,borderRadius:3}}/></div>
              <span style={{width:70,textAlign:'right',color:'#374151'}}>{fmt(x.value,p)}</span>
            </div>)}
          </div> })}
      </div>}
      {tables.map(p=>{ const rows: any[] = p.data || []; const cols = rows[0] ? Object.keys(rows[0]) : []
        return <div key={p.id} style={{border:'1px solid #e5e7eb',borderRadius:8,background:'#fff',minWidth:0}}>
          <div style={{fontSize:12,fontWeight:600,padding:'6px 10px'}}>{p.title}</div>
          <div style={{overflow:'auto',maxHeight:200}}><table style={{borderCollapse:'collapse',fontSize:11,width:'100%'}}>
            <thead><tr>{cols.map(c=><th key={c} style={{background:'#f3f4f6',padding:'4px 8px',textAlign:'left',whiteSpace:'nowrap',fontWeight:600}}>{c}</th>)}</tr></thead>
            <tbody>{rows.map((r: any,i: number)=><tr key={i}>{cols.map(c=><td key={c} style={{padding:'3px 8px',whiteSpace:'nowrap',borderBottom:'1px solid #f3f4f6'}}>{String(r[c]??'')}</td>)}</tr>)}</tbody>
          </table></div>
        </div> })}
      <details>
        <summary style={{cursor:'pointer',fontSize:12,color:'#6b7280'}}>Dataset SQL</summary>
        <pre style={{background:'#1e1e2e',color:'#cdd6f4',padding:'8px 10px',borderRadius:6,fontSize:11,overflow:'auto',maxHeight:260,margin:'6px 0 0'}}>{view.viewconfig?.script}</pre>
      </details>
      <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
        <label style={{display:'flex',flexDirection:'column',gap:2,fontSize:11,color:'#374151',fontWeight:600}}>Name
          <input value={vname} onChange={(e:any)=>setVname(e.target.value)} disabled={!isLatest||saving} aria-label="Dashboard name" style={{border:'1px solid #d1d5db',borderRadius:6,padding:'5px 8px',fontSize:12,fontFamily:'monospace',width:170}}/>
        </label>
        <label style={{display:'flex',flexDirection:'column',gap:2,fontSize:11,color:'#374151',fontWeight:600}}>Caption
          <input value={vcap} onChange={(e:any)=>setVcap(e.target.value)} disabled={!isLatest||saving} aria-label="Dashboard caption" style={{border:'1px solid #d1d5db',borderRadius:6,padding:'5px 8px',fontSize:12,fontFamily:'inherit',width:240}}/>
        </label>
        <button onClick={()=>onPreview(cleanName, vcap.trim())} style={{alignSelf:'flex-end',border:'1px solid #d1d5db',borderRadius:6,padding:'6px 12px',fontSize:12,fontWeight:600,cursor:'pointer',background:'#fff',color:'#374151',fontFamily:'inherit'}}>👁 Preview dashboard</button>
        <button onClick={()=>onSave(cleanName, vcap.trim())} disabled={saving||!isLatest||!nameOk} title={!isLatest?'A newer version is below; save that one.':!nameOk?'Name: lowercase letters, digits or _ (starting with a letter); Caption is required.':undefined} style={{alignSelf:'flex-end',border:'none',borderRadius:6,padding:'6px 14px',fontSize:12,fontWeight:600,cursor:saving||!isLatest||!nameOk?'default':'pointer',background:saving||!isLatest||!nameOk?'#e5e7eb':primary,color:saving||!isLatest||!nameOk?'#6b7280':'#fff',fontFamily:'inherit'}}>
          {saving?'Saving…':'Save dashboard'}
        </button>
        {data.usage&&<span style={{fontSize:11,color:'#9ca3af'}}>{data.usage.rounds} AI step{data.usage.rounds===1?'':'s'}</span>}
      </div>
    </div>
  )
}

export default function AIAgent({ primary = '#0747bd', app: appProp = '' }: AIAgentProps) {
  const [mode, setMode] = useState<'template' | 'api'>('template')
  const [category, setCategory] = useState<'form' | 'report'>('form')
  const [prompt, setPrompt] = useState('')
  const [generated, setGenerated] = useState<{ form?: any; sql?: string; caption?: string } | null>(null)
  const [adminTemplates, setAdminTemplates] = useState<{ id: number; name: string; prompt: string }[]>([])
  const [designAdminMappings, setDesignAdminMappings] = useState<any[]>([])
  const [activeTab, setActiveTab] = useState<'preview' | 'json'>('preview')
  const [designMode, setDesignMode] = useState(false)
  const [designSel, setDesignSel] = useState<any>(null)
  const [designPatch, setDesignPatch] = useState<Record<string,any>>({})
  const [copied, setCopied] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [fullscreen, setFullscreen] = useState(false)

  // API mode
  const [messages, setMessages] = useState([{ role: 'assistant', content: 'Describe the form you need, e.g. "Vehicle master with vehicle no, type (car / lorry / van), owner, RC expiry date", or attach a picture / PDF of a paper form. You get a preview, and Save creates the form and its table.' }])
  const [input, setInput] = useState('')
  // 📎 images / PDFs sent with the form description (a paper form, a screenshot, a sample voucher) — Claude reads them
  type AttFile = { name: string; media_type: string; data: string; size: number }
  const [attach, setAttach] = useState<AttFile[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  const ATT_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']
  const addFiles = async (list: FileList | File[] | null) => {
    const files = Array.from(list || [])
    const next: AttFile[] = []
    for (const file of files) {
      if (!ATT_TYPES.includes(file.type)) { toast.error(`${file.name}: only PNG, JPG, GIF, WEBP images or PDF`); continue }
      if (file.size > 8 * 1024 * 1024) { toast.error(`${file.name}: larger than 8 MB`); continue }
      const data = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(file) })
      next.push({ name: file.name || (file.type === 'application/pdf' ? 'document.pdf' : 'image.png'), media_type: file.type, data, size: file.size })
    }
    setAttach(prev => {
      const all = [...prev, ...next].slice(0, 5)
      if (prev.length + next.length > 5) toast.error('Up to 5 files')
      if (all.reduce((n, a) => n + a.size, 0) > 18 * 1024 * 1024) { toast.error('Files together must be under 18 MB'); return prev }
      return all
    })
  }
  // the files to send with a request: name, type and base64 data
  const filesOut = () => attach.length ? attach.map(a => ({ name: a.name, media_type: a.media_type, data: a.data })) : undefined
  const [loading, setLoading] = useState(false)
  const [previewPage, setPreviewPage] = useState<any>(null)
  const [previewTab, setPreviewTab] = useState<'preview'|'json'>('preview')
  const bottomRef = useRef<any>(null)
  // API mode → Report: Claude builds a report from this app's own tables (server: /ai/report)
  const [apiCat, setApiCat] = useState<'form' | 'report' | 'dashboard'>('form')
  // API mode → Dashboard: Claude builds a cView from this app's tables (server: /ai/dashboard)
  const [dashMsgs, setDashMsgs] = useState<any[]>([{ role: 'assistant', content: 'Describe the dashboard you need, e.g. "Receipts and payments with monthly trend and top ledgers". The AI reads this application\'s tables, tests the SQL, and shows a preview you can save as a cView in the menu.' }])
  const [lastDash, setLastDash] = useState<any>(null)   // { spec, view, viewid? } — the one "change …" requests edit
  const [dashSaving, setDashSaving] = useState(false)
  const [dashPreview, setDashPreview] = useState<any>(null)   // unsaved view shown in the real cView viewer
  // API mode → Form → editing a saved form (server: /form/ai-edit); null = the form-JSON chat
  const [formEdit, setFormEdit] = useState<any>(null)   // { form } — the latest version; "change …" requests build on it
  const [formSaving, setFormSaving] = useState(false)
  // API mode → Form → a NEW form (server: /form/ai-new): the latest answer { spec, form }; "change …" requests build on it
  const [newForm, setNewForm] = useState<any>(null)
  const [newSaving, setNewSaving] = useState(false)
  const [rptMsgs, setRptMsgs] = useState<any[]>([{ role: 'assistant', content: 'Describe the report you need, e.g. "Day Book with voucher type filter". The AI reads this application\'s tables, tests the SQL, and shows a preview you can save.' }])
  const [lastReport, setLastReport] = useState<any>(null)   // { report, iviewid? } — the one "change …" requests edit
  const [rptSaving, setRptSaving] = useState(false)
  useEffect(() => { bottomRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' }) }, [rptMsgs, dashMsgs, messages, loading, apiCat])

  const copy = (text: string, id: string) => {
    navigator.clipboard.writeText(text).then(() => { setCopied(id); setTimeout(() => setCopied(null), 2000) })
  }

  const [saving, setSaving] = useState(false)

  // Load admin templates when app changes
  useEffect(() => {
    if (!appProp) return
    loadAdminMappings(appProp).then(({ templates, mappings }) => {
      setAdminTemplates(templates || [])
      setDesignAdminMappings(mappings || [])
    })
  }, [appProp])
  const [chatInput, setChatInput] = useState('')
  const [chatHistory, setChatHistory] = useState<{role:'user'|'assistant';text:string}[]>([])
  const [chatLoading, setChatLoading] = useState(false)
  const [formVersion, setFormVersion] = useState(0)
  const [showHints, setShowHints] = useState(false)

  // Apply natural language edit to generated form
  const applyFormEdit = (instruction: string, form: any): { form: any; reply: string } => {
    const f = JSON.parse(JSON.stringify(form)) // deep clone
    const replies: string[] = []

    // ── Form name change ──────────────────────────────────────────────────────
    const nameMatch = instruction.match(/(?:form\s+)?name\s+(?:to|change|set)?\s*[:\s]+["']?([a-z0-9_]+)["']?/i)
      || instruction.match(/rename\s+(?:form\s+)?to\s+["']?([a-z0-9_]+)["']?/i)
    if (nameMatch) {
      const oldName = f.name
      f.name = nameMatch[1].toLowerCase().slice(0,6)
      f.tables?.forEach((t:any) => { t.tableName = t.tableName.replace(oldName, f.name) })
      f.documents?.forEach((dc:any) => {
        dc.tableName = dc.tableName?.replace(oldName, f.name)
        dc.fields?.forEach((field:any) => { field.tableName = field.tableName?.replace(oldName, f.name); field.tScreen = f.name })
        dc.groups?.forEach((g:any) => g.items?.forEach((it:any) => {
          if (it.field) { it.field.tableName = it.field.tableName?.replace(oldName, f.name); it.field.tScreen = f.name }
        }))
      })
      replies.push(`Form name changed to "${f.name}"`)
    }

    // ── Caption change ────────────────────────────────────────────────────────
    const captionMatch = instruction.match(/caption\s+(?:to|=|:)\s*["']?([^"'\n,]+)["']?/i)
    if (captionMatch) {
      f.caption = captionMatch[1].trim()
      replies.push(`Caption changed to "${f.caption}"`)
    }

    // ── DC caption change ─────────────────────────────────────────────────────
    const dcCaptionMatch = instruction.match(/dc(\d+)\s+caption\s+(?:to|=|:)\s*["']?([^"'\n,]+)["']?/i)
    if (dcCaptionMatch) {
      const dcNo = parseInt(dcCaptionMatch[1])
      const dc = f.documents?.find((d:any) => d.dcNo === dcNo || d.id === 'dc'+dcNo)
      if (dc) { dc.caption = dcCaptionMatch[2].trim(); replies.push(`DC${dcNo} caption changed to "${dc.caption}"`) }
    }

    // ── Table name change ─────────────────────────────────────────────────────
    const tableMatch = instruction.match(/(?:dc(\d+)\s+)?table(?:name)?\s+(?:to|=|:)\s*["']?([a-z0-9_]+)["']?/i)
    if (tableMatch) {
      const dcNo = tableMatch[1] ? parseInt(tableMatch[1]) : null
      const newTable = tableMatch[2]
      const targets = dcNo ? f.documents?.filter((d:any) => d.dcNo === dcNo || d.id === 'dc'+dcNo) : f.documents
      targets?.forEach((dc:any) => {
        const oldTable = dc.tableName
        dc.tableName = newTable + (dc.dcNo > 1 ? String.fromCharCode(96 + dc.dcNo) : 'a')
        dc.fields?.forEach((field:any) => { field.tableName = dc.tableName })
        dc.groups?.forEach((g:any) => g.items?.forEach((it:any) => { if (it.field) it.field.tableName = dc.tableName }))
        f.tables?.forEach((t:any) => { if (t.tableName === oldTable) t.tableName = dc.tableName })
        replies.push(`Table changed to "${dc.tableName}"`)
      })
    }

    // ── Field property change ─────────────────────────────────────────────────
    // "set fieldname hidden true" / "fieldname readonly false" / "fieldname caption to X"
    const fieldPropMatch = instruction.match(/(?:set\s+)?(\w+)\s+(hidden|readonly|caption|colwith|col)\s+(?:to\s+)?([^\n"',]+)/i)
    if (fieldPropMatch) {
      const [, fname, prop, val] = fieldPropMatch
      let found = 0
      f.documents?.forEach((dc:any) => {
        dc.fields?.forEach((field:any) => {
          if (field.name?.toLowerCase() === fname.toLowerCase()) {
            if (prop === 'hidden') { field.hidden = val === 'true'; found++ }
            if (prop === 'readonly') { field.readonly = val === 'true'; found++ }
            if (prop === 'caption') { field.caption = val.trim(); found++ }
            if (prop === 'colwith' || prop === 'col') { field.colWith = parseInt(val); found++ }
          }
        })
        dc.groups?.forEach((g:any) => g.items?.forEach((it:any) => {
          if (it.field?.name?.toLowerCase() === fname.toLowerCase()) {
            if (prop === 'hidden') { it.field.hidden = val === 'true' }
            if (prop === 'readonly') { it.field.readonly = val === 'true' }
            if (prop === 'caption') { it.field.caption = val.trim() }
            if (prop === 'colwith' || prop === 'col') { it.field.colWith = parseInt(val) }
          }
        }))
      })
      if (found > 0) replies.push(`Field "${fname}" ${prop} set to "${val}"`)
    }

    // ── Add field ─────────────────────────────────────────────────────────────
    const addFieldMatch = instruction.match(/add\s+field\s+["']?(\w+)["']?\s+(?:to\s+dc(\d+))?/i)
    if (addFieldMatch) {
      const fieldName = addFieldMatch[1]
      const dcNo = addFieldMatch[2] ? parseInt(addFieldMatch[2]) : 1
      const dc = f.documents?.find((d:any) => d.dcNo === dcNo)
      if (dc) {
        const newId = dc.fields?.length + 1
        const key = 'f_' + String(newId).padStart(3,'0')
        const newField = { key, id:newId, name:fieldName, caption:fieldName.replace(/_/g,' ').replace(/\w/g,(c:string)=>c.toUpperCase()), fieldType:'character', fieldWidth:100, fieldDecimal:0, modeOfEntry:'Input', defaultValue:'', hidden:false, readonly:false, allowEmpty:true, allowDuplicate:true, saveControl:true, tableName:dc.tableName, dcname:dc.id, tScreen:f.name, colWith:3, relations:[], relatedFields:[], sql:{sql:'',sourceField:'',params:[],fields:[],autoSelect:false,allowNull:true}, events:{}, status:'none', exprMode:'none', isCalculated:true, isReference:false }
        dc.fields.push(newField)
        dc.groups?.[0]?.items?.push({ id:key, name:fieldName, type:'text', field:newField })
        replies.push(`Field "${fieldName}" added to DC${dcNo}`)
      }
    }

    // ── Field SQL change ──────────────────────────────────────────────────────
    // "set company sql select..."  or  "company sql select..."
    const sqlChangeMatch = instruction.match(/(?:set\s+)?(\w+)\s+sql\s+["']?(.+)/i)
    if (sqlChangeMatch) {
      const fname = sqlChangeMatch[1].toLowerCase()
      let newSql = sqlChangeMatch[2].trim().replace(/["']$/, '').trim()
      // Extract fields from SQL
      const sqlFields = newSql.match(/select\s+([\s\S]+?)\s+from/i)?.[1]
        ?.split(',').map((ff: string) => { const col = ff.trim().split(/\s+/).pop() || ''; return col.includes('.') ? col.split('.').pop()!.toUpperCase() : col.toUpperCase() }) || []
      const srcTable = newSql.match(/from\s+(\w+)/i)?.[1] || ''
      const srcField = sqlFields[0] || ''
      let found = 0
      f.documents?.forEach((dc:any) => {
        dc.fields?.forEach((field:any) => {
          if (field.name?.toLowerCase() === fname) {
            field.sql = { sql:newSql, sourceField:srcField, sourceFieldTSID:'', dispalyCaption:'', popUpheight:400, popUpwidth:600, sourceTable:srcTable, searchFields:[], displayField:[], fields:sqlFields, autoSelect:field.sql?.autoSelect||false, params:[], autoref:false, allowNull:true }
            field.modeOfEntry = 'Select'
            field.exprMode = 'none'
            field.selectMode = 'sql'
            field.liveSearch = false
            field.isReference = true
            found++
          }
        })
        dc.groups?.forEach((g:any) => g.items?.forEach((it:any) => {
          if (it.field?.name?.toLowerCase() === fname) {
            it.field.sql = { sql:newSql, sourceField:srcField, sourceFieldTSID:'', dispalyCaption:'', popUpheight:400, popUpwidth:600, sourceTable:srcTable, searchFields:[], displayField:[], fields:sqlFields, autoSelect:false, params:[], autoref:false, allowNull:true }
            it.field.modeOfEntry = 'Select'
            it.field.selectMode = 'sql'
            it.field.isReference = true
            it.type = 'select'
          }
        }))
      })
      if (found > 0) replies.push(`Field "${fname}" SQL updated → ${newSql.slice(0,40)}...`)
    }

    // ── Field expression change ──────────────────────────────────────────────
    // "set prefix expression concat(unitcode,'/PO/',finyear,'/')"
    const exprMatch = instruction.match(/(?:set\s+)?(\w+)\s+(?:expression|expr)\s+(.+)/i)
    if (exprMatch) {
      const fname = exprMatch[1].toLowerCase()
      const expr = exprMatch[2].trim()
      f.documents?.forEach((dc: any) => {
        dc.fields?.forEach((field: any) => {
          if (field.name?.toLowerCase() === fname) {
            field.expression = expr
            field.exprMode = 'expr'
            field.modeOfEntry = 'Input'
            field.isCalculated = true
          }
        })
        dc.groups?.forEach((g: any) => g.items?.forEach((it: any) => {
          if (it.field?.name?.toLowerCase() === fname) {
            it.field.expression = expr
            it.field.exprMode = 'expr'
            it.field.modeOfEntry = 'Input'
            it.field.isCalculated = true
          }
        }))
      })
      replies.push(`Field "${fname}" expression set to: ${expr}`)
    }

    // ── Field type / fieldType change ────────────────────────────────────────
    // "set amount type numeric" / "set docdate type date" / "set remarks type textarea"
    const typeMatch = instruction.match(/(?:set\s+)?(\w+)\s+type\s+(text|numeric|number|date|datetime|textarea|character|char)/i)
    if (typeMatch) {
      const fname = typeMatch[1].toLowerCase()
      const rawType = typeMatch[2].toLowerCase()
      const fieldType = rawType === 'numeric' || rawType === 'number' ? 'numeric'
        : rawType === 'date' ? 'date'
        : rawType === 'datetime' ? 'datetime'
        : 'character'
      const uiType = rawType === 'textarea' ? 'textarea'
        : rawType === 'date' ? 'date'
        : rawType === 'datetime' ? 'datetime'
        : rawType === 'numeric' || rawType === 'number' ? 'number'
        : 'text'
      const isMultiline = rawType === 'textarea'
      f.documents?.forEach((dc: any) => {
        dc.fields?.forEach((field: any) => {
          if (field.name?.toLowerCase() === fname) {
            field.fieldType = fieldType
            field.multiLine = isMultiline
            field.wrap = isMultiline
            field.fieldDecimal = fieldType === 'numeric' ? 2 : 0
          }
        })
        dc.groups?.forEach((g: any) => g.items?.forEach((it: any) => {
          if (it.field?.name?.toLowerCase() === fname) {
            it.field.fieldType = fieldType
            it.field.multiLine = isMultiline
            it.field.wrap = isMultiline
            it.field.fieldDecimal = fieldType === 'numeric' ? 2 : 0
            it.type = uiType
          }
        }))
      })
      replies.push(`Field "${fname}" type set to "${fieldType}"${isMultiline?' (multiLine)':''}`)
    }

    // ── Field modeofentry change ───────────────────────────────────────────────
    // "set company mode Select" / "set finyear mode Input"
    const modeMatch = instruction.match(/(?:set\s+)?(\w+)\s+mode\s+(Select|Input|AutoGenerate|Fill|Calculation)/i)
    if (modeMatch) {
      const fname = modeMatch[1].toLowerCase()
      const newMode = modeMatch[2]
      f.documents?.forEach((dc:any) => {
        dc.fields?.forEach((field:any) => {
          if (field.name?.toLowerCase() === fname) { field.modeOfEntry = newMode }
        })
        dc.groups?.forEach((g:any) => g.items?.forEach((it:any) => {
          if (it.field?.name?.toLowerCase() === fname) it.field.modeOfEntry = newMode
        }))
      })
      replies.push(`Field "${fname}" modeOfEntry set to "${newMode}"`)
    }

    // ── Field colWith change ───────────────────────────────────────────────────
    // "set company col 6" / "company colwith 3"
    const colMatch = instruction.match(/(?:set\s+)?(\w+)\s+(?:col(?:with)?|width)\s+(\d+)/i)
    if (colMatch && !fieldPropMatch) {
      const fname = colMatch[1].toLowerCase()
      const newCol = parseInt(colMatch[2])
      f.documents?.forEach((dc:any) => {
        dc.fields?.forEach((field:any) => { if (field.name?.toLowerCase() === fname) field.colWith = newCol })
        dc.groups?.forEach((g:any) => g.items?.forEach((it:any) => { if (it.field?.name?.toLowerCase() === fname) it.field.colWith = newCol }))
      })
      replies.push(`Field "${fname}" colWith set to ${newCol}`)
    }

    // ── Field isReference change ───────────────────────────────────────────────
    // "set company reference true partymas partymasid"
    const refMatch = instruction.match(/(?:set\s+)?(\w+)\s+(?:reference|isreference|ref)\s+(true|false)(?:\s+(\w+)\s+(\w+))?/i)
    if (refMatch) {
      const fname = refMatch[1].toLowerCase()
      const isRef = refMatch[2] === 'true'
      const refTable = refMatch[3] || ''
      const refField = refMatch[4] || ''
      f.documents?.forEach((dc:any) => {
        dc.fields?.forEach((field:any) => {
          if (field.name?.toLowerCase() === fname) {
            field.isReference = isRef
            if (refField) { field.sql.sourceField = refField.toUpperCase() }
            if (refTable) { field.sql.sourceTable = refTable }
          }
        })
      })
      replies.push(`Field "${fname}" isReference=${isRef}${refTable?' table:'+refTable:''}${refField?' field:'+refField:''}`)
    }

    // ── Remove field ──────────────────────────────────────────────────────────
    const removeMatch = instruction.match(/(?:remove|delete)\s+field\s+["']?(\w+)["']?/i)
    if (removeMatch) {
      const fname = removeMatch[1].toLowerCase()
      f.documents?.forEach((dc:any) => {
        dc.fields = dc.fields?.filter((field:any) => field.name?.toLowerCase() !== fname)
        dc.groups?.forEach((g:any) => { g.items = g.items?.filter((it:any) => it.name?.toLowerCase() !== fname) })
      })
      replies.push(`Field "${removeMatch[1]}" removed`)
    }

    if (replies.length === 0) replies.push('No changes detected. Try: "set fieldname hidden true", "caption to New Caption", "dc1 caption to Header", "form name to myform"')
    return { form: f, reply: replies.join('. ') }
  }

  const sendChat = async () => {
    if (!chatInput.trim() || !generated?.form) return
    const userText = chatInput.trim()
    setChatInput('')
    setChatHistory((prev: any) => [...prev, { role:'user', text:userText }])
    setChatLoading(true)
    try {
      const { form: updatedForm, reply } = applyFormEdit(userText, generated.form)
      setGenerated((prev: any) => prev ? { ...prev, form: updatedForm } : prev)
      setFormVersion((v: number) => v + 1)
      setChatHistory((prev: any) => [...prev, { role:'assistant', text:'✅ ' + reply }])
    } catch {
      setChatHistory((prev: any) => [...prev, { role:'assistant', text:'❌ Could not apply change. Try rephrasing.' }])
    } finally {
      setChatLoading(false)
    }
  }

  const saveToApp = async () => {
    if (!generated?.form) return

    // Validate: no duplicate field names
    const allNames: string[] = []
    const dups: string[] = []
    for (const doc of generated.form.documents ?? []) {
      for (const f of doc.fields ?? []) {
        if (allNames.includes(f.name)) { if (!dups.includes(f.name)) dups.push(f.name) }
        else allNames.push(f.name)
      }
    }
    if (dups.length > 0) {
      toast.error(`❌ Duplicate field names: ${dups.join(', ')} — fix in Design Mode`)
      return
    }
    if (!generated.form.name?.trim()) {
      toast.error('❌ Form name is required')
      return
    }

    setSaving(true)
    try {
      const { data } = await apiInstance.post(`/api/app-users/${appProp}/form`, generated.form)
      if (data.status || data.form || data.tscid) {
        toast.success(`✅ Form "${generated.caption}" saved to ${appProp}!`)
      } else {
        toast.error(data.message || 'Save failed')
      }
    } catch (e: any) {
      toast.error('Save error: ' + (e.response?.data?.message || e.message))
    } finally {
      setSaving(false)
    }
  }


  const generate = async () => {
    if (!prompt.trim()) { setError('Please enter a description'); return }
    setError('')
    setLoading(true)
    try {
      // Load admin-configured mappings for current app
      const { mappings: adminMappings } = await loadAdminMappings(appProp)
      if (category === 'form') {
        const result = parsePromptToForm(prompt, adminMappings)
        setGenerated({ form: result.form, sql: result.sql, caption: result.formCaption })
        setFormVersion((v: number) => v + 1)
        setActiveTab('preview')
        // Warn about unmapped fields
        const unmapped = result.fieldNames.filter((fn: string) => !getFieldMapping(fn, adminMappings))
        if (unmapped.length > 0) {
          setChatHistory([{ role:'assistant', text: '⚠️ No mapping found for: ' + unmapped.map((f:string)=>'"'+f+'"').join(', ') + ' — using default Input mode. Add them in css-admin → ✨ AI Form Builder → Field Mappings.' }])
        } else {
          setChatHistory([{ role:'assistant', text: '✅ All fields matched from AI Form Builder mappings!' }])
        }
      } else {
        const result = parsePromptToReport(prompt)
        setGenerated({ sql: result.sql, caption: result.caption })
        setActiveTab('json')
      }
    } finally {
      setLoading(false)
    }
  }

  // ── API send: Report ────────────────────────────────────────────────────────
  const sendReport = async () => {
    const text = input.trim(), files = filesOut()
    if ((!text && !files) || loading) return
    setRptMsgs((prev: any[]) => [...prev, { role: 'user', content: text, ...(files ? { files: attach } : {}) }])
    setInput(''); setAttach([]); setLoading(true)
    try {
      const { data } = await apiInstance.post(`/api/app-users/${appProp}/ai/report`, { prompt: text, files, previous: lastReport?.report || undefined })
      setLastReport((prev: any) => ({ report: data.report, iviewid: prev?.report?.rname === data.report?.rname ? prev?.iviewid : undefined }))
      setRptMsgs((prev: any[]) => [...prev, { role: 'assistant', kind: 'report', ...data }])
    } catch (e: any) {
      const d = e?.response?.data
      setRptMsgs((prev: any[]) => [...prev, { role: 'assistant', content: '⚠️ ' + (d?.message || d?.error || 'Could not reach the AI. Please try again.') }])
    } finally { setLoading(false) }
  }

  const saveReport = async (report: any) => {
    if (!report || rptSaving) return
    setRptSaving(true)
    try {
      const sameAsLast = lastReport?.report?.rname === report.rname
      let id = sameAsLast ? lastReport?.iviewid : undefined
      const isUpdate = !!id
      if (id) await apiInstance.put(`/api/app-users/${appProp}/reports/${id}`, report)
      else {
        await apiInstance.post(`/api/app-users/${appProp}/reports`, report)
        const { data } = await apiInstance.get(`/api/app-users/${appProp}/reports`)
        id = (data?.reports || []).find((r: any) => String(r.rname ?? r.RNAME ?? '').trim() === report.rname)?.iviewid
        if (sameAsLast) setLastReport((prev: any) => ({ ...prev, iviewid: id }))
      }
      setSavedReports(null)   // refresh the "Edit saved report" list next time
      setRptMsgs((prev: any[]) => [...prev, { role: 'assistant', content: `✅ ${isUpdate ? 'Updated' : 'Saved'} "${report.rcaption}" (${report.rname}). It is in the menu as a report page; give roles access to it and fine-tune it in css-dev → Reports if needed. You can keep asking for changes here and save again.` }])
    } catch (e: any) {
      const d = e?.response?.data
      setRptMsgs((prev: any[]) => [...prev, { role: 'assistant', content: '⚠️ Save failed: ' + (d?.message || d?.error || e?.message || 'unknown error') }])
    } finally { setRptSaving(false) }
  }

  const newReport = () => {
    setLastReport(null)
    setRptMsgs((prev: any[]) => [...prev, { role: 'assistant', content: 'Starting a new report. Describe it.' }])
  }

  // Saved reports of this app — pick one to change it with the AI; Save then updates it (PUT)
  const [savedReports, setSavedReports] = useState<{ iviewid: any; rname: string; rcaption: string }[] | null>(null)
  const loadSavedReports = async () => {
    if (savedReports) return
    try {
      const { data } = await apiInstance.get(`/api/app-users/${appProp}/reports`)
      setSavedReports((data?.reports || []).map((r: any) => ({ iviewid: r.iviewid ?? r.IVIEWID, rname: String(r.rname ?? r.RNAME ?? '').trim(), rcaption: String(r.rcaption ?? r.RCAPTION ?? '').trim() })))
    } catch { setSavedReports([]) }
  }
  const editSavedReport = async (iviewid: string) => {
    if (!iviewid || loading) return
    try {
      const { data } = await apiInstance.get(`/api/app-users/${appProp}/reports/${iviewid}`)
      const raw = data?.data || {}
      const pj = (v: any, fb: any) => { if (v && typeof v === 'object') return v; try { return v ? JSON.parse(v) : fb } catch { return fb } }
      const props = pj(raw.props, {})
      // Same mapping css-dev uses when it opens a report: props keys are top-level body fields
      const report = {
        ...props,
        rname: String(raw.rname ?? '').trim(), rcaption: String(raw.rcaption ?? '').trim(), sqlData: raw.sqldata ?? '',
        column: pj(raw.columnname, []), paramData: pj(raw.paramdata, []), groups: pj(raw.groupdata, []), actions: pj(raw.actiondata, []),
        tasks: pj(raw.taskdata, []), summary: pj(raw.summarydata, []),
        grandTotal: raw.grandtotal === true || raw.grandtotal === 'T', hiddenCBox: raw.hiddencbox === true || raw.hiddencbox === 'T',
        rowHeight: raw.rowheight, loadFormData: raw.loadformdata ?? '',
      }
      setLastReport({ report, iviewid })
      setRptMsgs((prev: any[]) => [...prev, { role: 'assistant', content: `✏️ Editing saved report "${report.rcaption}" (${report.rname}). Describe the change, e.g. "add Reference Date column". Its other settings stay as they are, and Save report updates this report.` }])
    } catch (e: any) {
      const d = e?.response?.data
      setRptMsgs((prev: any[]) => [...prev, { role: 'assistant', content: '⚠️ Could not open that report: ' + (d?.message || e?.message || 'unknown error') }])
    }
  }

  // ── API send: Dashboard ─────────────────────────────────────────────────────
  const sendDash = async () => {
    const text = input.trim(), files = filesOut()
    if ((!text && !files) || loading) return
    setDashMsgs((prev: any[]) => [...prev, { role: 'user', content: text, ...(files ? { files: attach } : {}) }])
    setInput(''); setAttach([]); setLoading(true)
    try {
      const { data } = await apiInstance.post(`/api/app-users/${appProp}/ai/dashboard`, { prompt: text, files, previous: lastDash?.spec || undefined, viewid: lastDash?.viewid || undefined })
      // a saved / opened cView keeps its viewid until New dashboard, so Save updates it
      setLastDash((prev: any) => ({ spec: data.spec, view: data.view, viewid: prev?.viewid }))
      setDashMsgs((prev: any[]) => [...prev, { role: 'assistant', kind: 'dashboard', ...data }])
    } catch (e: any) {
      const d = e?.response?.data
      setDashMsgs((prev: any[]) => [...prev, { role: 'assistant', content: '⚠️ ' + (d?.message || d?.error || 'Could not reach the AI. Please try again.') }])
    } finally { setLoading(false) }
  }

  // Saves as a cView (csscviews) plus a menu item; saving again updates the same cView.
  const saveDash = async (view0: any, viewname?: string, viewcaption?: string) => {
    if (!view0 || dashSaving) return
    setDashSaving(true)
    const view = { ...view0, viewname: viewname || view0.viewname, viewcaption: viewcaption || view0.viewcaption }
    try {
      const sameAsLast = lastDash?.view === view0
      const viewid = sameAsLast ? lastDash?.viewid : undefined
      const { data } = await apiInstance.post(`/api/app-users/${appProp}/ai/dashboard/save`, { ...view, viewid })
      // later "change …" requests keep the name / caption chosen at save
      if (sameAsLast) setLastDash((prev: any) => ({ ...prev, viewid: data.viewid, spec: prev?.spec ? { ...prev.spec, viewname: view.viewname, viewcaption: view.viewcaption } : prev?.spec }))
      setSavedViews(null)   // refresh the "Edit saved dashboard" list next time
      setDashMsgs((prev: any[]) => [...prev, { role: 'assistant', content: `✅ ${viewid ? 'Updated' : 'Saved'} "${view.viewcaption}" (${view.viewname}) as a cView. It is in the menu (reload the page to see it); give roles access to it and fine-tune the layout in css-dev → cView if needed. You can keep asking for changes here and save again.` }])
    } catch (e: any) {
      const d = e?.response?.data
      setDashMsgs((prev: any[]) => [...prev, { role: 'assistant', content: '⚠️ Save failed: ' + (d?.message || d?.error || e?.message || 'unknown error') }])
    } finally { setDashSaving(false) }
  }

  // Saved cViews of this app — pick one to change it with the AI; Save then updates it
  const [savedViews, setSavedViews] = useState<{ viewid: string; viewname: string; viewcaption: string }[] | null>(null)
  const loadSavedViews = async () => {
    if (savedViews) return
    try {
      const { data } = await apiInstance.get(`/api/dashboard/cviews/${appProp}`)
      setSavedViews((data?.views || []).map((v: any) => ({ viewid: String(v.viewid), viewname: String(v.viewname || ''), viewcaption: String(v.viewcaption || v.viewname || '') })))
    } catch { setSavedViews([]) }
  }
  const editSavedView = async (viewid: string) => {
    if (!viewid || loading) return
    try {
      const { data } = await apiInstance.get(`/api/app-users/${appProp}/ai/dashboard/view/${encodeURIComponent(viewid)}`)
      setLastDash({ spec: data.spec, view: data.view, viewid: data.viewid })
      setDashMsgs((prev: any[]) => [...prev, { role: 'assistant', content: `✏️ Editing saved dashboard "${data.view.viewcaption}" (${data.view.viewname}). Describe the change, e.g. "add a pie by voucher type". Panels you keep stay where they are with their colours and settings, and Save dashboard updates this cView.` }])
    } catch (e: any) {
      const d = e?.response?.data
      setDashMsgs((prev: any[]) => [...prev, { role: 'assistant', content: '⚠️ Could not open that dashboard: ' + (d?.message || e?.message || 'unknown error') }])
    }
  }

  const newDash = () => {
    setLastDash(null)
    setDashMsgs((prev: any[]) => [...prev, { role: 'assistant', content: 'Starting a new dashboard. Describe it.' }])
  }

  // ── API: Form → change a saved form (safe changes only) ─────────────────────
  const [savedForms, setSavedForms] = useState<{ name: string; caption: string }[] | null>(null)
  const loadSavedForms = async () => {
    if (savedForms) return
    try {
      const { data } = await apiInstance.get(`/api/app-users/${appProp}/forms`)
      setSavedForms((data?.forms || []).map((f: any) => ({ name: String(f.name || '').trim(), caption: String(f.caption || f.name || '').trim() })).sort((a: any, b: any) => a.caption.localeCompare(b.caption)))
    } catch { setSavedForms([]) }
  }
  const editSavedForm = async (name: string) => {
    if (!name || loading) return
    try {
      const { data } = await apiInstance.get(`/api/app-users/${appProp}/forms/${encodeURIComponent(name)}`)
      const form = data?.data
      if (!form?.tscId) throw new Error('Form not found')
      setFormEdit({ form })
      setMessages((prev: any) => [...prev, { role: 'assistant', content: `✏️ Editing saved form "${String(form.caption || '').trim()}" (${name}). Describe the change, e.g. "add a Pincode field after City Name" or "change caption of State Name to State". Only safe changes are made here: captions, hide / show, read-only, new fields, moving fields. Removing fields or changing their type stays in css-dev.` }])
    } catch (e: any) {
      const d = e?.response?.data
      setMessages((prev: any) => [...prev, { role: 'assistant', content: '⚠️ Could not open that form: ' + (d?.message || e?.message || 'unknown error') }])
    }
  }
  const sendFormEdit = async () => {
    const text = input.trim(), files = filesOut()
    if ((!text && !files) || loading || !formEdit) return
    setMessages((prev: any) => [...prev, { role: 'user', content: text, ...(files ? { files: attach } : {}) }])
    setInput(''); setAttach([]); setLoading(true)
    try {
      const { data } = await apiInstance.post(`/api/app-users/${appProp}/form/ai-edit`, { prompt: text, files, form: formEdit.form })
      setFormEdit({ form: data.form })
      setMessages((prev: any) => [...prev, { role: 'assistant', kind: 'formedit', ...data }])
    } catch (e: any) {
      const d = e?.response?.data
      setMessages((prev: any) => [...prev, { role: 'assistant', content: '⚠️ ' + (d?.message || d?.error || 'Could not reach the AI. Please try again.') }])
    } finally { setLoading(false) }
  }
  // check again on the server, then save exactly as css-dev does (PUT /:app/form)
  const saveFormEdit = async (form: any) => {
    if (!form || formSaving) return
    setFormSaving(true)
    try {
      const { data: chk } = await apiInstance.post(`/api/app-users/${appProp}/form/ai-check`, { form })
      if (!chk?.status) throw new Error((chk?.problems || []).join(' ') || 'Safety check failed')
      await apiInstance.put(`/api/app-users/${appProp}/form`, form)
      const { data } = await apiInstance.get(`/api/app-users/${appProp}/forms/${encodeURIComponent(String(form.name).trim())}`)
      if (data?.data?.tscId) setFormEdit({ form: data.data })
      setMessages((prev: any) => [...prev, { role: 'assistant', content: `✅ Saved form "${String(form.caption || '').trim()}". Reopen the form to see the change. You can keep asking for changes here and save again.` }])
    } catch (e: any) {
      const d = e?.response?.data
      setMessages((prev: any) => [...prev, { role: 'assistant', content: '⚠️ Save failed: ' + (d?.message || d?.error?.message || d?.error || e?.message || 'unknown error') }])
    } finally { setFormSaving(false) }
  }
  // create the new form: check its code / tables are still free, then save exactly as css-dev does (POST /:app/form)
  const saveFormNew = async (form: any) => {
    if (!form || newSaving) return
    setNewSaving(true)
    try {
      const { data: chk } = await apiInstance.post(`/api/app-users/${appProp}/form/ai-new-check`, { form })
      if (!chk?.status) throw new Error((chk?.problems || []).join(' ') || 'Check failed')
      const { data: sv } = await apiInstance.post(`/api/app-users/${appProp}/form`, form)
      if (sv?.status === false) throw new Error(sv?.error?.message || sv?.message || 'Save failed')
      const name = String(form.name).trim()
      const { data } = await apiInstance.get(`/api/app-users/${appProp}/forms/${encodeURIComponent(name)}`)
      setNewForm(null); setSavedForms(null)
      if (data?.data?.tscId) setFormEdit({ form: data.data })   // further requests change the saved form (safe edits)
      setMessages((prev: any) => [...prev, { role: 'assistant', content: `✅ Created form "${String(form.caption).trim()}" (${name}) with table${form.tables.length > 1 ? 's' : ''} ${form.tables.map((x: any) => x.tableName).join(', ')}. Add it to the menu and give roles access in css-dev; set lookups, calculations and numbering there too. Changes you ask for here now change this saved form.` }])
    } catch (e: any) {
      const d = e?.response?.data
      setMessages((prev: any) => [...prev, { role: 'assistant', content: '⚠️ Save failed: ' + (d?.message || d?.error?.message || d?.error || e?.message || 'unknown error') }])
    } finally { setNewSaving(false) }
  }
  const previewForm = (form: any) => {
    const p = JSON.parse(JSON.stringify(form))
    p.documents?.forEach((d: any) => { if (!d.fields?.length) d.fields = d.groups?.flatMap((g: any) => g.items?.map((it: any) => it.field).filter(Boolean) || []) || [] })
    setPreviewTab('preview'); setPreviewPage(p)
  }

  // ── API send ────────────────────────────────────────────────────────────────
  const sendAPI = async () => {
    if (apiCat === 'report') return sendReport()
    if (apiCat === 'dashboard') return sendDash()
    if (formEdit) return sendFormEdit()
    const text = input.trim(), files = filesOut()
    if ((!text && !files) || loading) return
    setMessages((prev: any) => [...prev, { role: 'user', content: text, ...(files ? { files: attach } : {}) }])
    setInput(''); setAttach([]); setLoading(true)
    try {
      // Claude designs the form; the server builds the form JSON and checks its code / tables are free
      const { data } = await apiInstance.post(`/api/app-users/${appProp}/form/ai-new`, { prompt: text, files, previous: newForm?.spec || undefined })
      setNewForm({ spec: data.spec, form: data.form })
      setMessages((prev: any) => [...prev, { role: 'assistant', kind: 'formnew', ...data }])
    } catch (e: any) {
      const d = e?.response?.data
      setMessages((prev: any) => [...prev, { role: 'assistant', content: '⚠️ ' + (d?.message || d?.error || 'Could not reach the AI. Please try again.') }])
    } finally { setLoading(false) }
  }

  const renderMsg = (content: string) => {
    const bt = String.fromCharCode(96,96,96)
    const segs: any[] = []
    let rem = content
    while (rem.length > 0) {
      const s = rem.indexOf(bt); if (s===-1){segs.push({type:'text',content:rem});break}
      if (s>0) segs.push({type:'text',content:rem.slice(0,s)})
      const after=rem.slice(s+3),e=after.indexOf(bt); if(e===-1){segs.push({type:'text',content:rem.slice(s)});break}
      const block=after.slice(0,e),nl=block.indexOf(String.fromCharCode(10))
      segs.push({type:'code',lang:nl>=0?block.slice(0,nl):'',content:nl>=0?block.slice(nl+1):block})
      rem=after.slice(e+3)
    }
    return segs.map((seg,i)=>{
      if(seg.type==='code'){
        let parsed:any=null; try{parsed=JSON.parse(seg.content)}catch{try{parsed=JSON.parse(seg.content.replace(/,?\s*$/,'')+']}}]}}]}')}catch{}}
        return <div key={i} style={{margin:'8px 0',borderRadius:8,overflow:'hidden',border:'1px solid #e5e7eb'}}>
          <div style={{background:'#1e1e2e',padding:'6px 12px',display:'flex',alignItems:'center',justifyContent:'space-between'}}>
            <span style={{color:'#a6adc8',fontSize:11,fontWeight:600,textTransform:'uppercase'}}>{seg.lang||'code'}</span>
            <div style={{display:'flex',gap:6}}>
              {parsed?.documents&&<button onClick={()=>{parsed.documents.forEach((d:any)=>{if(!d.fields?.length)d.fields=d.groups?.flatMap((g:any)=>g.items?.map((it:any)=>it.field).filter(Boolean)||[])||[]});setPreviewTab('preview');setPreviewPage(parsed)}} style={{background:'#7c3aed',border:'none',borderRadius:4,padding:'2px 8px',color:'#fff',fontSize:11,cursor:'pointer',fontWeight:600}}>👁 Preview</button>}
              <button onClick={()=>copy(seg.content,'c'+i)} style={{background:copied==='c'+i?'#16a34a':'rgba(255,255,255,.1)',border:'none',borderRadius:4,padding:'2px 8px',color:'#fff',fontSize:11,cursor:'pointer'}}>{copied==='c'+i?'✓':'⎘'}</button>
            </div>
          </div>
          <pre style={{background:'#1e1e2e',color:'#cdd6f4',padding:'10px 12px',margin:0,fontSize:11,fontFamily:'monospace',lineHeight:1.5,maxHeight:280,overflowX:'auto'}}>{seg.content}</pre>
        </div>
      }
      return <div key={i}>{seg.content.split(String.fromCharCode(10)).map((l:string,j:number)=>(
        !l.trim()?<div key={j} style={{height:4}}/>:<p key={j} style={{margin:'1px 0',color:'#374151',fontSize:13}}>{l}</p>
      ))}</div>
    })
  }

  const Toolbar = () => (
    <div style={{background:'#fff',borderBottom:'1px solid #e5e7eb',padding:'8px 16px',display:'flex',alignItems:'center',gap:8,flexShrink:0}}>
      <div style={{width:28,height:28,borderRadius:6,background:`linear-gradient(135deg,${primary},#6366f1)`,display:'flex',alignItems:'center',justifyContent:'center',fontSize:14}}>🤖</div>
      <span style={{fontWeight:700,fontSize:14,color:'#111'}}>AI Form Builder</span>
      <span style={{color:'#d1d5db'}}>|</span>
      <div style={{display:'flex',background:'#f3f4f6',borderRadius:8,padding:2}}>
        {(['template','api'] as const).map(m=>(
          <button key={m} onClick={()=>setMode(m)} style={{border:'none',borderRadius:6,padding:'4px 14px',fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',background:mode===m?'#fff':'transparent',color:mode===m?primary:'#6b7280',boxShadow:mode===m?'0 1px 3px rgba(0,0,0,.1)':'none'}}>
            {m==='template'?'✨ Prompt Builder':'🤖 AI (API)'}
          </button>
        ))}
      </div>
    </div>
  )

  // ── PROMPT BUILDER MODE ──────────────────────────────────────────────────────
  if (mode === 'template') return (
    <div style={{display:'flex',flexDirection:'column',height:'100%',fontFamily:"'Outfit',sans-serif",background:'#f9fafb',overflow:'hidden'}}>
      <Toolbar />
      <div style={{flex:1,overflowY:'auto',padding:20,gap:16,display:'flex',flexDirection:'column'}}>

        {/* Prompt input panel */}
        <div style={{background:'#fff',borderRadius:12,border:'1px solid #e5e7eb',padding:20,flexShrink:0}}>
          {/* Form / Report toggle */}
          <div style={{display:'flex',gap:8,marginBottom:14}}>
            {(['form','report'] as const).map(c=>(
              <button key={c} onClick={()=>{setCategory(c);setGenerated(null);setPrompt('')}} style={{border:`2px solid ${category===c?primary:'#e5e7eb'}`,borderRadius:8,padding:'6px 18px',fontSize:13,fontWeight:700,cursor:'pointer',fontFamily:'inherit',background:category===c?primary:'#fff',color:category===c?'#fff':'#6b7280'}}>
                {c==='form'?'📋 Form':'📊 Report'}
              </button>
            ))}
            <span style={{fontSize:12,color:'#9ca3af',alignSelf:'center',marginLeft:4}}>
              {category==='form'?'Generate a new data entry form':'Generate a report with SQL query'}
            </span>
          </div>

          {/* Prompt textarea */}
          <div style={{marginBottom:12}}>
            <label style={{fontSize:12,fontWeight:600,color:'#374151',display:'block',marginBottom:6}}>
              {category==='form'?'📝 Describe your form:':'📝 Describe your report:'}
            </label>
            <textarea value={prompt} onChange={(e:any)=>setPrompt(e.target.value)}
              onKeyDown={(e:any)=>{if(e.key==='Enter'&&e.ctrlKey)generate()}}
              placeholder={category==='form'
                ?'e.g. Supplier Master with code, name, GSTIN, phone, email and address fields'
                :'e.g. Sales summary report by customer showing quantity and amount with date filter'}
              rows={3} style={{width:'100%',border:`1px solid ${error?'#ef4444':'#d1d5db'}`,borderRadius:8,padding:'10px 12px',fontSize:13,fontFamily:'inherit',resize:'vertical',outline:'none',lineHeight:1.6,boxSizing:'border-box'}}
              onFocus={(e:any)=>e.target.style.borderColor=primary}
              onBlur={(e:any)=>e.target.style.borderColor=error?'#ef4444':'#d1d5db'} />
            {error && <div style={{color:'#ef4444',fontSize:11,marginTop:4}}>{error}</div>}
          </div>

          <div style={{display:'flex',gap:8,alignItems:'center'}}>
            <button onClick={generate} style={{border:'none',borderRadius:8,padding:'8px 20px',background:primary,color:'#fff',fontSize:13,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>
              ✨ Generate {category==='form'?'Form':'Report'}
            </button>
            <button onClick={()=>{setPrompt('');setGenerated(null);setError('')}} style={{border:'1px solid #e5e7eb',borderRadius:8,padding:'8px 14px',background:'#fff',color:'#6b7280',fontSize:13,cursor:'pointer',fontFamily:'inherit'}}>
              ✕ Clear
            </button>
          </div>

          {/* Examples — admin templates only */}
          {adminTemplates.length > 0 && (
            <div style={{marginTop:14,borderTop:'1px solid #f3f4f6',paddingTop:12}}>
              <div style={{fontSize:11,fontWeight:600,color:'#9ca3af',marginBottom:6}}>EXAMPLES — click to use:</div>
              <div style={{display:'flex',flexWrap:'wrap',gap:6}}>
                {adminTemplates.map((t) => (
                  <button key={t.id} onClick={() => setPrompt(t.prompt)}
                    style={{border:'1px solid #bfdbfe',borderRadius:16,padding:'3px 10px',background:'#eff6ff',color:'#1d4ed8',fontSize:11,cursor:'pointer',fontFamily:'inherit',textAlign:'left',fontWeight:600}}>
                    {t.name}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Result panel */}
        {generated && (
          <div style={{ display:'flex', flexDirection:'column', gap:8 }}>

          {/* Chat edit panel */}
          {chatHistory.length > 0 && (
            <div style={{ background:'#fff', borderRadius:10, border:'1px solid #e5e7eb', padding:12, maxHeight:160, overflowY:'auto', flexShrink:0 }}>
              {chatHistory.map((m: any,i: number) => (
                <div key={i} style={{ marginBottom:6, fontSize:12 }}>
                  <span style={{ fontWeight:700, color: m.role==='user'?primary:'#16a34a', marginRight:6 }}>
                    {m.role==='user'?'You:':'AI:'}
                  </span>
                  <span style={{ color:'#374151' }}>{m.text}</span>
                </div>
              ))}
            </div>
          )}

          {/* Hints panel */}
          {showHints && (
            <div style={{ background:'#f0f9ff', border:'1px solid #bae6fd', borderRadius:8, padding:12, flexShrink:0, fontSize:11, color:'#0369a1' }}>
              <div style={{ fontWeight:700, marginBottom:6, fontSize:12 }}>✏️ Edit Commands</div>
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'4px 16px' }}>
                {[
                  ['Form name','form name to gpo'],
                  ['Form caption','caption to General Purchase Order'],
                  ['DC caption','dc1 caption to Header Details'],
                  ['DC table','dc1 table to gpoa'],
                  ['Field hidden','set finyear hidden true'],
                  ['Field readonly','set docid readonly true'],
                  ['Field caption','set company caption Exporter'],
                  ['Field colWith','set company col 6'],
                  ['Field mode','set finyear mode Input'],
                  ['Field SQL','set item sql select id,name from table order by 2'],
                  ['Field reference','set company reference true company companyid'],
                  ['Add field','add field remarks to dc1'],
                  ['Field type','set amount type numeric'],
                  ['Field type','set remarks type textarea'],
                  ['Expression','set prefix expression concat(unitcode,\'\'/PO/\',finyear,\'/\')'],
                  ['Remove field','remove field ccode'],
                ].map(([label, cmd], i) => (
                  <div key={i} style={{ display:'flex', gap:6, alignItems:'flex-start', padding:'2px 0' }}>
                    <span style={{ color:'#0369a1', fontWeight:600, whiteSpace:'nowrap' as any, minWidth:90 }}>{label}:</span>
                    <span style={{ color:'#374151', fontFamily:'monospace', cursor:'pointer', textDecoration:'underline dotted' }}
                      onClick={() => setChatInput(cmd)}>
                      {cmd}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Chat input */}
          <div style={{ display:'flex', gap:8, flexShrink:0 }}>
            <input value={chatInput} onChange={(e:any)=>setChatInput(e.target.value)}
              onKeyDown={(e:any)=>{if(e.key==='Enter')sendChat()}}
              placeholder='e.g. "set finyear hidden true" | "dc1 caption to Header" | "set item sql select..." | click ? for help'
              style={{ flex:1, border:`1px solid ${primary}44`, borderRadius:8, padding:'7px 12px', fontSize:12, outline:'none', fontFamily:'inherit' }} />
            <button onClick={()=>setShowHints((h:any)=>!h)}
              title="Show edit commands"
              style={{ border:`1px solid ${primary}44`, borderRadius:8, padding:'7px 10px', background:showHints?primary:'#fff', color:showHints?'#fff':primary, fontSize:14, cursor:'pointer', fontWeight:700 }}>
              ?
            </button>
            <button onClick={sendChat} disabled={!chatInput.trim()||chatLoading}
              style={{ border:'none', borderRadius:8, padding:'7px 14px', background:chatInput.trim()&&!chatLoading?primary:'#e5e7eb', color:'#fff', fontSize:12, fontWeight:600, cursor:'pointer', fontFamily:'inherit', whiteSpace:'nowrap' as any }}>
              {chatLoading?'⏳':'✏️ Apply'}
            </button>
          </div>

          <div style={{
            background:'#fff',borderRadius:fullscreen?0:12,
            border:fullscreen?'none':'1px solid #e5e7eb',
            display:'flex',flexDirection:'column',overflow:'hidden',
            height: fullscreen ? '100vh' : 600,
            ...(fullscreen ? {position:'fixed',inset:0,zIndex:9998,borderRadius:0} : {})
          }}>
            {/* Tabs */}
            <div style={{borderBottom:'1px solid #e5e7eb',display:'flex',alignItems:'center',padding:'0 16px'}}>
              <span style={{fontWeight:700,fontSize:14,marginRight:12,padding:'10px 0',color:'#111'}}>
                {generated.caption}
              </span>
              {generated.form && (['preview','json'] as const).map(tab=>(
                <button key={tab} onClick={()=>setActiveTab(tab)} style={{border:'none',background:'none',cursor:'pointer',padding:'10px 12px',fontSize:12,fontWeight:600,color:activeTab===tab?primary:'#6b7280',borderBottom:activeTab===tab?`2px solid ${primary}`:'2px solid transparent',fontFamily:'inherit'}}>
                  {tab==='preview'?'👁 Preview':'{ } JSON Schema'}
                </button>
              ))}
              {!generated.form && (
                <button onClick={()=>setActiveTab('json')} style={{border:'none',background:'none',cursor:'pointer',padding:'10px 12px',fontSize:12,fontWeight:600,color:primary,borderBottom:`2px solid ${primary}`,fontFamily:'inherit'}}>🗄 SQL Query</button>
              )}
              <div style={{marginLeft:'auto',display:'flex',gap:6}}>
                {activeTab==='preview' && generated?.form && (
                  <button onClick={()=>setDesignMode((d:boolean)=>!d)}
                    style={{border:`1px solid ${designMode?primary:'#e5e7eb'}`,borderRadius:6,padding:'4px 10px',background:designMode?primary:'#fff',color:designMode?'#fff':'#374151',fontSize:12,cursor:'pointer',fontWeight:600,fontFamily:'inherit'}}>
                    ✏ Design
                  </button>
                )}
                <button onClick={()=>setFullscreen((f: any)=>!f)} style={{border:'1px solid #e5e7eb',borderRadius:6,padding:'4px 10px',background:'#fff',color:'#374151',fontSize:12,cursor:'pointer',fontWeight:600,fontFamily:'inherit'}} title={fullscreen?'Exit Fullscreen':'Fullscreen'}>
                  {fullscreen?'⤓ Exit':'⤢ Full'}
                </button>
                <button onClick={()=>copy(activeTab==='json'?JSON.stringify(generated.form,null,2):generated.sql||'',activeTab)}
                  style={{border:`1px solid ${primary}44`,borderRadius:6,padding:'4px 10px',background:copied===activeTab?'#16a34a':'#fff',color:copied===activeTab?'#fff':primary,fontSize:12,cursor:'pointer',fontWeight:600,fontFamily:'inherit'}}>
                  {copied===activeTab?'✓ Copied':'⎘ Copy'}
                </button>
                {generated?.form && (
                  <button onClick={saveToApp} disabled={saving}
                    style={{border:'none',borderRadius:6,padding:'4px 14px',background:saving?'#9ca3af':'#16a34a',color:'#fff',fontSize:12,cursor:saving?'default':'pointer',fontWeight:600,fontFamily:'inherit',display:'flex',alignItems:'center',gap:5}}>
                    {saving ? '⏳ Saving...' : '💾 Save to App'}
                  </button>
                )}
              </div>
            </div>
            <div style={{flex:1,overflow:'hidden',display:'flex',minHeight:0}}>
              {activeTab==='preview'&&generated.form&&!designMode&&(
                <div style={{flex:1,overflow:'auto'}}>
                  <FormPreview key={'fp_'+formVersion} page={generated.form} hideToolbarSave />
                </div>
              )}
              {activeTab==='preview'&&generated.form&&designMode&&(
                <div style={{display:'flex',width:'100%',height:'100%',overflow:'hidden'}}>
                  {/* Left: Structure tree */}
                  <DesignPanelLeft form={generated.form} sel={designSel} adminMappings={designAdminMappings} onSel={setDesignSel} onFormSel={()=>{ setDesignSel({type:'form'}); setDesignPatch({caption:generated.form?.caption??'',name:generated.form?.name??''}) }} onFieldSel={(dcName,fieldName)=>{setDesignSel({type:'field',dcName,fieldName});const dc=generated.form?.documents?.find((d:any)=>d.name===dcName);const f=dc?.fields?.find((x:any)=>x.name===fieldName);if(f)setDesignPatch({caption:f.caption??'',colWith:f.colWith??3,readonly:!!f.readonly,hidden:!!f.hidden,modeOfEntry:f.modeOfEntry??'Input',defaultValue:f.defaultValue??'',expression:f.expression??'',exprMode:f.exprMode??'none',fieldType:f.fieldType??'character',sqlStr:typeof f.sql==='string'?f.sql:(f.sql?.sql??'')})}} onDcSel={(dcName)=>{setDesignSel({type:'dc',dcName});const dc=generated.form?.documents?.find((d:any)=>d.name===dcName);if(dc)setDesignPatch({caption:dc.caption??'',tableName:dc.tableName??'',noofCol:dc.noofCol??12})}} onUpdate={(newForm:any)=>{setGenerated((g:any)=>({...g,form:newForm}));setFormVersion((v:number)=>v+1)}} />
                  {/* Center: Preview */}
                  <div style={{flex:1,overflow:'auto',borderLeft:'1px solid #e5e7eb',borderRight:'1px solid #e5e7eb'}}>
                    <FormPreview key={'fp_'+formVersion} page={generated.form} hideToolbarSave />
                  </div>
                  {/* Right: Property Settings */}
                  <DesignPanelRight sel={designSel} patch={designPatch} setPatch={setDesignPatch} form={generated.form} onUpdate={(newForm:any)=>{setGenerated((g:any)=>({...g,form:newForm}));setFormVersion((v:number)=>v+1)}} primary={primary} />
                </div>
              )}
              {activeTab==='json'&&<pre style={{margin:0,padding:20,fontSize:12,fontFamily:'monospace',lineHeight:1.6,background:'#1e1e2e',color:'#cdd6f4',minHeight:'100%',flex:1,overflow:'auto'}}>{JSON.stringify(generated.form,null,2)}</pre>}
            </div>
          </div>
          </div>
        )}
      </div>
    </div>
  )

  // ── API MODE ─────────────────────────────────────────────────────────────────
  return (
    <div style={{display:'flex',flexDirection:'column',height:'100%',fontFamily:"'Outfit',sans-serif",background:'#f9fafb'}}>
      <Toolbar />
      <div style={{background:'#fff',borderBottom:'1px solid #e5e7eb',padding:'6px 16px',display:'flex',alignItems:'center',gap:8,flexShrink:0}}>
        <div role="tablist" aria-label="What to build" style={{display:'flex',background:'#f3f4f6',borderRadius:8,padding:2}}>
          {(['form','report','dashboard'] as const).map(c=>(
            <button key={c} role="tab" aria-selected={apiCat===c} onClick={()=>setApiCat(c)} style={{border:'none',borderRadius:6,padding:'4px 14px',fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',background:apiCat===c?'#fff':'transparent',color:apiCat===c?primary:'#6b7280',boxShadow:apiCat===c?'0 1px 3px rgba(0,0,0,.1)':'none'}}>
              {c==='form'?'📋 Form':c==='report'?'📊 Report':'📈 Dashboard'}
            </button>
          ))}
        </div>
        <span style={{fontSize:12,color:'#6b7280'}}>{apiCat==='form'?(formEdit?`Changing saved form ${String(formEdit.form?.name||'').trim()}`:'Design a new form'):`Build a ${apiCat} from ${appProp || 'this app'}'s tables`}</span>
        {apiCat==='form'&&<select aria-label="Edit a saved form" value="" disabled={loading} onFocus={loadSavedForms} onMouseDown={loadSavedForms} onChange={(e:any)=>editSavedForm(e.target.value)} style={{marginLeft:'auto',border:'1px solid #d1d5db',borderRadius:6,padding:'4px 8px',fontSize:12,fontFamily:'inherit',background:'#fff',maxWidth:240}}>
          <option value="">✏️ Edit saved form…</option>
          {savedForms===null&&<option value="" disabled>Loading…</option>}
          {(savedForms||[]).map(f=><option key={f.name} value={f.name}>{f.caption} ({f.name})</option>)}
        </select>}
        {apiCat==='form'&&(formEdit||newForm)&&<button onClick={()=>{setFormEdit(null);setNewForm(null);setMessages((prev: any)=>[...prev,{role:'assistant',content:'New form: describe the form you need, or attach a picture / PDF of it.'}])}} disabled={loading} style={{border:'1px solid #d1d5db',background:'#fff',borderRadius:6,padding:'4px 10px',fontSize:12,cursor:'pointer',fontFamily:'inherit'}}>New form</button>}
        {apiCat==='dashboard'&&<select aria-label="Edit a saved dashboard" value="" disabled={loading} onFocus={loadSavedViews} onMouseDown={loadSavedViews} onChange={(e:any)=>editSavedView(e.target.value)} style={{marginLeft:'auto',border:'1px solid #d1d5db',borderRadius:6,padding:'4px 8px',fontSize:12,fontFamily:'inherit',background:'#fff',maxWidth:240}}>
          <option value="">✏️ Edit saved dashboard…</option>
          {savedViews===null&&<option value="" disabled>Loading…</option>}
          {(savedViews||[]).map(v=><option key={v.viewid} value={v.viewid}>{v.viewcaption} ({v.viewname})</option>)}
        </select>}
        {apiCat==='dashboard'&&lastDash&&<button onClick={newDash} disabled={loading} style={{border:'1px solid #d1d5db',background:'#fff',borderRadius:6,padding:'4px 10px',fontSize:12,cursor:'pointer',fontFamily:'inherit'}}>New dashboard</button>}
        {apiCat==='report'&&<select aria-label="Edit a saved report" value="" disabled={loading} onFocus={loadSavedReports} onMouseDown={loadSavedReports} onChange={(e:any)=>editSavedReport(e.target.value)} style={{marginLeft:'auto',border:'1px solid #d1d5db',borderRadius:6,padding:'4px 8px',fontSize:12,fontFamily:'inherit',background:'#fff',maxWidth:240}}>
          <option value="">✏️ Edit saved report…</option>
          {savedReports===null&&<option value="" disabled>Loading…</option>}
          {(savedReports||[]).map(r=><option key={String(r.iviewid)} value={String(r.iviewid)}>{r.rcaption} ({r.rname})</option>)}
        </select>}
        {apiCat==='report'&&lastReport&&<button onClick={newReport} disabled={loading} style={{border:'1px solid #d1d5db',background:'#fff',borderRadius:6,padding:'4px 10px',fontSize:12,cursor:'pointer',fontFamily:'inherit'}}>New report</button>}
      </div>
      <div style={{flex:1,overflowY:'auto',padding:'12px 16px',display:'flex',flexDirection:'column',gap:10}}>
        {(apiCat==='report'?rptMsgs:apiCat==='dashboard'?dashMsgs:messages).map((msg: any,i: number)=>(
          <div key={i} style={{display:'flex',gap:8,flexDirection:msg.role==='user'?'row-reverse':'row'}}>
            <div style={{width:28,height:28,borderRadius:'50%',flexShrink:0,background:msg.role==='user'?primary:'#6366f1',display:'flex',alignItems:'center',justifyContent:'center',fontSize:12,color:'#fff',fontWeight:700}}>{msg.role==='user'?'U':'🤖'}</div>
            <div style={{maxWidth:msg.kind==='report'||msg.kind==='dashboard'||msg.kind==='formedit'||msg.kind==='formnew'?'calc(100% - 36px)':'85%',minWidth:0,background:msg.role==='user'?primary:'#fff',color:msg.role==='user'?'#fff':'#111',borderRadius:msg.role==='user'?'10px 3px 10px 10px':'3px 10px 10px 10px',padding:'8px 12px',boxShadow:'0 1px 3px rgba(0,0,0,.08)',border:msg.role==='assistant'?'1px solid #e5e7eb':'none',fontSize:13}}>
              {msg.kind==='report'
                ? <AIReportCard data={msg} primary={primary} saving={rptSaving} isLatest={lastReport?.report===msg.report} onSave={()=>saveReport(msg.report)} />
                : msg.kind==='formnew'
                ? <AIFormNewCard data={msg} primary={primary} saving={newSaving} isLatest={newForm?.form===msg.form} onSave={()=>saveFormNew(msg.form)} onPreview={()=>previewForm(msg.form)} />
                : msg.kind==='formedit'
                ? <AIFormEditCard data={msg} primary={primary} saving={formSaving} isLatest={formEdit?.form===msg.form} onSave={()=>saveFormEdit(msg.form)} onPreview={()=>previewForm(msg.form)} />
                : msg.kind==='dashboard'
                ? <AIDashCard data={msg} primary={primary} saving={dashSaving} isLatest={lastDash?.view===msg.view} onSave={(n,c)=>saveDash(msg.view,n,c)} onPreview={(n,c)=>setDashPreview({ ...msg.view, viewname: n || msg.view.viewname, viewcaption: c || msg.view.viewcaption })} />
                : msg.role==='assistant'?renderMsg(msg.content):<>{msg.files?.length>0&&<div style={{display:'flex',flexWrap:'wrap',gap:4,marginBottom:msg.content?6:0}}>{msg.files.map((a: any,k: number)=><span key={k} title={a.name} style={{background:'rgba(255,255,255,.2)',borderRadius:4,padding:'1px 6px',fontSize:11,maxWidth:180,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{a.media_type==='application/pdf'?'📄':'🖼'} {a.name}</span>)}</div>}{msg.content}</>}
            </div>
          </div>
        ))}
        {loading&&<div style={{display:'flex',gap:8}}><div style={{width:28,height:28,borderRadius:'50%',background:'#6366f1',display:'flex',alignItems:'center',justifyContent:'center'}}>🤖</div><div style={{background:'#fff',border:'1px solid #e5e7eb',borderRadius:'3px 10px 10px 10px',padding:'10px 14px'}}><div style={{display:'flex',gap:3}}>{[0,1,2].map(n=><div key={n} style={{width:6,height:6,borderRadius:'50%',background:'#6366f1',animation:`bounce 1.2s ${n*0.2}s ease-in-out infinite`}}/>)}<style>{`@keyframes bounce{0%,80%,100%{transform:scale(0)}40%{transform:scale(1)}}`}</style></div></div></div>}
        <div ref={bottomRef}/>
      </div>
      {/* composer: one box — files, text, then 📎 and Send; right padding keeps Send clear of the floating chatbot button */}
      <div style={{padding:'10px 88px 12px 16px',background:'#fff',borderTop:'1px solid #e5e7eb'}}>
        <style>{`.aia-box{border:1px solid #d1d5db;border-radius:10px;background:#fff;transition:border-color .15s,box-shadow .15s}
.aia-box:focus-within{border-color:${primary};box-shadow:0 0 0 3px ${primary}22}
.aia-attach{width:32px;height:32px;border-radius:8px;border:none;background:transparent;color:#4b5563;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0;transition:background .15s,color .15s}
.aia-attach:hover:not(:disabled){background:#f3f4f6;color:#111827}
.aia-attach:disabled{cursor:default;opacity:.5}
.aia-attach:focus-visible,.aia-send:focus-visible{outline:2px solid ${primary};outline-offset:2px}
.aia-send{width:32px;height:32px;border-radius:8px;border:none;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;transition:background .15s}`}</style>
        <div className="aia-box">
          {attach.length>0&&(
            <div style={{padding:'8px 10px 0',display:'flex',flexWrap:'wrap',gap:6}}>
              {attach.map((a,k)=>(
                <span key={k} style={{display:'inline-flex',alignItems:'center',gap:4,border:'1px solid #e5e7eb',borderRadius:6,padding:'2px 2px 2px 8px',fontSize:12,background:'#f9fafb',maxWidth:240}}>
                  <span aria-hidden>{a.media_type==='application/pdf'?'📄':'🖼'}</span>
                  <span style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}} title={a.name}>{a.name}</span>
                  <span style={{color:'#6b7280',fontSize:11,flexShrink:0}}>{a.size>=1048576?(a.size/1048576).toFixed(1)+' MB':Math.max(1,Math.round(a.size/1024))+' KB'}</span>
                  <button type="button" onClick={()=>setAttach(prev=>prev.filter((_,j)=>j!==k))} aria-label={`Remove ${a.name}`} title="Remove" style={{border:'none',background:'none',cursor:'pointer',color:'#6b7280',fontSize:12,width:22,height:22,borderRadius:4,lineHeight:1}}>✕</button>
                </span>
              ))}
            </div>
          )}
          <textarea value={input} onPaste={(e:any)=>{const fl=Array.from(e.clipboardData?.files||[]) as File[];if(fl.length){e.preventDefault();void addFiles(fl)}}} onChange={(e:any)=>setInput(e.target.value)} onKeyDown={(e:any)=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendAPI()}}} placeholder={apiCat==='report'?(lastReport?'Ask for a change (e.g. add a Narration column), or describe a new report…':'Describe the report…'):apiCat==='dashboard'?(lastDash?'Ask for a change (e.g. add a pie by voucher type), or describe a new dashboard…':'Describe the dashboard…'):formEdit?'Describe the change (e.g. add a Pincode field after City Name)…':newForm?'Ask for a change (e.g. add a Remarks field), or click New form…':'Describe the form…'} aria-label={apiCat==='report'?'Describe the report':apiCat==='dashboard'?'Describe the dashboard':'Describe the form'} rows={2} style={{display:'block',width:'100%',boxSizing:'border-box',border:'none',background:'transparent',padding:'10px 12px 4px',fontSize:13,fontFamily:'inherit',resize:'none',outline:'none',lineHeight:1.5}}/>
          <div style={{display:'flex',alignItems:'center',gap:6,padding:'2px 6px 6px'}}>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp,application/pdf" multiple hidden onChange={(e:any)=>{void addFiles(e.target.files);e.target.value=''}}/>
            <button type="button" className="aia-attach" onClick={()=>fileRef.current?.click()} disabled={loading||attach.length>=5} title="Attach an image or PDF (paper form, screenshot, sample document) — or paste an image" aria-label="Attach image or PDF">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
            </button>
            <span style={{fontSize:11,color:'#9ca3af',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{attach.length?`${attach.length} of 5 files`:'Image or PDF, up to 5 files'} · Enter to send, Shift+Enter for a new line</span>
            {(()=>{const can=(!!input.trim()||attach.length>0)&&!loading;return(
            <button onClick={sendAPI} disabled={!can} aria-label="Send" title="Send" className="aia-send" style={{marginLeft:'auto',background:can?primary:'#e5e7eb',color:can?'#fff':'#9ca3af',cursor:can?'pointer':'default'}}>
              {loading?<span style={{fontSize:13}}>⏳</span>:<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>}
            </button>)})()}
          </div>
        </div>
      </div>
      {dashPreview&&(
        <div role="dialog" aria-label="Dashboard preview" style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.6)',zIndex:9999,display:'flex',flexDirection:'column'}}>
          <div style={{background:'#fff',margin:20,borderRadius:12,flex:1,display:'flex',flexDirection:'column',overflow:'hidden',boxShadow:'0 20px 60px rgba(0,0,0,0.3)'}}>
            <div style={{padding:'8px 16px',borderBottom:'1px solid #e5e7eb',display:'flex',alignItems:'center',gap:10,background:'#f9fafb',flexShrink:0}}>
              <span style={{fontWeight:700,fontSize:14}}>👁 Preview — {dashPreview.viewcaption}</span>
              <span style={{fontSize:11,color:'#6b7280'}}>Not saved yet. Live data, filters work.</span>
              <button onClick={()=>setDashPreview(null)} style={{marginLeft:'auto',background:'#ef4444',border:'none',borderRadius:6,padding:'4px 12px',color:'#fff',fontSize:12,cursor:'pointer',fontWeight:600}}>✕ Close</button>
            </div>
            <div style={{flex:1,overflow:'auto',display:'flex',flexDirection:'column',minHeight:0}}>
              <Suspense fallback={<div style={{padding:20,color:'#6b7280',fontSize:13}}>Loading viewer…</div>}>
                <CViewPreview view={dashPreview} />
              </Suspense>
            </div>
          </div>
        </div>
      )}
      {previewPage&&(
        <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.6)',zIndex:9999,display:'flex',flexDirection:'column'}}>
          <div style={{background:'#fff',margin:20,borderRadius:12,flex:1,display:'flex',flexDirection:'column',overflow:'hidden',boxShadow:'0 20px 60px rgba(0,0,0,0.3)'}}>
            <div style={{padding:'0 16px',borderBottom:'1px solid #e5e7eb',display:'flex',alignItems:'center',background:'#f9fafb',flexShrink:0}}>
              <span style={{fontWeight:700,fontSize:14,marginRight:12,padding:'10px 0'}}>{previewPage.caption}</span>
              {(['preview','json'] as const).map(tab=>(
                <button key={tab} onClick={()=>setPreviewTab(tab)} style={{border:'none',background:'none',cursor:'pointer',padding:'10px 12px',fontSize:12,fontWeight:600,color:previewTab===tab?primary:'#6b7280',borderBottom:previewTab===tab?`2px solid ${primary}`:'2px solid transparent',fontFamily:'inherit'}}>
                  {tab==='preview'?'👁 Preview':'{ } JSON'}
                </button>
              ))}
              <button onClick={()=>setPreviewPage(null)} style={{marginLeft:'auto',background:'#ef4444',border:'none',borderRadius:6,padding:'4px 12px',color:'#fff',fontSize:12,cursor:'pointer',fontWeight:600}}>✕ Close</button>
            </div>
            <div style={{flex:1,overflow:'auto'}}>
              {previewTab==='preview'?<FormPreview page={previewPage} hideToolbarSave/>:<pre style={{margin:0,padding:20,fontSize:11,fontFamily:'monospace',background:'#1e1e2e',color:'#cdd6f4',minHeight:'100%'}}>{JSON.stringify(previewPage,null,2)}</pre>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}