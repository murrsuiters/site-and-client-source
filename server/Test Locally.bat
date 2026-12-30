@echo off
setlocal
cd /d "%~dp0"
title Test Locally - Reggie's Client
rem Plays a site game on this PC only (OHIO by default), without touching the site's own game servers: tools\local-test.mjs.
if not exist "..\client\engine\webclient\WebClient.wasm" (
    echo WebClient.wasm is missing. Run Setup.bat first.
    goto :fail
)
if not exist "cloudflare-host-key.txt" (
    echo cloudflare-host-key.txt is missing: copy it into this folder ^(the same file Host Online uses^).
    goto :fail
)
set "PLACE="
set /p PLACE=Game id [Enter = 9000021, OHIO]: 
if "%PLACE%"=="" set "PLACE=9000021"
node.exe tools\local-test.mjs %PLACE%
echo.
echo The local server stopped.
:fail
pause
