/**
 * essl.js — ESSL / ZKTeco device library
 * Protocol reverse-engineered from pyzk + live packet capture.
 *
 * Confirmed from actual packet capture (192.168.0.201:4370):
 *
 *   TCP top header:  5050 7D82 [len 4B LE]   (HDR2=0x7D82, NOT 0x7282)
 *   ZK header:       [cmd 2B LE][checksum 2B LE][session 2B LE][reply 2B LE]
 *
 *   Checksum algorithm (pyzk __create_header):
 *     1. Build header with reply_id = USHRT_MAX-1 (65534) and checksum=0
 *     2. Compute one's-complement sum of all bytes
 *     3. Increment reply_id: 65534+1=65535, 65535>=65535 so reply_id=0
 *     4. Send packet with computed checksum but reply_id=0
 *     Result: checksum includes 0xFFFE in reply field, but packet shows 0x0000
 *
 *   Auth flow (ALL devices with password=0 still do this):
 *     → CMD_CONNECT  (session=0, reply=0, chk=0xFC17)
 *     ← ACK_UNAUTH   (device sends session_id)
 *     → CMD_AUTH     (commkey = makeCommKey(password, session_id))
 *     ← ACK_OK
 *
 *   Verified commkey: makeCommKey(0, 53377) = 617d32a9 ✓
 */

'use strict';
const net = require('net');

const USHRT_MAX     = 65535;
const TCP_HDR_1     = 0x5050;
const TCP_HDR_2     = 0x7D82;  // confirmed from packet capture (was wrongly 0x7282)

const CMD_CONNECT   = 1000;
const CMD_EXIT      = 1001;
const CMD_ATTLOG    = 13;
const CMD_AUTH      = 1102;
const CMD_PREPARE   = 1500;
const CMD_DATA      = 1501;
const CMD_FREE_DATA = 1502;
const CMD_ACK_OK    = 2000;
const CMD_ACK_UNAUTH= 2005;

const ESSL_EPOCH    = 946684800;  // 2000-01-01T00:00:00Z
const RECORD_SIZE   = 40;

// ── Checksum (pyzk __create_checksum — one's complement uint16 sum) ───────────
function calcChecksum(buf) {
  let c = 0, i = 0, l = buf.length;
  while (l > 1) {
    c += buf.readUInt16LE(i); i += 2; l -= 2;
    if (c > USHRT_MAX) c -= USHRT_MAX;
  }
  if (l) c += buf[i];
  while (c > USHRT_MAX) c -= USHRT_MAX;
  c = ~c;
  while (c < 0) c += USHRT_MAX;
  return c & 0xFFFF;
}

// ── Header builder (mirrors pyzk __create_header exactly) ────────────────────
// Key insight: checksum is computed with reply_id = USHRT_MAX-1,
// but the final packet is sent with reply_id incremented (wrapping to 0 on first call).
function createHeader(cmd, data, sessionId, replyId) {
  const d = data || Buffer.alloc(0);

  // Step 1: build with current replyId for checksum calculation
  const forChk = Buffer.alloc(8 + d.length);
  forChk.writeUInt16LE(cmd,       0);
  forChk.writeUInt16LE(0,         2);
  forChk.writeUInt16LE(sessionId, 4);
  forChk.writeUInt16LE(replyId,   6);
  if (d.length) d.copy(forChk, 8);
  const checksum = calcChecksum(forChk);

  // Step 2: increment reply_id (pyzk does this here, wraps at USHRT_MAX)
  const nextReplyId = (replyId + 1) >= USHRT_MAX ? 0 : replyId + 1;

  // Step 3: build final packet with checksum and INCREMENTED reply_id
  const hdr = Buffer.alloc(8 + d.length);
  hdr.writeUInt16LE(cmd,         0);
  hdr.writeUInt16LE(checksum,    2);
  hdr.writeUInt16LE(sessionId,   4);
  hdr.writeUInt16LE(nextReplyId, 6);
  if (d.length) d.copy(hdr, 8);

  return { packet: hdr, nextReplyId };
}

// ── TCP top header wrapper ────────────────────────────────────────────────────
function tcpWrap(inner) {
  const top = Buffer.alloc(8);
  top.writeUInt16LE(TCP_HDR_1,      0);
  top.writeUInt16LE(TCP_HDR_2,      2);
  top.writeUInt32LE(inner.length,   4);
  return Buffer.concat([top, inner]);
}

// ── Parse TCP reply ───────────────────────────────────────────────────────────
function parseReply(buf) {
  if (!buf || buf.length < 16) return null;
  if (buf.readUInt16LE(0) !== TCP_HDR_1) return null;
  if (buf.readUInt16LE(2) !== TCP_HDR_2) return null;
  const innerLen = buf.readUInt32LE(4);
  const inner = buf.slice(8, 8 + innerLen);
  if (inner.length < 8) return null;
  return {
    cmd:       inner.readUInt16LE(0),
    checksum:  inner.readUInt16LE(2),
    sessionId: inner.readUInt16LE(4),
    replyId:   inner.readUInt16LE(6),
    data:      inner.slice(8),
  };
}

// ── makeCommKey (pyzk, from commpro.c MakeKey) ────────────────────────────────
function makeCommKey(password, sessionId, ticks = 50) {
  let key = parseInt(password, 10) || 0;
  sessionId = parseInt(sessionId, 10) || 0;
  let k = 0;
  for (let i = 0; i < 32; i++) k = (key & (1 << i)) ? ((k << 1) | 1) : (k << 1);
  k = (k + sessionId) >>> 0;
  const kb = Buffer.alloc(4); kb.writeUInt32LE(k, 0);
  const xored = Buffer.from([kb[0]^0x5A, kb[1]^0x4B, kb[2]^0x53, kb[3]^0x4F]);
  const h0 = xored.readUInt16LE(0), h1 = xored.readUInt16LE(2);
  const sw = Buffer.alloc(4); sw.writeUInt16LE(h1, 0); sw.writeUInt16LE(h0, 2);
  const B = ticks & 0xFF;
  return Buffer.from([sw[0]^B, sw[1]^B, B, sw[3]^B]);
}

// ── ZKTeco time decode (pyzk __decode_time) ───────────────────────────────────
// NOT unix timestamp — ZKTeco proprietary encoding
function decodeZKTime(t) {
  t = t >>> 0;
  const second = t % 60; t = Math.floor(t / 60);
  const minute = t % 60; t = Math.floor(t / 60);
  const hour   = t % 24; t = Math.floor(t / 24);
  const day    = t % 31 + 1; t = Math.floor(t / 31);
  const month  = t % 12 + 1; t = Math.floor(t / 12);
  const year   = t + 2000;
  // Device clock is IST (UTC+5:30) — subtract 5:30 to get UTC for storage
  try {
    const istMs = Date.UTC(year, month - 1, day, hour, minute, second);
    const utcMs = istMs - (5.5 * 60 * 60 * 1000);   // IST → UTC
    return new Date(utcMs);
  }
  catch { return null; }
}

// ── Attendance record parser ───────────────────────────────────────────────────
// Confirmed layout from live packet capture (79164 bytes total):
//   4-byte device header → skip (detected when buf.length % 40 === 4)
//   Each record = 40 bytes (pyzk '<H24sB4sB8s'; checked on raw_att.bin — byte 26 ∈ {1,15,3}, byte 31 ∈ {0,1,4}):
//     [0:2]   uid         uint16 LE (internal device index, not the employee ID)
//     [2:26]  user_id     null-terminated ASCII, 24 bytes
//     [26]    verify_mode (1=Fingerprint, 15=Face, 0/3=Password, 2/4=Card)
//     [27:31] timestamp   uint32 LE, ZK-encoded via decodeZKTime()
//     [31]    punch_type  (0=In,1=Out,2=Break-Out,3=Break-In,4=OT-In,5=OT-Out)
//
// Verified: decodeZKTime(0x329ff92d) → 2026-06-04T09:06:53Z ✓
function parseAttendanceBuffer(buf) {
  const records = [];

  // Skip 4-byte device header when present
  const HEADER = (buf.length > 4 && buf.length % 40 === 4) ? 4 : 0;
  let offset = HEADER;

  while (offset + RECORD_SIZE <= buf.length) {
    const s = buf.slice(offset, offset + RECORD_SIZE);

    // user_id: null-terminated ASCII at bytes 2–25
    let end = 2;
    while (end < 26 && s[end] !== 0) end++;
    const userId = s.slice(2, end).toString('ascii').trim();

    // timestamp: uint32 LE at bytes 27–30, ZK-encoded (confirmed offset 27 from packet capture)
    const zkTs      = s.readUInt32LE(27);
    const punchTime = decodeZKTime(zkTs);

    // verify_mode at byte 26, punch_type (In / Out …) at byte 31
    const verifyMode = s.readUInt8(26);
    const punchType  = s.readUInt8(31);

    if (userId && zkTs > 0 && punchTime && punchTime.getFullYear() >= 2000) {
      records.push({
        user_id:     userId,
        punch_time:  punchTime.toISOString(),
        punch_type:  punchType,
        verify_mode: verifyMode,
      });
    }
    offset += RECORD_SIZE;
  }
  return records;
}

// ── ZK TCP Client ─────────────────────────────────────────────────────────────
class ZKTcp {
  constructor({ ip, port, password, timeout }) {
    this.ip        = ip;
    this.port      = parseInt(port, 10) || 4370;
    this.password  = parseInt(password, 10) || 0;
    this.timeout   = (parseInt(timeout, 10) || 15) * 1000;
    this.sock      = null;
    this.sessionId = 0;
    this.replyId   = USHRT_MAX - 1;  // pyzk init: USHRT_MAX-1, first send increments to 0
  }

  _buildAndSend(cmd, data) {
    const { packet, nextReplyId } = createHeader(cmd, data, this.sessionId, this.replyId);
    this.replyId = nextReplyId;
    this.sock.write(tcpWrap(packet));
  }

  _recv(timeoutMs) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let expectedTotal = -1;
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        this.sock.removeAllListeners('data');
        this.sock.removeAllListeners('error');
      };
      const onData = (chunk) => {
        chunks.push(chunk);
        const all = Buffer.concat(chunks);
        if (expectedTotal < 0 && all.length >= 8) {
          if (all.readUInt16LE(0) === TCP_HDR_1 && all.readUInt16LE(2) === TCP_HDR_2) {
            expectedTotal = 8 + all.readUInt32LE(4);
          }
        }
        if (expectedTotal > 0 && all.length >= expectedTotal) {
          cleanup(); resolve(all.slice(0, expectedTotal));
        }
      };
      const onErr = (e) => { cleanup(); reject(e); };
      this.sock.on('data', onData);
      this.sock.on('error', onErr);
      timer = setTimeout(() => { cleanup(); reject(new Error('recv timeout')); }, timeoutMs || this.timeout);
    });
  }

  async _sendRecv(cmd, data, recvTimeout) {
    this._buildAndSend(cmd, data);
    return parseReply(await this._recv(recvTimeout || this.timeout));
  }

  async connect() {
    this.sock = await new Promise((resolve, reject) => {
      const s = new net.Socket();
      s.setTimeout(this.timeout);
      s.connect(this.port, this.ip, () => { s.setTimeout(0); resolve(s); });
      s.on('timeout', () => { s.destroy(); reject(new Error(`connect timeout ${this.ip}:${this.port}`)); });
      s.on('error', e => { s.destroy(); reject(e); });
    });

    this.sessionId = 0;
    this.replyId   = USHRT_MAX - 1;  // reset; first send will produce reply=0 in packet

    let reply;
    try {
      reply = await this._sendRecv(CMD_CONNECT, null);
    } catch (e) {
      this.sock.destroy(); this.sock = null;
      throw new Error(`CONNECT failed: ${e.message}`);
    }

    if (!reply) { this.sock.destroy(); this.sock = null; throw new Error('CONNECT: no reply'); }

    this.sessionId = reply.sessionId;

    // All devices (even password=0) respond with ACK_UNAUTH first
    if (reply.cmd === CMD_ACK_UNAUTH) {
      const commKey = makeCommKey(this.password, this.sessionId);
      const authReply = await this._sendRecv(CMD_AUTH, commKey);
      if (!authReply || authReply.cmd !== CMD_ACK_OK) {
        this.sock.destroy(); this.sock = null;
        throw new Error('AUTH failed — check Communication Key on device');
      }
      this.sessionId = authReply.sessionId;
    } else if (reply.cmd !== CMD_ACK_OK) {
      this.sock.destroy(); this.sock = null;
      throw new Error(`CONNECT rejected cmd=${reply.cmd}`);
    }

    console.log(`[essl] connected ${this.ip}:${this.port} session=${this.sessionId}`);
  }

  async disconnect() {
    if (!this.sock) return;
    try { this._buildAndSend(CMD_EXIT, null); } catch { /* best effort */ }
    await new Promise(r => setTimeout(r, 200));
    this.sock.destroy(); this.sock = null;
  }

  async getAttendance() {
    const reply = await this._sendRecv(CMD_ATTLOG, null, 30000);
    if (!reply) throw new Error('GET_ATTLOG: no reply');

    if (reply.cmd === CMD_PREPARE) {
      if (reply.data.length < 4) return [];
      const totalSize = reply.data.readUInt32LE(0);
      if (totalSize === 0) return [];

      let attBuf = Buffer.alloc(0);
      let received = 0;
      const deadline = Date.now() + 60000;

      while (received < totalSize && Date.now() < deadline) {
        let raw;
        try { raw = await this._recv(15000); } catch { break; }
        const frame = parseReply(raw);
        if (!frame) continue;
        if (frame.cmd === CMD_DATA) {
          attBuf = Buffer.concat([attBuf, frame.data]);
          received += frame.data.length;
        } else if (frame.cmd === CMD_ACK_OK || frame.cmd === CMD_FREE_DATA) {
          break;
        }
      }

      try { this._buildAndSend(CMD_FREE_DATA, null); } catch { /* ignore */ }
      return parseAttendanceBuffer(attBuf);
    }

    if (reply.cmd === CMD_ACK_OK) return parseAttendanceBuffer(reply.data);
    throw new Error(`GET_ATTLOG unexpected cmd=${reply.cmd}`);
  }
}

// ── Public pull function ──────────────────────────────────────────────────────
async function pullFromDevice({ ip, port, commKey, timeout }) {
  const client = new ZKTcp({ ip, port, password: commKey, timeout });
  await client.connect();
  let records = [];
  try { records = await client.getAttendance(); }
  finally { await client.disconnect(); }
  return records;
}

// ── File parser (DAT / CSV / TXT) ─────────────────────────────────────────────
function parseFileContent(text) {
  const records = [];
  const lines = text.replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (line.startsWith('#') || line.startsWith('//')) continue;
    if (/^[a-zA-Z].*Date/i.test(line)) continue;
    let userId, dateStr, timeStr, punchType = 0, verifyMode = 0;
    if (line.includes('\t') || line.includes(',')) {
      const p = line.split(line.includes('\t') ? '\t' : ',').map(x => x.trim());
      // device export (attlog.dat): id, "YYYY-MM-DD HH:MM:SS", state, verify, …  — date and time in one column
      const dt = /^(\S+)\s+(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(p[1] || '');
      if (dt) { userId = p[0]; dateStr = dt[1]; timeStr = dt[2]; punchType = parseInt(p[2]||'0',10)||0; verifyMode = parseInt(p[3]||'0',10)||0; }
      else    { [userId, dateStr, timeStr] = p; punchType = parseInt(p[3]||'0',10)||0; }
    } else {
      const p = line.split(/\s+/); if (p.length < 3) continue;
      userId = p[0];
      const rd = p[1]; dateStr = rd.length===8 ? `${rd.slice(0,4)}-${rd.slice(4,6)}-${rd.slice(6,8)}` : rd;
      const rt = p[2]; timeStr = rt.length===6 ? `${rt.slice(0,2)}:${rt.slice(2,4)}:${rt.slice(4,6)}` : rt;
      punchType = parseInt(p[3]||'0',10)||0;
    }
    userId = (userId||'').trim(); if (!userId) continue;
    const cd = (dateStr||'').trim().replace(/\//g,'-');
    const dp = cd.split('-');
    const isoDate = (dp.length===3 && dp[2].length===4) ? `${dp[2]}-${dp[1].padStart(2,'0')}-${dp[0].padStart(2,'0')}` : cd;
    const punchTime = new Date(`${isoDate}T${(timeStr||'').trim()}`);
    if (!isNaN(punchTime.getTime())) {
      records.push({ user_id: userId, punch_time: punchTime.toISOString(), punch_type: punchType, verify_mode: verifyMode });
    }
  }
  return records;
}

module.exports = { pullFromDevice, parseFileContent, parseAttendanceBuffer };