const path = require("path");
const fs   = require("fs");
const db   = require("../config/db");
const CryptoJS = require("crypto-js");
const getLocalIP = require("../services/getLocalIP");

// 🔐 Store validation per licence type
const licenceState = {};


async function validateLicence1(type) {
   let parsedLicence = {};
    let isTypeValidated = false;
  try {
    licenceState[type] = { valid: false, message: "", licFile: {} };

    const licencePath = path.resolve((process.env.APP_ROOT || process.cwd()), "data/licence.json");

    if (!fs.existsSync(licencePath)) {
      throw new Error("Licence file not found");
    }

    const licenceRaw = fs.readFileSync(licencePath, "utf8");
    const licence = JSON.parse(licenceRaw);

    if (!Array.isArray(licence)) {
      throw new Error("Invalid licence format");
    }

    const licence_data = licence.find((x) => x.name === type);

    if (!licence_data) {
      throw new Error(`${type} licence not found`);
    }

    const secretKey = "cSs24Gee04Sar2016nagu" + licence_data.GenKey;

    const decrypted = CryptoJS.AES.decrypt(
      licence_data.licKey,
      secretKey
    ).toString(CryptoJS.enc.Utf8);

    if (!decrypted) {
      throw new Error(`${type} Invalid licence key`);
    }

    const licence_Final = JSON.parse(decrypted);
    parsedLicence = licence_Final;

    if (licence_Final.appType !== type) {
      throw new Error(`Invalid licence for ${type}`);
    }
    isTypeValidated = true;

    const serverJwt = ("cSs24Gee04Sar2016nagu1sss" || "").trim();
    if (!serverJwt) {
      throw new Error(`server JWT_SECRET not configured`);
    }
    const licJwt = String(licence_Final.jwtSecret || "").trim();
    console.log('xxx','xxxx',licJwt,serverJwt)
    if (licJwt !== serverJwt) {
      const mask = (s) => s ? `len=${s.length} ${s.slice(0, 4)}…${s.slice(-4)}` : "(missing/empty)";
      console.log(`\x1b[33m[licence] ${type} JWT mismatch — server .env: ${mask(serverJwt)} | licence: ${mask(licJwt)}\x1b[0m`);
      throw new Error(`${type} licence not valid for this server (JWT secret mismatch)`);
    }

    const myIP = getLocalIP();
    console.log('My IP', myIP);
    if (licence_Final?.appServerIP !== myIP) {
      throw new Error(`${type} licence not valid for this server`);
    }

    const today = new Date();
    const expDate = new Date(licence_Final.expDate);
    today.setHours(0, 0, 0, 0);
    expDate.setHours(0, 0, 0, 0);

    if (today > expDate) {
      throw new Error(`${type} licence expired`);
    }

    const result = await db.query(`SELECT system_identifier FROM pg_control_system();`);
    const dbid = result?.rows?.[0]?.system_identifier || result?.[0]?.system_identifier;

    if (String(licence_Final.dbid) !== String(dbid) && (licence_Final.parent || 'No') === 'No' && type === 'Developer') {
      throw new Error(`${type} licence not valid for this database`);
    }

    if (String(licence_Final.dbid) !== String(dbid) && type === 'Application') {
      throw new Error(`${type} licence not valid for this database`);
    }

    licenceState[type] = { valid: true, message: "", licFile: licence_Final };
    console.log(`\x1b[32m${type} - ✅ Licence validated\x1b[0m`);

  } catch (error) {
    licenceState[type] = {
      valid: false,
      message: 'Invalid license key  -  ' + error.message,
      licFile: isTypeValidated ? parsedLicence : {},
    };
    console.log(`\x1b[31m${type} - ❌ ${error.message}\x1b[0m`);
  }
}


async function validateLicence(type) {
  let parsedLicence = {};
  let isTypeValidated = false;
  try {
    licenceState[type] = { valid: false, message: "", licFile: {} };

    const licencePath = path.resolve((process.env.APP_ROOT || process.cwd()), "data/licence.json");

    if (!fs.existsSync(licencePath)) {
      throw new Error("Licence file not found");
    }

    const licenceRaw = fs.readFileSync(licencePath, "utf8");
    const licence = JSON.parse(licenceRaw);

    if (!Array.isArray(licence)) {
      throw new Error("Invalid licence format");
    }

    const licence_data = licence.find((x) => x.name === type);

    if (!licence_data) {
      throw new Error(`${type} licence not found`);
    }

    const secretKey = (process.env.JWT_SECRET || "").trim();
    if (!secretKey) {
      throw new Error(`server JWT_SECRET not configured`);
    }

    const decrypted = CryptoJS.AES.decrypt(
      licence_data.licKey,
      secretKey
    ).toString(CryptoJS.enc.Utf8);

    if (!decrypted) {
      throw new Error(`${type} Invalid licence key`);
    }

    const licence_Final = JSON.parse(decrypted);
    parsedLicence = licence_Final;

    if (licence_Final.appType !== type) {
      throw new Error(`Invalid licence for ${type}`);
    }
    isTypeValidated = true;

    const myIP = getLocalIP();
    console.log('My IP', myIP);
    if (licence_Final?.appServerIP !== myIP) {
      throw new Error(`${type} licence not valid for this server`);
    }
 
    const today = new Date();
    const expDate = new Date(licence_Final.expDate);
    today.setHours(0, 0, 0, 0);
    expDate.setHours(0, 0, 0, 0);

    if (today > expDate) {
      throw new Error(`${type} licence expired`);
    }

    const result = await db.query(`SELECT system_identifier FROM pg_control_system();`);
    const dbid = result?.rows?.[0]?.system_identifier || result?.[0]?.system_identifier;

    if (String(licence_Final.dbid) !== String(dbid) && (licence_Final.parent || 'No') === 'No' && type === 'Developer') {
      throw new Error(`${type} licence not valid for this database`);
    }

    if (String(licence_Final.dbid) !== String(dbid) && type === 'Application') {
      throw new Error(`${type} licence not valid for this database`);
    }

    licenceState[type] = { valid: true, message: "", licFile: licence_Final };
    console.log(`\x1b[32m${type} - ✅ Licence validated\x1b[0m`);

  } catch (error) {
    licenceState[type] = {
      valid: false,
      message: 'Invalid license key  -  ' + error.message,
      licFile: isTypeValidated ? parsedLicence : {},
    };
    console.log(`\x1b[31m${type} - ❌ ${error.message}\x1b[0m`);
  }
}

// 🔎 Check licence
function isLicenceValid(type) {
  return licenceState[type]?.valid === true;
}

// 🔎 Get message
function getLicenceMessage(type) {
  return licenceState[type]?.message || "Licence not validated";
}

function getLicencefile(type) {
  return licenceState[type]?.licFile || {};
}

module.exports = {
  validateLicence,
  isLicenceValid,
  getLicenceMessage,
  getLicencefile
};