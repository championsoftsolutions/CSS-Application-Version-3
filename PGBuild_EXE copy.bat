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

rem ── 3. Build EXE (app/develop/admin/plugins embedded inside EXE) ─────────
echo === Building EXE ===
echo Warnings about dynamic requires are expected - not errors
call npx pkg dist\app.min.js --target node18-win-x64 --output dist\css-server.exe --compress GZip

if exist dist\css-server.exe (
    for %%F in (dist\css-server.exe) do echo [OK] css-server.exe %%~zF bytes
) else (
    echo [FAIL] css-server.exe not created. Run: npm install -g pkg
    exit /b 1
)

rem ── 4. Deploy — only runtime files needed next to EXE ────────────────────
echo === Deploying to %HOST% ===

rem Only copy the EXE + config — NOT app/develop/admin/plugins (embedded in EXE)
robocopy %ROOT%\Server\dist %HOST% css-server.exe ecosystem.config.js .env package.json /NFL /NDL /NJH /NJS

rem Runtime state folders (not embedded — must be next to EXE)
robocopy %ROOT%\Server\dist\Webservicefiles %HOST%\Webservicefiles /E /NFL /NDL /NJH /NJS
if not exist %HOST%\data robocopy %ROOT%\Server\dist\data %HOST%\data /E /NFL /NDL /NJH /NJS
if not exist %HOST%\logs mkdir %HOST%\logs

rem ── 5. Reload PM2 ────────────────────────────────────────────────────────
echo === Reloading PM2 ===
cd /d %HOST%
pm2 reload css-server 2>nul || pm2 start ecosystem.config.js --env production && pm2 save
pm2 list
pm2 logs css-server --lines 20 --nostream

echo.
echo ==========================================
echo  Done - EXE: %HOST%\css-server.exe
echo  Embedded: app, develop, admin, plugins
echo  External: Webservicefiles, data, logs
echo  Logs: pm2 logs css-server
echo  Dash: pm2 monit
echo ==========================================
endlocal

-------------------------------------------------------\\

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