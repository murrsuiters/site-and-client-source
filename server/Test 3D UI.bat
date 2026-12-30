@echo off
setlocal
cd /d "%~dp0"
title Test 3D UI - private server
rem Checks whether this PC draws Roblox UI placed in the 3D world (BillboardGui,
rem SurfaceGui). Starts a server with the test script
rem tools\client-scripts\billboard-probe and opens Crossroads.
if not exist "..\client\engine\webclient\WebClient.wasm" (
    echo WebClient.wasm is missing. Run Setup.bat first.
    goto :fail
)
curl.exe -s -o nul "http://localhost:8080/api/state"
if not errorlevel 1 (
    echo A server is already running. Close it first ^(or run "Stop Server.bat"^), then run this again.
    goto :fail
)
echo Starting a test server (a window titled "3D UI test server" opens; keep it open)...
start "3D UI test server" cmd /k "set STARTER_PLAYER_SCRIPTS=billboard-probe&& node.exe server.mjs"
set /a TRIES=0
:wait
timeout /t 1 /nobreak >nul
curl.exe -s -o nul "http://localhost:8080/api/state"
if not errorlevel 1 goto :ready
set /a TRIES+=1
if %TRIES% lss 40 goto :wait
echo The server did not start. Look at the "3D UI test server" window for the error.
goto :fail
:ready
start "" "http://localhost:8080/play/1818"
echo.
echo About 5 seconds after you spawn, look in front of your character for:
echo   - a small green block, with three boxes stacked above it:
echo       red, blue (with the Roblox logo) and white with the word "Billboard"
echo   - to its right, a white panel showing a yellow "Surface" sign
echo.
echo If you see the boxes and the sign, 3D UI works on this PC.
echo If you only see the green block and a plain white panel, it does not.
echo.
echo Close the "3D UI test server" window when you're done.
pause
exit /b 0

:fail
pause
exit /b 1
