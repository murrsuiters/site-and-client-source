@echo off
setlocal
cd /d "%~dp0"
title Setup - private server
rem One-time setup: checks Node.js, installs packages, downloads the Roblox web
rem client engine (WebClient.wasm, ~100 MB, the pinned build) and the test
rem games, and optionally their assets. Safe to run again.

where node.exe >nul 2>&1
if errorlevel 1 (
    echo Node.js is not installed. Install Node.js 24 or later from https://nodejs.org and run Setup.bat again.
    goto :fail
)
node.exe -e "if (typeof require('node:zlib').zstdCompressSync !== 'function') process.exit(1)" >nul 2>&1
if errorlevel 1 (
    echo This Node.js is too old: it has no Zstandard support. Install Node.js 24 or later from https://nodejs.org.
    goto :fail
)
where curl.exe >nul 2>&1
if errorlevel 1 (
    echo curl.exe was not found. It comes with Windows 10 and 11; update Windows and run Setup.bat again.
    goto :fail
)

echo [1/4] Installing packages...
if not exist "..\node_modules\rbx-reader\package.json" (
    pushd ..
    call npm.cmd install --omit=dev
    popd
    if not exist "..\node_modules\rbx-reader\package.json" goto :fail
) else (
    echo       already installed
)

echo [2/4] Roblox web client (build version-1ef59424f70d4932)...
rem mirror.mjs joins WebClient.wasm from ..\client\engine\webclient-wasm-parts, checks
rem every engine file, and repairs anything missing from the build archive.
node.exe ..\client\engine\mirror.mjs
if errorlevel 1 (
    echo       Could not set up the web client; see client\engine\README.md.
    goto :fail
)

echo [3/4] Test games (Mansion Tycoon, Run Fast To Win, Retail Tycoon)...
node.exe tools\places\fetch-place.mjs mansion obby retail
if errorlevel 1 goto :fail

echo [4/4] Roblox UI icons and character animations (about 8 MB)...
node.exe tools\assets\extract.mjs --essentials
if errorlevel 1 echo       Some could not be downloaded; run Setup.bat again later.
echo       Game assets (images, meshes, sounds, union shapes) for the local asset store.
echo       Optional: about 70 MB. Games still run without them, with missing textures.
set "ASSETS="
set /p ASSETS=Download them now? [Y/n]: 
if /i "%ASSETS%"=="n" goto :done
rem Login-only assets (most union shapes of Retail Tycoon, private sounds) need
rem a Roblox cookie: run "Set Cookie.bat" first (an alt account). With one
rem saved, the ones that failed before are tried again.
if exist "roblox-cookie.txt" (
    echo       Using the Roblox cookie saved by Set Cookie.bat.
    node.exe tools\assets\extract.mjs 1818 9000001 9000002 9000003 --retry
) else (
    echo       No Roblox cookie saved: files that need a login are skipped.
    echo       To get them, run "Set Cookie.bat", then Setup.bat again.
    node.exe tools\assets\extract.mjs 1818 9000001 9000002 9000003
)

:done
echo.
echo Setup is done. Run Play.bat for one player or Multiplayer.bat for two.
pause
exit /b 0

:fail
echo.
echo Setup did not finish.
pause
exit /b 1
