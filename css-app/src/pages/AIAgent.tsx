import { useState, useRef, useEffect } from 'react'
import toast from 'react-hot-toast'
import { apiInstance } from '../api'
import FormPreview from '../form/FormPreview'

interface AIAgentProps { primary?: string; app?: string }

// ── Load admin-configured mappings from server API ────────────────────────────
async function loadAdminMappings(app: string): Promise<{ mappings: any[]; templates: any[] }> {
  try {
    const res = await fetch(`/api/ai/mappings/${app}`)
    const data = await res.json()
    return { mappings: data.mappings || [], templates: data.templates || [] }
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
  const [messages, setMessages] = useState([{ role: 'assistant', content: 'Describe the form you need.' }])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [previewPage, setPreviewPage] = useState<any>(null)
  const [previewTab, setPreviewTab] = useState<'preview'|'json'>('preview')
  const bottomRef = useRef<any>(null)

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

  // ── API send ────────────────────────────────────────────────────────────────
  const sendAPI = async () => {
    if (!input.trim() || loading) return
    const userMsg = { role: 'user' as const, content: input.trim() }
    setMessages((prev: any) => [...prev, userMsg])
    setInput(''); setLoading(true)
    try {
      const csrf = document.cookie.split(';').map(c=>c.trim()).find(c=>c.startsWith('csrf_token='))?.split('=')[1]||''
      const res = await fetch('/api/ai/chat', { method:'POST', headers:{'Content-Type':'application/json','X-CSRF-Token':csrf}, body: JSON.stringify({ model:'claude-sonnet-4-6', max_tokens:8000, system:`Generate CSS V3 form JSON. Max 8 fields, one dc1, one group. Wrap JSON in \`\`\`json and SQL in \`\`\`sql blocks.`, messages:[...messages,userMsg].map(m=>({role:m.role,content:m.content})) }) })
      const data = await res.json()
      setMessages((prev: any) => [...prev, { role:'assistant', content: data.content?.[0]?.text || data.error || 'No response' }])
    } catch { setMessages((prev: any) => [...prev, { role:'assistant', content:'Error connecting to AI.' }]) }
    finally { setLoading(false) }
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
      <div style={{flex:1,overflowY:'auto',padding:'12px 16px',display:'flex',flexDirection:'column',gap:10}}>
        {messages.map((msg: any,i: number)=>(
          <div key={i} style={{display:'flex',gap:8,flexDirection:msg.role==='user'?'row-reverse':'row'}}>
            <div style={{width:28,height:28,borderRadius:'50%',flexShrink:0,background:msg.role==='user'?primary:'#6366f1',display:'flex',alignItems:'center',justifyContent:'center',fontSize:12,color:'#fff',fontWeight:700}}>{msg.role==='user'?'U':'🤖'}</div>
            <div style={{maxWidth:'85%',background:msg.role==='user'?primary:'#fff',color:msg.role==='user'?'#fff':'#111',borderRadius:msg.role==='user'?'10px 3px 10px 10px':'3px 10px 10px 10px',padding:'8px 12px',boxShadow:'0 1px 3px rgba(0,0,0,.08)',border:msg.role==='assistant'?'1px solid #e5e7eb':'none',fontSize:13}}>
              {msg.role==='assistant'?renderMsg(msg.content):msg.content}
            </div>
          </div>
        ))}
        {loading&&<div style={{display:'flex',gap:8}}><div style={{width:28,height:28,borderRadius:'50%',background:'#6366f1',display:'flex',alignItems:'center',justifyContent:'center'}}>🤖</div><div style={{background:'#fff',border:'1px solid #e5e7eb',borderRadius:'3px 10px 10px 10px',padding:'10px 14px'}}><div style={{display:'flex',gap:3}}>{[0,1,2].map(n=><div key={n} style={{width:6,height:6,borderRadius:'50%',background:'#6366f1',animation:`bounce 1.2s ${n*0.2}s ease-in-out infinite`}}/>)}<style>{`@keyframes bounce{0%,80%,100%{transform:scale(0)}40%{transform:scale(1)}}`}</style></div></div></div>}
        <div ref={bottomRef}/>
      </div>
      <div style={{padding:'10px 16px',background:'#fff',borderTop:'1px solid #e5e7eb',display:'flex',gap:8}}>
        <textarea value={input} onChange={(e:any)=>setInput(e.target.value)} onKeyDown={(e:any)=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendAPI()}}} placeholder="Describe the form..." rows={2} style={{flex:1,border:'1px solid #d1d5db',borderRadius:8,padding:'8px 10px',fontSize:13,fontFamily:'inherit',resize:'none',outline:'none',lineHeight:1.5}}/>
        <button onClick={sendAPI} disabled={!input.trim()||loading} style={{width:40,height:40,borderRadius:8,border:'none',background:input.trim()&&!loading?primary:'#e5e7eb',color:'#fff',fontSize:16,cursor:input.trim()&&!loading?'pointer':'default',flexShrink:0,alignSelf:'flex-end'}}>{loading?'⏳':'↑'}</button>
      </div>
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