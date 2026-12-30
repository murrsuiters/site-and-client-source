@echo off
setlocal
cd /d "%~dp0.."
title Upload Goat to the site
rem Puts the edited Goat.rbxl (or a file dropped on this .bat) on the live site, keeping the game's settings.
rem This folder has to sit inside the install folder (next to Host Online.bat): it uses cloudflare-host-key.txt from there.
if not exist "cloudflare-host-key.txt" (
    echo cloudflare-host-key.txt isn't in %CD%.
    echo Put the "Goat Editing" folder inside the install folder, next to Host Online.bat.
    goto :end
)
if "%~1"=="" (
    node.exe "Goat Editing\upload.mjs"
) else (
    node.exe "Goat Editing\upload.mjs" "%~1"
)
:end
echo.
pause
