/**
 * build.js — Production bundle for CSS Platform V3 Server
 *
 * Bundles src/app.js → dist/app.min.js and src/db/init.js → dist/db-init.js
 * then copies all static assets (frontends, Webservicefiles, data, plugins)
 * into dist/ so it is a fully self-contained deployment folder.
 *
 * Usage:  npm run bundle     (called by PGBuild.bat after frontend builds)
 */

const esbuild = require('esbuild');
const fs      = require('fs');
const path    = require('path');

const ROOT    = __dirname;                         // Server/
const DIST    = path.join(ROOT, 'dist');
const PARENT  = path.dirname(ROOT);               // CSSV3/

// ── Utility: recursive copy ───────────────────────────────────────────────────
function copyDir(src, dest) {
  if (!fs.existsSync(src)) {
    console.warn(`[copy] SKIP (not found): ${src}`);
    return 0;
  }
  fs.mkdirSync(dest, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath  = path.join(src,  entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      count += copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
      count++;
    }
  }
  return count;
}

function copyFile(src, dest) {
  if (!fs.existsSync(src)) { console.warn(`[copy] SKIP (not found): ${src}`); return; }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

// ── Shared esbuild config ─────────────────────────────────────────────────────
const shared = {
  bundle:    true,
  platform:  'node',
  target:    'node18',
  format:    'cjs',
  minify:    true,
  sourcemap: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  external: [
    'pg', 'pg-native', 'pg-query-stream',
    'mysql2', 'mysql', 'better-sqlite3', 'sqlite3',
    'tedious', 'oracledb',
    '@aws-sdk/client-s3', '@aws-sdk/*',
    'aws-sdk',
    'puppeteer', 'puppeteer-core',   // html → PDF (services/htmlPdf.js) — loads the installed Chrome / Edge
  ],
};

async function main() {
  // ── 1. Clean dist/ selectively (don't rmdir — may be locked by PM2) ────────
  console.log('[build] Preparing dist/...');
  fs.mkdirSync(DIST, { recursive: true });
  // Remove only known output files/dirs — never the whole folder
  const toClean = ['app.min.js','db-init.js','app','develop','admin','config','plugins','Webservicefiles','data'];
  for (const name of toClean) {
    const p = path.join(DIST, name);
    if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
  }

  // ── 2. esbuild bundles ──────────────────────────────────────────────────────
  console.log('[build] Bundling server...');
  await Promise.all([
    esbuild.build({ ...shared, entryPoints: ['src/app.js'],    outfile: 'dist/app.min.js' }),
    esbuild.build({ ...shared, entryPoints: ['src/db/init.js'], outfile: 'dist/db-init.js' }),
  ]);
  console.log('[build] ✓ app.min.js + db-init.js');

  // ── 3. Copy config files ────────────────────────────────────────────────────
  // Use .env.production as the template — never ship dev credentials
  const envProd = path.join(ROOT, '.env.production');
  const envDev  = path.join(ROOT, '.env');
  const envSrc  = fs.existsSync(envProd) ? envProd : envDev;
  copyFile(envSrc, path.join(DIST, '.env'));
  if (envSrc === envDev) console.warn('[build] ⚠ Using .env (dev) — create .env.production for production builds');
  else console.log('[build] ✓ .env (from .env.production template)');
  copyFile(path.join(ROOT, 'ecosystem.config.js'),   path.join(DIST, 'ecosystem.config.js'));
  const cfgCount = copyDir(path.join(ROOT, 'config'), path.join(DIST, 'config'));
  console.log(`[build] ✓ config (${cfgCount} files)`);

  // ── 4. Copy server runtime assets ──────────────────────────────────────────
  // Webservicefiles — copy as EMPTY folder (runtime creates app files here)
  fs.mkdirSync(path.join(DIST, 'Webservicefiles'), { recursive: true });
  console.log('[build] ✓ Webservicefiles (empty)');

  // data — copy selectively: skip licence.json, create empty databases.json
  fs.mkdirSync(path.join(DIST, 'data'), { recursive: true });
  // Copy all data files EXCEPT licence.json and databases.json
  const dataDir = path.join(ROOT, 'data');
  if (fs.existsSync(dataDir)) {
    for (const entry of fs.readdirSync(dataDir, { withFileTypes: true })) {
      if (entry.name.startsWith('licence')) {
        // Copy licence files — they are per-server and must exist at runtime
        const destP = path.join(DIST, 'data', entry.name);
        fs.copyFileSync(path.join(dataDir, entry.name), destP);
        continue;
      }
      if (entry.name === 'databases.json') continue;    // skip — create empty below
      if (entry.name === 'mfa') continue;               // skip — 2FA secrets of THIS machine's users
      const srcP  = path.join(dataDir, entry.name);
      const destP = path.join(DIST, 'data', entry.name);
      if (entry.isDirectory()) copyDir(srcP, destP);
      else fs.copyFileSync(srcP, destP);
    }
  }
  // Empty databases.json — fresh server has no apps registered yet
  fs.writeFileSync(
    path.join(DIST, 'data', 'databases.json'),
    JSON.stringify({ display: [], database: [] }, null, 2)
  );
  console.log('[build] ✓ data (empty databases.json, licence files included)');

  const plgCount = copyDir(path.join(ROOT, 'plugins'), path.join(DIST, 'plugins'));
  console.log(`[build] ✓ plugins (${plgCount})`);

  // ── 5. Copy frontend builds ─────────────────────────────────────────────────
  // Frontends must be built BEFORE npm run bundle (PGBuild.bat handles order)
  const appCount   = copyDir(path.join(PARENT, 'css-app',   'dist'), path.join(DIST, 'app'));
  const devCount   = copyDir(path.join(PARENT, 'css-dev',   'dist'), path.join(DIST, 'develop'));
  const adminCount = copyDir(path.join(PARENT, 'css-admin', 'dist'), path.join(DIST, 'admin'));
  console.log(`[build] ✓ app (${appCount}), develop (${devCount}), admin (${adminCount}) files`);

  // ── 6. Write deploy package.json with pkg assets config ─────────────────────
  // pkg embeds files listed under pkg.assets into the EXE so app/, develop/,
  // admin/, plugins/ are served from inside the executable.
  // Webservicefiles/ and data/ are NOT embedded — they are runtime state.
  const deployPkg = {
    name: 'css-server-deploy',
    version: '1.0.0',
    private: true,
    description: 'CSS Platform V3 bundled server',
    bin: './app.min.js',
    dependencies: {
      pg:             require('./package.json').dependencies?.pg             || '^8.12.0',
      ws:             require('./package.json').dependencies?.ws             || '^8.18.0',
      jsonwebtoken:   require('./package.json').dependencies?.jsonwebtoken   || '^9.0.2',
      // html → real PDF (services/htmlPdf.js). Not bundled into the EXE (external) — installed in the host folder.
      // 24.x: CommonJS + Node 18 (the EXE target); 25.x needs Node 22.12+ and is ES-module only.
      'puppeteer-core': require('./package.json').dependencies?.['puppeteer-core'] || '^24.43.1',
    },
    pkg: {
      assets: [
        'app/**/*',
        'develop/**/*',
        'admin/**/*',
        'plugins/**/*',
      ],
      targets: ['node18-win-x64'],
    },
  };
  fs.writeFileSync(path.join(DIST, 'package.json'), JSON.stringify(deployPkg, null, 2));
  console.log('[build] ✓ package.json (deploy)');

  // ── 7. Create logs folder ────────────────────────────────────────────────────
  fs.mkdirSync(path.join(DIST, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(DIST, 'logs', '.gitkeep'), '');
  console.log('[build] ✓ logs/ (created)');

  // ── 8. (Optional) Build Windows EXE via pkg ──────────────────────────────────
  if (process.env.BUILD_EXE === '1') {
    const pkgCmd = process.platform === 'win32' ? 'pkg.cmd' : 'pkg';
    const pkgAvailable = (() => {
      try { require('child_process').execSync(`${pkgCmd} --version`, { stdio: 'ignore' }); return true; } catch { return false; }
    })();
    if (pkgAvailable) {
      console.log('[build] Building Windows EXE (pkg)...');
      const { execSync } = require('child_process');
      try {
        execSync(
          `${pkgCmd} "${path.join(DIST, 'app.min.js')}" --target node18-win-x64 --output "${path.join(DIST, 'css-server.exe')}" --compress GZip`,
          { stdio: 'inherit', cwd: DIST }
        );
        console.log('[build] ✓ css-server.exe created');
      } catch (err) {
        console.warn('[build] ⚠ EXE build failed:', err.message.slice(0, 150));
      }
    } else {
      console.warn('[build] ⚠ pkg not found — run: npm install -g pkg');
    }
  } else {
    console.log('[build] ℹ  Skipping EXE (option 1 selected)');
  }

  console.log(`\n[build] ✅  dist/ ready at ${DIST}`);
  console.log('[build] First deploy : cd v3host && npm install && edit .env && pm2 start ecosystem.config.js');
  console.log('[build] Redeploy     : pm2 reload css-server');
  console.log('[build] Logs         : pm2 logs css-server | pm2 monit');
}

main().catch(err => {
  console.error('[build] ❌ FAILED:', err.message);
  process.exit(1);
});