@echo off
setlocal
cd /d "%~dp0"
title Make ETC2 textures
rem Gets the phone versions (ETC2) of the texture packs from Roblox for iPhones and most Android phones. Needs the alt's cookie
rem (Set Cookie.bat first): without it Roblox gives only some of them. Run it once, then start Host Online: it sends the new files to the site.

where node.exe >nul 2>&1
if errorlevel 1 (
    echo Node.js is not installed. Install Node.js 24 or later from https://nodejs.org and run this again.
    goto :end
)
if not exist roblox-cookie.txt (
    echo No cookie is saved yet. Run Set Cookie.bat first, then this again.
    goto :end
)
node.exe tools\assets\etc2-reps.mjs --all --types 63
echo.
echo Done. Start Host Online now: it sends the new files to the site.
:end
echo.
pause
