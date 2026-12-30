PRIVATE SERVER - WINDOWS QUICK START
=====================================

Needs: Windows 10 or 11, Node.js 24 or later (https://nodejs.org), and
Google Chrome or Microsoft Edge.

1. Unzip the whole folder somewhere (for example your Desktop).
   Optional, before Setup.bat: double-click "Set Cookie.bat" to save a
   Roblox ALT account's .ROBLOSECURITY cookie on this PC (in
   roblox-cookie.txt, checked with Roblox, never shown). Setup.bat and the
   asset tools then also download the files that need a Roblox login.
   Never use your main account for this. Run it again and type R to remove
   the saved cookie.
2. Double-click Setup.bat once. It:
     - installs the Node.js packages,
     - downloads WebClient.wasm (the Roblox web client engine, about 100 MB,
       the exact build this project is pinned to) and checks its checksum,
     - downloads the test games (Mansion Tycoon, Run Fast To Win, Retail
       Tycoon) into places\,
     - optionally downloads their assets (images, meshes, sounds, union
       shapes, about 70 MB) into assets\.
3. Double-click Play.bat and pick a game. A window titled "Private server"
   opens (keep it open) and the game opens in your browser.
   Or open http://localhost:8080/ while the server runs: Reggie's Client,
   where you make an account, dress your avatar (catalog items are free;
   type a Roblox asset id to import more), and pick a game. Signed in, you
   play as your account in your outfit, with your headshot in the player
   list. Settings sets the display name others see; Friends adds friends
   by username (or from the player list in game) and shows who is playing.
4. For two players on this PC: double-click Multiplayer.bat and pick a game.
   Two browser windows open; each one is its own player ("local" and
   "Player2"). Keep both windows visible side by side: a minimized window
   runs very slowly.
5. Your avatar: double-click Import Avatar.bat, type a Roblox user id and
   (optionally) an alt account's .ROBLOSECURITY cookie. Accessories,
   shirt, pants, face and body colours are downloaded into assets\ and
   every character wears them from the next server start. Without a cookie
   only some catalog items download. Set AVATAR_USER=none to turn it off.
6. Friends on your network: double-click Host LAN.bat and pick a game (allow
   Node.js on private networks if Windows asks). On each friend's PC, run
   Join Friend.bat and type the address shown after "LAN join" (only
   Chrome or Edge is needed there, not this folder). Over the internet
   instead: forward TCP port 8080 on your router to this PC and give
   friends your public address; anyone who can reach it can join.
7. When you're done: close the "Private server" window, or run
   Stop Server.bat.
8. Online for everyone: the site https://reggies-client.com (accounts,
   avatars, catalog, friends, the admin panel) runs on Cloudflare and stays
   up while this PC is off. To host the games, double-click Host Online.bat
   and keep its window open. It:
     - downloads the games that were added on the site (NepGame, about
       44 MB) and the files their game servers need,
     - starts the server here and prepares the listed games (NepGame takes
       about a minute and about 3 GB of memory before it shows as ready),
     - connects it to the site through a Cloudflare tunnel (nothing else on
       this PC is opened to the internet).
   The games then show as playable on the site. Close the window to take
   them offline.
   Updates: Host Online gets new versions of its program files from the
   site by itself (at the start and every 10 minutes) and restarts the game
   servers with them when nobody is playing; the window stays open and the
   site keeps its address. Type in the Host Online window:
     update       check for a new version now
     update now   install it now (players are disconnected and rejoin)
     restart      restart the game servers
     status       version, players, the tunnel's address
     stop         close the game servers and go offline
   A new engine version or new Node packages still come as a full zip. Each game runs in its own process. When everyone has left
   a game and it stays empty for 15 minutes, a fresh copy of it loads in
   the background and takes over (as on Roblox, the next players get a new
   server, without waiting); for about a minute both use memory. A game
   server that crashes starts again by itself. It needs cloudflare-host-key.txt in this folder (it came
   with the download; keep it private: it is the key to the site's data).
   The admin (the Admin tab on the site, the account @reggie only) adds games, sets players per server,
   verifies, gives badges, bans and resets passwords. To put a place file on the
   site from this PC instead:
       node tools\places\add-place.mjs "My Game.rbxl" --site "My Game"

Games and place ids (you can also open http://localhost:8080/play/<id>):
  1818     Crossroads
  9000001  Mansion Tycoon
  9000002  Run Fast To Win (obby)
  9000003  Retail Tycoon
  9000010  NepGame (comes from the site with Host Online)

Notes
- Everything runs on your PC; the game doesn't connect to Roblox's servers.
  Saved game data (DataStores) is in data\datastores\.
- Some assets need a Roblox login to download (most of Retail Tycoon's
  union shapes, private sounds). To get them, run "Set Cookie.bat" (an alt
  account's cookie), then Setup.bat again. Never share that cookie or
  roblox-cookie.txt with anyone; it signs in as that account.
- Chat is not finished yet.
- If Setup.bat can't download WebClient.wasm, see client\engine\README.md.
- The server scripts run in tools\luau-host\luau-host.exe and client scripts
  are compiled by tools\rbxcompile\rbxcompile.exe (both built for Windows
  x64 from the same Luau source as the Linux builds).

Top bar: games show a dark top bar in Roblox's new style. To try Roblox's
own new top bar instead, add ?topbar=roblox to the game address, e.g.
http://localhost:8080/play/1818?topbar=roblox (?topbar=classic shows the
classic one). Test 3D UI.bat checks that 3D UI (signs, chat bubbles) draws.
