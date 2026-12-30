@echo off
setlocal
cd /d "%~dp0"
title Multiplayer - private server
rem Starts the private server (if it isn't running) and opens the same game
rem in two separate browser windows: each joins as its own player ("local",
rem then "Player2"). Put the windows side by side; a minimized or hidden
rem window runs slowly, so keep both visible.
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
set "URL=http://localhost:8080/play/%PLACE%"
set "BROWSER="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "BROWSER=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
echo Player 1 joins...
if defined BROWSER (start "" "%BROWSER%" --new-window "%URL%") else (start "" "%URL%")
rem The second player joins a few seconds later, so both don't spawn at once.
timeout /t 8 /nobreak >nul
echo Player 2 joins...
if defined BROWSER (start "" "%BROWSER%" --new-window "%URL%") else (start "" "%URL%")
echo.
echo Two players are joining %URL%
echo Each window is its own player. Close the "Private server" window (or run "Stop Server.bat") when you're done.
timeout /t 8 >nul
exit /b 0

:fail
pause
exit /b 1
