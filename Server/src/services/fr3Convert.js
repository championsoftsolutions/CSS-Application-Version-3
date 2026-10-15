'use strict';
/**
 * fr3Convert.js — FastReport VCL (.fr3, Delphi / old Axpert desktop) → FastReport .NET (.frx)
 *
 * Converts: page, bands (title, page header/footer, summary, column header/footer,
 * master/detail/subdetail data, header/footer, group header/footer, child, overlay),
 * memo / sysmemo → TextObject, line, shape, picture, checkbox, barcode,
 * CrossView → MatrixObject (captions from PropData), queries → TableDataSource with
 * :PARAM → CommandParameter, SUM/MAX/MIN/AVG/COUNT(<ds."f">, Band) → Totals.
 *
 * NOT converted (reported as warnings): PascalScript code and events, Rich text,
 * charts, subreports, embedded pictures, Delphi-only functions inside expressions.
 * Columns of the data sources are NOT written here: the renderer's schema step
 * (FrxRender --format schema) asks the database and saves them with exact types.
 *
 * Pure JS, no dependencies.
 */

// ── Tiny XML reader (fr3 is simple element/attribute XML) ────────────────────
function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function parseXml(text) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<\/([\w.:-]+)\s*>|<([\w.:-]+)((?:\s+[\w.:-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
    if (!m[2]) continue;
    const attrs = {};
    const ar = /([\w.:-]+)\s*=\s*"([^"]*)"/g; let a;
    while ((a = ar.exec(m[3] || ''))) attrs[a[1]] = decodeEntities(a[2]);
    const node = { tag: m[2], attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!m[4]) stack.push(node);
  }
  return root;
}

// ── XML writer helpers ───────────────────────────────────────────────────────
const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/\r\n|\r|\n/g, '&#13;&#10;');
function el(tag, attrs, children) {
  const a = Object.entries(attrs).filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  if (!children || !children.length) return `<${tag}${a}/>`;
  return `<${tag}${a}>\n${children.join('\n')}\n</${tag}>`;
}
const num = (v, d = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
const r2 = (v) => String(Math.round(num(v) * 100) / 100);

// ── Value conversions ────────────────────────────────────────────────────────
const SYSTEM_COLORS = {
  '-16777208': '#000000', // clWindowText
  '-16777211': '#FFFFFF', // clWindow
  '-16777201': '#F0F0F0', // clBtnFace
  '-16777200': '#A0A0A0', // clBtnShadow
  '-16777198': '#000000', // clBtnText
};
function color(v, { allowNone = false } = {}) {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  if (s === '536870911' || s.toLowerCase() === 'clnone') return allowNone ? 'none' : null;
  if (SYSTEM_COLORS[s]) return SYSTEM_COLORS[s];
  const n = parseInt(s, 10);
  if (!Number.isFinite(n) || n < 0) return null;
  const r = n & 0xff, g = (n >> 8) & 0xff, b = (n >> 16) & 0xff;       // Delphi TColor = $00BBGGRR
  return `#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}
/** .NET frx writes colours as "R, G, B" (or a name) — convert the #RRGGBB used internally. */
function frxColor(hex) {
  if (!hex || hex === 'none') return undefined;
  if (hex === '#FFFFFF') return 'White'; if (hex === '#000000') return 'Black';
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}
function font(a, fallback) {
  if (a['ParentFont'] === 'True' && fallback) return fallback;
  const name = a['Font.Name'] || (fallback ? fallback.split(',')[0] : 'Arial');
  let size = 10;
  if (a['Font.Height'] !== undefined) size = Math.round((Math.abs(num(a['Font.Height'])) * 72 / 96) * 4) / 4;
  else if (a['Font.Size'] !== undefined) size = num(a['Font.Size'], 10);
  const st = num(a['Font.Style']);
  const styles = [];
  if (st & 1) styles.push('Bold'); if (st & 2) styles.push('Italic');
  if (st & 4) styles.push('Underline'); if (st & 8) styles.push('Strikeout');
  return `${name}, ${size}pt${styles.length ? `, style=${styles.join(', ')}` : ''}`;
}
function border(a) {
  const typ = num(a['Frame.Typ']);
  if (!typ) return {};
  const lines = typ === 15 ? 'All'
    : [[1, 'Left'], [2, 'Right'], [4, 'Top'], [8, 'Bottom']].filter(([b]) => typ & b).map(([, n]) => n).join(', ');
  const out = { 'Border.Lines': lines };
  const c = color(a['Frame.Color']); if (c && c !== '#000000') out['Border.Color'] = frxColor(c);
  if (a['Frame.Width'] && num(a['Frame.Width']) !== 1) out['Border.Width'] = r2(a['Frame.Width']);
  return out;
}
const HALIGN = { haCenter: 'Center', haRight: 'Right', haBlock: 'Justify' };
const VALIGN = { vaCenter: 'Center', vaBottom: 'Bottom' };

/** Delphi date format → .NET (mm = month unless right after h/hh, n/nn = minutes). */
function delphiDateFormat(f) {
  return String(f)
    .replace(/(h+)(\W*)mm/gi, '$1$2@@') .replace(/nn/gi, '@@')
    .replace(/mmmm/g, 'MMMM').replace(/mmm/g, 'MMM').replace(/mm/g, 'MM').replace(/(^|[^M])m(?!M)/g, '$1M')
    .replace(/@@/g, 'mm').replace(/ampm/gi, 'tt').replace(/yyyy/gi, 'yyyy').replace(/dddd/g, 'dddd');
}
function displayFormat(a) {
  const kind = a['DisplayFormat.Kind'];
  const f = a['DisplayFormat.FormatStr'] || '';
  if (!kind || kind === 'fkText') return {};
  if (kind === 'fkNumeric') {
    const m = /%\d*\.(\d+)[nfm]/i.exec(f) || /[#0]+[.,](0+)/.exec(f);
    const digits = m ? m[1].length || num(m[1]) : 2;
    const grouped = /n/i.test(f) || /#,/.test(f);
    return { Format: 'Number', 'Format.UseLocale': 'false', 'Format.DecimalDigits': String(num(digits, 2)),
             'Format.DecimalSeparator': '.', 'Format.GroupSeparator': grouped ? ',' : '', 'Format.NegativePattern': '1' };
  }
  if (kind === 'fkDateTime') return { Format: 'Custom', 'Format.Format': delphiDateFormat(f || 'dd/mm/yyyy') };
  if (kind === 'fkBoolean') return { Format: 'Boolean', 'Format.FalseText': (f.split(',')[0] || 'False'), 'Format.TrueText': (f.split(',')[1] || 'True') };
  return {};
}

// ── Expression conversion ────────────────────────────────────────────────────
function convertExprInner(expr) {
  let s = String(expr);
  s = s.replace(/<([A-Za-z_]\w*)\."([^"]+)">/g, '[$1.$2]');      // <DS."F"> → [DS.F]
  s = s.replace(/([A-Za-z_]\w*)\."([^"]+)"/g, '$1.$2');            // DS."F"   → DS.F
  s = s.replace(/<([A-Za-z_][\w.#]*)>/g, '[$1]');                  // <Var>    → [Var]
  // Operators only OUTSIDE Pascal string literals; literals become C# strings
  return s.split(/('(?:[^']|'')*')/).map((part, i) => {
    if (i % 2 === 1) return `"${part.slice(1, -1).replace(/''/g, "'").replace(/"/g, '\\"')}"`;
    return part.replace(/<>/g, '!=').replace(/\band\b/gi, '&&').replace(/\bor\b/gi, '||')
      .replace(/\bnot\b/gi, '!').replace(/(^|[^<>!=:])=(?!=)/g, '$1==');
  }).join('');
}
/**
 * Text with [expressions]. Aggregates become Totals (collected in ctx.totals).
 * Returns the .NET text.
 */
function convertText(text, ctx, where) {
  const src = String(text ?? '');
  let out = '';
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf('[', i);
    if (open < 0) { out += src.slice(i); break; }
    out += src.slice(i, open);
    // find matching ]
    let depth = 0, j = open;
    for (; j < src.length; j++) {
      if (src[j] === '[') depth++;
      else if (src[j] === ']') { depth--; if (depth === 0) break; }
    }
    if (j >= src.length) { out += src.slice(open); break; }
    let inner = src.slice(open + 1, j);

    // Aggregate: SUM(<DS."F">, BandName [, flags])
    const agg = /^\s*(SUM|MAX|MIN|AVG|COUNT)\s*\(\s*(.*?)\s*(?:,\s*([A-Za-z_]\w*)\s*(?:,\s*\d+\s*)?)?\)\s*$/i.exec(inner);
    if (agg && ctx && /^(MAX|MIN)$/i.test(agg[1]) && /^\s*<[A-Za-z_]\w*\."[^"]+">\s*$/.test(agg[2])) {
      // MAX/MIN of a single field (Axpert used it to show one value) → the field itself
      const f = convertExprInner(agg[2]).replace(/^\[(.*)\]$/, '$1');
      ctx.warn(`${where?.object}: [${inner}] converted to the field [${f}] (no aggregate) — check if a real ${agg[1].toUpperCase()} is needed.`);
      out += `[${f}]`;
    } else if (agg && ctx) {
      const type = { SUM: 'Sum', MAX: 'Max', MIN: 'Min', AVG: 'Avg', COUNT: 'Count' }[agg[1].toUpperCase()];
      const name = `Total${++ctx.totalSeq}`;
      ctx.totals.push({ name, type, expr: agg[1].toUpperCase() === 'COUNT' ? '' : convertExprInner(agg[2]),
                        evaluator: agg[3] || null, printOn: where?.band || null, count: agg[1].toUpperCase() === 'COUNT' ? agg[2] : null });
      out += `[${name}]`;
    } else {
      const conv = convertExprInner(inner);
      const simple = /^[A-Za-z_][\w]*\.[\w ]+$|^[A-Za-z_][\w#]*$|^Page#$|^TotalPages#$/.test(conv.trim());
      if (!simple && ctx && where) {
        ctx.warn(`${where.object}: expression [${inner}] converted to [${conv}] — check it in the Designer (Pascal → C#).`);
      }
      out += `[${conv}]`;
    }
    i = j + 1;
  }
  return out;
}

// ── SQL parameters ───────────────────────────────────────────────────────────
function sqlParams(sql) {
  const names = new Set();
  const noStrings = String(sql).replace(/'(?:[^']|'')*'/g, "''");
  const re = /(^|[^:\w]):([A-Za-z_]\w*)/g; let m;
  while ((m = re.exec(noStrings))) names.add(m[2]);
  return [...names];
}

// ── Main ─────────────────────────────────────────────────────────────────────
const BAND_MAP = {
  TfrxReportTitle: 'ReportTitleBand', TfrxReportSummary: 'ReportSummaryBand',
  TfrxPageHeader: 'PageHeaderBand', TfrxPageFooter: 'PageFooterBand',
  TfrxColumnHeader: 'ColumnHeaderBand', TfrxColumnFooter: 'ColumnFooterBand',
  TfrxMasterData: 'DataBand', TfrxDetailData: 'DataBand', TfrxSubdetailData: 'DataBand',
  TfrxDataBand4: 'DataBand', TfrxDataBand5: 'DataBand', TfrxDataBand6: 'DataBand',
  TfrxHeader: 'DataHeaderBand', TfrxFooter: 'DataFooterBand',
  TfrxGroupHeader: 'GroupHeaderBand', TfrxGroupFooter: 'GroupFooterBand',
  TfrxChild: 'ChildBand', TfrxOverlay: 'OverlayBand',
};
const DATA_LEVEL = { TfrxMasterData: 1, TfrxDetailData: 2, TfrxSubdetailData: 3, TfrxDataBand4: 4, TfrxDataBand5: 5, TfrxDataBand6: 6 };

/**
 * @param {string} fr3Text
 * @param {{ dbtype?: 'postgres'|'oracle'|'mssql', name?: string }} opts
 * @returns {{ frx: string, warnings: string[], stats: object }}
 */
function convertFr3(fr3Text, opts = {}) {
  const warnings = [];
  const ctx = { totals: [], totalSeq: 0, warn: (w) => { if (!warnings.includes(w)) warnings.push(w); } };
  const doc = parseXml(fr3Text);
  const rep = doc.children.find((n) => n.tag === 'TfrxReport');
  if (!rep) throw Object.assign(new Error('Not a FastReport VCL (.fr3) file — no <TfrxReport> root.'), { status: 400 });

  const dbtype = String(opts.dbtype || 'oracle').toLowerCase();
  const connTag = dbtype === 'postgres' || dbtype === 'pg' ? 'PostgresDataConnection'
    : dbtype === 'mssql' ? 'MsSqlDataConnection' : 'OracleDataConnection';
  const paramType = connTag === 'OracleDataConnection' ? '126' : '22';   // Varchar2 / Varchar

  const script = rep.attrs['ScriptText.Text'] || '';
  if (script.replace(/\s+/g, ' ').trim().toLowerCase() !== 'begin end.' && script.trim())
    ctx.warn('Report has PascalScript code — not converted. Re-create events in C# in the Designer if needed.');

  // ── Data sources ──
  const dataPage = rep.children.find((n) => n.tag === 'TfrxDataPage');
  const queries = (dataPage?.children || []).filter((n) => n.attrs['SQL.Text'] !== undefined);
  const dsNames = new Set();
  const paramNames = new Set();
  const tables = queries.map((q) => {
    const name = q.attrs.UserName || q.attrs.Name;
    dsNames.add(name);
    const sql = (q.attrs['SQL.Text'] || '').replace(/\s+$/g, '');
    const params = sqlParams(sql);
    params.forEach((p) => paramNames.add(p.toLowerCase()));
    return el('TableDataSource', { Name: name, Alias: name, DataType: 'System.Int32', Enabled: 'true', TableName: name, SelectCommand: sql },
      params.map((p) => el('CommandParameter', { Name: p, DataType: paramType, Expression: `[${p.toLowerCase()}]` })));
  });
  for (const n of dataPage?.children || []) {
    if (n.attrs['SQL.Text'] === undefined) ctx.warn(`Data component ${n.attrs.Name} (${n.tag}) has no SQL — not converted.`);
  }

  // ── Page ──
  const pageNode = rep.children.find((n) => n.tag === 'TfrxReportPage');
  if (!pageNode) throw Object.assign(new Error('No report page found in the .fr3 file.'), { status: 400 });
  if (rep.children.filter((n) => n.tag === 'TfrxReportPage').length > 1) ctx.warn('Only the first report page was converted.');
  const pa = pageNode.attrs;
  const landscape = pa.Orientation === 'poLandscape';
  const pageFont = font(pa, 'Arial, 10pt');

  let objSeq = 0;
  const convertObject = (o, bandName) => {
    const a = o.attrs;
    const pos = { Name: a.Name || `Obj${++objSeq}`, Left: r2(a.Left), Top: r2(a.Top), Width: r2(a.Width), Height: r2(a.Height) };
    const where = { band: bandName, object: a.Name };
    switch (o.tag) {
      case 'TfrxMemoView': case 'TfrxSysMemoView': case 'TfrxDMPMemoView': {
        let text = a.Text ?? '';
        if (!text && a.DataField && (a.DataSetName || a.DataSet)) text = `[${a.DataSetName || a.DataSet}."${a.DataField}"]`;
        const fill = color(a.Color);
        const fc = color(a['Font.Color']);
        return el('TextObject', {
          ...pos, ...border(a),
          'Fill.Color': fill && fill !== '#FFFFFF' ? frxColor(fill) : undefined,
          Text: convertText(text, ctx, where),
          HorzAlign: HALIGN[a.HAlign], VertAlign: VALIGN[a.VAlign],
          WordWrap: a.WordWrap === 'False' ? 'false' : undefined,
          CanGrow: a.StretchMode && a.StretchMode !== 'smDontStretch' ? 'true' : undefined,
          GrowToBottom: a.StretchMode === 'smMaxHeight' ? 'true' : undefined,
          Angle: a.Rotation && num(a.Rotation) ? String(num(a.Rotation)) : undefined,
          ...displayFormat(a),
          Font: font(a, pageFont),
          TextFill: undefined,
          'TextFill.Color': fc && fc !== '#000000' ? frxColor(fc) : undefined,
          HideZeros: a.HideZeros === 'True' ? 'true' : undefined,
        });
      }
      case 'TfrxLineView': {
        const c = color(a.Color) || color(a['Frame.Color']);
        return el('LineObject', { ...pos, 'Border.Color': c && c !== '#000000' ? frxColor(c) : undefined,
          'Border.Width': a['Frame.Width'] && num(a['Frame.Width']) !== 1 ? r2(a['Frame.Width']) : undefined,
          Diagonal: a.Diagonal === 'True' ? 'true' : undefined });
      }
      case 'TfrxShapeView': {
        const shape = { skRoundRectangle: 'RoundRectangle', skEllipse: 'Ellipse', skTriangle: 'Triangle', skDiamond: 'Diamond' }[a.Shape] || 'Rectangle';
        const fill = color(a.Color);
        return el('ShapeObject', { ...pos, Shape: shape, 'Fill.Color': fill && fill !== '#FFFFFF' ? frxColor(fill) : undefined,
          'Border.Color': frxColor(color(a['Frame.Color'])), 'Border.Width': a['Frame.Width'] ? r2(a['Frame.Width']) : undefined });
      }
      case 'TfrxPictureView': {
        const attrs = { ...pos, SizeMode: a.Stretched === 'False' ? 'Normal' : (a.KeepAspectRatio === 'False' ? 'StretchImage' : 'Zoom') };
        if (a.DataField && (a.DataSetName || a.DataSet)) attrs.DataColumn = `${a.DataSetName || a.DataSet}.${a.DataField}`;
        else if (a.FileLink) {
          const t = convertText(a.FileLink, ctx, where);
          attrs.ImageSourceExpression = t.replace(/^\[(.*)\]$/s, '$1');
          ctx.warn(`${a.Name}: picture file link "${a.FileLink}" → ImageSourceExpression; the path must be readable by the server.`);
        } else if (a['Picture.PropData'] || a.PropData) ctx.warn(`${a.Name}: embedded picture not converted — load it again in the Designer.`);
        return el('PictureObject', attrs);
      }
      case 'TfrxCheckBoxView': {
        const attrs = { ...pos, ...border(a) };
        if (a.DataField) attrs.DataColumn = `${a.DataSetName || a.DataSet}.${a.DataField}`;
        else if (a.Expression) attrs.Expression = convertExprInner(a.Expression);
        return el('CheckBoxObject', attrs);
      }
      case 'TfrxBarCodeView': {
        const type = { bcCode128: 'Code128', bcCode39: 'Code39', bcCodeEAN13: 'EAN13', bcCodeEAN8: 'EAN8', bcCode2_5_interleaved: '2/5 Interleaved' }[a.BarType] || 'Code128';
        let text = a.Text || ''; if (a.DataField) text = `[${a.DataSetName || a.DataSet}."${a.DataField}"]`;
        return el('BarcodeObject', { ...pos, Text: convertText(text, ctx, where), Barcode: type, ShowText: a.ShowText === 'False' ? 'false' : undefined });
      }
      case 'TfrxCrossView': case 'TfrxDBCrossView':
        return convertCross(o, pos, ctx);
      default:
        ctx.warn(`${a.Name || o.tag}: object type ${o.tag} is not supported — skipped.`);
        return null;
    }
  };

  // ── Bands ──
  const bandNodes = pageNode.children.filter((n) => BAND_MAP[n.tag]).sort((x, y) => num(x.attrs.Top) - num(y.attrs.Top));
  for (const n of pageNode.children) if (!BAND_MAP[n.tag]) ctx.warn(`${n.attrs.Name || n.tag}: ${n.tag} directly on the page — not converted.`);
  const contentW = r2(num(pa.PaperWidth, 210) * 3.779527559 - (num(pa.LeftMargin) + num(pa.RightMargin)) * 3.779527559);
  const byName = Object.fromEntries(bandNodes.map((b) => [b.attrs.Name, b]));
  const childNames = new Set(bandNodes.map((b) => b.attrs.Child).filter(Boolean));

  const bandXml = (b, inner = []) => {
    const a = b.attrs;
    const tag = BAND_MAP[b.tag];
    const objs = b.children.map((o) => convertObject(o, a.Name)).filter(Boolean);
    const hasCross = b.children.some((o) => /CrossView$/.test(o.tag));
    const attrs = {
      Name: a.Name, Width: contentW, Height: r2(a.Height),
      CanGrow: a.Stretched === 'True' || hasCross ? 'true' : undefined,
      CanShrink: a.Stretched === 'True' || hasCross ? 'true' : undefined,
      StartNewPage: a.StartNewPage === 'True' ? 'true' : undefined,
      PrintOnBottom: a.PrintOnBottom === 'True' || a.PrintAtBottom === 'True' ? 'true' : undefined,
      KeepChild: a.KeepChild === 'True' ? 'true' : undefined,
    };
    if (tag === 'DataBand') {
      const ds = a.DataSetName || a.DataSet;
      if (hasCross || printOnce.has(a.Name)) {
        attrs.RowCount = '1';        // the matrix iterates its own data — print the band once
      } else if (ds && dsNames.has(ds)) attrs.DataSource = ds;
      else if (num(a.RowCount) > 0) attrs.RowCount = String(num(a.RowCount));
      else if (ds) ctx.warn(`${a.Name}: data set "${ds}" not found — band prints once.`);
      if (a.PrintIfDetailEmpty === 'True') attrs.PrintIfDetailEmpty = 'true';
    }
    if (tag === 'GroupHeaderBand') attrs.Condition = convertText(`[${a.Condition || ''}]`, ctx, { band: a.Name, object: a.Name }).replace(/^\[(.*)\]$/s, '$1');
    const child = a.Child && byName[a.Child] ? [bandXml(byName[a.Child])] : [];
    return el(tag, attrs, [...objs, ...inner, ...child]);
  };

  // Nest data bands: headers before / footers after a data band belong to it;
  // detail bands go inside the preceding band of the level above; groups wrap data.
  const top = []; const tail = [];
  const pageLevel = { ReportTitleBand: 0, PageHeaderBand: 1, ColumnHeaderBand: 2 };
  const pending = { header: null };
  const stack = [];           // [{ level, node, headerXml, footerXml, inner:[] }]
  const flushTo = (level) => {
    while (stack.length && stack[stack.length - 1].level >= level) {
      const e = stack.pop();
      const xml = bandXml(e.node, [...(e.header ? [bandXml(e.header)] : []), ...e.inner, ...(e.footer ? [bandXml(e.footer)] : [])]);
      if (stack.length) stack[stack.length - 1].inner.push(xml); else top.push(xml);
    }
  };
  // A master band whose detail holds a cross-tab over the SAME data set printed only once
  // in Axpert (the cross-tab walked the data set to its end). Keep that: print once.
  const printOnce = new Set();
  bandNodes.forEach((b, idx) => {
    const cross = b.children.find((o) => /CrossView$/.test(o.tag));
    if (!cross || !DATA_LEVEL[b.tag]) return;
    const ds = cross.attrs.DataSetName || cross.attrs.DataSet;
    for (let k = idx - 1; k >= 0; k--) {
      const p = bandNodes[k];
      if (DATA_LEVEL[p.tag] && DATA_LEVEL[p.tag] < DATA_LEVEL[b.tag]) {
        if ((p.attrs.DataSetName || p.attrs.DataSet) === ds) printOnce.add(p.attrs.Name);
        break;
      }
    }
  });
  const groups = [];
  for (const b of bandNodes) {
    if (childNames.has(b.attrs.Name)) continue;                 // printed inside its parent
    const t = b.tag;
    if (DATA_LEVEL[t]) {
      flushTo(DATA_LEVEL[t]);
      stack.push({ level: DATA_LEVEL[t], node: b, header: pending.header, footer: null, inner: [] });
      pending.header = null;
    } else if (t === 'TfrxHeader') {
      pending.header = b;
    } else if (t === 'TfrxFooter') {
      const target = stack[0];      // fr3 footer sits below the master's detail bands → master's footer
      if (target && !target.footer) target.footer = b;
      else { ctx.warn(`${b.attrs.Name}: footer without a data band — converted to a summary child.`); tail.push(bandXml(b)); }
    } else if (t === 'TfrxGroupHeader') {
      flushTo(1); groups.push({ node: b, footer: null, startIdx: top.length });
    } else if (t === 'TfrxGroupFooter') {
      if (groups.length) groups[groups.length - 1].footer = b;
    } else if (t === 'TfrxPageFooter' || t === 'TfrxReportSummary' || t === 'TfrxColumnFooter' || t === 'TfrxOverlay') {
      flushTo(1); tail.push(bandXml(b));
    } else {
      flushTo(1); top.push(bandXml(b));
    }
  }
  flushTo(1);
  if (pending.header) { ctx.warn(`${pending.header.attrs.Name}: header without a data band — converted as a data header of an empty band.`); top.push(bandXml(pending.header)); }
  // Wrap groups (simple case: one group level around the following data bands)
  for (const g of groups.reverse()) {
    const inner = top.splice(g.startIdx);
    const dataInner = inner.filter((x) => x.startsWith('<DataBand'));
    const other = inner.filter((x) => !x.startsWith('<DataBand'));
    const gh = bandXml(g.node, [...dataInner, ...(g.footer ? [bandXml(g.footer)] : [])]);
    top.push(gh, ...other);
    ctx.warn(`${g.node.attrs.Name}: group converted — check the group condition and nesting in the Designer.`);
  }
  // Order .NET expects: title, page header, column header, data..., summary, column footer, page footer
  const ordered = [...top.filter((x) => /^<(ReportTitleBand|PageHeaderBand|ColumnHeaderBand)/.test(x)),
                   ...top.filter((x) => !/^<(ReportTitleBand|PageHeaderBand|ColumnHeaderBand)/.test(x)),
                   ...tail.filter((x) => x.startsWith('<ReportSummaryBand')),
                   ...tail.filter((x) => x.startsWith('<ColumnFooterBand')),
                   ...tail.filter((x) => x.startsWith('<DataFooterBand')).map((x) => x.replace(/^<DataFooterBand/, '<ChildBand').replace(/<\/DataFooterBand>$/, '</ChildBand>')),
                   ...tail.filter((x) => /^<(PageFooterBand|OverlayBand)/.test(x))];

  const page = el('ReportPage', {
    Name: pa.Name || 'Page1', Landscape: landscape ? 'true' : undefined,
    PaperWidth: r2(pa.PaperWidth || 210), PaperHeight: r2(pa.PaperHeight || 297),
    LeftMargin: r2(pa.LeftMargin ?? 10), TopMargin: r2(pa.TopMargin ?? 10),
    RightMargin: r2(pa.RightMargin ?? 10), BottomMargin: r2(pa.BottomMargin ?? 10),
  }, ordered);

  const totals = ctx.totals.map((t) => el('Total', {
    Name: t.name, TotalType: t.type, Expression: t.expr || undefined,
    Evaluator: t.evaluator || undefined, PrintOn: t.printOn || undefined,
  }));
  if (ctx.totals.some((t) => t.type !== 'Sum' && t.type !== 'Count'))
    ctx.warn('MAX/MIN/AVG aggregates were converted to Totals — check Evaluator / PrintOn in the Designer.');

  const reportParams = [...paramNames].map((p) => el('Parameter', { Name: p, DataType: 'System.String' }));
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const dict = el('Dictionary', {}, [
    el(connTag, { Name: 'Connection1', ConnectionString: '' }, tables),
    ...totals,
    ...reportParams,
  ]);
  const frx = `<?xml version="1.0" encoding="utf-8"?>\r\n` +
    el('Report', { ScriptLanguage: 'CSharp', 'ReportInfo.Name': opts.name || 'Converted', 'ReportInfo.Description': 'Converted from FastReport VCL (.fr3) by CSS',
                   'ReportInfo.Created': now, 'ReportInfo.Modified': now }, [dict, page]).replace(/\n/g, '\r\n');

  if (dbtype !== 'oracle' && /\(\+\)|\bNVL\s*\(|\bDECODE\s*\(|\bSYSDATE\b|\bROWNUM\b/i.test(queries.map((q) => q.attrs['SQL.Text']).join('\n')))
    ctx.warn(`The SQL uses Oracle syntax ((+), NVL, DECODE, SYSDATE, ROWNUM) but this app is ${dbtype} — rewrite the queries.`);

  return {
    frx, warnings,
    stats: { queries: tables.length, parameters: [...paramNames], bands: bandNodes.length,
             objects: objSeq + bandNodes.reduce((s, b) => s + b.children.length, 0), totals: ctx.totals.length },
  };
}

// ── CrossView → MatrixObject (template shaped like the .NET Designer builds it) ──
function crossCaptions(o) {
  const hex = o.attrs.PropData || '';
  const out = { corner: [], cellHeaders: [], rowTotals: [], colTotals: [], font: null };
  try {
    const bin = Buffer.from(hex, 'hex').toString('latin1');
    const i = bin.indexOf('<cross'); const j = bin.indexOf('</cross>');
    if (i < 0 || j < 0) return out;
    const x = parseXml(bin.slice(i, j + 8));
    const cross = x.children[0];
    const texts = (tag) => (cross.children.find((c) => c.tag === tag)?.children || []).map((m) => m.attrs.Text ?? '');
    out.corner = texts('cornermemos'); out.cellHeaders = texts('cellheadermemos');
    out.rowTotals = texts('rowtotalmemos'); out.colTotals = texts('columntotalmemos');
    const firstCell = cross.children.find((c) => c.tag === 'cellmemos')?.children?.[0];
    if (firstCell) out.font = font(firstCell.attrs, null);
  } catch (_) { /* captions optional */ }
  return out;
}
const title = (f) => String(f).toLowerCase().replace(/(^|_)(\w)/g, (_, s, c) => (s ? ' ' : '') + c.toUpperCase());

function convertCross(o, pos, ctx) {
  const a = o.attrs;
  const ds = a.DataSetName || a.DataSet;
  const lines = (s) => String(s || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const rows = lines(a['RowFields.Text']), cols = lines(a['ColumnFields.Text']), cells = lines(a['CellFields.Text']);
  if (!ds || !rows.length || !cols.length || !cells.length) {
    ctx.warn(`${a.Name}: cross-tab without data set / rows / columns / cells — skipped.`);
    return null;
  }
  if (cols.length > 1) ctx.warn(`${a.Name}: only the first of ${cols.length} column fields was converted.`);
  const cap = crossCaptions(o);
  const f = cap.font || 'Arial, 8pt';
  const S = { 'Border.Lines': 'All', 'Border.Color': 'White', 'Fill.Color': 'Gainsboro', HorzAlign: 'Center', VertAlign: 'Center', Font: f };
  const D = { 'Border.Lines': 'All', 'Border.Color': 'White', 'Fill.Color': 'WhiteSmoke', HorzAlign: 'Right', VertAlign: 'Center', Font: f };
  const E = { Font: f };
  const R = rows.length, N = cells.length, capCol = N > 1 ? 1 : 0;
  const fixedCols = R + capCol;
  const colW = [...rows.map(() => 80), ...(capCol ? [90] : []), 45, 50];
  let cellSeq = 0;
  const cell = (attrs) => el('TableCell', { Name: `${a.Name}_C${++cellSeq}`, ...attrs });
  const rowXml = (cellsXml) => el('TableRow', { Name: `${a.Name}_R${cellSeq}`, Height: '19.56', AutoSize: 'true' }, cellsXml);

  const cellCaption = (k) => cap.cellHeaders[k] ? title(cap.cellHeaders[k]) : title(cells[k]);
  const corner0 = cap.corner[0] || cells.map(title).join(' / ');
  const colTitle = cap.corner[1] || title(cols[0]);
  const rowCaps = rows.map((r, k) => cap.corner[3 + k] || title(r));
  const grand = cap.rowTotals[0] || 'Grand Total';
  const colTotal = cap.colTotals[0] || 'Total';

  const out = [];
  // title row
  out.push(rowXml([cell({ ...S, Text: corner0, ColSpan: String(fixedCols) }),
    ...Array.from({ length: fixedCols - 1 }, () => cell(E)),
    cell({ ...S, Text: colTitle, ColSpan: '2' }), cell(E)]));
  // column header row
  out.push(rowXml([...rowCaps.map((t) => cell({ ...S, Text: t })), ...(capCol ? [cell(S)] : []),
    cell({ ...S, Text: `[${cols[0].toLowerCase()}]` }), cell({ ...S, Text: colTotal })]));
  // data rows
  for (let k = 0; k < N; k++) {
    out.push(rowXml([
      ...rows.map((r) => (k === 0 ? cell({ ...S, Text: `[${r.toLowerCase()}]`, RowSpan: N > 1 ? String(N) : undefined }) : cell(E))),
      ...(capCol ? [cell({ ...S, Text: cellCaption(k) })] : []),
      cell({ ...D, Text: `[${cells[k].toLowerCase()}]` }), cell(D)]));
  }
  // grand total rows
  for (let k = 0; k < N; k++) {
    out.push(rowXml([
      ...(k === 0 ? [cell({ ...S, Text: grand, ColSpan: String(R), RowSpan: N > 1 ? String(N) : undefined })] : [cell(E)]),
      ...Array.from({ length: R - 1 }, () => cell(E)),
      ...(capCol ? [cell({ ...S, Text: cellCaption(k) })] : []),
      cell(D), cell(D)]));
  }
  const matrix = el('MatrixObject', {
    Name: a.Name, Left: pos.Left, Top: pos.Top, Width: String(colW.reduce((s, w) => s + w, 0)), Height: r2(19.56 * (2 + 2 * N)),
    'Border.Lines': 'All', FixedRows: '2', FixedColumns: String(fixedCols), DataSource: ds, ShowTitle: 'true',
  }, [
    el('MatrixColumns', {}, [el('Header', { Expression: `[${ds}.${cols[0]}]`, Sort: 'None' })]),
    el('MatrixRows', {}, rows.map((r, k) => el('Header', { Expression: `[${ds}.${r}]`, Totals: k === 0 ? undefined : 'false' }))),
    el('MatrixCells', {}, cells.map((c) => el('Cell', { Expression: `[${ds}.${c}]` }))),
    ...colW.map((w, k) => el('TableColumn', { Name: `${a.Name}_Col${k + 1}`, Width: String(w), AutoSize: 'true' })),
    ...out,
  ]);
  ctx.warn(`${a.Name}: cross-tab converted to a Matrix (${R} row fields, ${cols[0]} columns, ${N} values) — check captions and widths in the Designer.`);
  return matrix;
}

module.exports = { convertFr3, parseXml, sqlParams, convertText };