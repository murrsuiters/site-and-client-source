# Host Reggie's Client yourself

Start with part 1. The other parts build on it, and you can stop at any of them.

1. [On your own computer](#1-on-your-own-computer)
2. [Add games](#2-add-games)
3. [Friends on your network](#3-friends-on-your-network)
4. [On the internet, the simple way](#4-on-the-internet-the-simple-way)
5. [Your own full website, on Cloudflare](#5-your-own-full-website-on-cloudflare)
6. [Run the games on a VPS](#6-run-the-games-on-a-vps)
7. [Settings](#7-settings)
8. [Backups and updates](#8-backups-and-updates)
9. [When something doesn't work](#9-when-something-doesnt-work)

**Part 4 or part 5?** Both put you on the internet.

| | Part 4: simple | Part 5: full website |
| --- | --- | --- |
| Runs on | Your computer only | Cloudflare, with the games on your computer |
| When the computer is off | Everything is off | The site stays up, the games are offline |
| Accounts, avatars, friends | Yes | Yes |
| Admin panel, bans, private servers, age checks | No | Yes |
| Guests | Can play | Must sign in |
| Work to set up | Minutes | About an evening |

## What you need

- 64-bit Windows 10 or 11, or 64-bit (x86-64) Linux. The game server's own programs aren't built for macOS or ARM.
- [Node.js 24 or later](https://nodejs.org) and [git](https://git-scm.com).
- About 2 GB of free disk. Memory depends on the games: a small one takes little, a very big one can take 3 GB or more.
- To play: Chrome or Edge 137 or newer. The Experimental client also runs in other current browsers.

## 1. On your own computer

```bash
git clone https://github.com/murrsuiters/site-and-client-source.git
```

```bash
cd site-and-client-source
```

### Windows

1. Double-click `server\Setup.bat`. It installs the packages, sets the engine up, and downloads three test games and their assets.
2. In a Command Prompt in the main folder, run `npm install`, then `npm run build:experimental`. This makes the Experimental client.
3. Double-click `server\Play.bat` and pick a game.

### Linux

```bash
npm install
```

```bash
npm run mirror
```

```bash
npm run build:experimental
```

```bash
node server/tools/assets/extract.mjs --essentials
```

```bash
npm start
```

| Command | What it does |
| --- | --- |
| `npm run mirror` | Puts `WebClient.wasm` together from its three parts and checks every engine file |
| `npm run build:experimental` | Builds the Experimental client |
| `extract.mjs --essentials` | Downloads the icons and animations every game uses |

### Play

- <http://localhost:8080/>: the home page. Make an account, dress your avatar, pick a game.
- <http://localhost:8080/play/1818>: Crossroads in the full client.
- <http://localhost:8080/lite/1818>: Crossroads in the Experimental client.

Only this computer can open these. Stop the server with Ctrl+C or, on Windows, `server\Stop Server.bat`.

## 2. Add games

A game is a place file (`.rbxl` or `.rbxlx`). Use your own, or ones their makers let you use.

```bash
node server/tools/places/add-place.mjs "My Game.rbxl" --id 9000500
```

Then download its pictures, meshes and sounds, once. After that the game doesn't need Roblox:

```bash
node server/tools/assets/extract.mjs 9000500
```

Restart the server and open `/lite/9000500` or `/play/9000500`.

- Without `--id` it takes the next free number from 9000010.
- The three test games on Linux: `node server/tools/places/fetch-place.mjs mansion obby retail` (places 9000001 to 9000003).
- **Files that need a login.** Many union shapes and private sounds only download for a signed-in Roblox account. On Windows,
  `server\Set Cookie.bat` saves an account's cookie for this. On Linux, `node server/tools/assets/set-cookie.mjs` does the same from the
  clipboard or from the `ROBLOX_COOKIE` environment variable. Use a spare account, never your
  main one: the cookie signs in as that account. Never share it or `server/roblox-cookie.txt`. Then run `extract.mjs` again with
  `--retry`.

## 3. Friends on your network

**Windows:** run `server\Host LAN.bat` and allow Node.js on private networks. Each friend runs `server\Join Friend.bat` (they need only
that one file, and Chrome or Edge) and types the address your "Private server" window shows after "LAN join".

**Linux:**

```bash
LAN=1 npm start
```

Friends need `Join Friend.bat`, or another way to make the browser accept a page without HTTPS: the full client only runs on
`localhost` or HTTPS. The script starts Chrome with
`--unsafely-treat-insecure-origin-as-secure=http://<address>:8080` and a separate profile.

Use this only on a network you trust. For the internet, use part 4 or 5, not port forwarding: they add HTTPS and close the host's tools
to visitors.

## 4. On the internet, the simple way

One computer, one address, HTTPS. Follow [USE-ON-YOUR-WEBSITE.md, "Your own domain"](USE-ON-YOUR-WEBSITE.md#2-your-own-domain):
start the server with `OWN_SITE=https://play.example.com` and put Caddy, nginx or a Cloudflare Tunnel in front.

To keep it running on Linux, make `/etc/systemd/system/my-client.service`. Change the user, the folder and the address; `which node`
prints where Node.js is:

```ini
[Unit]
Description=Reggie's Client
After=network-online.target
Wants=network-online.target

[Service]
User=games
WorkingDirectory=/home/games/site-and-client-source/server
Environment=OWN_SITE=https://play.example.com
Environment=GAME_PROCESSES=1
ExecStart=/usr/local/bin/node --max-old-space-size=8192 --max-semi-space-size=64 --expose-gc server.mjs
Restart=always
KillSignal=SIGINT
TimeoutStopSec=90

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now my-client
```

```bash
journalctl -u my-client -f
```

`TimeoutStopSec` matters: when it stops, the server first lets the games save.

## 5. Your own full website, on Cloudflare

This is how reggies-client.com was built:

```
player  -->  your Worker (pages, accounts, catalog, admin)  -->  Cloudflare Tunnel  -->  the games on your computer
```

You need a [Cloudflare account](https://dash.cloudflare.com/sign-up) with R2 turned on (Cloudflare asks for a payment method for it),
and ideally a domain on that account. Do part 1 first. Run every command in the main folder.

### Step 1: sign in

```bash
npx wrangler@latest login
```

### Step 2: make the storage

```bash
npx wrangler@latest d1 create my-client
```

```bash
npx wrangler@latest r2 bucket create my-client-files
```

```bash
npx wrangler@latest kv namespace create my-client-host
```

The first and the last each print an id. If it offers to add them to a config file, say no.

### Step 3: your settings

Copy `website/wrangler.example.json` to `website/wrangler.json` (git ignores the copy) and fill in:

- `name`: your Worker's name;
- `pattern`: your address, such as `play.example.com`. With no domain, delete the whole `routes` line: the Worker then gets an
  address on `workers.dev`;
- `database_id` and the KV `id`: the two ids from step 2.

Leave the binding names (`DB`, `FILES`, `HOST`, `ASSETS`) as they are.

Then change `website/site.json` to your site:

```json
{
  "worker": "my-client",
  "url": "https://play.example.com",
  "kvNamespace": "my-client-host"
}
```

**Do this before you build.** Host Online connects to this address, and the Worker sends visitors to it.

### Step 4: the host key

This key proves that your computer is the site's host:

```bash
node -e "require('fs').writeFileSync('server/cloudflare-host-key.txt', require('crypto').randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 })"
```

**Keep a copy somewhere safe and never share it.** The key that encrypts your accounts is made from it: without it the accounts can't be
read again, and anyone who has it controls your site. Git ignores the file. The command refuses to replace a key that is already there.

### Step 5: build and deploy

```bash
node website/tools/build.mjs --local
```

```bash
npx wrangler@latest deploy -c website/wrangler.json
```

The first upload is about 270 MB. Now the two secrets, made from your host key:

```bash
node website/tools/data-key.mjs --secrets secrets.json
```

```bash
npx wrangler@latest secret bulk secrets.json -c website/wrangler.json
```

Delete `secrets.json` afterwards. The database's tables are made by themselves on the first visit.

### Step 6: make yourself the admin

**Do this at once, before you share the address.** The admin is the account named `reggie`, and whoever signs up with that name first
has it. For another name, change `ADMIN_USERNAME` in `website/src/accounts.js`, and build and deploy again.

1. Open your site and sign up as `reggie`.
2. Give the account the role:

   ```bash
   curl -X POST https://play.example.com/__host/admin -H "X-Reggie-Key: $(cat server/cloudflare-host-key.txt)" -H "Content-Type: application/json" -d '{"username":"reggie"}'
   ```

   On Windows, run it in Git Bash, which comes with git.
3. Reload the page. The Admin tab is there.

### Step 7: bring the games online

- Windows: `server\Host Online.bat`
- Linux: `node server/tools/host-online.mjs`

Keep it running. It starts the game servers, opens a Cloudflare tunnel (it downloads `cloudflared` the first time), and tells your site
where they are. The first time, it copies the accounts, outfits and friends you made in part 1 to the
site. It also sends the site the assets you downloaded in part 2. Nothing on your router needs opening.

Type `help` in its window for the commands (`status`, `restart`, `stop` and others).

To add a game on every computer that hosts for the site, upload it in the Admin panel under Places, or:

```bash
node server/tools/places/add-place.mjs "My Game.rbxl" --site "My Game"
```

Players sign in and set their age in Settings before they can join. That includes you.

### Step 8: before you open it to everyone

- **Sign-up protection.** Without it, bots can make accounts. In the Cloudflare dashboard, make a Turnstile widget for your address, then
  run these and paste its two keys when asked:

  ```bash
  npx wrangler@latest secret put TURNSTILE_SITEKEY -c website/wrangler.json
  ```

  ```bash
  npx wrangler@latest secret put TURNSTILE_SECRET -c website/wrangler.json
  ```
- **A fixed tunnel.** Host Online uses a temporary tunnel, which Cloudflare gives no guarantee for. For a real site, make a tunnel in the
  dashboard with a public hostname such as `host.example.com` and the service `http://localhost:8080`. Put its token in a file named
  `tunnel.json`:

  ```json
  { "token": "the tunnel's token", "hostname": "host.example.com" }
  ```

  ```bash
  npx wrangler@latest kv key put tunnel --path tunnel.json --binding HOST --remote -c website/wrangler.json
  ```

  Delete the file and restart Host Online. It says "using the named tunnel".
- **A password for the whole site**, while you test. Nobody sees anything until they type it:

  ```bash
  npx wrangler@latest secret put SITE_PASSWORD -c website/wrangler.json
  ```

  To open the site, run the same with `secret delete`.
- **Names and links.** The Discord invite is in `website/app/app.client.html`, `website/public/portal/soon.html` and
  `website/public/portal/delete-my-data.html`. That last page tells people who to ask to delete their data, so it must name you. Logos are
  in `website/public/branding/`.
- **Optional.** Discord sign-in is set up in the Admin panel. ID checks for 18+ games need a Stripe account:
  [website/README.md](website/README.md#age-checks-for-18-games).

### Try it without deploying

```bash
node website/tools/build.mjs --local
```

```bash
cd website/dist/cloudflare/local && npx wrangler@latest dev --port 8787
```

Then, in a second window in `server/`:

```bash
PUBLIC_ORIGIN=http://127.0.0.1:8787 node tools/host-online.mjs
```

## 6. Run the games on a VPS

For part 5, on a server that is always on instead of your PC. It needs x86-64 with Ubuntu 24.04 or Debian 12.

1. On your computer, publish the program files to your site. They come from git, so commit your changes first:

   ```bash
   node website/tools/publish-update.mjs
   ```
2. Make a one-time install command, good for 24 hours:

   ```bash
   node website/tools/install-code.mjs
   ```
3. Run the line it prints on the VPS. Don't share it: it carries your host key.

It installs Node.js and a service named `reggie` that starts with the server. On the VPS, `reggie log` shows what it is doing, and
`reggie status`, `reggie restart` and `reggie update` do what they say.

Stop Host Online on your PC when the VPS runs. Only one computer can host the site at a time.

For part 4 on a VPS, you don't need any of this: do part 1 there and use the systemd file.

## 7. Settings

Set these as environment variables before starting the server.

| Setting | What it does |
| --- | --- |
| `PORT` | The port. 8080 unless set |
| `OWN_SITE` | Your address on the internet, for part 4 |
| `LAN=1` | Lets other computers on your network in |
| `MAX_PLAYERS` | Players in one server of a game. No limit unless set |
| `MAX_SERVERS` | Servers of one game. No limit unless set |
| `GAME_PROCESSES=1` | Each game in a process of its own. Host Online always does this |
| `GAME_ENGINE=rust` | Runs every game on the Rust game server, which is made for busy games. Needs `GAME_PROCESSES=1` |
| `RUST_PLACES` | Only these place ids on the Rust game server, separated by commas |
| `PREPARE_PLACES` | Place ids to load at the start, so the first player doesn't wait |

On part 5, the players and servers per game are set in the Admin panel.

## 8. Backups and updates

**Back up** these, with the server stopped:

| What | Where |
| --- | --- |
| Game saves, and accounts for parts 1 to 4 | `server/data/` |
| Your games | `server/places/` |
| Downloaded assets and avatars | `server/assets/`, `server/avatars/` |
| The host key (part 5) | `server/cloudflare-host-key.txt` |
| Accounts and catalog (part 5) | On Cloudflare: `npx wrangler@latest d1 export my-client --remote --output backup.sql -c website/wrangler.json` |

The accounts in that last backup are encrypted. They need the same host key to be read.

**Update** by stopping the server, then:

```bash
git pull
```

```bash
npm install
```

```bash
npm run mirror
```

```bash
npm run build:experimental
```

Start it again. For part 5, also build and deploy as in step 5 (the secrets stay). For a VPS, run `publish-update.mjs` again: it installs the update when
nobody is playing.

## 9. When something doesn't work

| What you see | What to do |
| --- | --- |
| "NOT MIRRORED" when the server starts | Run `npm run mirror` |
| `/lite/...` stays on "Starting..." | Run `npm run build:experimental` |
| Port 8080 is in use | Close the other server, or start with another `PORT` |
| "Open this server at http://localhost." | You opened it by another address. Use part 3 or 4 |
| Grey parts, missing shapes, no sounds | Download the game's assets, some with a login: part 2 |
| "There is no such game on this server." | Add it with `add-place.mjs` and restart |
| "Wrong host key." | The site's secrets and `server/cloudflare-host-key.txt` don't match. Upload the secrets again (part 5, step 5) |
| "The game server is offline." | Host Online isn't running, or is still starting |
| Host Online talks to reggies-client.com | `website/site.json` still has the old address |
| Visitors are sent to reggies-client.com | The same: change `website/site.json`, build and deploy again |

## Before you open it to others

- This project isn't connected with Roblox. The engine, the built-in content and most games belong to Roblox or their makers. Only host what
  you have the right to, and expect that you may be asked to take it down.
- You're responsible for the people on your server: their accounts, their chat, and the laws where you live about privacy and children.

How everything works inside: [HOW-IT-WORKS.md](HOW-IT-WORKS.md).
