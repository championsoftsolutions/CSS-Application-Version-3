/**
 * plugins/webtel/index.js
 *
 * Webtel e-Invoice (IRN) + e-Way bill plugin for CSS V3, ported from the old
 * standalone `webtel` plugin. Self-contained: the {COLUMN} template engine and
 * struct/*.json + key.json live in this folder.
 *
 * Invoked via:  POST /api/plugins/<app>/com.webtel.eway/execute
 *               { action, param }
 *
 * ctx (provided by the plugin host) = { app, pool, getPool, user }.
 * `pool` is the per-app PostgreSQL pool.
 *
 * Actions (mirrors the original plugin):
 *   EINVOICE.GENIRN          generate IRN
 *   EINVOICE.DOWNLOAD        build the IRN JSON only (no API call)
 *   EINVOICE.CANCEL          cancel an IRN
 *   EINVOICE.GENEWAYBYIRN    generate an e-Way bill from an existing IRN
 *   EWAY.GENERATE            generate an e-Way bill
 *   EWAY.DOWNLOAD            build the e-Way JSON only (no API call)
 */
const webtel = require('./webtel');

class WebtelPlugin {
  constructor(injection) { this.injection = injection || {}; }

  id          = 'com.webtel.eway';
  name        = 'webtel-eway';
  title       = 'Webtel Eway';
  description = 'Generate E-Invoice (IRN) and E-Way Bill via Webtel';
  type        = 'third-party';
  isRegRequired = false;

  install() {}
  uninstall() {}
  start() {}
  stop() {}

  async execute(action, param = {}, ctx = {}) {
    const a    = String(action || '').toUpperCase();
    const pool = ctx.pool;

    if (a === 'EINVOICE.GENIRN')
      return webtel.generateInvoice(pool, { ...param, key: param.gstin });

    if (a === 'EINVOICE.DOWNLOAD')
      return webtel.generateInvoice(pool, { ...param, key: param.gstin, jsonOnly: true });

    if (a === 'EINVOICE.CANCEL')
      return webtel.cancelIRN(param);

    if (a === 'EINVOICE.GENEWAYBYIRN')
      return webtel.generateEwayByIRN(pool, param);

    if (a === 'EWAY.DOWNLOAD') {
      const data = await webtel.GenEWay(pool, { ...param, key: param.gstin, jsonOnly: true });
      return { status: true, data: [data] };
    }

    if (a === 'EWAY.GENERATE') {
      const data = await webtel.GenEWay(pool, { ...param, key: param.gstin });
      if (data && data.IsSuccess === 'false')
        return { status: false, message: data.ErrorMessage, data: [data] };
      return { status: true, data: [data] };
    }

    return { status: false, data: [], message: 'Unknown action' };
  }
}

module.exports = WebtelPlugin;
