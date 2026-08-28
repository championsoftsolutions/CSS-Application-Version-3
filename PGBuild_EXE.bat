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

rem ── 2. Install plugin dependencies ───────────────────────────────────────
echo === Installing plugin dependencies ===
for /d %%P in (%ROOT%\Server\plugins\*) do (
    if exist "%%P\package.json" (
        echo   Installing deps for %%~nxP ...
        cd /d "%%P"
        call npm install --omit=dev || ( echo Plugin npm install failed: %%~nxP & exit /b 1 )
    )
)

rem ── 3. Bundle server ─────────────────────────────────────────────────────
echo === Building Server ===
cd /d %ROOT%\Server || ( echo cd failed & exit /b 1 )
call node build.js || ( echo Server bundle failed & exit /b 1 )

rem ── 4. Build EXE ─────────────────────────────────────────────────────────
echo === Building EXE ===
call npx pkg dist\app.min.js --target node18-win-x64 --output dist\css-server.exe --compress GZip

if exist dist\css-server.exe (
    for %%F in (dist\css-server.exe) do echo [OK] css-server.exe %%~zF bytes
) else (
    echo [FAIL] css-server.exe not created. Run: npm install -g pkg
    exit /b 1
)

rem ── 5. Deploy — EXE + all static folders next to EXE ─────────────────────
echo === Deploying to %HOST% ===

rem Core files
robocopy %ROOT%\Server\dist %HOST% css-server.exe ecosystem.config.js .env package.json /NFL /NDL /NJH /NJS

rem Static folders — must be on disk next to EXE for express.static to work
robocopy %ROOT%\Server\dist\app     %HOST%\app     /MIR /NFL /NDL /NJH /NJS
robocopy %ROOT%\Server\dist\develop %HOST%\develop /MIR /NFL /NDL /NJH /NJS
robocopy %ROOT%\Server\dist\admin   %HOST%\admin   /MIR /NFL /NDL /NJH /NJS

rem Deploy plugins with their node_modules (EXE cannot bundle native deps)
robocopy %ROOT%\Server\plugins\com.css.chat %HOST%\plugins\com.css.chat /MIR /NFL /NDL /NJH /NJS
robocopy %ROOT%\Server\plugins\mail         %HOST%\plugins\mail         /MIR /NFL /NDL /NJH /NJS
robocopy %ROOT%\Server\plugins\webtel       %HOST%\plugins\webtel       /MIR /NFL /NDL /NJH /NJS

rem Runtime state (not in EXE)
robocopy %ROOT%\Server\dist\Webservicefiles %HOST%\Webservicefiles /E /NFL /NDL /NJH /NJS
if not exist %HOST%\data robocopy %ROOT%\Server\dist\data %HOST%\data /E /NFL /NDL /NJH /NJS
if not exist %HOST%\logs mkdir %HOST%\logs

if errorlevel 8 ( echo Deploy failed & exit /b 1 )

rem ── 6. Reload PM2 ────────────────────────────────────────────────────────
echo === Reloading PM2 ===
cd /d %HOST%
pm2 reload css-server 2>nul || pm2 start ecosystem.config.js --env production && pm2 save
pm2 list
pm2 logs css-server --lines 20 --nostream

echo.
echo ==========================================
echo  Done - EXE: %HOST%\css-server.exe
echo  Static: app, develop, admin, plugins on disk
echo  Logs: pm2 logs css-server
echo ==========================================
endlocal