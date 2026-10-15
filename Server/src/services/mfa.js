'use strict';
/**
 * mfa.js — TOTP two-factor authentication for css-dev logins.
 *
 * Storage: data/mfa/<app>.json (one file per app). No DB schema change, so it
 * works the same on PostgreSQL / Oracle / MSSQL / MySQL tenants.
 *   {
 *     "users": {
 *       "<username lower>": {
 *         "enabled": true,
 *         "secretEnc": "<iv:tag:cipher hex>",          // AES-256-GCM
 *         "pendingSecretEnc": "...",                   // during first setup only
 *         "backupHashes": ["<sha256>", ...],           // one-time codes, hashed
 *         "lastUsedStep": 58712345,                    // replay protection
 *         "failCount": 0, "lockUntil": 0,
 *         "createdAt": "...", "updatedAt": "..."
 *       }
 *     }
 *   }
 *
 * Encryption key: sha256(MFA_ENC_KEY || JWT_SECRET || 'css-secret').
 * Changing that key makes stored secrets unreadable → users must re-enrol.
 *
 * TOTP: RFC 6238, HMAC-SHA1, 6 digits, 30 s step, ±1 step tolerance.
 */
const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');

const STEP_SEC        = 30;
const DIGITS          = 6;
const WINDOW          = 1;                 // accept previous / next 30 s step (clock drift)
const MAX_FAILS       = 5;
const LOCK_MS         = 15 * 60 * 1000;
const BACKUP_COUNT    = 10;
const PENDING_TTL     = '5m';
const ISSUER          = process.env.MFA_ISSUER || 'CSS Dev';

// ── Paths ────────────────────────────────────────────────────────────────────
function mfaDir() {
  return path.join(process.env.APP_ROOT || process.cwd(), 'data', 'mfa');
}
function safeApp(app) {
  const s = String(app || '');
  if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('Invalid app name');
  return s;
}
function fileFor(app) {
  return path.join(mfaDir(), `${safeApp(app)}.json`);
}
function userKey(username) {
  return String(username ?? '').trim().toLowerCase();
}

// ── Store (sync read-modify-write, atomic rename) ────────────────────────────
function readStore(app) {
  const f = fileFor(app);
  try {
    if (!fs.existsSync(f)) return { users: {} };
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    return data && typeof data === 'object' && data.users ? data : { users: {} };
  } catch (e) {
    // Corrupt file must not silently disable MFA for everyone → fail closed
    throw new Error(`MFA store unreadable for ${app}: ${e.message}`);
  }
}
function writeStore(app, data) {
  fs.mkdirSync(mfaDir(), { recursive: true });
  const f   = fileFor(app);
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, f);
}
function getRecord(app, username) {
  return readStore(app).users[userKey(username)] || null;
}
function updateRecord(app, username, mutate) {
  const store = readStore(app);
  const k     = userKey(username);
  const rec   = store.users[k] || { enabled: false, createdAt: new Date().toISOString() };
  const out   = mutate(rec);
  const next  = out === undefined ? rec : out;   // mutate may return null → delete
  if (next === null) delete store.users[k];
  else { next.updatedAt = new Date().toISOString(); store.users[k] = next; }
  writeStore(app, store);
  return next;
}

// ── Crypto helpers ───────────────────────────────────────────────────────────
function encKey() {
  const base = process.env.MFA_ENC_KEY || process.env.JWT_SECRET || 'css-secret';
  return crypto.createHash('sha256').update(`${base}:css-mfa-v1`).digest();
}
function encrypt(buf) {
  const iv     = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const ct     = Buffer.concat([cipher.update(buf), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ct.toString('hex')}`;
}
function decrypt(str) {
  const [ivH, tagH, ctH] = String(str || '').split(':');
  const d = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(ivH, 'hex'));
  d.setAuthTag(Buffer.from(tagH, 'hex'));
  return Buffer.concat([d.update(Buffer.from(ctH, 'hex')), d.final()]);
}
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
function safeEqual(a, b) {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}

// ── Base32 (RFC 4648, no padding) ────────────────────────────────────────────
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

// ── TOTP ─────────────────────────────────────────────────────────────────────
function hotp(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const h   = crypto.createHmac('sha1', secret).update(msg).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** DIGITS).padStart(DIGITS, '0');
}
/** Returns the matched time step, or null. Rejects steps <= lastUsedStep (replay). */
function verifyTotp(secret, code, lastUsedStep = 0, nowMs = Date.now()) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const cur = Math.floor(nowMs / 1000 / STEP_SEC);
  for (let w = -WINDOW; w <= WINDOW; w++) {
    const step = cur + w;
    if (step <= (lastUsedStep || 0)) continue;
    if (safeEqual(hotp(secret, step), c)) return step;
  }
  return null;
}

// ── Backup codes ─────────────────────────────────────────────────────────────
function newBackupCodes() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
  const codes = [];
  for (let i = 0; i < BACKUP_COUNT; i++) {
    const bytes = crypto.randomBytes(8);
    let s = '';
    for (let j = 0; j < 8; j++) s += alphabet[bytes[j] % alphabet.length];
    codes.push(`${s.slice(0, 4)}-${s.slice(4)}`);
  }
  return codes;
}
const normBackup = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// ── Pending (half-logged-in) token ───────────────────────────────────────────
// Signed with a DIFFERENT secret than normal JWTs, so authenticate() rejects it:
// a password-only login can never call protected APIs.
function pendingSecret() {
  return `${process.env.JWT_SECRET || 'css-secret'}:css-mfa-pending`;
}
function signPending(payload) {
  const jwt = require('jsonwebtoken');
  return jwt.sign({ ...payload, purpose: 'mfa' }, pendingSecret(), { expiresIn: PENDING_TTL });
}
function verifyPending(token, app) {
  const jwt = require('jsonwebtoken');
  const d = jwt.verify(String(token || ''), pendingSecret());
  if (d.purpose !== 'mfa') throw new Error('Wrong token purpose');
  if (app && d.app !== app) throw new Error('App mismatch');
  return d;
}

// ── Public API ───────────────────────────────────────────────────────────────
function isRequiredForDev() {
  return String(process.env.CSS_DEV_MFA ?? 'on').toLowerCase() !== 'off';
}
function isEnabled(app, username) {
  const r = getRecord(app, username);
  return !!(r && r.enabled && r.secretEnc);
}
function lockState(app, username) {
  const r = getRecord(app, username);
  const until = r?.lockUntil || 0;
  return until > Date.now() ? until : 0;
}
function registerFailure(app, username) {
  return updateRecord(app, username, (r) => {
    r.failCount = (r.failCount || 0) + 1;
    if (r.failCount >= MAX_FAILS) { r.lockUntil = Date.now() + LOCK_MS; r.failCount = 0; }
    return r;
  });
}

async function startSetup(app, username) {
  const secret = crypto.randomBytes(20);
  updateRecord(app, username, (r) => {
    r.pendingSecretEnc = encrypt(secret);
    r.pendingCreatedAt = new Date().toISOString();
    return r;
  });
  const b32   = base32Encode(secret);
  const label = encodeURIComponent(`${ISSUER}:${username}@${app}`);
  const otpauthUrl =
    `otpauth://totp/${label}?secret=${b32}&issuer=${encodeURIComponent(ISSUER)}` +
    `&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SEC}`;
  let qrDataUrl = null;
  try {
    const QRCode = require('qrcode');
    qrDataUrl = await QRCode.toDataURL(otpauthUrl, { margin: 1, width: 220, errorCorrectionLevel: 'M' });
  } catch (e) {
    // qrcode package missing → client can still use the manual key
    qrDataUrl = null;
  }
  return { secret: b32.replace(/(.{4})/g, '$1 ').trim(), otpauthUrl, qrDataUrl };
}

/** First-time enrolment: verify code against pending secret, enable, issue backup codes. */
function completeSetup(app, username, code) {
  const r = getRecord(app, username);
  if (!r?.pendingSecretEnc) return { ok: false, reason: 'no_pending_setup' };
  const secret = decrypt(r.pendingSecretEnc);
  const step   = verifyTotp(secret, code, 0);
  if (step === null) { registerFailure(app, username); return { ok: false, reason: 'invalid_code' }; }
  const codes = newBackupCodes();
  updateRecord(app, username, (rec) => {
    rec.enabled       = true;
    rec.secretEnc     = rec.pendingSecretEnc;
    delete rec.pendingSecretEnc; delete rec.pendingCreatedAt;
    rec.backupHashes  = codes.map((c) => sha256(normBackup(c)));
    rec.lastUsedStep  = step;
    rec.failCount     = 0; rec.lockUntil = 0;
    rec.enabledAt     = new Date().toISOString();
    return rec;
  });
  return { ok: true, backupCodes: codes };
}

/** Normal login: TOTP code or one-time backup code. */
function verifyLogin(app, username, { code, backupCode }) {
  const r = getRecord(app, username);
  if (!r?.enabled || !r.secretEnc) return { ok: false, reason: 'not_enrolled' };

  if (backupCode) {
    const h   = sha256(normBackup(backupCode));
    const idx = (r.backupHashes || []).findIndex((x) => safeEqual(x, h));
    if (idx < 0) { registerFailure(app, username); return { ok: false, reason: 'invalid_code' }; }
    const rec = updateRecord(app, username, (rec) => {
      rec.backupHashes.splice(idx, 1);
      rec.failCount = 0; rec.lockUntil = 0;
      return rec;
    });
    return { ok: true, usedBackup: true, backupCodesLeft: rec.backupHashes.length };
  }

  const step = verifyTotp(decrypt(r.secretEnc), code, r.lastUsedStep || 0);
  if (step === null) { registerFailure(app, username); return { ok: false, reason: 'invalid_code' }; }
  updateRecord(app, username, (rec) => { rec.lastUsedStep = step; rec.failCount = 0; rec.lockUntil = 0; return rec; });
  return { ok: true, backupCodesLeft: (r.backupHashes || []).length };
}

/** Status for the signed-in user's security panel. */
function status(app, username) {
  const r = getRecord(app, username);
  return {
    enabled:         !!(r && r.enabled && r.secretEnc),
    backupCodesLeft: (r?.backupHashes || []).length,
    enabledAt:       r?.enabledAt || null,
    backupCodesAt:   r?.backupCodesAt || r?.enabledAt || null,
  };
}

/**
 * New set of 10 backup codes. Requires a CURRENT authenticator code (step-up),
 * so a stolen session token alone cannot mint recovery codes. All old backup
 * codes stop working immediately.
 */
function regenerateBackupCodes(app, username, code) {
  const r = getRecord(app, username);
  if (!r?.enabled || !r.secretEnc) return { ok: false, reason: 'not_enrolled' };
  const step = verifyTotp(decrypt(r.secretEnc), code, r.lastUsedStep || 0);
  if (step === null) { registerFailure(app, username); return { ok: false, reason: 'invalid_code' }; }
  const codes = newBackupCodes();
  updateRecord(app, username, (rec) => {
    rec.backupHashes  = codes.map((c) => sha256(normBackup(c)));
    rec.backupCodesAt = new Date().toISOString();
    rec.lastUsedStep  = step;
    rec.failCount     = 0; rec.lockUntil = 0;
    return rec;
  });
  return { ok: true, backupCodes: codes };
}

/** Admin overview: every enrolled user of an app (no secrets, no codes). */
function listUsers(app) {
  const users = readStore(app).users || {};
  const now = Date.now();
  const out = {};
  for (const [k, r] of Object.entries(users)) {
    out[k] = {
      enabled:         !!(r.enabled && r.secretEnc),
      setupPending:    !r.enabled && !!r.pendingSecretEnc,
      backupCodesLeft: (r.backupHashes || []).length,
      enabledAt:       r.enabledAt || null,
      backupCodesAt:   r.backupCodesAt || r.enabledAt || null,
      locked:          (r.lockUntil || 0) > now,
      lockUntil:       (r.lockUntil || 0) > now ? r.lockUntil : null,
      failCount:       r.failCount || 0,
    };
  }
  return out;
}

function unlockUser(app, username) {
  if (!getRecord(app, username)) return false;
  updateRecord(app, username, (r) => { r.failCount = 0; r.lockUntil = 0; return r; });
  return true;
}

/**
 * Admin recovery: new backup codes for a user who lost them (phone still OK, or
 * to hand over a one-time code). Old codes revoked. No TOTP needed — the admin
 * token is the authority, same as reset.
 */
function adminRegenerateBackupCodes(app, username) {
  const r = getRecord(app, username);
  if (!r?.enabled || !r.secretEnc) return { ok: false, reason: 'not_enrolled' };
  const codes = newBackupCodes();
  updateRecord(app, username, (rec) => {
    rec.backupHashes  = codes.map((c) => sha256(normBackup(c)));
    rec.backupCodesAt = new Date().toISOString();
    rec.failCount = 0; rec.lockUntil = 0;
    return rec;
  });
  return { ok: true, backupCodes: codes };
}

function resetUser(app, username) {
  updateRecord(app, username, () => null);
}

module.exports = {
  isRequiredForDev, isEnabled, lockState,
  signPending, verifyPending,
  startSetup, completeSetup, verifyLogin, resetUser,
  status, regenerateBackupCodes,
  listUsers, unlockUser, adminRegenerateBackupCodes,
  // exported for tests
  _t: { base32Encode, hotp, verifyTotp, encrypt, decrypt, newBackupCodes, normBackup },
};