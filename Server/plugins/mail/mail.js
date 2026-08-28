/**
 * plugins/mail/mail.js
 *
 * Mail engine for the CSS V3 "mail" plugin. Reads the per-app SMTP config from
 * Webservicefiles/{app}_appprops.json (the `mail` block the css-dev Mail
 * Settings tab saves), builds a nodemailer transport, and sends mail.
 *
 * A caller may pass `config` in the param to override the saved config — used by
 * the css-dev "Send test email" button so unsaved settings can be tested.
 */
const fs   = require('fs');
const path = require('path');

// css-dev saves appprops to <Server cwd>/Webservicefiles/<app>_appprops.json
function appPropsPath(app) {
  return path.resolve(process.cwd(), 'Webservicefiles', `${app}_appprops.json`);
}

function getMailConfig(app, override) {
  if (override && typeof override === 'object') return override;
  try {
    const raw = JSON.parse(fs.readFileSync(appPropsPath(app)).toString());
    return raw.mail || null;
  } catch {
    return null;
  }
}

function buildTransport(cfg) {
  // Lazy require so a server without the dependency still loads other plugins.
  const nodemailer = require('nodemailer');
  const port = Number(cfg.port) || 587;
  return nodemailer.createTransport({
    host: cfg.host,
    port,
    secure: !!cfg.secureConnection,            // true for 465 (SSL); false → STARTTLS
    auth: (cfg.username || cfg.password)
      ? { user: cfg.username, pass: cfg.password }
      : undefined,
    tls: { rejectUnauthorized: !!cfg.rejectUnauthorized },
  });
}

function validateCfg(cfg) {
  if (!cfg)                       return 'Mail is not configured for this application';
  if (!cfg.host)                  return 'SMTP host is not configured';
  if (!cfg.username)              return 'SMTP username is not configured';
  return null;
}

// ── normalizeAddresses ────────────────────────────────────────────────────────
// Accepts string (comma or semicolon separated), array, or null/undefined.
// Returns a nodemailer-compatible comma-separated address string or undefined.
// Invalid email addresses are filtered out and logged — they are never sent to.
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeAddresses(val) {
  if (!val) return undefined;
  const arr = Array.isArray(val) ? val : String(val).split(/[,;]+/);
  const flat = arr.map(s => String(s).trim()).filter(Boolean);
  const valid   = flat.filter(a => EMAIL_REGEX.test(a));
  const invalid = flat.filter(a => !EMAIL_REGEX.test(a));
  if (invalid.length) {
    console.warn('[mail] Skipping invalid address(es):', invalid.join(', '));
  }
  return valid.length ? valid.join(', ') : undefined;
}

// Returns list of invalid addresses from a raw value (used for log reporting)
function invalidAddresses(val) {
  if (!val) return [];
  const arr = Array.isArray(val) ? val : String(val).split(/[,;]+/);
  return arr.map(s => String(s).trim()).filter(a => a && !EMAIL_REGEX.test(a));
}

// ── MAIL.SEND ─────────────────────────────────────────────────────────────────
// param: { to, cc?, bcc?, subject, text?, html?, from?, attachments?, config? }
// to / cc / bcc accept:
//   string  "a@x.com, b@x.com"   comma-separated
//   string  "a@x.com; b@x.com"   semicolon-separated
//   array   ["a@x.com","b@x.com"]
async function sendMail(app, param = {}) {
  const cfg = getMailConfig(app, param.config);
  const err = validateCfg(cfg);
  if (err) return { status: false, message: err };
  if (!param.to) return { status: false, message: 'Recipient (to) is required' };

  const invalidTo  = invalidAddresses(param.to);
  const invalidCc  = invalidAddresses(param.cc);
  const allInvalid = [...invalidTo, ...invalidCc];

  const toAddr  = normalizeAddresses(param.to);
  const ccAddr  = normalizeAddresses(param.cc);
  const bccAddr = normalizeAddresses(param.bcc);

  if (!toAddr) return { status: false, message: 'No valid recipient — all addresses were invalid: ' + allInvalid.join(', ') };

  try {
    const transport = buildTransport(cfg);
    const info = await transport.sendMail({
      from:    param.from || cfg.fromAddress || cfg.username,
      to:      toAddr,
      cc:      ccAddr,
      bcc:     bccAddr,
      subject: String(param.subject ?? '(no subject)'),
      text:    param.text  != null ? String(param.text)  : undefined,
      html:    param.html  != null ? String(param.html)  : undefined,
      attachments: Array.isArray(param.attachments) ? param.attachments : undefined,
    });
    return {
      status: true,
      data: [{ messageId: info.messageId, accepted: info.accepted, rejected: info.rejected, invalid: allInvalid }],
      to: toAddr, cc: ccAddr || null,
    };
  } catch (e) {
    return { status: false, message: e?.message || 'Send failed' };
  }
}

// ── MAIL.VERIFY ───────────────────────────────────────────────────────────────
// Verifies the SMTP connection/credentials without sending. param: { config? }
async function verify(app, param = {}) {
  const cfg = getMailConfig(app, param.config);
  const err = validateCfg(cfg);
  if (err) return { status: false, message: err };
  try {
    const transport = buildTransport(cfg);
    await transport.verify();
    return { status: true, message: 'SMTP connection OK' };
  } catch (e) {
    return { status: false, message: e?.message || 'Verification failed' };
  }
}

// ── MAIL.TEST ─────────────────────────────────────────────────────────────────
// Sends a canned test message to param.to (or the configured username).
async function test(app, param = {}) {
  const cfg = getMailConfig(app, param.config);
  const to = param.to || (cfg && cfg.username);
  if (!to) return { status: false, message: 'No recipient — set a test address or a username' };
  return sendMail(app, {
    config: param.config,
    to,
    subject: param.subject || `CSS V3 test email — ${app}`,
    text: param.text || `This is a test email sent from CSS V3 (application: ${app}).\nIf you received this, your SMTP settings are working.`,
  });
}

// ── MAIL.BUILD_HTML ───────────────────────────────────────────────────────────
// Builds a styled HTML email body matching the Final Inspection Report layout.
// param: {
//   title:       string           — header title (e.g. "Final Inspection Report")
//   greeting?:   string           — greeting line (default: "Dear All,")
//   rows:        [{label, value}] — table rows
//   attachments?: [{name, url}]   — clickable links (open in new tab)
//   footer?:     string           — footer note
// }
function buildHtml(param = {}) {
  const {
    title       = 'Notification',
    greeting    = 'Dear All,',
    rows        = [],
    attachments = [],
    footer      = 'This is a system-generated mail. Please do not reply.',
    primaryColor = '#1a5276',
  } = param;

  const rowsHtml = rows.map(r => `
    <tr>
      <td style="padding:7px 14px;font-size:12px;color:#555;text-transform:uppercase;
                 letter-spacing:.04em;border-bottom:1px solid #eee;width:38%;
                 vertical-align:top;">${escHtml(String(r.label ?? ''))}</td>
      <td style="padding:7px 14px;font-size:13px;color:#1a2a3a;font-weight:${r.bold ? 700 : 400};
                 border-bottom:1px solid #eee;">${escHtml(String(r.value ?? ''))}</td>
    </tr>`).join('');

  const attachHtml = attachments.length ? `
    <tr><td colspan="2" style="padding:10px 14px 4px;font-size:12px;color:#555;
        text-transform:uppercase;letter-spacing:.04em;">Attachments</td></tr>
    ${attachments.map(a => `
    <tr><td colspan="2" style="padding:3px 14px 6px;">
      <a href="${escHtml(String(a.url ?? '#'))}"
         target="_blank" rel="noopener noreferrer"
         style="color:#1a5276;font-size:13px;text-decoration:underline;">
        ${escHtml(String(a.name ?? a.url ?? 'Link'))}
      </a>
    </td></tr>`).join('')}` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:24px 0;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0"
             style="background:#fff;border-radius:6px;overflow:hidden;
                    box-shadow:0 2px 8px rgba(0,0,0,.1);max-width:600px;width:100%;">
        <!-- Header -->
        <tr><td style="background:${escHtml(primaryColor)};padding:18px 24px;">
          <span style="color:#fff;font-size:17px;font-weight:700;">${escHtml(title)}</span>
        </td></tr>
        <!-- Body -->
        <tr><td style="padding:18px 14px 6px;">
          <p style="margin:0 0 14px;font-size:13px;color:#333;">${escHtml(greeting)}</p>
          <table width="100%" cellpadding="0" cellspacing="0"
                 style="border-collapse:collapse;border:1px solid #eee;border-radius:4px;">
            ${rowsHtml}
            ${attachHtml}
          </table>
        </td></tr>
        <!-- Footer -->
        <tr><td style="padding:14px 24px 18px;">
          <p style="margin:0;font-size:11px;color:#999;">${escHtml(footer)}</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

module.exports = { sendMail, verify, test, getMailConfig, buildHtml };