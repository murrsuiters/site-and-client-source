@echo off
setlocal
cd /d "%~dp0"
title Turn gears off in Goat
rem Changes the accessory menu in the site's current Goat so it gives no gears, and uploads it (fix-gears.mjs). It asks before uploading.
node.exe "%~dp0fix-gears.mjs"
echo.
pause
