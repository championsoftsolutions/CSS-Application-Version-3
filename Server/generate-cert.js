// generate-cert.js — Generate self-signed SSL cert using Node.js
// Run from v3host: node generate-cert.js
// Node 18+. No OpenSSL needed.

const { execSync } = require('child_process');
const fs   = require('fs');
const path = require('path');
const os   = require('os');

const BASE_DIR  = process.env.APP_ROOT || process.cwd();
const CERTS_DIR = path.join(BASE_DIR, 'certs');
const CERT_FILE = path.join(CERTS_DIR, 'server.crt');
const KEY_FILE  = path.join(CERTS_DIR, 'server.key');
const ENV_FILE  = path.join(BASE_DIR,  '.env');

console.log('[INFO] Base dir:  ' + BASE_DIR);
console.log('[INFO] Certs dir: ' + CERTS_DIR);

// Get all LAN IPs automatically
function getLanIPs() {
  const ips = ['127.0.0.1'];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
        console.log('[INFO] Found LAN IP: ' + net.address);
      }
    }
  }
  return ips;
}

if (!fs.existsSync(CERTS_DIR)) fs.mkdirSync(CERTS_DIR, { recursive: true });

// Always regenerate
console.log('[1/3] Installing selfsigned@1.5.0...');
try {
  execSync('npm install selfsigned@1.5.0 --no-save', { stdio: 'inherit', cwd: BASE_DIR });
} catch {
  console.error('[FAIL] npm install failed.');
  process.exit(1);
}

console.log('[2/3] Generating self-signed certificate with all LAN IPs...');
const selfsigned = require(path.join(BASE_DIR, 'node_modules', 'selfsigned'));

const lanIPs = getLanIPs();

const attrs = [
  { name: 'commonName',       value: 'css-server' },
  { name: 'organizationName', value: 'CSS'        },
  { name: 'countryName',      value: 'IN'         },
];

const altNames = [
  { type: 2, value: 'localhost'   },
  { type: 2, value: 'css-server' },
  ...lanIPs.map(ip => ({ type: 7, ip })),
];

console.log('[INFO] SAN entries:', JSON.stringify(altNames));

const pems = selfsigned.generate(attrs, {
  keySize:   2048,
  days:      3650,
  algorithm: 'sha256',
  extensions: [
    { name: 'basicConstraints', cA: false },
    { name: 'subjectAltName', altNames },
  ],
});

const certPem = pems.cert;
const keyPem  = pems.private || pems.clientKey || pems.serviceKey;

if (!certPem) { console.error('[FAIL] No cert returned.'); process.exit(1); }
if (!keyPem)  { console.error('[FAIL] No private key returned.'); process.exit(1); }

fs.writeFileSync(CERT_FILE, certPem);
fs.writeFileSync(KEY_FILE,  keyPem);
console.log('[OK] cert → ' + CERT_FILE);
console.log('[OK] key  → ' + KEY_FILE);

console.log('[3/3] Updating .env...');
patchEnv();

function patchEnv() {
  let env = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
  let changed = false;
  if (!env.includes('SSL_CERT')) { env += '\nSSL_CERT=./certs/server.crt'; changed = true; }
  if (!env.includes('SSL_KEY'))  { env += '\nSSL_KEY=./certs/server.key';  changed = true; }
  if (changed) {
    fs.writeFileSync(ENV_FILE, env);
    console.log('[OK] SSL_CERT / SSL_KEY added to .env');
  } else {
    console.log('[SKIP] .env already has SSL entries');
  }
}

console.log('');
console.log('===========================================');
console.log(' SSL cert ready with IPs: ' + lanIPs.join(', '));
console.log('');
console.log(' NEXT STEPS:');
console.log(' 1. pm2 reload css-server');
console.log(' 2. Import cert on EACH client PC:');
console.log('    - Copy server.crt to client');
console.log('    - Run: certlm.msc');
console.log('    - Trusted Root CA → Import → server.crt');
console.log('    - Choose: Place all certs in: Trusted Root CA');
console.log(' 3. Restart Chrome completely');
console.log('===========================================');