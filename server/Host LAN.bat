@echo off
setlocal
cd /d "%~dp0"
title Host LAN - private server
rem Starts the private server so other PCs on your network can join, and opens a game here.
if not exist "..\client\engine\webclient\WebClient.wasm" (
    echo WebClient.wasm is missing. Run Setup.bat first.
    goto :fail
)
curl.exe -s -o nul "http://localhost:8080/api/state"
if errorlevel 1 goto :start
echo A server is already running. Close the "Private server" window or run
echo "Stop Server.bat" first, then run this again so it starts in LAN mode.
goto :fail
:start
echo.
echo   1  Crossroads            place 1818
echo   2  Mansion Tycoon        place 9000001
echo   3  Run Fast To Win       place 9000002
echo   4  Retail Tycoon         place 9000003
echo.
set "CHOICE="
set /p CHOICE=Pick a game [1-4, Enter = 1]: 
if "%CHOICE%"=="" set "CHOICE=1"
set "PLACE="
if "%CHOICE%"=="1" set "PLACE=1818"
if "%CHOICE%"=="2" set "PLACE=9000001"
if "%CHOICE%"=="3" set "PLACE=9000002"
if "%CHOICE%"=="4" set "PLACE=9000003"
if not defined PLACE goto :fail
echo.
echo Starting the server in LAN mode. If Windows asks whether Node.js may use
echo the network, allow it on PRIVATE networks.
start "Private server" cmd /k "set LAN=1&& node.exe --max-old-space-size=8192 --max-semi-space-size=64 --expose-gc server.mjs"
set /a TRIES=0
:wait
timeout /t 1 /nobreak >nul
curl.exe -s -o nul "http://localhost:8080/api/state"
if not errorlevel 1 goto :ready
set /a TRIES+=1
if %TRIES% lss 40 goto :wait
echo The server did not start. Look at the "Private server" window for the error.
goto :fail
:ready
start "" "http://localhost:8080/play/%PLACE%"
echo.
echo Your friends join with "Join Friend.bat" and one of these addresses:
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4"') do echo    %%a
echo.
echo The "Private server" window lists them too ("LAN join"). Keep it open.
pause
exit /b 0
:fail
pause
exit /b 1
