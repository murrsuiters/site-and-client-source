@echo off
setlocal
cd /d "%~dp0"
title Reggie's Client - online host
rem Hosts the game servers on this PC for the public site
rem (https://reggies-client.com, cloudflare\site.json).
rem Players open that link; nothing on this PC is opened to the internet
rem except through a Cloudflare tunnel. Keep this window open while hosting.
if not exist "..\client\engine\webclient\WebClient.wasm" (
    echo WebClient.wasm is missing. Run Setup.bat first.
    goto :fail
)
if not exist "cloudflare-host-key.txt" (
    echo cloudflare-host-key.txt is missing. Copy it into this folder from the
    echo download it came with; it lets this PC answer for the site.
    goto :fail
)
:run
node.exe tools\host-online.mjs
rem Code 75: an update changed Host Online itself; it starts again with the new version.
if "%errorlevel%"=="75" goto run
:fail
pause
exit /b 1
