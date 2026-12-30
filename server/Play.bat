@echo off
setlocal
cd /d "%~dp0"
title Play - private server
rem Starts the private server (if it isn't running) and opens one game.
if not exist "..\client\engine\webclient\WebClient.wasm" (
    echo WebClient.wasm is missing. Run Setup.bat first.
    goto :fail
)
if not exist "..\node_modules\rbx-reader\package.json" (
    echo Packages are missing. Run Setup.bat first.
    goto :fail
)
echo.
echo   1  Crossroads            (classic, place 1818)
echo   2  Mansion Tycoon        (tycoon, place 9000001)
echo   3  Run Fast To Win       (obby, place 9000002)
echo   4  Retail Tycoon         (tycoon, place 9000003; unions need a login to download)
echo.
set "CHOICE="
set /p CHOICE=Pick a game [1-4, Enter = 2]: 
if "%CHOICE%"=="" set "CHOICE=2"
set "PLACE="
if "%CHOICE%"=="1" set "PLACE=1818"
if "%CHOICE%"=="2" set "PLACE=9000001"
if "%CHOICE%"=="3" set "PLACE=9000002"
if "%CHOICE%"=="4" set "PLACE=9000003"
if not defined PLACE (
    echo Unknown choice "%CHOICE%".
    goto :fail
)
if not "%PLACE%"=="1818" if not exist "places\places.json" (
    echo The test games are not downloaded. Run Setup.bat first.
    goto :fail
)
rem ---- start the server in its own window unless it is already running ----
curl.exe -s -o nul "http://localhost:8080/api/state"
if not errorlevel 1 goto :ready
echo Starting the server (a window titled "Private server" opens; keep it open)...
start "Private server" cmd /k node.exe --max-old-space-size=8192 --max-semi-space-size=64 --expose-gc server.mjs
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
echo Opening http://localhost:8080/play/%PLACE%
start "" "http://localhost:8080/play/%PLACE%"
echo.
echo Playing. Close the "Private server" window (or run "Stop Server.bat") when you're done.
timeout /t 5 >nul
exit /b 0

:fail
pause
exit /b 1
