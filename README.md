# Reggie's Client

The whole source, in three folders:

| Folder | What is in it |
| --- | --- |
| [`client/`](client) | What runs on the player's side |
| [`server/`](server) | The game servers, and the programs that host them on a PC or a VPS |
| [`website/`](website) | reggies-client.com: accounts, the games page, the shop, the admin panel |

[**How it works and how it was made**](HOW-IT-WORKS.md) explains every part, step by step.

[**Use the client on your own website**](USE-ON-YOUR-WEBSITE.md): an offline page, your own domain, or a game inside a page.

[**How friends were fixed**](client/docs/FRIENDS.md): why the friend buttons did nothing in games, and the fix.

[**Host it yourself**](HOST-IT-YOURSELF.md): on your PC, for friends, or your own full site with accounts.

## client/

| Folder | What |
| --- | --- |
| `engine/` | Roblox's web client, the pinned build, with the script that sets it up ([README](client/engine/README.md)) |
| `web/` | The pages and scripts around the engine: start, URL rewriting, transport. `web/lite/` is the Experimental client's page and pictures |
| `experimental/` | The Experimental client, made from scratch ([README](client/experimental/README.md)) |
| `windows/` | The native Windows player ([README](client/windows/README.md)) |
| `launcher/` | The desktop launcher |
| `tools/`, `docs/` | Tools for the engine, and research notes |

## server/

| Folder | What |
| --- | --- |
| `server.mjs` | The host: serves the client and starts the game servers |
| `gameserver/` | The Node.js game server |
| `native/` | The Rust game server ([README](server/native/README.md)) |
| `tools/client-scripts/`, `tools/server-scripts/` | Luau scripts added to the games |
| `tools/` | Hosting, updates, assets, places, tests |
| `vendor/` | Roblox's default player scripts and a test place |
| `*.bat` | Windows shortcuts ([quick start](server/README-WINDOWS.txt)) |

## website/

| Folder | What |
| --- | --- |
| `src/` | The Cloudflare Worker ([README](website/README.md)) |
| `app/` | The signed-in site |
| `public/` | Sign-in page, coming soon page, pictures |
| `tools/`, `tests/` | Build, deploy and checks |

## Run it

Needs Node.js 24 or later. On Windows: `server/Setup.bat` once, then `server/Play.bat`. Anywhere else:

```bash
npm install
npm run mirror
npm run build:experimental
npm start
```

Then open <http://localhost:8080>. `npm run build:site` builds the website into `website/dist/`.

## Not in the repository

- `cloudflare-host-key.txt` and `roblox-cookie.txt`. They go in `server/` and git ignores them.
- Game saves, accounts, downloaded assets, place files and logs. The server keeps them in `server/data`, `server/assets`,
  `server/places` and `server/logs`.

A PC that was installed from the old folder layout can't take updates published from this one. Install it again from here first,
then move its key, `data`, `assets`, `avatars` and `places` into `server/`.
