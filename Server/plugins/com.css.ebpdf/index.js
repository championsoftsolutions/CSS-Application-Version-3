/**
 * plugins/com.css.ebpdf/index.js
 *
 * CSS V3 EB Bill PDF Extractor Plugin
 * ────────────────────────────────────
 * Extracts structured data from Tamil Nadu Electricity Board (TNEB/TANGEDCO)
 * PDF bill files uploaded as base64.
 *
 * Uses pdf-parse (Node.js) for text extraction — no Python dependency.
 * Falls back to regex-based parsing when structured text is available.
 *
 * Invoked via:
 *   POST /api/plugins/<app>/com.css.ebpdf/execute
 *   { "action": "EBPDF.EXTRACT", "param": { "pdf_base64": "...", "filename": "bill.pdf" } }
 *
 * Actions:
 *   EBPDF.INIT_DB          — create eb_bills table
 *   EBPDF.EXTRACT          — extract bill data from PDF (returns JSON, no DB save)
 *   EBPDF.EXTRACT_AND_SAVE — extract + save to eb_bills table
 *   EBPDF.LIST             — list saved bills
 *   EBPDF.DELETE           — delete a bill record
 */

'use strict';

const path = require('path');
const fs   = require('fs');

// ── DB table definitions ─────────────────────────────────────────────────────
const INIT_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS eb_bills (
    eb_bill_id       BIGSERIAL     PRIMARY KEY,
    connection_id    VARCHAR(100),
    consumer_name    VARCHAR(200),
    consumer_no      VARCHAR(100),
    billing_period   VARCHAR(50),
    bill_date        DATE,
    due_date         DATE,
    previous_reading NUMERIC(12,2) DEFAULT 0,
    current_reading  NUMERIC(12,2) DEFAULT 0,
    units_consumed   NUMERIC(12,2) DEFAULT 0,
    energy_charges   NUMERIC(12,2) DEFAULT 0,
    fixed_charges    NUMERIC(12,2) DEFAULT 0,
    govt_subsidy     NUMERIC(12,2) DEFAULT 0,
    other_charges    NUMERIC(12,2) DEFAULT 0,
    net_amount       NUMERIC(12,2) DEFAULT 0,
    service_no       VARCHAR(100),
    tariff_type      VARCHAR(100),
    phase            VARCHAR(20),
    address          TEXT,
    filename         VARCHAR(500),
    raw_text         TEXT,
    extracted_on     TIMESTAMPTZ   DEFAULT NOW(),
    created_by       VARCHAR(100),
    created_on       TIMESTAMPTZ   DEFAULT NOW()
  )`
];

// ── PDF text extractor (with OCR fallback for scanned PDFs) ─────────────────
async function extractTextFromPDF(pdfBuffer) {
  const os   = require('os');
  const path = require('path');
  const fs   = require('fs');
  const { execSync, spawnSync } = require('child_process');

  // Step 1: Try pdf-parse for text-based PDFs
  let text = '';
  try {
    const pdfParse = requireModule('pdf-parse');
    if (pdfParse) {
      const data = await pdfParse(pdfBuffer);
      text = data.text || '';
    }
  } catch (e) { /* fall through */ }

  // If meaningful text extracted → return directly
  if (text && text.replace(/\s/g, '').length > 50) return text;

  // Step 2: OCR fallback — scanned/image PDF
  // Write PDF to temp file
  const tmpDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'ebpdf-'));
  const pdfPath = path.join(tmpDir, 'bill.pdf');
  const imgBase = path.join(tmpDir, 'page');

  try {
    fs.writeFileSync(pdfPath, pdfBuffer);

    // Convert PDF pages to images using pdftoppm
    // Try common Windows paths if not in PATH
    const isWin = process.platform === 'win32';
    const pdftoppmCandidates = isWin ? [
      'pdftoppm',
      'C:\\poppler\\poppler-26.07.0\\Library\\bin\\pdftoppm.exe',
      'C:\\poppler\\poppler-24.08.0\\Library\\bin\\pdftoppm.exe',
      'C:\\poppler\\bin\\pdftoppm.exe',
    ] : ['pdftoppm'];

    let ppmResult = null;
    for (const cmd of pdftoppmCandidates) {
      ppmResult = spawnSync(cmd, ['-png', '-r', '200', pdfPath, imgBase]);
      if (!ppmResult.error) break;
    }
    if (!ppmResult || ppmResult.error) {
      throw new Error('pdftoppm not found. Add C:\\poppler\\poppler-26.07.0\\bin to PATH and restart server.');
    }

    // Get all generated image files
    const imgFiles = fs.readdirSync(tmpDir)
      .filter(f => f.startsWith('page') && f.endsWith('.png'))
      .sort()
      .map(f => path.join(tmpDir, f));

    if (!imgFiles.length) throw new Error('No images generated from PDF');

    // OCR each page with tesseract
    const tesseractCandidates = isWin ? [
      'tesseract',
      'C:\\Program Files\\Tesseract-OCR\\tesseract.exe',
      'C:\\Tesseract-OCR\\tesseract.exe',
    ] : ['tesseract'];

    const findTesseract = () => {
      for (const cmd of tesseractCandidates) {
        const r = spawnSync(cmd, ['--version']);
        if (!r.error) return cmd;
      }
      return null;
    };
    const tesseractCmd = findTesseract();
    if (!tesseractCmd) throw new Error('tesseract not found. Install from https://github.com/UB-Mannheim/tesseract/wiki');

    let ocrText = '';
    for (const imgFile of imgFiles) {
      const outBase = imgFile.replace('.png', '-ocr');
      const result = spawnSync(tesseractCmd, [imgFile, outBase, '-l', 'eng', '--psm', '3']);
      if (result.error) throw new Error('tesseract error: ' + result.error.message);
      const txtFile = outBase + '.txt';
      if (fs.existsSync(txtFile)) {
        ocrText += fs.readFileSync(txtFile, 'utf8') + '\n';
        fs.unlinkSync(txtFile);
      }
      fs.unlinkSync(imgFile);
    }

    if (!ocrText.replace(/\s/g, '').length) {
      throw new Error('OCR returned empty text. PDF may be unreadable.');
    }
    return ocrText;

  } finally {
    // Cleanup temp files
    try {
      fs.unlinkSync(pdfPath);
      fs.rmdirSync(tmpDir, { recursive: true });
    } catch {}
  }
}

function requireModule(name) {
  // Try from plugin dir, then server root
  const candidates = [
    path.join(__dirname, 'node_modules', name),
    path.join(__dirname, '../../node_modules', name),
    name
  ];
  for (const p of candidates) {
    try { return require(p); } catch {}
  }
  return null;
}

// ── EB Bill parser (TNPDCL / TANGEDCO format) ───────────────────────────────
// Designed for pdf-parse output (NOT pdftotext) — fields may be concatenated on same line.
function parseEBBill(text) {
  const result = {
    consumer_no: null, consumer_name: null, service_no: null,
    tariff_type: null, phase: null, address: null,
    billing_period: null, bill_date: null, due_date: null,
    previous_reading: null, current_reading: null, units_consumed: null,
    energy_charges: null, fixed_charges: null, govt_subsidy: null,
    other_charges: null, net_amount: null,
    // Additional fields
    invoice_no: null, section: null, circle: null, distribution: null,
    welding_sur_chr: null, excess_md_charges: null, penalty_lpf: null,
    net_work_charges: null, electricity_tax: null, tcs_tds: null,
    asd_demand: null, old_arrears: null, adjustments: null,
    advance_cc_adj: null, refund_of_sd: null, round_off: null,
    // Sub Totals: a=energy+fixed, b=subsidy, c=welding/MD/penalty, d=tax, e=other, f=adjustments
    sub_total_a: null, sub_total_b: null, sub_total_c: null,
    sub_total_d: null, sub_total_e: null, sub_total_f: null,
    raw_text: text, parse_confidence: 0,
  };

  let matched = 0;
  const nonEmptyLines = text.split('\n').map(l => l.trim()).filter(Boolean);

  const toNum = (s) => {
    if (!s) return null;
    const cleaned = String(s).replace(/,/g, '').trim();
    const n = parseFloat(cleaned);
    return isNaN(n) ? null : n;
  };

  const find = (re) => { const m = text.match(re); return m ? (m[1] || '').trim() : null; };

  // Get Nth non-empty line after first line matching labelRe
  const lineAfter = (labelRe, nth) => {
    nth = nth || 0;
    for (let i = 0; i < nonEmptyLines.length; i++) {
      if (labelRe.test(nonEmptyLines[i])) {
        return nonEmptyLines[i + 1 + nth] || null;
      }
    }
    return null;
  };

  // ── Consumer / Service number ─────────────────────────────────────────────
  // pdf-parse: "Servie Connection Number" then next line "03-229-002-3941"
  result.consumer_no =
    lineAfter(/Servi[ce]+\s*Connection\s*Number/i) ||
    find(/\b(\d{2}-\d{3}-\d{3}-\d{4})\b/) ||
    find(/umboe?[^\d]*(\d{2}[- ]?\d{3}[- ]?\d{3}[- ]?\d{3,4})/i) ||
    find(/\b(0\d[- ]?\d{3}[- ]?\d{3}[- ]?\d{3,4})\b/);
  if (result.consumer_no) { result.service_no = result.consumer_no; matched++; }

  // ── Consumer name & address ───────────────────────────────────────────────
  // pdf-parse: "Name/Address & GST of the Consumer" → next = "M.HABUTHAKEER" → next = address
  const nameAddrIdx = nonEmptyLines.findIndex(l => /Name\/Address/i.test(l));
  if (nameAddrIdx >= 0 && nonEmptyLines[nameAddrIdx + 1]) {
    result.consumer_name = nonEmptyLines[nameAddrIdx + 1];
    matched++;
    if (nonEmptyLines[nameAddrIdx + 2] && !/^State/i.test(nonEmptyLines[nameAddrIdx + 2])) {
      result.address = nonEmptyLines[nameAddrIdx + 2];
      matched++;
    }
  }

  // ── Tariff ────────────────────────────────────────────────────────────────
  result.tariff_type = lineAfter(/^Tariff\s*Applied$/i) ||
    find(/Tariff\s*Applied\s*['\'\n\r]+\s*([A-Z0-9]{2,10})/i);
  if (result.tariff_type) matched++;

  // ── Phase ─────────────────────────────────────────────────────────────────
  // pdf-parse: "Phase1 phaseInvoice TypeINVOICE" — all merged on one line
  const phaseM = text.match(/Phase(\d+\s*phase)/i);
  if (phaseM) { result.phase = phaseM[1].trim(); matched++; }

  // ── Billing period ────────────────────────────────────────────────────────
  // pdf-parse: "Bill Period" → "17/04/2026-" → "20/06/2026"
  const bpIdx = nonEmptyLines.findIndex(l => /^Bill\s*Period$/i.test(l));
  if (bpIdx >= 0) {
    const d1raw = (nonEmptyLines[bpIdx + 1] || '').replace(/-$/, '');
    const d2raw = nonEmptyLines[bpIdx + 2] || '';
    const d1 = d1raw.match(/\d{2}\/\d{2}\/\d{4}/);
    const d2 = d2raw.match(/\d{2}\/\d{2}\/\d{4}/);
    if (d1 && d2) {
      result.billing_period = normaliseDate(d1[0]) + ' to ' + normaliseDate(d2[0]);
    } else if (d1) {
      result.billing_period = normaliseDate(d1[0]);
    }
    if (result.billing_period) matched++;
  }

  // OCR: DATE line "DATE 20062005 17/04/2026" → extract dates for billing_period
  if (!result.billing_period) {
    const dateLine2 = nonEmptyLines.find(l => /^DATE\b/i.test(l));
    if (dateLine2) {
      const dts2 = dateLine2.match(/\d{2}\/\d{2}\/\d{4}/g) || [];
      if (dts2.length >= 2) {
        result.billing_period = normaliseDate(dts2[1]) + ' to ' + normaliseDate(dts2[0]);
        matched++;
      } else if (dts2.length === 1) {
        // One date = period start; try to use bill_date as end
        // Note: bill_date may be set later, so post-process below
        result.billing_period = normaliseDate(dts2[0]); matched++;
        result._billingPeriodStart = normaliseDate(dts2[0]);  // save for later
      }
    }
  }

    // ── Bill date ─────────────────────────────────────────────────────────────
  const billDateRaw =
    find(/Invoice\s*No[^\/\n]+\/\s*Date\s*[:\s]*(\d{1,2}\/\d{1,2}\/\d{2,4})/i) ||
    find(/Date\s*[:\s]*(\d{2}\/\d{2}\/\d{4})/i);
  if (billDateRaw) { result.bill_date = normaliseDate(billDateRaw); matched++; }
  // OCR: DATE line "DATE 20062005 17/04/2026"
  // "20062005" = garbled 20/06/2026 (DDMMYYYY without separators)
  // "17/04/2026" = previous period start date
  // bill_date = current date = first 8-digit block parsed as DDMMYYYY
  if (!result.bill_date) {
    const dateLine = nonEmptyLines.find(l => /^DATE\b/i.test(l));
    if (dateLine) {
      // Try standard dates first
      const stdDates = dateLine.match(/\d{2}\/\d{2}\/\d{4}/g) || [];
      if (stdDates.length >= 2) {
        // 2 dates: first = bill date (current), second = period start
        result.bill_date = normaliseDate(stdDates[0]); matched++;
      } else if (stdDates.length === 1) {
        // Only one standard date → it's the period start; parse 8-digit block for bill_date
        // 8-digit garbled: "20062005" = 20/06/20XX (year corrupted by OCR)
        // Use DD/MM from block + year from due_date or standard date on line
        const eightDigit = dateLine.match(/\b(\d{8})\b/);
        if (eightDigit) {
          const d8 = eightDigit[1];
          const dd = d8.slice(0,2), mm = d8.slice(2,4);
          // Year from due_date (reliable) or standard date year
          const yearFromDue = result.due_date ? result.due_date.slice(0,4) : null;
          const yearFromStd = stdDates.length > 0 ? stdDates[0].split('/')[2] : null;
          const yyyy = yearFromDue || yearFromStd || new Date().getFullYear().toString();
          if (mm >= '01' && mm <= '12' && dd >= '01' && dd <= '31') {
            result.bill_date = yyyy + '-' + mm + '-' + dd; matched++;
          }
        }
      }
    }
  }

  // Extract invoice_no from Invoice line
  if (!result.invoice_no) {
    const invLine = nonEmptyLines.find(l => /Invoice\s*No/i.test(l));
    if (invLine) {
      const invM = invLine.match(/[LT][0-9]{8,}/i) || invLine.match(/[A-Z]\d{10,}/i);
      if (invM) { result.invoice_no = invM[0]; matched++; }
    }
    // OCR fallback: "Invoice" word + alphanumeric near it
    if (!result.invoice_no) {
      const invOcr = text.match(/Invoice[^\n]{0,30}([A-Z][0-9]{10,})/i);
      if (invOcr) { result.invoice_no = invOcr[1]; matched++; }
    }
  }

  // ── Due date ──────────────────────────────────────────────────────────────
  // pdf-parse: "Due Date" label → next line = date
  // OCR: date appears BEFORE "Due Date" label
  const dueIdx = nonEmptyLines.findIndex(l => /^Due\s*Date$/i.test(l));
  if (dueIdx >= 0) {
    // Check next line (pdf-parse format)
    const nextLine = nonEmptyLines[dueIdx + 1] || '';
    const nextDm = nextLine.match(/^(\d{2}\/\d{2}\/\d{4})$/);
    // Check previous line (OCR format)
    const prevLine = nonEmptyLines[dueIdx - 1] || '';
    const prevDm = prevLine.match(/^(\d{2}\/\d{2}\/\d{4})$/);
    const dueDateRaw = nextDm?.[1] || prevDm?.[1];
    if (dueDateRaw) { result.due_date = normaliseDate(dueDateRaw); matched++; }
  }

  // ── Readings & units ──────────────────────────────────────────────────────
  // pdf-parse: "READING2351.02304.0147.01.001.00.0"
  // Structure: Final(2351.0) Initial(2304.0) MF(1) Consumption(47.0) ...
  // Split at boundary where .0 is followed by 3+ digit number (new meter reading)
  const readingLine = nonEmptyLines.find(l => /^READING/i.test(l));
  if (readingLine) {
    const raw = readingLine.replace(/^READING/i, '');
    // Match all 4-digit.1-digit numbers (meter readings like 2351.0, 2304.0)
    const meterReadings = raw.match(/\d{4,}\.\d/g) || [];
    if (meterReadings.length >= 1) {
      result.current_reading  = toNum(meterReadings[0]);   // 2351.0 Final
      matched++;
    }
    if (meterReadings.length >= 2) {
      result.previous_reading = toNum(meterReadings[1]);   // 2304.0 Initial
      matched++;
    }
    // Derive units = Final - Initial
    if (result.current_reading !== null && result.previous_reading !== null) {
      result.units_consumed = parseFloat(
        (result.current_reading - result.previous_reading).toFixed(1)
      );
      if (result.units_consumed >= 0) matched++;
    }
  }

  // ── Charges ───────────────────────────────────────────────────────────────
  // pdf-parse: "Energy Charges2716 0000328.18328.18" — label+HSN+base+total on one line
  // pdf-parse: "Energy Charges2716 0000328.18328.18" — first decimal number = base amount
  // "Energy Charges2716 0000328.18328.18" → remove label+HSN → "328.18328.18"
  // Split repeated amount: "328.18328.18" → split at X.YZ before next digit group
  const extractCharge = (line, labelRe) => {
    const s = line.replace(labelRe, '').replace(/\d{4}\s+\d{4}/g, '').trim();
    // s = "328.18328.18" — split at boundary of 2-decimal amount
    const parts = s.split(/(?<=\.\d{2})(?=\d)/);
    return parts[0] ? parseFloat(parts[0]) : null;
  };
  // ── Charges — label-based extraction (works for both text and OCR PDFs) ──
  // "Energy Charges2716 00002785.802785.80" → label match → extract first amount
  // "Fixed Charges2716 0000" (no amount) → 0
  // "Govt Subsidy2716 0000-611.40-611.40" → negative
  // Energy Charges — label at start (text PDF) OR embedded in line (OCR PDF)
  const energyChargeLine = nonEmptyLines.find(l => /^Energy\s*Charges/i.test(l)) ||
    nonEmptyLines.find(l => /Energy\s*Charges/i.test(l) && /2716/.test(l) && /\d+\.\d+/.test(l));
  if (energyChargeLine) {
    const v = extractCharge(energyChargeLine, /.*Energy\s*Charges\s*/i);
    if (v !== null && !isNaN(v)) { result.energy_charges = v; matched++; }
  }
  // OCR fallback: first HSN line with decimal amount = energy
  if (result.energy_charges === null) {
    const hsnLines2 = nonEmptyLines.filter(l => /2716\s*0000/i.test(l) && /\d+\.\d+/.test(l));
    if (hsnLines2[0]) {
      const v = extractCharge(hsnLines2[0], /.*2716\s*0000\s*/i);
      if (v !== null && !isNaN(v) && v > 0) { result.energy_charges = v; matched++; }
    }
  }

  // Fixed Charges — label at start (text PDF) OR embedded (OCR PDF)
  const fixedChargeLine = nonEmptyLines.find(l => /^Fixed\s*Charges/i.test(l)) ||
    nonEmptyLines.find(l => /[Ff][ii][xm][xe][d]\s*[Cc]h/i.test(l) && /2716/.test(l));
  if (fixedChargeLine) {
    const fv = extractCharge(fixedChargeLine, /.*[Ff]i[xm][xe][d]\s*[Cc]h[^\d]*/i);
    result.fixed_charges = (fv !== null && !isNaN(fv) && fv > 0) ? fv : 0;
    matched++;
  }
  // OCR fallback: second HSN line with decimal amount = fixed (only if not same as energy)
  if (result.fixed_charges === null) {
    const hsnLines2 = nonEmptyLines.filter(l => /2716\s*0000/i.test(l) && /\d+\.\d+/.test(l));
    if (hsnLines2[1]) {
      const v = extractCharge(hsnLines2[1], /.*2716\s*0000\s*/i);
      // Only use if positive (not govt subsidy negative)
      if (v !== null && !isNaN(v) && v > 0) { result.fixed_charges = v; matched++; }
      else { result.fixed_charges = 0; matched++; }
    }
  }

  // Govt Subsidy — label-based, handles negative values
  const govtLineLabel = nonEmptyLines.find(l => /^Govt\s*Subsidy/i.test(l));
  if (govtLineLabel) {
    const nm = govtLineLabel.match(/(-\d+\.\d+)/);
    if (nm) { result.govt_subsidy = parseFloat(nm[1]); matched++; }
    else {
      const allNums = govtLineLabel.match(/\d+\.\d+/g) || [];
      if (allNums.length > 0) {
        result.govt_subsidy = -Math.abs(parseFloat(allNums[allNums.length - 1]));
        matched++;
      }
    }
  }
  // OCR fallback: "Govt Subsioy 2716 0000 2.40) 9.40"
  if (result.govt_subsidy === null) {
    const govtOcr = nonEmptyLines.find(l => /Govt|Subsi[od]/i.test(l) && /2716/.test(l));
    if (govtOcr) {
      const nm = govtOcr.match(/(-\d+\.\d+)/);
      if (nm) { result.govt_subsidy = parseFloat(nm[1]); matched++; }
      else {
        const allNums = govtOcr.match(/\d+\.\d+/g) || [];
        if (allNums.length > 0) {
          result.govt_subsidy = -Math.abs(parseFloat(allNums[allNums.length - 1]));
          matched++;
        }
      }
    }
  }

  // pdf-parse: "Govt Subsidy2716 0000-9.40-9.40"
  const subsidyLine = nonEmptyLines.find(l => /^Govt\s*Subsidy/i.test(l));
  if (subsidyLine) {
    const nm = subsidyLine.match(/(-\d+\.\d+)/);
    if (nm) { result.govt_subsidy = toNum(nm[1]); matched++; }
    else {
      const pos = subsidyLine.match(/(\d+\.\d+)/);
      if (pos) { result.govt_subsidy = -Math.abs(toNum(pos[1])); matched++; }
    }
  }

  // ── Net payable ───────────────────────────────────────────────────────────
  // pdf-parse: "Rs.566/-"  or  "Net Payable Amt(a+b+...)566.000.000.00566.00"
  const rsM = text.match(/Rs\.([\d,]+)\/-/i);
  if (rsM) { result.net_amount = toNum(rsM[1]); matched++; }
  else {
    const netLine = nonEmptyLines.find(l => /Net\s*Payable\s*Amt/i.test(l));
    if (netLine) {
      const nm = netLine.match(/Amt[^\d]*([\d,]+\.?\d*)/i);
      if (nm) { result.net_amount = toNum(nm[1]); matched++; }
    }
  }

  // ── Sub Totals ────────────────────────────────────────────────────────────
  // pdf-parse format: "Sub Total (a)548.18548.18" — label + base + invoice amount
  const extractSubTotal = (label) => {
    const line = nonEmptyLines.find(l => l.startsWith(label));
    if (!line) return null;
    const s = line.replace(label, '').trim();
    // Handle negative: "-9.40-9.40"
    const negM = s.match(/^(-\d+\.\d+)/);
    if (negM) return parseFloat(negM[1]);
    // Split repeated positive: "548.18548.18"
    const parts = s.split(/(?<=\.\d{2})(?=\d)/);
    const v = parseFloat(parts[0]);
    return isNaN(v) ? null : v;
  };

  // Sub totals — try exact first, then OCR fuzzy
  const findSubTotal = (letter) => {
    // Exact match
    const exact = nonEmptyLines.find(l => l.startsWith('Sub Total (' + letter + ')'));
    if (exact) {
      const s = exact.replace('Sub Total (' + letter + ')', '').trim();
      const neg = s.match(/^(-\d+\.\d+)/);
      if (neg) return parseFloat(neg[1]);
      const parts = s.split(/(?<=\.\d{2})(?=\d)/);
      const v = parseFloat(parts[0]);
      return isNaN(v) ? null : v;
    }
    // OCR fuzzy matching for sub totals
    // Known OCR patterns:
    //   (a) → "Stat Tonal fap 548 18)" or "Stat Tonal fap 548 18) '548."
    //   (b) → "So Tonal fo 2.40]"
    //   (c) → "Se Tonal fe) 200}" or similar
    //   (f) → "Sui Tonal (0) 0.00)"
    const ocrSubTotalPatterns = {
      a: /[Ss]t[ao][tn]\s*[Tt][ao][nt][ae][l1]\s*f[ao][pbp]/i,
      b: /[Ss][ou]\s*[Tt][oa][nt][ae][l1]\s*f[ob]\b/i,
      c: /[Ss][ae]\s*[Tt][oa][nt][ae][l1]\s*f[ec]/i,
      d: /[Ss][ue]\s*[Tt][oa][nt][ae][l1]\s*[fd]/i,
      e: /Sub\s*Total\s*\(e\)/i,
      f: /[Ss]ui\s*[Tt][oa][nt]|Sub\s*Total\s*\(f\)/i,
    };
    const fuzzy = nonEmptyLines.find(l => ocrSubTotalPatterns[letter]?.test(l)) ||
      nonEmptyLines.find(l =>
        /[Ss][uou][abi]\s*[Tt][ao][nt][ae][l1]/i.test(l) &&
        new RegExp('\\(' + letter + '\\)', 'i').test(l)
      );
    if (fuzzy) {
      const s = fuzzy.replace(/.*[Tt][ao][nt][ae][l1][^\d-]*/i, '').trim();
      // OCR "548 18)" → "548.18"
      const joined = s.replace(/^(\d{2,})\s+(\d{2})\b/, '$1.$2');
      const neg = joined.match(/(-\d+\.\d+)/);
      if (neg) return parseFloat(neg[1]);
      const m = joined.match(/(\d+\.\d+)/);
      return m ? parseFloat(m[1]) : null;
    }
    return null;
  };

  result.sub_total_a = findSubTotal('a') || (
    result.energy_charges !== null && result.fixed_charges !== null
      ? result.energy_charges + result.fixed_charges : null
  );
  // sub_total_b = energy+fixed+subsidy = sub_total_a + govt_subsidy → negative
  // sub_total_b = government subsidy sub-total = same sign as govt_subsidy
  const _rawSubB = findSubTotal('b');
  if (_rawSubB !== null) {
    // OCR "So Tonal fo 2.40]" → value is 2.40 but should be -9.40 (govt_subsidy)
    // Use govt_subsidy if available and same magnitude, else negate raw value
    if (result.govt_subsidy !== null && Math.abs(result.govt_subsidy) >= Math.abs(_rawSubB)) {
      result.sub_total_b = result.govt_subsidy; // use exact govt_subsidy value
    } else {
      result.sub_total_b = -Math.abs(_rawSubB);
    }
  }
  result.sub_total_c = findSubTotal('c');
  result.sub_total_d = findSubTotal('d') || (
    result.electricity_tax !== null
      ? (result.electricity_tax || 0) + (result.tcs_tds || 0)
      : null
  );
  result.sub_total_e = findSubTotal('e');
  result.sub_total_f = findSubTotal('f');
  if (result.sub_total_a !== null) matched++;

  // ── Additional fields ────────────────────────────────────────────────────
  // Invoice No: "Invoice No: L439260663244097 / Date: 20/06/2026"
  const invoiceM = text.match(/Invoice\s*No[:\s]*([A-Z0-9\/\-]{8,})/i);
  if (invoiceM) { result.invoice_no = invoiceM[1].split('/')[0].trim(); matched++; }

  // Section - "SectionNaranapuram" or "Section 'Naranapuram" (inline) or next line
  const sectionInline = text.match(/Section\s*[^A-Za-z]*([A-Za-z]{3,})/i);
  if (sectionInline) { result.section = sectionInline[1].trim(); matched++; }
  else { const sv = lineAfter(/^Section$/i); if (sv) { result.section = sv.replace(/^['\"\s]+/,'').trim(); matched++; } }

  // Circle: "CirclePalladam" or "Cre Patadam" (OCR garble)
  // Try exact match first, then look for short capitalized word after section
  const circleExact = text.match(/Circle\s*['\"\s]*([A-Za-z]{3,})/i);
  if (circleExact) { result.circle = circleExact[1].trim(); matched++; }
  else {
    // OCR: short line (2-4 words) between Section and Distribution lines
    const secIdx = nonEmptyLines.findIndex(l => /Section/i.test(l));
    const disIdx = nonEmptyLines.findIndex(l => /Dis[a-z]*ut/i.test(l) || /Distribution/i.test(l));
    if (secIdx >= 0 && disIdx > secIdx) {
      // Line between section and distribution = circle
      for (let i = secIdx + 1; i < disIdx; i++) {
        if (nonEmptyLines[i] && /^[A-Za-z'\"\s]{3,30}$/.test(nonEmptyLines[i]) &&
            !/Section|Name|Meter|GSTN|Invoice/i.test(nonEmptyLines[i])) {
          result.circle = nonEmptyLines[i].replace(/^['\"\s]+|['\"\s]+$/g, '').trim();
          matched++;
          break;
        }
      }
    }
  }

  // Distribution: "DistributionSegampalayam" or "Disariution 'Segampalayan"
  const distExact = text.match(/Dis[a-z]{2,10}[^A-Za-z'"]+['"]?([A-Za-z]{4,20})/i);
  if (distExact && !/^(CORPORATION|LIMITED|POWER|DISTRIBUTION|TAMILNADU|OFFICE|REGISTERED)$/i.test(distExact[1])) {
    result.distribution = distExact[1].trim(); matched++;
  }

  // Helper: extract first number from a charge line like "Electricity Tax26.9026.90"
  const extractLineAmt = (labelRe) => {
    const line = nonEmptyLines.find(l => labelRe.test(l));
    if (!line) return null;
    const s = line.replace(labelRe, '').replace(/\d{3}\s+\d{3}/g, '').trim();
    const parts = s.split(/(?<=\.\d{2})(?=\d)/);
    const v = parseFloat(parts[0]);
    return isNaN(v) ? null : v;
  };

  // Helper: extract amount from lines like "Welding Sur Chr996 912" (HSN code, no amount = 0)
  // or "Electricity Tax26.9026.90" (has amount)
  const extractLineAmtWithHSN = (labelRe) => {
    const line = nonEmptyLines.find(l => labelRe.test(l));
    if (!line) return null;
    // Remove label and HSN codes (3-digit space 3-digit pattern like "996 912")
    const s = line.replace(labelRe, '').replace(/\d{3}\s+\d{3}/g, '').trim();
    if (!s) return 0;  // label found but no amount (zero charge)
    const negM = s.match(/^(-\d+\.\d+)/);
    if (negM) return parseFloat(negM[1]);
    const parts = s.split(/(?<=\.\d{2})(?=\d)/);
    const v = parseFloat(parts[0]);
    return isNaN(v) ? 0 : v;
  };

  // Sub Total D fallback: electricity_tax + tcs_tds (OCR can't find label "Se Tonal fd")
  // Compute from components if direct parse fails later
  const _computeSubD = () => {
    const et = result.electricity_tax || 0;
    const tcs = result.tcs_tds || 0;
    return et + tcs;
  };

  // OCR-friendly: allow partial/fuzzy label matching
  result.welding_sur_chr   = extractLineAmtWithHSN(/Welding\s*Sur/i);
  result.excess_md_charges = extractLineAmtWithHSN(/Excess\s*MD/i);
  result.penalty_lpf       = extractLineAmtWithHSN(/Penalty\s*(for)?\s*LPF/i);
  result.net_work_charges  = extractLineAmtWithHSN(/Net\s*Work/i);
  // OCR garbles "Electricity" as "Boctricky", "Elocticity" etc.
  // Use any line with "Tax" + a number that's not TCS/TDS
  const taxLine = nonEmptyLines.find(l =>
    /[A-Za-z]+[ickty]+\s*Tax/i.test(l) &&
    !/TCS|TDS|206/i.test(l) &&
    /\d+\.\d+/.test(l)
  );
  if (taxLine) {
    const tm = taxLine.match(/(\d+\.\d+)/);
    if (tm) { result.electricity_tax = parseFloat(tm[1]); matched++; }
  }
  if (result.electricity_tax === null)
    result.electricity_tax = extractLineAmtWithHSN(/[A-Za-z]*[Ee][lL][ae][oc][ct][tr][ir][ic][ci][kt][yi][ty]\s*Tax/i);
  if (result.electricity_tax !== null) matched++;

  // TCS/TDS — "TCS /TDS [u/s 206(1C)]0.000.000.000.00"
  // The "206" is part of the label, not an amount
  const tcsTdsLine = nonEmptyLines.find(l => /^TCS\s*\/\s*TDS/i.test(l));
  if (tcsTdsLine) {
    // Remove entire label including the section number like "206(1C)"
    const s = tcsTdsLine.replace(/^TCS\s*\/\s*TDS[^\d]*\d+\(\d+[A-Z]*\)/i, '').trim();
    const parts = s.split(/(?<=\.\d{2})(?=\d)/);
    result.tcs_tds = parseFloat(parts[0]) || 0;
    matched++;
  }

  // ASD Demand, Old Arrears — appear as label-only lines, value on next line or in Sub Total
  // pdf-parse: "ASD Demand" then value embedded in Sub Total (e)
  // For now extract from "Sub Total (e)..." line
  const subELine = nonEmptyLines.find(l => /^Sub\s*Total\s*\(e\)/i.test(l));
  if (subELine) {
    const s = subELine.replace(/^Sub\s*Total\s*\(e\)/i, '').trim();
    const parts = s.split(/(?<=\.\d{2})(?=\d)/);
    const v = parseFloat(parts[0]);
    result.asd_demand = isNaN(v) ? 0 : v;
    matched++;
  }

  // Old Arrears from OLD ARREARS section: "Total-0.00" or "Total Amount: 0.00"
  const oldArrM = text.match(/OLD ARREARS[\s\S]*?Total\s*[-:\s]*([\d,]+\.?\d*)/i);
  if (oldArrM) { result.old_arrears = parseFloat(oldArrM[1].replace(/,/g,'')); matched++; }

  // Adjustments, Advance CC Adj, Refund Of SD from Sub Total (f)
  const subFLine = nonEmptyLines.find(l => /^Sub\s*Total\s*\(f\)/i.test(l));
  if (subFLine) {
    const s = subFLine.replace(/^Sub\s*Total\s*\(f\)/i, '').trim();
    const parts = s.split(/(?<=\.\d{2})(?=\d)/);
    result.adjustments   = parseFloat(parts[0]) || 0;
    result.advance_cc_adj = result.adjustments;
    result.refund_of_sd  = result.adjustments;
    matched++;
  }

  // Round off: "Round off (g)+0.32+0.32"
  const roundLine = nonEmptyLines.find(l => /^Round\s*off/i.test(l));
  if (roundLine) {
    const rm = roundLine.match(/([+-]?\d+\.\d+)/);
    if (rm) { result.round_off = parseFloat(rm[1]); matched++; }
  }

  // Post-process: build billing_period range if only start was found
  if (result._billingPeriodStart && result.bill_date &&
      result.billing_period === result._billingPeriodStart) {
    result.billing_period = result._billingPeriodStart + ' to ' + result.bill_date;
  }
  delete result._billingPeriodStart;

  // Count only key fields for confidence score
  const _keyFields = [
    'consumer_no','consumer_name','billing_period','bill_date','due_date',
    'previous_reading','current_reading','units_consumed',
    'energy_charges','fixed_charges','govt_subsidy','net_amount',
    'section','electricity_tax','sub_total_a','round_off'
  ];
  const _keyMatched = _keyFields.filter(k => result[k] !== null && result[k] !== undefined).length;
  result.parse_confidence = Math.round((_keyMatched / _keyFields.length) * 100);
  return result;
}


// ── Date normaliser: DD/MM/YY → YYYY-MM-DD ──────────────────────────────────
function normaliseDate(raw) {
  if (!raw) return null;
  const clean = raw.replace(/\./g, '/').replace(/-/g, '/');
  const parts = clean.split('/');
  if (parts.length !== 3) return raw;
  let [d, m, y] = parts;
  if (y.length === 2) y = '20' + y;
  return `${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}`;
}

// ── DB helper ────────────────────────────────────────────────────────────────
function getDbQuery() {
  try {
    const mod = require(path.join(__dirname, '../../src/routes/appUsers'));
    return mod.appQuery || mod.default?.appQuery || null;
  } catch { return null; }
}

// ── Main plugin handler ──────────────────────────────────────────────────────
async function execute(action, param = {}, ctx = {}) {
  // host.js calls: plugin.execute(action, param, ctx) — positional args
  const { app = '', pdf_base64 = '', filename = '', connection_id = '',
          bill_id = '', from_date = '', to_date = '' } = param;
  // app from ctx if not in param
  const _app = app || ctx.app || '';
  // override app with resolved value
  Object.assign(param, { app: _app });

  const appQuery = getDbQuery() || ctx.appQuery || null;

  // ── EBPDF.INIT_DB ────────────────────────────────────────────────────────
  if (action === 'EBPDF.INIT_DB') {
    if (!appQuery) throw new Error('appQuery not available');
    for (const sql of INIT_TABLES_SQL) {
      await appQuery(app, sql, []);
    }
    return { status: true, message: 'eb_bills table created/verified successfully' };
  }

  // ── EBPDF.EXTRACT ────────────────────────────────────────────────────────
  if (action === 'EBPDF.EXTRACT' || action === 'EBPDF.EXTRACT_AND_SAVE') {
    if (!pdf_base64) throw new Error('pdf_base64 is required');

    // Decode base64 → Buffer
    let pdfBuffer;
    try {
      const base64Data = pdf_base64.replace(/^data:application\/pdf;base64,/, '');
      pdfBuffer = Buffer.from(base64Data, 'base64');
    } catch (e) {
      throw new Error('Invalid base64 PDF data: ' + e.message);
    }

    // Extract text
    let text;
    try {
      text = await extractTextFromPDF(pdfBuffer);
    } catch (e) {
      throw new Error('PDF text extraction failed: ' + e.message);
    }

    if (!text || text.trim().length < 10) {
      throw new Error('Text extraction returned empty result even after OCR. Check if PDF is valid.');
    }

    // Parse bill fields
    const extracted = parseEBBill(text);
    extracted.filename = filename || 'eb_bill.pdf';
    extracted.connection_id = connection_id || extracted.consumer_no || extracted.service_no || '';

    if (action === 'EBPDF.EXTRACT') {
      return { status: true, data: extracted };
    }

    // EBPDF.EXTRACT_AND_SAVE — save to DB
    if (!appQuery) throw new Error('appQuery not available for DB save');

    const insertSQL = `
      INSERT INTO eb_bills (
        connection_id, consumer_name, consumer_no, billing_period,
        bill_date, due_date, previous_reading, current_reading,
        units_consumed, energy_charges, fixed_charges, govt_subsidy,
        other_charges, net_amount, service_no, tariff_type, phase,
        address, filename, raw_text, created_by
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21
      ) RETURNING eb_bill_id
    `;
    const vals = [
      extracted.connection_id,
      extracted.consumer_name,
      extracted.consumer_no,
      extracted.billing_period,
      extracted.bill_date,
      extracted.due_date,
      extracted.previous_reading,
      extracted.current_reading,
      extracted.units_consumed,
      extracted.energy_charges,
      extracted.fixed_charges,
      extracted.govt_subsidy,
      extracted.other_charges,
      extracted.net_amount,
      extracted.service_no,
      extracted.tariff_type,
      extracted.phase,
      extracted.address,
      extracted.filename,
      extracted.raw_text?.substring(0, 10000) || '',
      param.username || 'system'
    ];

    const res = await appQuery(app, insertSQL, vals);
    const newId = res?.rows?.[0]?.eb_bill_id;
    return { status: true, eb_bill_id: newId, data: extracted };
  }

  // ── EBPDF.LIST ──────────────────────────────────────────────────────────
  if (action === 'EBPDF.LIST') {
    if (!appQuery) throw new Error('appQuery not available');
    let sql = `SELECT eb_bill_id, connection_id, consumer_name, consumer_no,
      billing_period, bill_date, due_date, units_consumed, net_amount,
      tariff_type, phase, filename, extracted_on
      FROM eb_bills WHERE 1=1`;
    const vals = [];
    if (connection_id) { sql += ` AND connection_id = $${vals.length+1}`; vals.push(connection_id); }
    if (from_date)     { sql += ` AND bill_date >= $${vals.length+1}`;    vals.push(from_date); }
    if (to_date)       { sql += ` AND bill_date <= $${vals.length+1}`;    vals.push(to_date); }
    sql += ' ORDER BY bill_date DESC, extracted_on DESC LIMIT 500';
    const res = await appQuery(app, sql, vals);
    return { status: true, rows: res?.rows || [] };
  }

  // ── EBPDF.DELETE ────────────────────────────────────────────────────────
  if (action === 'EBPDF.DELETE') {
    if (!appQuery) throw new Error('appQuery not available');
    if (!bill_id)  throw new Error('bill_id is required');
    await appQuery(app, 'DELETE FROM eb_bills WHERE eb_bill_id = $1', [bill_id]);
    return { status: true, message: `Bill ${bill_id} deleted` };
  }

  throw new Error(`Unknown action: ${action}`);
}

module.exports = { execute };