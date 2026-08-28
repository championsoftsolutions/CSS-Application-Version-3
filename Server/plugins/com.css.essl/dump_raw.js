/**
 * dump_raw.js — dump and parse raw attendance bytes from ESSL/ZKTeco device
 *
 * Usage:
 *   node plugins/com.css.essl/dump_raw.js <ip> [port] [commkey] [--today] [--date YYYY-MM-DD] [--excel]
 *
 *   node plugins/com.css.essl/dump_raw.js 192.168.0.201
 *   node plugins/com.css.essl/dump_raw.js 192.168.0.201 --today
 *   node plugins/com.css.essl/dump_raw.js 192.168.0.201 --today --excel
 *   node plugins/com.css.essl/dump_raw.js 192.168.0.201 --date 2026-08-06 --excel
 *   node plugins/com.css.essl/dump_raw.js 192.168.0.201 --excel
 *   node plugins/com.css.essl/dump_raw.js 192.168.0.201 4370 12345 --today
 */
'use strict';
const net = require('net');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const IP = args.find(a => /^\d+\.\d+\.\d+\.\d+$/.test(a)) || '192.168.0.201';
const PORT = parseInt(args.find(a => /^\d{4,5}$/.test(a) && a !== IP.split('.').pop()) || '4370', 10);
const KEY = parseInt(args.find((a, i) => /^\d+$/.test(a) && args[i - 1] && /^\d{4,5}$/.test(args[i - 1])) || '0', 10);

// Date filter flags
const TODAY_FLAG = args.includes('--today');
const DATE_IDX = args.indexOf('--date');
const DATE_FLAG = DATE_IDX >= 0 ? args[DATE_IDX + 1] : null;
const FILTER_DATE = DATE_FLAG || (TODAY_FLAG ? new Date().toISOString().slice(0, 10) : null);
const EXCEL_FLAG = args.includes('--excel');

const USHRT_MAX = 65535;
const TCP_HDR_1 = 0x5050;
const TCP_HDR_2 = 0x7D82;

// ── Protocol helpers ──────────────────────────────────────────────────────────
function calcChecksum(buf) {
    let c = 0, i = 0, l = buf.length;
    while (l > 1) { c += buf.readUInt16LE(i); i += 2; l -= 2; if (c > USHRT_MAX) c -= USHRT_MAX; }
    if (l) c += buf[i]; while (c > USHRT_MAX) c -= USHRT_MAX; c = ~c; while (c < 0) c += USHRT_MAX; return c & 0xFFFF;
}

function makeCommKey(pw, sid, ticks = 50) {
    let key = parseInt(pw, 10) || 0; sid = parseInt(sid, 10) || 0; let k = 0;
    for (let i = 0; i < 32; i++) k = (key & (1 << i)) ? ((k << 1) | 1) : (k << 1);
    k = (k + sid) >>> 0;
    const kb = Buffer.alloc(4); kb.writeUInt32LE(k, 0);
    const x = Buffer.from([kb[0] ^ 0x5A, kb[1] ^ 0x4B, kb[2] ^ 0x53, kb[3] ^ 0x4F]);
    const h0 = x.readUInt16LE(0), h1 = x.readUInt16LE(2);
    const sw = Buffer.alloc(4); sw.writeUInt16LE(h1, 0); sw.writeUInt16LE(h0, 2);
    const B = ticks & 0xFF;
    return Buffer.from([sw[0] ^ B, sw[1] ^ B, B, sw[3] ^ B]);
}

function buildPkt(cmd, data, sid, rid) {
    const d = data || Buffer.alloc(0);
    const fc = Buffer.alloc(8 + d.length);
    fc.writeUInt16LE(cmd, 0); fc.writeUInt16LE(0, 2); fc.writeUInt16LE(sid, 4); fc.writeUInt16LE(rid, 6);
    if (d.length) d.copy(fc, 8);
    const chk = calcChecksum(fc);
    const nrid = (rid + 1) >= USHRT_MAX ? 0 : rid + 1;
    const h = Buffer.alloc(8 + d.length);
    h.writeUInt16LE(cmd, 0); h.writeUInt16LE(chk, 2); h.writeUInt16LE(sid, 4); h.writeUInt16LE(nrid, 6);
    if (d.length) d.copy(h, 8);
    const t = Buffer.alloc(8);
    t.writeUInt16LE(TCP_HDR_1, 0); t.writeUInt16LE(TCP_HDR_2, 2); t.writeUInt32LE(h.length, 4);
    return { pkt: Buffer.concat([t, h]), nextRid: nrid };
}

function parseReply(buf) {
    if (!buf || buf.length < 16) return null;
    if (buf.readUInt16LE(0) !== TCP_HDR_1 || buf.readUInt16LE(2) !== TCP_HDR_2) return null;
    const inner = buf.slice(8); if (inner.length < 8) return null;
    return {
        cmd: inner.readUInt16LE(0),
        checksum: inner.readUInt16LE(2),
        sessionId: inner.readUInt16LE(4),
        replyId: inner.readUInt16LE(6),
        data: inner.slice(8),
    };
}

// ── ZKTeco time decode (confirmed from packet capture) ────────────────────────
function decodeZKTime(t) {
    t = t >>> 0;
    const second = t % 60; t = Math.floor(t / 60);
    const minute = t % 60; t = Math.floor(t / 60);
    const hour = t % 24; t = Math.floor(t / 24);
    const day = t % 31 + 1; t = Math.floor(t / 31);
    const month = t % 12 + 1; t = Math.floor(t / 12);
    const year = t + 2000;
    try { return new Date(Date.UTC(year, month - 1, day, hour, minute, second)); }
    catch { return null; }

   
}

// ── Attendance parser (confirmed layout) ──────────────────────────────────────
// 40-byte records, 4-byte header when buf.length % 40 === 4
// [0:2]=uid, [2:11]=user_id, [11]=verify, [26]=punch, [31:35]=ZKtime
function parseRecords(buf) {
    const HEADER = (buf.length > 4 && buf.length % 40 === 4) ? 4 : 0;
    const records = [];
    let offset = HEADER;
    while (offset + 40 <= buf.length) {
        const s = buf.slice(offset, offset + 40);
        let end = 2; while (end < 11 && s[end] !== 0) end++;
        const userId = s.slice(2, end).toString('ascii').trim();
        const zkTs = s.readUInt32LE(27);
        const punchTime = decodeZKTime(zkTs);
        const punchType = s.readUInt8(26);
        const verify = s.readUInt8(11);
        if (userId && zkTs > 0 && punchTime && punchTime.getFullYear() >= 2000) {
            records.push({ user_id: userId, punch_time: punchTime, punch_type: punchType, verify });
        }
        offset += 40;
    }
    return records;
}

const PUNCH_NAMES = ['Check-In', 'Check-Out', 'Break-Out', 'Break-In', 'OT-In', 'OT-Out'];
const PUNCH_MAP = { 0: 'Check-In', 1: 'Check-Out', 2: 'Break-Out', 3: 'Break-In', 4: 'OT-In', 5: 'OT-Out', 15: 'Attendance' };
const VERIFY_NAMES = { 0: 'FP', 1: 'PIN', 2: 'Card', 15: 'Face' };

// ── Main ──────────────────────────────────────────────────────────────────────
async function run() {
    console.log(`\n╔══════════════════════════════════════════╗`);
    console.log(` ESSL Raw Attendance Dump`);
    console.log(` Device: ${IP}:${PORT}  CommKey: ${KEY}`);
    if (FILTER_DATE) console.log(` Filter: ${FILTER_DATE} only`);
    console.log(`╚══════════════════════════════════════════╝\n`);

    let rid = USHRT_MAX - 1, sid = 0;

    const sock = await new Promise((res, rej) => {
        const s = new net.Socket();
        s.setTimeout(10000);
        s.connect(PORT, IP, () => { s.setTimeout(0); res(s); });
        s.on('timeout', () => { s.destroy(); rej(new Error('connect timeout')); });
        s.on('error', e => { s.destroy(); rej(e); });
    });

    function recv(ms = 10000) {
        return new Promise((res, rej) => {
            const chunks = []; let expTotal = -1; let timer;
            const cleanup = () => { clearTimeout(timer); sock.removeAllListeners('data'); sock.removeAllListeners('error'); };
            const onData = chunk => {
                chunks.push(chunk); const all = Buffer.concat(chunks);
                if (expTotal < 0 && all.length >= 8 && all.readUInt16LE(0) === TCP_HDR_1 && all.readUInt16LE(2) === TCP_HDR_2)
                    expTotal = 8 + all.readUInt32LE(4);
                if (expTotal > 0 && all.length >= expTotal) { cleanup(); res(all.slice(0, expTotal)); }
            };
            sock.on('data', onData); sock.on('error', e => { cleanup(); rej(e); });
            timer = setTimeout(() => { cleanup(); rej(new Error('recv timeout')); }, ms);
        });
    }

    function send(cmd, data) {
        const { pkt, nextRid } = buildPkt(cmd, data, sid, rid);
        rid = nextRid; sock.write(pkt);
    }

    // ── Connect ─────────────────────────────────────────────────────────────────
    console.log('Connecting...');
    send(1000, null);
    let r = parseReply(await recv());
    console.log(`CONNECT → cmd=${r.cmd} session=${r.sessionId}`);
    sid = r.sessionId;

    if (r.cmd === 2005) {
        send(1102, makeCommKey(KEY, sid));
        r = parseReply(await recv());
        console.log(`AUTH    → cmd=${r.cmd} session=${r.sessionId}`);
        sid = r.sessionId;
    }
    if (r.cmd !== 2000) { console.log('❌ Not connected cmd=' + r.cmd); sock.destroy(); return; }
    console.log(`✅ Connected  session=${sid}\n`);

    // ── Pull attendance log ──────────────────────────────────────────────────────
    console.log('Pulling attendance log...');
    send(13, null);
    r = parseReply(await recv(15000));
    console.log(`GET_ATTLOG → cmd=${r.cmd} data=${r.data.slice(0, 8).toString('hex')}`);

    let attBuf = Buffer.alloc(0);

    if (r.cmd === 1500) {
        const totalSize = r.data.readUInt32LE(0);
        console.log(`Total bytes: ${totalSize.toLocaleString()}\n`);
        let received = 0;
        while (received < totalSize) {
            let raw;
            try { raw = await recv(20000); } catch (e) { console.log('recv error:', e.message); break; }
            const frame = parseReply(raw);
            if (!frame) break;
            if (frame.cmd === 1501) {
                attBuf = Buffer.concat([attBuf, frame.data]);
                received += frame.data.length;
                process.stdout.write(`\r  Received ${received.toLocaleString()} / ${totalSize.toLocaleString()} bytes`);
            } else if (frame.cmd === 2000 || frame.cmd === 1502) break;
        }
        console.log('\n');
    } else if (r.cmd === 2000) {
        attBuf = r.data;
    }

    send(1001, null);
    sock.destroy();

    // ── Save raw ─────────────────────────────────────────────────────────────────
    fs.writeFileSync('raw_att.bin', attBuf);
    console.log(`Raw bytes saved: raw_att.bin (${attBuf.length.toLocaleString()} bytes)`);
    console.log(`Header detected: ${attBuf.length % 40 === 4 ? 'YES (4B skipped)' : 'NO'}`);
    console.log(`Record size: 40 bytes → ${Math.floor((attBuf.length % 40 === 4 ? attBuf.length - 4 : attBuf.length) / 40)} records\n`);

    // ── Hex dump ─────────────────────────────────────────────────────────────────
    console.log('── First 320 bytes (hex + ascii) ──');
    for (let i = 0; i < Math.min(320, attBuf.length); i += 16) {
        const slice = attBuf.slice(i, i + 16);
        const hex = [...slice].map(b => b.toString(16).padStart(2, '0')).join(' ');
        const asc = [...slice].map(b => (b >= 0x20 && b <= 0x7e) ? String.fromCharCode(b) : '.').join('');
        console.log(i.toString(16).padStart(4, '0'), ' ', hex.padEnd(47), ' ', asc);
    }

    // ── Parse records ─────────────────────────────────────────────────────────────
    const records = parseRecords(attBuf);

    // Apply date filter if specified
    const todayStr = new Date().toISOString().slice(0, 10);
    const todayRecs = records.filter(r => r.punch_time.toISOString().slice(0, 10) === todayStr);
    const filtered = FILTER_DATE
        ? records.filter(r => r.punch_time.toISOString().slice(0, 10) === FILTER_DATE)
        : records;
    const displayLabel = FILTER_DATE
        ? `${FILTER_DATE} — ${filtered.length} records`
        : `All records — ${records.length} total`;

    console.log(`\n── Attendance Records ──`);
    console.log(`Total on device : ${records.length}`);
    console.log(`Showing         : ${displayLabel}\n`);

    if (filtered.length === 0) {
        console.log(`No records found for ${FILTER_DATE || 'the selected period'}.`);
        if (FILTER_DATE !== todayStr && todayRecs.length > 0) {
            console.log(`(Today ${todayStr} has ${todayRecs.length} records — run with --today to see them)`);
        }
    } else {

        const header = 'No.  User ID    Date        Time      Punch       Verify';
        console.log(header);
        console.log('─'.repeat(header.length) + '\n');

        filtered.slice(0, 200).forEach((rec, i) => {
            const dt = rec.punch_time.toISOString().slice(0, 19).replace('T', ' ');
            const pn = PUNCH_MAP[rec.punch_type] || `type${rec.punch_type}`;
            const vn = VERIFY_NAMES[rec.verify] || `v${rec.verify}`;
            console.log(
                String(i + 1).padStart(3), ' ',
                rec.user_id.padEnd(10), ' ',
                dt.slice(0, 10), ' ',
                dt.slice(11), '  ',
                pn.padEnd(11), ' ',
                vn
            );
        });

        if (filtered.length > 200) {
            console.log(`\n  ... and ${filtered.length - 200} more records`);
        }
    }

    // ── Summary ───────────────────────────────────────────────────────────────────
    if (records.length > 0) {
        const src = filtered.length > 0 ? filtered : records;
        const times = records.map(r => r.punch_time.getTime());
        const minDate = new Date(Math.min(...times)).toISOString().slice(0, 10);
        const maxDate = new Date(Math.max(...times)).toISOString().slice(0, 10);
        const users = [...new Set(records.map(r => r.user_id))];
        const fUsers = [...new Set(filtered.map(r => r.user_id))];

        console.log(`\n── Summary ──`);
        console.log(`Total on device  : ${records.length}  (${minDate} → ${maxDate})`);
        if (FILTER_DATE) {
            console.log(`Filtered (${FILTER_DATE}): ${filtered.length} records from ${fUsers.length} users`);
        } else {
            console.log(`Today (${todayStr})    : ${todayRecs.length} records from ${[...new Set(todayRecs.map(r => r.user_id))].length} users`);
        }
        console.log(`Unique users     : ${users.length}  (${users.slice(0, 10).join(', ')}${users.length > 10 ? '…' : ''})`);

        const checkIns = src.filter(r => r.punch_type === 0).length;
        const checkOuts = src.filter(r => r.punch_type === 1).length;
        const attend = src.filter(r => r.punch_type === 15).length;
        console.log(`Check-In         : ${checkIns}`);
        console.log(`Check-Out        : ${checkOuts}`);
        console.log(`Attendance       : ${attend}`);
        if (records.length - checkIns - checkOuts - attend > 0)
            console.log(`Other            : ${src.length - checkIns - checkOuts - attend}`);

        // Per-user breakdown for filtered date
        if (filtered.length > 0) {
            const label = FILTER_DATE || todayStr;
            const breakdownRecs = FILTER_DATE ? filtered : todayRecs;
            
            if (breakdownRecs.length > 0) {
                console.log(`\n── Per-User Breakdown (${label}) ──`);
                const uids = [...new Set(breakdownRecs.map(r => r.user_id))];
                uids.forEach(uid => {
                    const ur = breakdownRecs.filter(r => r.user_id === uid);


                    const first = ur[0].punch_time.toISOString().slice(11, 19);
                    const last = ur[ur.length - 1].punch_time.toISOString().slice(11, 19);
                   
                     console.log('x',uid.padEnd(12),ur,first,last)

                    // console.log(`  ${uid.padEnd(12)} ${String(ur.length).padStart(3)} punches   first: ${first}   last: ${last}`);
                });
            }
        }
    }

    // ── Excel Export ───────────────────────────────────────────────────────────────
    if (EXCEL_FLAG && records.length > 0) {
        await exportExcel(filtered.length > 0 ? filtered : records, IP);
    }

    console.log('\nDone.\n');
}

// ── Excel export using exceljs ────────────────────────────────────────────────
async function exportExcel(records, deviceIp) {
    let ExcelJS;
    try {
        ExcelJS = require(path.join(__dirname, 'node_modules/exceljs'));
    } catch {
        try { ExcelJS = require('exceljs'); } catch {
            console.error('❌ exceljs not installed. Run: npm install exceljs (inside plugins/com.css.essl/)');
            return;
        }
    }

    const PUNCH_MAP = { 0: 'Check-In', 1: 'Check-Out', 2: 'Break-Out', 3: 'Break-In', 4: 'OT-In', 5: 'OT-Out', 15: 'Attendance' };
    const VERIFY_MAP = { 0: 'Fingerprint', 1: 'PIN', 2: 'Card', 15: 'Face' };

    const wb = new ExcelJS.Workbook();
    wb.creator = 'CSS V3 - ESSL Plugin';
    wb.created = new Date();
    wb.modified = new Date();

    // ── Sheet 1: Raw Attendance ──────────────────────────────────────────────────
    const ws = wb.addWorksheet('Attendance Log', { views: [{ state: 'frozen', ySplit: 1 }] });

    ws.columns = [
        { header: 'No.', key: 'no', width: 6 },
        { header: 'User ID', key: 'user_id', width: 14 },
        { header: 'Date', key: 'date', width: 14 },
        { header: 'Time', key: 'time', width: 12 },
        { header: 'Day', key: 'day', width: 12 },
        { header: 'Punch Type', key: 'punch', width: 14 },
        { header: 'Verify Mode', key: 'verify', width: 14 },
        { header: 'Device IP', key: 'device', width: 16 },
        { header: 'Punch DateTime', key: 'datetime', width: 20 },
    ];

    // Header style
    const headerRow = ws.getRow(1);
    headerRow.eachCell(cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.border = {
            bottom: { style: 'medium', color: { argb: 'FF0747BD' } },
        };
    });
    headerRow.height = 20;

    // Data rows
    const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    records.forEach((rec, i) => {
        const dt = rec.punch_time;
        const date = dt.toISOString().slice(0, 10);
        const time = dt.toISOString().slice(11, 19);
        const day = DAYS[dt.getDay()];
        const row = ws.addRow({
            no: i + 1,
            user_id: rec.user_id,
            date: date,
            time: time,
            day: day,
            punch: PUNCH_MAP[rec.punch_type] ?? `Type${rec.punch_type}`,
            verify: VERIFY_MAP[rec.verify] ?? `Mode${rec.verify}`,
            device: deviceIp,
            datetime: dt.toISOString().replace('T', ' ').slice(0, 19),
        });

        // Alternating row color
        if (i % 2 === 0) {
            row.eachCell(cell => {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F4FA' } };
            });
        }

        // Color punch type column
        const punchCell = row.getCell('punch');
        const punchColors = { 'Check-In': 'FF22C55E', 'Check-Out': 'FF3B82F6', 'Attendance': 'FF6B7280', 'Break-Out': 'FFF59E0B', 'Break-In': 'FFF59E0B' };
        const pc = punchColors[PUNCH_MAP[rec.punch_type]];
        if (pc) punchCell.font = { bold: true, color: { argb: pc } };

        // Weekend highlight
        if (day === 'Saturday' || day === 'Sunday') {
            row.eachCell(cell => {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };
            });
        }

        row.alignment = { vertical: 'middle' };
    });

    // Auto-filter
    ws.autoFilter = { from: 'A1', to: { row: 1, column: ws.columns.length } };

    // ── Sheet 2: Summary by User ─────────────────────────────────────────────────
    const ws2 = wb.addWorksheet('Summary by User', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws2.columns = [
        { header: 'User ID', key: 'user_id', width: 14 },
        { header: 'Total Punches', key: 'total', width: 14 },
        { header: 'First Punch', key: 'first', width: 22 },
        { header: 'Last Punch', key: 'last', width: 22 },
        { header: 'Check-In', key: 'checkin', width: 12 },
        { header: 'Check-Out', key: 'checkout', width: 12 },
        { header: 'Attendance', key: 'attend', width: 12 },
    ];
    ws2.getRow(1).eachCell(cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
    });
    ws2.getRow(1).height = 20;

    const uids = [...new Set(records.map(r => r.user_id))].sort();
    uids.forEach((uid, i) => {
        const ur = records.filter(r => r.user_id === uid);
        const sorted = ur.sort((a, b) => a.punch_time - b.punch_time);
        ws2.addRow({
            user_id: uid,
            total: ur.length,
            first: sorted[0].punch_time.toISOString().replace('T', ' ').slice(0, 19),
            last: sorted[sorted.length - 1].punch_time.toISOString().replace('T', ' ').slice(0, 19),
            checkin: ur.filter(r => r.punch_type === 0).length,
            checkout: ur.filter(r => r.punch_type === 1).length,
            attend: ur.filter(r => r.punch_type === 15).length,
        });
        if (i % 2 === 0) {
            ws2.getRow(i + 2).eachCell(cell => {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F4FA' } };
            });
        }
    });

    // ── Sheet 3: Daily Summary ────────────────────────────────────────────────────
    const ws3 = wb.addWorksheet('Daily Summary', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws3.columns = [
        { header: 'Date', key: 'date', width: 14 },
        { header: 'Day', key: 'day', width: 12 },
        { header: 'Total Punches', key: 'total', width: 14 },
        { header: 'Unique Users', key: 'users', width: 14 },
        { header: 'Check-In', key: 'checkin', width: 12 },
        { header: 'Check-Out', key: 'checkout', width: 12 },
        { header: 'Attendance', key: 'attend', width: 12 },
    ];
    ws3.getRow(1).eachCell(cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
    });
    ws3.getRow(1).height = 20;

    const dates = [...new Set(records.map(r => r.punch_time.toISOString().slice(0, 10)))].sort();
    dates.forEach((date, i) => {
        const dr = records.filter(r => r.punch_time.toISOString().slice(0, 10) === date);
        const day = DAYS[new Date(date).getDay()];
        const row = ws3.addRow({
            date: date,
            day: day,
            total: dr.length,
            users: new Set(dr.map(r => r.user_id)).size,
            checkin: dr.filter(r => r.punch_type === 0).length,
            checkout: dr.filter(r => r.punch_type === 1).length,
            attend: dr.filter(r => r.punch_type === 15).length,
        });
        if (i % 2 === 0) {
            row.eachCell(cell => {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F4FA' } };
            });
        }
        if (day === 'Saturday' || day === 'Sunday') {
            row.eachCell(cell => {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } };
            });
        }
    });

    // ── Save file ─────────────────────────────────────────────────────────────────
    const label = FILTER_DATE || 'all';
    const filename = `attendance_${deviceIp.replace(/\./g, '_')}_${label}.xlsx`;
    const outPath = path.join(process.cwd(), filename);
    await wb.xlsx.writeFile(outPath);
    console.log(`\n✅ Excel saved: ${filename}`);
    console.log(`   Sheets: Attendance Log (${records.length} rows) | Summary by User (${uids.length} users) | Daily Summary (${dates.length} days)`);
    console.log(`   Path: ${outPath}`);
}

run().catch(e => { console.error('Error:', e.message); process.exit(1); });