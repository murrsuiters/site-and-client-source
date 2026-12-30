@echo off
setlocal
cd /d "%~dp0.."
title Get the site's current Goat
rem Saves what the site has now as Goat.rbxl here, to edit it. A different Goat.rbxl already here is kept in backups first.
if not exist "cloudflare-host-key.txt" (
    echo cloudflare-host-key.txt isn't in %CD%.
    echo Put the "Goat Editing" folder inside the install folder, next to Host Online.bat.
    goto :end
)
node.exe "Goat Editing\upload.mjs" --download
:end
echo.
pause
