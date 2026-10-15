@echo off
REM Builds FrxRender into .\publish (self-contained: no .NET runtime needed on the server).
REM Needs the .NET 8 SDK on THIS machine only:  https://dotnet.microsoft.com/download/dotnet/8.0
cd /d "%~dp0"
dotnet publish FrxRender.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=false -o publish
if errorlevel 1 ( echo. & echo BUILD FAILED & pause & exit /b 1 )
echo.
echo Built: %~dp0publish\FrxRender.exe
echo Test:  publish\FrxRender.exe --report "C:\path\report.frx" --out "%TEMP%\test.pdf"
pause