# Use the client on your own website

Four ways to do it, from the easiest to the most complete.

| | What visitors get | What you need |
| --- | --- | --- |
| [1. A link](#1-a-link) | A Play button that opens a game | Nothing |
| [2. The offline file](#2-the-offline-file) | A page that opens `.rbxl` files, one player | Any web host, even a static one |
| [3. Your own domain](#3-your-own-domain) | The client and multiplayer games at `play.example.com` | A computer or VPS that stays on |
| [4. Inside a page](#4-inside-a-page) | The game in a box on your page | Way 3 first |

For a site with accounts, a catalog and an admin panel, see [HOST-IT-YOURSELF.md](HOST-IT-YOURSELF.md).

In every example, replace `play.example.com` with your own address.

## Which client

| | Experimental client | Full client |
| --- | --- | --- |
| Address | `/lite/<placeId>` | `/play/<placeId>` |
| What it is | Written from scratch for this project, on three.js | Roblox's own web client, with a small patch |
| Script size | About 1 MB | About 100 MB |
| Browser | Any with WebGL 2 and WebAssembly | Needs WebAssembly JSPI: Chrome or Edge 137 or newer, iOS 27 or newer |
| Inside a page | Yes | No: open it in a tab |

Use the Experimental client unless a game needs something only the full one does.

## 1. A link

```html
<a href="https://reggies-client.com/play/1818" target="_blank" rel="noopener">Play Crossroads</a>
```

The number is the game's place id, the one in its address on the site. Players sign in on reggies-client.com.

You can't put reggies-client.com in an `<iframe>`, and you can't point a copy of the client on your site at its game servers. It
refuses both. To have the game on your own pages, use one of the next ways.

## 2. The offline file

One HTML file of about 24 MB, with the Experimental client and a small game server inside. The visitor picks a place file from their
device and plays it alone, in their browser. Nothing runs on your side.

Build it (needs [Node.js 24 or later](https://nodejs.org) and git):

```bash
git clone https://github.com/murrsuiters/site-and-client-source.git
```

```bash
cd site-and-client-source
```

```bash
npm install
```

```bash
npm run mirror
```

```bash
node client/experimental/offline/build.mjs
```

Upload `website/dist/reggies-lite-offline.html` to your site and link to it:

```html
<a href="/reggies-lite-offline.html">Open a place file</a>
```

Good to know:

- Pictures, meshes and sounds that a place loads from Roblox by id are not in the file. The visitor can open them along with the
  place, as files named by their id.
- If your site sends a `Content-Security-Policy`, this page needs inline scripts, `'wasm-unsafe-eval'`, and `blob:` for scripts,
  workers, images, fonts and media.
- Check your host's size limit for one file.

## 3. Your own domain

You run the game server, and your web server passes `play.example.com` on to it.

```
player's browser  --https-->  Caddy, nginx or a tunnel  --http-->  server.mjs on port 8080
```

It needs a name of its own, such as `play.example.com`. A folder such as `example.com/play/` doesn't work, because the client asks
for its files from the root of the address (`/webclient/`, `/lite/`, `/v1/`, `/rna`).

### Step 1: start the server with your address

Set the server up as in [HOST-IT-YOURSELF.md, part 1](HOST-IT-YOURSELF.md#1-on-your-own-computer). Then start it with `OWN_SITE`:

```bash
OWN_SITE=https://play.example.com GAME_PROCESSES=1 npm start
```

On Windows, in a Command Prompt:

```bat
set "OWN_SITE=https://play.example.com" && set "GAME_PROCESSES=1" && npm start
```

`OWN_SITE` is the exact address in the browser's address bar, with `https://` and no path. Without it the server only answers
`localhost`. Requests that come through this address can't use the host's tools (`/api/shutdown`, `/api/servers`, `/places` and so on).

`GAME_PROCESSES=1` runs each game in a process of its own.

### Step 2: pass the domain on to it

Point `play.example.com` at the machine in your DNS, then use **one** of these.

**Caddy** (gets the HTTPS certificate by itself):

```
play.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

**nginx** (add your certificate lines):

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name play.example.com;
    # ssl_certificate     ...;
    # ssl_certificate_key ...;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host play.example.com;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
        proxy_buffering off;
    }
}
```

**Cloudflare Tunnel** (no open ports, works from home): in the Cloudflare dashboard, make a tunnel, install it on the machine, and add
the public hostname `play.example.com` with the service `http://localhost:8080`. Leave the "HTTP Host Header" setting empty.

Whichever you use, it must:

- serve **HTTPS**. The full client doesn't start without it;
- pass the **Host** header on unchanged;
- pass **WebSockets** on. The game itself runs over `wss://play.example.com/rna`;
- leave the `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers alone. The full client needs both.

Don't open port 8080 itself to the internet.

### Step 3: check it

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://play.example.com/lite/1818
```

```bash
curl -s -X POST -H "Origin: https://play.example.com" https://play.example.com/api/rna/token
```

The first prints `200`. The second prints a token. If it says `Loopback origin required` or `Open this server at http://localhost.`,
`OWN_SITE` and the address don't match, or the Host header was changed on the way.

Then open:

- `https://play.example.com/`: the home page, with accounts kept on your server;
- `https://play.example.com/lite/1818`: Crossroads in the Experimental client;
- `https://play.example.com/play/1818`: Crossroads in the full client.

Visitors who aren't signed in join as guests. To add games, see [HOST-IT-YOURSELF.md, part 2](HOST-IT-YOURSELF.md#2-add-games).

## 4. Inside a page

With way 3 running, put the Experimental client in an `<iframe>`:

```html
<div class="game">
  <iframe src="https://play.example.com/lite/1818" title="Crossroads"
          allow="autoplay; fullscreen; gamepad; clipboard-write"></iframe>
</div>

<style>
  .game { aspect-ratio: 16 / 9; width: 100%; }
  .game iframe { width: 100%; height: 100%; border: 0; }
</style>
```

It downloads and joins as soon as the frame loads. To wait for a click:

```html
<button id="play">Play</button>
<div class="game" id="game" hidden></div>

<script>
  document.getElementById("play").addEventListener("click", (event) => {
    const frame = document.createElement("iframe");
    frame.src = "https://play.example.com/lite/1818";
    frame.title = "Crossroads";
    frame.allow = "autoplay; fullscreen; gamepad; clipboard-write";
    document.getElementById("game").replaceChildren(frame);
    document.getElementById("game").hidden = false;
    event.currentTarget.hidden = true;
    frame.focus();
  });
</script>
```

Good to know:

- **Accounts.** The sign-in cookie only works in a frame on the same site: a page on `www.example.com` can frame
  `play.example.com` and players stay signed in. On an unrelated domain everyone plays as a guest.
- **Who may embed it.** By default, any site. To allow only yours, add this to the Caddy block:

  ```
  header Content-Security-Policy "frame-ancestors https://example.com https://www.example.com"
  ```

  or this inside nginx's `location`:

  ```nginx
  add_header Content-Security-Policy "frame-ancestors https://example.com https://www.example.com" always;
  ```
- **The full client.** Open `/play/<placeId>` in a tab. It needs shared memory, which browsers give a frame only when the page around
  it is isolated too, and that breaks most ads, embeds and outside images on that page.
- If your own page sends `Cross-Origin-Embedder-Policy`, the browser blocks the frame. Remove that header from the page.

## When something doesn't work

| What you see | Why |
| --- | --- |
| "Open this server at http://localhost." | `OWN_SITE` isn't set, or isn't the address in the address bar, or the proxy changed the Host header |
| "Couldn't connect to the game server." | The proxy doesn't pass WebSockets on |
| `/lite/app.js` gives 404 | Run `npm run build:experimental` |
| `WebClient.wasm` gives 404 | Run `npm run mirror` |
| "This browser can't run the game" | The full client needs a newer browser. The Experimental one doesn't |
| The full client stops at the start | The page isn't on HTTPS, or the proxy removed the two `Cross-Origin-` headers |
| The frame is empty | Look in the browser's console: a `frame-ancestors` or `X-Frame-Options` rule, or your page sends `Cross-Origin-Embedder-Policy` |
| Grey parts, no sounds | Download the game's assets: [HOST-IT-YOURSELF.md, part 2](HOST-IT-YOURSELF.md#2-add-games) |

## Before you publish it

This project isn't connected with Roblox. The full client's engine, the built-in textures and sounds, and most games belong to Roblox
or their makers. Only put up what you have the right to, and expect that you may be asked to take it down.
