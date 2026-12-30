@echo off
rem Closes the "Private server" window that Play.bat / Multiplayer.bat started.
taskkill /FI "WINDOWTITLE eq Private server*" /T /F >nul 2>&1
if errorlevel 1 (echo No server window was running.) else (echo Server stopped.)
timeout /t 3 >nul
