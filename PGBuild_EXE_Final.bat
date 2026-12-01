@echo off
setlocal

set ROOT=D:\CSS\React\CSSV3
set HOST=D:\CSS\React\v3host

rem ── 1. Build all three frontends ─────────────────────────────────────────
for %%A in (css-app css-dev css-admin) do (
    echo === Building %%A ===
    cd /d "%ROOT%\%%A" || ( echo [FAIL] cd failed for %%A & exit /b 1 )
    call npm run build
    if errorlevel 1 ( echo [FAIL] Build failed: %%A & exit /b 1 )
)

rem ── 1b. Build FastReport renderer (FrxRender) ───────────────────────────
rem Needs the .NET 8 SDK only on THIS build machine. Skipped (old publish kept) when
rem dotnet is missing. The published folder is self-contained: no .NET on the host.
echo === Building FastReport renderer ===
where dotnet >nul 2>&1
if errorlevel 1 (
    echo [SKIP] dotnet SDK not found - using existing tools\frx-render\publish
) else (
    cd /d "%ROOT%\Server\tools\frx-render" || ( echo [FAIL] cd frx-render failed & exit /b 1 )
    rem Warm renderer processes lock the old publish folder - stop them first
    taskkill /IM FrxRender.exe /F >nul 2>&1
    call dotnet publish FrxRender.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=false -o publish --nologo -v q
    if errorlevel 1 ( echo [FAIL] FrxRender build failed & exit /b 1 )
    echo [OK] FrxRender built
)

rem ── 2. Install plugin dependencies ───────────────────────────────────────
echo === Installing plugin dependencies ===
for /d %%P in ("%ROOT%\Server\plugins\*") do (
    if exist "%%P\package.json" (
        echo   Installing deps for %%~nxP ...
        cd /d "%%P"
        call npm install --omit=dev
        if errorlevel 1 ( echo [FAIL] Plugin npm install failed: %%~nxP & exit /b 1 )
    )
)

rem ── 3. Bundle server ─────────────────────────────────────────────────────
echo === Building Server ===
cd /d "%ROOT%\Server" || ( echo [FAIL] cd Server failed & exit /b 1 )
call node build.js
if errorlevel 1 ( echo [FAIL] Server bundle failed & exit /b 1 )

rem ── 4. Build EXE ─────────────────────────────────────────────────────────
echo === Building EXE ===
call npx pkg dist\app.min.js --target node18-win-x64 --output dist\css-server.exe --compress GZip
if errorlevel 1 ( echo [FAIL] pkg failed & exit /b 1 )

if exist "dist\css-server.exe" (
    for %%F in (dist\css-server.exe) do echo [OK] css-server.exe %%~zF bytes
) else (
    echo [FAIL] css-server.exe not created. Run: npm install -g pkg
    exit /b 1
)

rem ── 5. Deploy ────────────────────────────────────────────────────────────
echo === Deploying to %HOST% ===
if not exist "%HOST%" mkdir "%HOST%"

rem Core files (app.min.js = pm2 fallback when css-server.exe is missing; db-init.js = node db-init.js)
robocopy "%ROOT%\Server\dist" "%HOST%" css-server.exe app.min.js db-init.js ecosystem.config.js .env package.json /NFL /NDL /NJH /NJS
if errorlevel 8 ( echo [FAIL] Deploy core files failed & exit /b 1 )

rem ── 5a. Host node_modules ────────────────────────────────────────────────
rem pg, ws, jsonwebtoken, puppeteer-core (real PDF) are NOT inside css-server.exe —
rem they are installed in %HOST%\node_modules from the deployed package.json.
echo === Installing host dependencies ===
cd /d "%HOST%" || ( echo [FAIL] cd %HOST% failed & exit /b 1 )
call npm install --omit=dev --no-audit --no-fund
if errorlevel 1 ( echo [FAIL] npm install in %HOST% failed & exit /b 1 )
if exist "%HOST%\node_modules\puppeteer-core\package.json" ( echo [OK] puppeteer-core installed - server PDF ready ) else ( echo [WARN] puppeteer-core missing - PDFs fall back to image PDFs )

rem Static frontend folders
robocopy "%ROOT%\Server\dist\app"     "%HOST%\app"     /MIR /NFL /NDL /NJH /NJS
if errorlevel 8 ( echo [FAIL] Deploy app failed & exit /b 1 )

robocopy "%ROOT%\Server\dist\develop" "%HOST%\develop" /MIR /NFL /NDL /NJH /NJS
if errorlevel 8 ( echo [FAIL] Deploy develop failed & exit /b 1 )

robocopy "%ROOT%\Server\dist\admin"   "%HOST%\admin"   /MIR /NFL /NDL /NJH /NJS
if errorlevel 8 ( echo [FAIL] Deploy admin failed & exit /b 1 )

rem Plugins
for %%P in (com.css.chat mail webtel com.css.essl com.css.ebpdf ) do (
    if exist "%ROOT%\Server\plugins\%%P" (
        robocopy "%ROOT%\Server\plugins\%%P" "%HOST%\plugins\%%P" /MIR /NFL /NDL /NJH /NJS
        if errorlevel 8 ( echo [FAIL] Deploy plugin %%P failed & exit /b 1 )
    ) else (
        echo [SKIP] Plugin %%P not found
    )
)

rem FastReport renderer (warm FrxRender.exe workers lock their files - stop them;
rem css-server starts new ones on the next print)
if exist "%ROOT%\Server\tools\frx-render\publish\FrxRender.exe" (
    taskkill /IM FrxRender.exe /F >nul 2>&1
    robocopy "%ROOT%\Server\tools\frx-render\publish" "%HOST%\tools\frx-render\publish" /MIR /R:3 /W:2 /NFL /NDL /NJH /NJS
    if errorlevel 8 ( echo [FAIL] Deploy FrxRender failed - is a report still printing? & exit /b 1 )
    echo [OK] FrxRender deployed to %HOST%\tools\frx-render\publish
) else (
    echo [WARN] FrxRender not built - FastReport printing will not work on %HOST%
)

rem Runtime state
robocopy "%ROOT%\Server\dist\Webservicefiles" "%HOST%\Webservicefiles" /E /NFL /NDL /NJH /NJS
if errorlevel 8 ( echo [FAIL] Deploy Webservicefiles failed & exit /b 1 )

if not exist "%HOST%\data" (
    echo [INFO] First deploy - copying initial data
    robocopy "%ROOT%\Server\dist\data" "%HOST%\data" /E /NFL /NDL /NJH /NJS
    if errorlevel 8 ( echo [FAIL] Deploy data failed & exit /b 1 )
) else (
    echo [SKIP] data folder exists - preserving live data
)

rem Copy cert generator
copy /Y "%ROOT%\Server\generate-cert.js" "%HOST%\generate-cert.js" >nul 2>&1

if not exist "%HOST%\logs" mkdir "%HOST%\logs"

rem ── 6. SSL cert (no OpenSSL needed - uses Node.js) ───────────────────────
echo === Checking SSL Certificate ===
if not exist "%HOST%\certs\server.crt" (
    echo [INFO] Generating SSL cert via Node.js...
    cd /d "%HOST%"
    node generate-cert.js
    if errorlevel 1 ( echo [WARN] Cert generation failed - server will use HTTP )
) else (
    echo [SKIP] SSL cert already exists
)

rem ── 7. Reload PM2 ────────────────────────────────────────────────────────
echo === Reloading PM2 ===
cd /d "%HOST%"

call pm2 describe css-server >nul 2>&1
if errorlevel 1 (
    echo [INFO] Starting css-server for the first time
    call pm2 start ecosystem.config.js --env production
) else (
    echo [INFO] Reloading existing css-server
    call pm2 reload css-server
)
call pm2 save

call pm2 list
call pm2 logs css-server --lines 30 --nostream

echo.
echo ==========================================
echo  Build Complete!
echo  EXE:     %HOST%\css-server.exe
echo  Develop: %HOST%\develop\ (Monaco bundled)
echo  HTTPS:   check .env for SSL_CERT setting
echo  Reports: FrxRender in %HOST%\tools\frx-render\publish
echo           (.env: REPORT_FRX_DIR, FRX_* settings - see tools\frx-render\README.md)
echo  Logs:    pm2 logs css-server
echo ==========================================
endlocal