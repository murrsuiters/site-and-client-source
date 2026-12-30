@echo off
rem Downloads a Roblox user's avatar - accessories, clothing, face, body colours -
rem and makes every character on this server wear it.
cd /d "%~dp0"
set AVATAR_ID=
set /p AVATAR_ID=Roblox user id of the avatar [488181]: 
if "%AVATAR_ID%"=="" set AVATAR_ID=488181
echo.
echo Most catalog items need a Roblox login to download.
echo  1. In a browser signed in to an account - an alt is fine - open the
echo     developer tools, Application, Cookies, roblox.com, and copy the
echo     whole value of .ROBLOSECURITY - it starts with _^|WARNING.
echo  2. Come back here and press Enter. The cookie is read from the clipboard,
echo     sent only to Roblox, and not saved or shown.
echo  Type N and Enter to try without a cookie.
set NOCOOKIE=
set /p NOCOOKIE=Ready? 
echo.
set ROBLOX_COOKIE=
if /i "%NOCOOKIE%"=="N" goto run
rem Read the clipboard directly: set /p cuts a pasted cookie off at about 1000 characters.
for /f "usebackq delims=" %%c in (`powershell -NoProfile -Command "$c = (Get-Clipboard -Raw); if ($c) { $c.Trim().Trim([char]34).Replace('.ROBLOSECURITY=','').TrimEnd([char]59) }"`) do set "ROBLOX_COOKIE=%%c"
if not defined ROBLOX_COOKIE (
  echo The clipboard is empty - continuing without a cookie.
  goto run
)
node -e "const c=process.env.ROBLOX_COOKIE;fetch('https://users.roblox.com/v1/users/authenticated',{headers:{Cookie:'.ROBLOSECURITY='+c}}).then(async r=>console.log(r.ok?'cookie accepted: signed in as user id '+(await r.json()).id:'cookie REJECTED by Roblox, HTTP '+r.status+', '+c.length+' characters long - copy the whole value again')).catch(e=>console.log('could not check the cookie: '+e.message))"
echo.
:run
node tools\avatar\fetch-avatar.mjs %AVATAR_ID% --retry
set ROBLOX_COOKIE=
echo.
echo Done. Restart the server - Play.bat - to see the avatar.
pause
