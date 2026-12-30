@echo off
setlocal
title Join a friend's private server
rem Joins a private server running on another PC (Host LAN.bat there).
rem Needs only Google Chrome or Microsoft Edge on this PC.
set "HOSTADDR=%~1"
if not "%HOSTADDR%"=="" goto :have
echo Ask your friend for the address their "Private server" window shows
echo after "LAN join", for example 192.168.x.x
set /p HOSTADDR=Friend's address: 
:have
if "%HOSTADDR%"=="" goto :fail
set "ORIGIN=http://%HOSTADDR%:8080"
curl.exe -s -o nul --max-time 5 "%ORIGIN%/api/state"
if errorlevel 1 echo Can't reach %ORIGIN% - check the address, that their server runs with Host LAN.bat, and their firewall.
set "BROWSER="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "BROWSER=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER goto :nobrowser
rem The game needs a "secure" page; a LAN address is not one unless the browser
rem is told so. That flag only works with a separate profile, used just for this.
start "" "%BROWSER%" --user-data-dir="%LocalAppData%\rblx-private-server-join" --unsafely-treat-insecure-origin-as-secure=%ORIGIN% --no-first-run "%ORIGIN%/join"
echo Opening %ORIGIN%/join ...
timeout /t 4 >nul
exit /b 0
:nobrowser
echo Google Chrome or Microsoft Edge is needed.
:fail
pause
exit /b 1
