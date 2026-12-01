#!/usr/bin/env bash
# build-linux.sh — build CSS Platform V3 on Linux/macOS (replacement for PGBuild.bat)
#
# Put this file in the CSSV3 root, next to the Server, css-app, css-dev, css-admin folders:
#   CSSV3/
#     Server/  css-app/  css-dev/  css-admin/  build-linux.sh
#
# Usage:
#   ./build-linux.sh                 build only            -> Server/dist
#   ./build-linux.sh /opt/css-v3     build + deploy there  (npm install + .env kept if it exists)
#
# Optional:  EXTRA_DEPS="mysql2 mssql oracledb"   (DB drivers installed next to the server; default shown)
#            SKIP_FRONTENDS=1                      (reuse existing css-*/dist folders)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET="${1:-}"
EXTRA_DEPS="${EXTRA_DEPS-mysql2 mssql oracledb}"

command -v node >/dev/null || { echo "node not found (need Node 18+)"; exit 1; }
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
[ "$NODE_MAJOR" -ge 18 ] || { echo "Node 18+ required (found $(node -v))"; exit 1; }

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

if [ -z "${SKIP_FRONTENDS:-}" ]; then
  for app in css-app css-dev css-admin; do
    step "Building $app"
    ( cd "$ROOT/$app"
      [ -d node_modules ] || npm ci --no-audit --no-fund || npm install --no-audit --no-fund
      npm run build )
    [ -d "$ROOT/$app/dist" ] || { echo "$app/dist was not created"; exit 1; }
  done
fi

step "Bundling server"
( cd "$ROOT/Server"
  [ -d node_modules ] || npm ci --no-audit --no-fund || npm install --no-audit --no-fund
  node build.js )

DIST="$ROOT/Server/dist"
[ -f "$DIST/app.min.js" ] || { echo "Server/dist/app.min.js missing"; exit 1; }
echo "dist ready: $DIST"

if [ -n "$TARGET" ]; then
  step "Deploying to $TARGET"
  mkdir -p "$TARGET"
  # keep the target's own .env, data (licence, apps) and Webservicefiles — only replace code/assets
  for item in app.min.js db-init.js app develop admin plugins package.json ecosystem.config.js; do
    [ -e "$DIST/$item" ] || continue
    rm -rf "$TARGET/$item"
    cp -a "$DIST/$item" "$TARGET/$item"
  done
  [ -f "$TARGET/.env" ] || cp "$DIST/.env" "$TARGET/.env"
  [ -d "$TARGET/data" ] || cp -a "$DIST/data" "$TARGET/data"
  mkdir -p "$TARGET/Webservicefiles" "$TARGET/logs"

  ( cd "$TARGET"
    npm install --omit=dev --no-audit --no-fund
    # shellcheck disable=SC2086
    [ -z "$EXTRA_DEPS" ] || npm install --no-save --no-audit --no-fund $EXTRA_DEPS )

  cat <<MSG

Deployed. Next:
  1. Edit $TARGET/.env  (or set keys later from css-admin > Licence > Server Settings)
     - JWT_SECRET must be set before the first login
     - REPORT_FRX_DIR / CHROME_PATH must be Linux paths
  2. cd $TARGET && pm2 start ecosystem.config.js --env production && pm2 save
     (first time: npm i -g pm2 && pm2 startup)
  3. Later redeploys: ./build-linux.sh $TARGET && pm2 reload css-server
MSG
fi