@echo off
setlocal

set ROOT=D:\CSS\React\CSSV3
set HOST=D:\CSS\React\v3host

rem ── 1. Build all three frontends ─────────────────────────────────────────
for %%A in (css-app css-dev css-admin) do (
    echo === Building %%A ===
    cd /d %ROOT%\%%A || ( echo cd failed & exit /b 1 )
    call npm run build || ( echo Build failed: %%A & exit /b 1 )
)

rem ── 2. Bundle server ─────────────────────────────────────────────────────
echo === Building Server ===
cd /d %ROOT%\Server || ( echo cd failed & exit /b 1 )
call node build.js || ( echo Server bundle failed & exit /b 1 )

rem ── 3. Deploy ────────────────────────────────────────────────────────────
echo === Deploying to %HOST% ===
robocopy %ROOT%\Server\dist %HOST% /MIR /XD data Webservicefiles logs /NFL /NDL /NJH /NJS
robocopy %ROOT%\Server\dist\Webservicefiles %HOST%\Webservicefiles /E /NFL /NDL /NJH /NJS
if not exist %HOST%\data robocopy %ROOT%\Server\dist\data %HOST%\data /E /NFL /NDL /NJH /NJS
if not exist %HOST%\logs mkdir %HOST%\logs
if errorlevel 8 ( echo Deploy failed & exit /b 1 )

rem ── 4. Install runtime deps (pg + ws + jsonwebtoken) ─────────────────────
cd /d %HOST%
echo === Installing runtime dependencies ===
call npm install --omit=dev || ( echo npm install failed & exit /b 1 )

rem ── 5. Install plugin deps ────────────────────────────────────────────────
if exist %HOST%\plugins\com.css.chat\package.json (
    echo === Installing chat plugin dependencies ===
    cd /d %HOST%\plugins\com.css.chat
    call npm install --omit=dev || ( echo plugin npm install failed & exit /b 1 )
    cd /d %HOST%
)

rem ── 6. Reload PM2 ────────────────────────────────────────────────────────
echo === Reloading PM2 ===
pm2 reload css-server 2>nul || pm2 start ecosystem.config.js --env production && pm2 save
pm2 list
pm2 logs css-server --lines 20 --nostream

echo.
echo ==========================================
echo  Done - JS: %HOST%\app.min.js
echo  Logs: pm2 logs css-server
echo ==========================================
endlocal