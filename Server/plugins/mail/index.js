/**
 * plugins/mail/index.js
 *
 * CSS V3 "mail" plugin — sends email via the per-app SMTP settings configured
 * in css-dev → Settings → Mail Settings (stored in appprops.mail).
 *
 * Invoke:  POST /api/plugins/<app>/com.css.mail/execute  { action, param }
 *
 * Actions:
 *   MAIL.SEND       send an email      param: { to, cc?, bcc?, subject, text?, html?, from?, attachments? }
 *   MAIL.TEST       send a test email  param: { to?, config? }   (config overrides saved settings)
 *   MAIL.VERIFY     verify SMTP only   param: { config? }
 *   MAIL.BUILD_HTML build HTML body     param: { title, greeting?, rows:[{label,value}], attachments?:[{name,url}], footer? }
 */
const mail = require('./mail');

class MailPlugin {
  constructor(injection) { this.injection = injection || {}; }

  id          = 'com.css.mail';
  name        = 'mail';
  title       = 'Mail Service';
  description = 'Send E-Mail via the application SMTP settings';
  type        = 'in-build';
  isRegRequired = false;

  install() {}
  uninstall() {}
  start() {}
  stop() {}

  async execute(action, param = {}, ctx = {}) {
    const a   = String(action || '').toUpperCase();
    const app = ctx.app || param.app;
    if (!app) return { status: false, data: [], message: 'No application context' };

    if (a === 'MAIL.SEND')       return mail.sendMail(app, param);
    if (a === 'MAIL.TEST')       return mail.test(app, param);
    if (a === 'MAIL.VERIFY')     return mail.verify(app, param);
    if (a === 'MAIL.BUILD_HTML') {
      // Builds styled HTML body; does NOT send. Returns { status:true, data:[{html}] }
      const html = mail.buildHtml(param);
      return { status: true, data: [{ html }] };
    }

    return { status: false, data: [], message: 'Unknown action' };
  }
}

module.exports = MailPlugin;