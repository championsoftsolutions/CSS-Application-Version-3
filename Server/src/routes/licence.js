/**
 * licence.js  —  src/routes/licence.js
 * Check if licence.json exists and save it.
 */

const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const CryptoJS = require('crypto-js')
const { authenticate } = require('../middleware/auth');
const LICENCE_PATH = path.join(process.cwd(), 'data/licence.json');
const getLocalIP = require("../services/getLocalIP");
const db = require('../config/db');


// ── GET /api/licence/check ────────────────────────────────────────────────────
// Called after login — returns exists: true/false
router.get('/check', authenticate, (_req, res) => {
    const exists = fs.existsSync(LICENCE_PATH);
    res.json({ exists });
});

// ── GET /api/licence ──────────────────────────────────────────────────────────
// Returns current licence data (keys hidden for display)
router.get('/', authenticate, (req, res) => {
    if (!fs.existsSync(LICENCE_PATH)) {
        return res.status(404).json({ message: 'Licence not found.' });
    }
    try {
        const data = JSON.parse(fs.readFileSync(LICENCE_PATH, 'utf8'));
        // Mask licKey for display security
        const masked = data.map((entry) => ({
            ...entry,
            licKey: entry.licKey
                ? entry.licKey.substring(0, 12) + '••••••••••••••••••••••••••••••••'
                : '',
        }));
        res.json({ licence: masked });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// ── POST /api/licence ─────────────────────────────────────────────────────────
// Save licence.json with the 2 entries (Developer + Application)
router.post('/', authenticate, async (req, res) => {
    try {
        const { developer, application } = req.body;

        // Validate required fields
        const required = ['name', 'GenKey', 'licKey'];
        for (const field of required) {
            if (!developer?.[field]) {
                return res.status(400).json({ message: `Developer ${field} is required.` });
            }
            if (!application?.[field]) {
                return res.status(400).json({ message: `Application ${field} is required.` });
            }
        }

        const licence = [
            { name: developer.name, GenKey: developer.GenKey, licKey: developer.licKey },
            { name: application.name, GenKey: application.GenKey, licKey: application.licKey },
        ];


        // const secretKey = process.env.LICENCE_SECRET + licence_data.GenKey;
        const baseKey = process.env.JWT_SECRET || process.env.LICENCE_SECRET || "cSs24Gee04Sar2016nagu";

        const secretKeyApp = baseKey;
        const secretKeydev = baseKey;

        let decryptedapp, decrypteddev;
        try {
            decryptedapp = CryptoJS.AES.decrypt(application.licKey, secretKeyApp).toString(CryptoJS.enc.Utf8);
            if (!decryptedapp) throw new Error('empty');
        } catch {
            throw new Error('Application licence key is invalid. Ensure the licence was generated for this server JWT_SECRET');
        }
        try {
            decrypteddev = CryptoJS.AES.decrypt(developer.licKey, secretKeydev).toString(CryptoJS.enc.Utf8);
            if (!decrypteddev) throw new Error('empty');
        } catch {
            throw new Error('Developer licence key is invalid. Ensure the licence was generated for this server JWT_SECRET');
        }

        let licence_App, licence_Dev;
        try {
            licence_App = JSON.parse(decryptedapp);
        } catch {
            throw new Error('Application licence key decrypted but contains invalid JSON');
        }
        try {
            licence_Dev = JSON.parse(decrypteddev);
        } catch {
            throw new Error('Developer licence key decrypted but contains invalid JSON');
        }
        console.log(licence_App,licence_Dev)


        const myIP = getLocalIP()

        if (licence_Dev?.appServerIP !== myIP) {
            throw new Error(`Developer licence not valid for this server`);

        }

        if (licence_App?.appServerIP !== myIP) {
            throw new Error(`Application licence not valid for this server`);

        }

        const today = new Date();
        const expAppDate = new Date(licence_App.expDate);
        const expDevDate = new Date(licence_Dev.expDate);

        today.setHours(0, 0, 0, 0);
        expAppDate.setHours(0, 0, 0, 0);
        expDevDate.setHours(0, 0, 0, 0);

        if (today > expAppDate) {
            throw new Error(`Application licence expired`);
        }
        if (today > expDevDate) {
            throw new Error(`Developer licence expired`);
        }
        const result = await db.query(`SELECT system_identifier FROM pg_control_system()`);
        const dbid = result?.rows?.[0]?.system_identifier || result?.[0]?.system_identifier;



        if (String(licence_App.dbid) !== String(dbid)) {
            throw new Error(`Application licence not valid for this database`);
        }

        if (String(licence_Dev.dbid) !== String(dbid)) {
            throw new Error(`Developer licence not valid for this database`);
        }




        fs.mkdirSync(path.dirname(LICENCE_PATH), { recursive: true });
        fs.writeFileSync(LICENCE_PATH, JSON.stringify(licence, null, 4));

        res.json({ success: true, message: 'Licence saved successfully.' });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// ── DELETE /api/licence ───────────────────────────────────────────────────────
router.delete('/', authenticate, (_req, res) => {
    if (fs.existsSync(LICENCE_PATH)) {
        fs.unlinkSync(LICENCE_PATH);
    }
    res.json({ success: true });
});


// ── GET /api/licence/env-secret ───────────────────────────────────────────────
// Returns current JWT_SECRET from .env (masked after first 8 chars)
router.get('/env-secret', authenticate, (_req, res) => {
  try {
    const envPath = path.join(process.cwd(), '.env')
    const raw = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : ''
    const jwtMatch = raw.match(/^JWT_SECRET\s*=\s*(.+)$/m)
    const licMatch = raw.match(/^LICENCE_SECRET\s*=\s*(.+)$/m)
    res.json({
      jwtSecret:     jwtMatch ? jwtMatch[1].trim()     : (process.env.JWT_SECRET      || ''),
      licenceSecret: licMatch ? licMatch[1].trim()     : (process.env.LICENCE_SECRET  || ''),
    })
  } catch (e) {
    res.status(500).json({ message: e.message })
  }
})

// ── POST /api/licence/env-secret ──────────────────────────────────────────────
// Writes JWT_SECRET to .env file
router.post('/env-secret', authenticate, (req, res) => {
  try {
    const { jwtSecret, licenceSecret } = req.body
    const envPath = path.join(process.cwd(), '.env')
    let raw = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : ''
    const setEnvKey = (src, key, val) => {
      if (!val?.trim()) return src
      const line = `${key}=${val.trim()}`
      if (new RegExp(`^${key}\\s*=`, 'm').test(src))
        return src.replace(new RegExp(`^${key}\\s*=.*$`, 'm'), line)
      return src.trimEnd() + '\n' + line + '\n'
    }
    if (jwtSecret?.trim()) {
      raw = setEnvKey(raw, 'JWT_SECRET', jwtSecret)
      process.env.JWT_SECRET = jwtSecret.trim()
    }
    if (licenceSecret?.trim()) {
      raw = setEnvKey(raw, 'LICENCE_SECRET', licenceSecret)
      process.env.LICENCE_SECRET = licenceSecret.trim()
    }
    fs.writeFileSync(envPath, raw, 'utf8')
    res.json({ success: true, message: '.env updated. Restart server for full effect.' })
  } catch (e) {
    res.status(500).json({ message: e.message })
  }
})

module.exports = router;