@echo off
setlocal
cd /d "%~dp0"
title Set Roblox cookie
rem Saves a Roblox alt account's .ROBLOSECURITY cookie on this PC, so Setup.bat
rem and the asset tools can download what needs a Roblox login (most union
rem shapes, private sounds, catalog items). Run it before Setup.bat.

where node.exe >nul 2>&1
if errorlevel 1 (
    echo Node.js is not installed. Install Node.js 24 or later from https://nodejs.org and run this again.
    goto :end
)
echo Some game files need a Roblox login to download. This saves the cookie of
echo a Roblox account on this PC for that. Use an ALT account, never your main:
echo the cookie signs in as that account.
echo.
echo  1. In a browser signed in to the alt, open the developer tools,
echo     Application, Cookies, roblox.com, and copy the whole value of
echo     .ROBLOSECURITY - it starts with _^|WARNING.
echo  2. Come back here and press Enter. The cookie is read from the clipboard,
echo     checked with Roblox, and saved in roblox-cookie.txt in this folder.
echo     It is never shown and is sent only to Roblox.
echo.
echo  Type R and Enter to remove a saved cookie instead.
set "ANSWER="
set /p ANSWER=Ready? 
echo.
if /i "%ANSWER%"=="R" (
    node.exe tools\assets\set-cookie.mjs --remove
    goto :end
)
set "ROBLOX_COOKIE="
node.exe tools\assets\set-cookie.mjs
if errorlevel 1 goto :end
echo.
echo Now run Setup.bat. Logging the alt out in the browser makes the cookie
echo stop working; close the browser window instead.
:end
echo.
pause
