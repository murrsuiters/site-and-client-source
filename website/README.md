# The public site (Cloudflare)

Reggie's Client is online at **https://reggies-client.com**
(`website/site.json`; www and the old workers.dev address redirect there). The site runs on Cloudflare and stays up while the
host's PC is off. Only the game servers run on the PC.

| Where | What |
| --- | --- |
| Worker `reggies-client` (`website/src`) | the portal API (accounts, outfits, catalog, friends, settings), Roblox's web APIs for the game client, asset delivery, the avatar scene for the editor's pictures, item imports from Roblox, the admin panel (`admin.js`) |
| Static assets of the Worker | the pages (`client/web/`, without the preview tool), the engine (`client/engine/webclient`, patched as `server.mjs` serves it). `WebClient.wasm` and the WebGPU shader pack are over 25 MiB and are stored in pieces under `/__big/`; the Worker joins them |
| D1 `reggies-client` | accounts, sessions, outfits, catalog names, the asset index, friends, presence (`website/src/db.js`); people's data encrypted (below) |
| R2 `reggies-client-files` | asset files (`blobs/<hash>`), item pictures (`thumbs/`), player pictures (`headshots/`), uploaded places (`places/<id>`) |
| KV `reggies-client-host` | where the host's PC is right now |
| The host's PC (`Host Online.bat`) | `server.mjs` behind a Cloudflare quick tunnel: joins (`/v1/join-game`, forwarded with the signed-in player and their outfit) and the game's WebSocket (`/rna`, `/api/rna/token`) |

## Hosting the games

Run **Host Online.bat** on the PC (`server/tools/host-online.mjs`). It:

1. starts `server.mjs` with `PUBLIC_ORIGIN` set to the site,
2. opens a Cloudflare quick tunnel (cloudflared is downloaded into `server/tools/bin`
   the first time); its `*.trycloudflare.com` address changes every time,
3. registers the tunnel with the site, along with the PC's games list and
   default avatar, again every 10 minutes and after a tunnel restart, and
   says it's offline when you close the window,
4. the first time, moves the PC's portal data (`data/`: accounts with their
   passwords, outfits, friends, catalog names, pictures) to the site, and
   every time sends the site any asset files it doesn't have yet
   (`website/tools/site-sync.mjs`).

The PC proves itself with `cloudflare-host-key.txt` (not in git; it came with
the download). The site keeps only `sha256("register:" + key)` as the Worker
secret `HOST_KEY_HASH`. Requests the site forwards carry `X-Reggie-Proxy`, a
token derived from the key, and `server.mjs` refuses anything that comes in
through Cloudflare without it. Calls from the PC to the site carry
`X-Reggie-Key`.

Accounts made on the site get ids from 100001. Accounts moved over from the
PC keep theirs (1001 and up) and their passwords (the same scrypt hashes).

## Encryption

The Worker encrypts what people put on the site before it reaches D1
(`website/src/crypto.js`), on top of Cloudflare's own disk encryption, so
the database as the dashboard, the API or an export shows it holds only
ciphertext:

- accounts (username, display name, password hash, created), outfits, the
  catalog's names, creators, descriptions and templates, the friends store,
  the host's games list and default outfit, and the names of players in a
  game: AES-256-GCM records (`v1:...`), each bound to its row
- usernames and session cookies: only a keyed hash (HMAC-SHA-256) is stored,
  for sign-in and "is this name taken"; a copy of the database can't be used
  to sign in
- not encrypted: account and item ids, the asset index (Roblox asset ids and
  file hashes, needed to serve the game's files), and the files in R2
  (asset files, item pictures, player pictures)

The key is the Worker secret `DATA_KEY`, derived from the host key:
`node website/tools/data-key.mjs <file>` writes it (keep
`cloudflare-host-key.txt` safe: it is the backup). Changing the host key
means encrypting the records again with the new data key. Data from before
encryption was encrypted in place on the first request after the change.

## Deploying a change

The site is deployed through the Cloudflare plugin (API) from a Claude Code
session, without wrangler credentials:

1. `node website/tools/build.mjs` writes `website/dist/cloudflare/`: `worker.js`
   (esbuild bundle of `website/src`, `nodejs_compat`), `files.tsv`,
   `manifest.b64` (the asset list), `headers.txt`.
2. A temporary relay Worker (`website/relay-worker.js`, bound to the KV
   namespace and, as `SITE`, to the site's Worker) carries `manifest.b64`,
   `worker.js`, `headers.txt` and the upload tokens between the build machine
   and the API session. It opens only for the host key (`X-Reggie-Key`,
   checked by the site), and is deleted after the deploy.
3. API: `POST /workers/scripts/reggies-client/assets-upload-session` with the
   manifest. Engine files' hashes are `sha256(SITE_VERSION, engine version,
   path, size)`; other files' hashes come from `manifest.b64`.
4. `node website/tools/upload.mjs <account> <jwt file> [<needed hashes>]`
   sends the files the session asks for, with the upload JWT.
5. API: `PUT /workers/scripts/reggies-client` with `worker.js`, the completion
   JWT (or `keep_assets: true` when no file changed), `_headers` (isolation
   headers), the bindings `ASSETS`, `HOST` (KV), `DB` (D1), `FILES` (R2), and
   `keep_bindings: ["secret_text"]` so the secrets `HOST_KEY_HASH`,
   `DATA_KEY`, `TURNSTILE_SITEKEY` and `TURNSTILE_SECRET` stay. `DATA_KEY` is set once through the secrets API, carried
   by the relay, never printed.

To test locally: `node website/tools/build.mjs --local`, then run
`wrangler dev` in `website/dist/cloudflare/local` (local D1, R2 and KV) and start
`server.mjs` with `PUBLIC_ORIGIN=http://127.0.0.1:8787`.

`wrangler dev` gets a data key of its own; the site's real `DATA_KEY` is
never written to a file.

## Admin panel

The Admin page and its API answer one account only: @reggie
(`ADMIN_USERNAME` in `website/src/accounts.js`), and only while it holds
the admin role. Any other account gets 403, whatever its role. The role is
given from the host's PC only, and only to that username:

    POST /__host/admin   X-Reggie-Key: <host key>   { "username": "...", "admin": true }

In the panel: the Roblox alt's `.ROBLOSECURITY` for downloads that need a
login (stored encrypted, never shown again; use an alt, never a main
account), badges and the verified mark, bans, one-time passwords, place
files with their players per server, and the log of every action.

Places: upload in the panel, or from the PC with
`node server/tools/places/add-place.mjs <file> --id <placeId> --site "<name>"`
(`--only` also hides the PC's other games on the Games page). A PC running
Host Online downloads the site's places and the assets its game servers
need when it starts.

## Profiles and search

Every account has a profile page (`#profile/<id or username>`): its avatar,
names and marks, an optional bio (300 characters) and age (16 to 29), what it
wears, whether it is in a game, and its friends when the account shows
them ("Show my friends list on my profile" in Settings; on until turned
off). Friends are added from a profile or from the search results: the
Friends page has no add box. The search (`#search/<words>`) finds people
through `GET /api/search?q=` (usernames are stored encrypted, so the Worker
reads every account, kept for 30 seconds) and games and catalog items in
the page, from the lists it already has. `website/src/profiles.js`; the
rules are shared with the PC's own portal (`server/gameserver/profile-rules.mjs`).

## The game servers' files

A host's first run gets the files its game servers read (union geometry,
models, clothing, accessories: what `GET /__host/index` lists) as a pack
of 16 MB parts, not one by one, each download on a new connection: one
home network stopped answering
after about 420 quick requests in a row, and later stopped delivering
on a reused connection. `node website/tools/server-pack.mjs`
builds the pack from this PC's `assets/` and uploads it (`/__host/blob`,
then `POST /__host/pack`); run it again after many new items were added.
Files added after the pack still come one by one. There is no pack while
the site has no big game (NepGame's was removed with it, 2026-12-03); build
one for the next big place.

## Measuring a place before importing it

`POST /__host/measure { ids }` (host key, up to 200 ids per call) asks
Roblox, with the panel's login cookie, for each asset's file and returns
its type, size, content hash, whether the site has it already, and the ids
a model refers to. Nothing is stored. Images, meshes and sounds are sized
with a one-byte ranged GET (the CDN gives no size for HEAD); models are
fetched and read. Measured 2026-12-03: GOATED(ECH) V1.2 1,254 MB in 4,170
files, OHIO condo 1,521 MB in 8,093 files (before the extra mesh and image
formats the engine also asks for; NepGame's nearly doubled with those).

## Taking a game's files off the site

`POST /__host/purge { ids, dryRun, place?, dropPack? }` (host key) removes
asset ids: their rows, and each R2 file no remaining asset refers to.
Catalog items, every saved outfit's items and what those use always stay.
`place` also deletes `places/<id>` and hides that game; `dropPack` drops
the server pack. Removed ids go in `assets_removed`, so a host PC that
still has them doesn't upload them again (an import from Roblox takes an
id off that list). Send a few thousand ids per call, `dryRun: true` first.
NepGame (place 9000010) went this way on 2026-12-03: 13,110 ids, 29,488
files, 9.4 GB; the bucket kept 938 files (118 MB). The list was every id
the place refers to, following models, minus what other games, the default
avatar, the R6 rig and animations and the default player scripts use.

## Sign-in check

Sign-up and sign-in need a Cloudflare Turnstile token when the Worker has
the secrets `TURNSTILE_SITEKEY` and `TURNSTILE_SECRET` (widget "Reggie's
Client sign-in", for reggies-client.com and the workers.dev address).
Deleting those two secrets turns the check off. The portal page is served
without the engine's isolation headers because Turnstile can't load on a
page with `Cross-Origin-Embedder-Policy`; the play page keeps them.

## Age checks for 18+ games

Games marked 18+ in the admin panel (Places: "Mark 18+", for uploaded
places and the host PC's own games) are for verified adults only. An
account is verified once Stripe Identity has checked a photo ID (driving
licence, ID card or passport) against a live selfie and the birth date on
it is at least 18 years ago. The site stores only that it passed, when,
and Stripe's session id, inside the encrypted account record; the ID, the
photos and the birth date stay with Stripe. `website/src/age.js`.

What the mark does:

- the Games page lists the game only to verified adults;
- the site refuses the join for everyone else (and for guests);
- the host's PC refuses it too unless the site vouches for that account
  and that place, and never lets LAN or local joins into it
  (`server/gameserver/adult-places.mjs`; the list is `places/adult.json`, sent by
  the site whenever it changes);
- the play page says why instead of loading the engine;
- marking a game 18+ takes players who aren't verified out of it, and
  "Revoke 18+" on an account takes it out of any 18+ game.

An 18+ game's **files** are gated too. The site knows which assets each
game uses (the PC tells it once per game, below). An asset's files go only
to verified adults and to the host's PC (its key) while the asset belongs
to a game marked 18+ and to no open game; ids the site uses itself (catalog
items, saved outfits) and files open assets share stay open. This follows
the 18+ switch: marking a game 18+ closes its assets, taking the mark off
(say Crossroads was marked by mistake) opens them again, within a minute.

    node server/tools/places/place-assets.mjs <place.rbxl | placeId>              (says what it would do)
    node server/tools/places/place-assets.mjs <placeId> --apply                   (tells the site the game's assets)
    node server/tools/places/place-assets.mjs <placeId> --apply --adult --upload  (marks it 18+, then puts its assets up)

`--upload` sends only that game's assets, never the rest of `assets/`, and
only after the site knows they are 18+ (the list first, then the files).
Ids an earlier purge took off the site come back when a game registers
them. An 18+ place file can also be uploaded as 18+ from the start: tick
"18+" in Admin → Places, or `add-place.mjs ... --site "<name>" --adult`.

Accounts start unverified. The panel can take the mark away, not give it.
A check showing an age under 18 closes 18+ games for that account for 30
days; an account can start 5 checks a day (Stripe charges per check).

Setting it up (once, in Stripe's dashboard):

1. Activate Identity (Stripe asks about the business first).
2. Create a **restricted key** (Developers, API keys) with: Identity
   verification sessions and reports: Write; Identity verification
   results: Read; Recent detailed verification results: Read. Stripe gives
   the birth date only to such a key, and only for 48 hours after a check,
   so the normal secret key (`sk_...`) is refused by the panel.
3. Add a webhook endpoint `https://reggies-client.com/api/age/webhook`
   with the events `identity.verification_session.verified`,
   `.requires_input`, `.processing` and `.canceled`; copy its signing
   secret (`whsec_...`).
4. Admin panel, Age checks: paste the key and the signing secret. They are
   checked with Stripe, stored encrypted, and never shown again (the panel
   says only "Live keys" or "Test keys"). Instead of the panel, the Worker
   secrets `STRIPE_KEY` and `STRIPE_WEBHOOK_SECRET` work too.

Test keys (`rk_test_...`) run Stripe's test mode: no real check happens, so
use them only to try the flow. `STRIPE_API_BASE` (a Worker variable, local
tests only) points the site at a fake Stripe.
