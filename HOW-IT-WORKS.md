# How Reggie's Client works and how it was made

This describes the whole client: what it is made of, what happens from pressing Play to walking around, how the engine's
WASM was patched (every byte), how the parts Roblox doesn't document were worked out, and how the from-scratch
Experimental client replaced most of it.

**Where the facts come from.** The code and notes in the repository `murrsuiters/rblx-wasm-private-server`, at commit
`d8b675e7` (2026-12-29). File paths below are in that repository; this one doesn't contain the source. Things that were never
tested, or that are still unknown, are marked as such.

## Contents

1. [The short version](#1-the-short-version)
2. [Timeline: how it was made](#2-timeline-how-it-was-made)
3. [Step 1: getting the engine](#3-step-1-getting-the-engine)
4. [Step 2: hosting it locally](#4-step-2-hosting-it-locally)
5. [Step 3: patching the WASM](#5-step-3-patching-the-wasm)
6. [Step 4: patching the engine's JavaScript](#6-step-4-patching-the-engines-javascript)
7. [Step 5: the join](#7-step-5-the-join)
8. [Step 6: the transport (WebTransport over a WebSocket)](#8-step-6-the-transport)
9. [Step 7: the game protocol and sending the world](#9-step-7-the-game-protocol)
10. [Step 8: running scripts on the client](#10-step-8-running-scripts-on-the-client)
11. [Step 9: movement and physics](#11-step-9-movement-and-physics)
12. [Step 10: the game server](#12-step-10-the-game-server)
13. [How the unknown parts were found](#13-how-the-unknown-parts-were-found)
14. [The Experimental client](#14-the-experimental-client)
15. [The native Windows player](#15-the-native-windows-player)
16. [The website](#16-the-website)
17. [Building, running, testing, deploying](#17-building-running-testing-deploying)
18. [What didn't work](#18-what-didnt-work)
19. [Limits and unknowns](#19-limits-and-unknowns)
20. [Moving to another engine build](#20-moving-to-another-engine-build)
21. [File map](#21-file-map)

---

## 1. The short version

Roblox has a web version of its player: about 102 MB of WebAssembly plus JavaScript. Reggie's Client hosts one fixed build of it, makes
it believe our site is Roblox, and answers everything it asks with our own servers. There are three clients:

| Client | Address | What it is |
| --- | --- | --- |
| **Full client** | `/play/<place>` | Roblox's own engine (`WebClient.wasm`), lightly patched, talking to our game server |
| **Experimental client** (first called "Lite") | `/lite/<place>` | Written from scratch in JavaScript, with three.js for drawing and our own WASM build of Luau. **The site's default since 2026-12-26** |
| **Native player** | Windows program | The same `WebClient.wasm` translated to C and compiled to an .exe, without a browser |

All three speak the same protocol to the same game servers:

```
 Browser / Windows app                Cloudflare                      Host PC
┌──────────────────────┐   HTTPS   ┌──────────────────┐   tunnel   ┌───────────────────────────┐
│ page + client        │──────────▶│ Worker           │───────────▶│ server.mjs (main process) │
│                      │           │ accounts, assets │            │   ├─ game server (Rust)   │
│ wt-polyfill / net.js │◀─────────▶│ passes /rna on   │◀──────────▶│   └─ game server (Node)   │
└──────────────────────┘ WebSocket └──────────────────┘            └───────────────────────────┘
```

The important surprise: **the WASM itself is barely patched.** Of 102,268,042 bytes, the live site changes 21, in one string.
Everything else was done around the engine: giving it the answers it expects, in the formats it expects.

## 2. Timeline: how it was made

828 commits between 2026-11-30 and 2026-12-29, 821 of them signed by Claude Code, working from the owner's instructions.

| When | What |
| --- | --- |
| Before 11-30 | A local host for the mirrored engine; the join and transport got as far as the client asking for the game's data |
| 11-30 | 12 services and a proper R6 rig are sent. **First LocalScript runs on the client.** Server scripts run in an embedded Luau. Live property updates decoded |
| 12-01 | Bytecode trailer understood, so scripts of any size run. Roblox's PlayerModule installed. Physics decoded both ways. Remotes, tools, respawn, DataStores, multiplayer. First real game (Mansion Tycoon) |
| 12-02 | Avatars, animations, chat, materials on WebGPU, Roblox's own top bar and menu, accounts and the portal, LAN play |
| 12-03 | The public site on Cloudflare, encrypted database, one process per game server |
| 12-04 to 12-05 | Terrain, 18+ checks, much lower server memory. The game server rewritten in Rust and compared byte for byte with the Node one. Growable WASM memory |
| 12-06 to 12-17 | Hardening, name tags, phone support, occlusion culling, sign-in with Discord, automatic rejoin |
| 12-18 to 12-21 | The native Windows player. An engine upgrade was tried and parked |
| 12-22 | The from-scratch client: first version in the morning, running the games' own scripts and menus the same day |
| 12-24 to 12-28 | Its lighting, physics, menus, Low Graphics and three.js build. It became the default on 12-26 |

`CHECKLIST.md` is the working log and has the evidence behind most claims here.

## 3. Step 1: getting the engine

The project is pinned to one build and never follows Roblox's newest:

| | |
| --- | --- |
| Build | `version-1ef59424f70d4932` |
| Client version | 0.748.0.7481526 |
| `WebClient.wasm` | 102,268,042 bytes |
| SHA-256 | `be370a4446dcfce62635f7e6d271526b15e2099507fb7250b2d3360eacd4a61f` |

Pinning matters because class numbers, property numbers and patch positions all belong to one build.

`npm run mirror` (`mirror.mjs`) puts the files in `vendor/webclient/`:

1. It joins the three WASM parts in `vendor/webclient-wasm-parts/` (GitHub refuses files over 100 MB) and checks the hash.
2. Anything missing comes from the build archive (`setup-rbxcdn/webclient-archive` on GitHub; Roblox deletes old builds).
3. Anything still missing comes from Roblox's CDN.

The pieces that matter:

| File | Job |
| --- | --- |
| `WasmLoader.js` | Roblox's loader page script |
| `WasmPlayer.js` | Starts the engine: settings, memory, canvas, renderer |
| `WebClient.js` | Emscripten "glue": what the WASM calls to reach the browser |
| `WebClient.wasm` | The engine |
| `WebClient.fsindex.txt` | List of the engine's content files with their sizes |
| `content/`, `ExtraContent/`, `PlatformContent/`, `shaders/` | Fonts, textures, built-in UI models, shader packs |

## 4. Step 2: hosting it locally

`server.mjs` serves the engine and stands in for Roblox's web APIs.

1. **Isolation headers.** The engine uses threads on shared memory, which browsers allow only with
   `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy`.
2. **A made-up domain.** The engine's URL code expects a site with subdomains; plain `localhost` broke it. `public/boot.js`
   sets the base URL to `www.localclient.test`. That domain is never looked up.
3. **Rewriting requests.** `public/local-urls.js` wraps `fetch` and `XMLHttpRequest`. `https://<anything>.localclient.test/path`
   becomes `/path` on our own site. It also:
   - sends the settings request (`clientsettingscdn.roblox.com`) to our saved copy, `/api/settings/WebClientApp`;
   - sends `tr.rbxcdn.com` pictures to `/tr/`;
   - answers telemetry inside the page, so it never goes out.
4. **Reaching the worker threads.** The engine runs in several workers, each loading `WebClient.js`. A change made only on the page
   would miss them. So the server puts our two files in front of the engine's own when it serves it (`serveEngineJs`):

   ```js
   const body = localUrls + "\n" + wtPolyfill + "\n" + webClientJs;
   ```

5. **Starting it.** `boot.js` sets two objects that Roblox's scripts already look for, then loads `WasmLoader.js`:

   ```js
   window.robloxWasmHostConfig = {
     server: "prod", useCdnBinary: false, workerStubUrl: "/stub.js", canStoreTelemetry: false
   };
   window.__wasmDevSettings = {
     baseUrl: "www.localclient.test",
     authCookie: "local-session",          // a placeholder, not a Roblox cookie
     getFlagOverrides: () => ({ /* engine flags to change */ })
   };
   ```

   `useCdnBinary: false` makes it load our copy of the WASM. `getFlagOverrides` is the clean way to change engine behaviour
   without patching: memory size, graphics level, texture budget, WebGL or WebGPU, logging.
6. **Settings.** `vendor/client-settings/` holds a saved copy of the flags, so every run is the same. `?liveSettings=1` uses Roblox's
   live ones. Useful test switches: `?renderer=webgl`, `?flags=Name=Value`, `?flog=Channel,Channel`.
7. **Keeping the download.** `boot.js` keeps `WebClient.wasm` and the shader packs in the browser's Cache Storage and asks only for the
   headers next time (compares ETags).

## 5. Step 3: patching the WASM

Code: `gameserver/engine-patch.mjs`. Used by `server.mjs` (as it streams the file) and by `tools/cloudflare/build.mjs` (for
the site). The file on disk is never changed.

### How the patching works

- Both patches are **same-length data edits**. No code or instruction changes and nothing moves, so the module stays valid without
  rebuilding it.
- Each place is found by searching for a **byte pattern**, not a fixed position. If the pattern isn't there exactly once,
  the patch is skipped and logged. Another build therefore can't be damaged by accident.
- The file is searched in 1 MB pieces (`patchRanges`), with an overlap so a pattern across two pieces is still found. The result is a
  short list of `{ at, bytes }`, and the server puts those bytes in while streaming the file. Reading the whole file left the
  server 36 MB larger.

### Patch 1: trusted domain (on by default)

**The problem.** The engine only lets Luau code (game scripts and Roblox's own UI scripts: friends, groups, product info) call web
hosts on a built-in list. Others fail with `Trust check failed` before any request is sent. Our host is
`www.localclient.test`, which isn't on it.

**The list.** It is built in WASM function 138059: `roblox.com`, `robloxlabs.com`, `robloxapp.vnggames.com`, `roblox.vn`,
`roblox.qq.com` and more, each including its subdomains.

**The fix.** Replace the entry we never need, Roblox's Vietnam partner. The linker stored that entry as the tail of a longer string, so
the pattern to find is:

```
\0 www.robloxapp.vnggames.com \0
       ^ the trusted-domain entry points here
```

The entry is filled with zeros and `localclient.test` is written at its start. It is shorter, so the rest stays zero:

| | File offset | Bytes |
| --- | --- | --- |
| Before | `0x5A62766` | `www.robloxapp.vnggames.com` |
| After | `0x5A62766` | `www.localclient.test` + 6 zero bytes |

The bytes that really differ (checked against the pinned file; the `o` at `0x5A6276B` is the same in both):

| File offset | Old | New |
| --- | --- | --- |
| `0x5A6276A` (1 byte) | `72` | `6c` |
| `0x5A6276C` (20 bytes) | `626c6f786170702e766e6767616d65732e636f6d` | `63616c636c69656e742e74657374000000000000` |

**Result:** `localclient.test` and all its subdomains are trusted. `TRUST_DOMAIN_PATCH=0` turns it off.

### Patch 2: "bytecode table" (off, kept for the record)

**The idea.** Launchers for older-Roblox revivals change one byte in the Windows client and say scripts are otherwise refused with
`bytecode corrupted`. The same 12 bytes occur exactly once in our WASM, at file offset `0x5E549E1` (memory address `0x536930`):

```
before: 09 09 01 00 02 05 02 00 05 02 00 00
after:  09 09 01 00 02 05 02 00 05 09 00 00      (0x5E549EA: 02 -> 09)
```

**Result:** it did nothing for us. The real cause was a missing trailer ([section 10](#10-step-8-running-scripts-on-the-client)). It
sits between flag definitions and its real purpose is still unknown. It only runs with `PATCH_BYTECODE_TABLE=1`, and the site
doesn't use it.

### Redo it by hand

This stand-alone script does patch 1 and checks both ends:

<!-- patch-script -->
```js
// node patch-wasm.mjs WebClient.wasm WebClient.patched.wasm
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const [, , input, output] = process.argv;
const sha = (b) => createHash("sha256").update(b).digest("hex");
const data = readFileSync(input);
if (sha(data) !== "be370a4446dcfce62635f7e6d271526b15e2099507fb7250b2d3360eacd4a61f")
  throw new Error("not the pinned build");

const pattern = Buffer.from("\0www.robloxapp.vnggames.com\0", "latin1");
const at = data.indexOf(pattern);
if (at < 0 || data.indexOf(pattern, at + 1) >= 0) throw new Error("pattern not found exactly once");

const entry = at + 1 + "www.".length;                 // where the trusted-domain entry points
data.fill(0, entry, at + pattern.length - 1);         // clear the old name
data.write("localclient.test", entry, "latin1");      // write ours

if (!WebAssembly.validate(data)) console.warn("this Node.js can't validate the module (needs its newer WASM features)");
writeFileSync(output, data);
console.log("patched at 0x" + entry.toString(16), sha(data));
```

SHA-256 of the patched file: `87fe4ed2ab0dbc89496df763fdefe764bcfa1bf443d805adb819ad30e09396ed`. The site's own build
(`tools/cloudflare/build.mjs`) gives the same file, so this can be used to check a copy.

### What was deliberately not patched

- **The role check for default scripts.** The client doesn't install PlayerModule itself. The first idea was to patch that; in fact
  Roblox's *server* does that job, so ours does too.
- **The bytecode loader.** Our server sends bytecode in the form the loader accepts.
- **Movement.** An early test moved the character and camera from JavaScript. It was replaced by the engine's own controls once
  scripts and ownership worked.

## 6. Step 4: patching the engine's JavaScript

### WasmPlayer.js (`gameserver/webclient-patch.mjs`)

Plain text replacements while serving:

| Change | Why |
| --- | --- |
| `location.replace("about:blank")` → `"/#games"` | Leaving a game returns to the site |
| The phone check also matches iPhone, iPad and "Macintosh with touch" | iPads and iPhones got the desktop version, without touch controls |
| The pixel ratio is multiplied by `window.__reggieScale` | The picture can get smaller while playing when frames are slow |
| `window.__reggieResize` | Makes the engine take the new size at the next frame |
| `WebAssembly.Memory` starts at 512 MB instead of its maximum; the maximum is passed on as `wasmMemoryMax` | See below |

The memory changes must match exactly once or the server stops with "is this another build?".

### Growable memory (`tools/webclient/growable-heap.mjs`)

**The problem.** The web client takes its full memory (up to 2 GB) at the start, and Windows counts all of it as used. The glue's function for
growing memory was one that always fails:

```js
function Hs(e){e>>>=0;var r=W.length;return!1}     // emscripten_resize_heap, as shipped
```

But the WASM's own memory import allows 256 MB to 4 GB, shared. So only the JavaScript stood in the way, and **no WASM bytes had to
change**.

**The fix**, written once to `vendor/webclient/WebClient.growable.js`:

1. **Pass the cap along.** A new variable `Hmax` gets `wasmMemoryMax`, and goes to each worker in its load message.
2. **Report the cap as the heap's maximum**, so the engine makes the same memory decisions as before.
3. **Really grow.** The new function asks for 20% more, or the request plus 96 MB, whichever is smaller (never less than the
   request), rounded to 64 KB pages. If the browser refuses it tries with 10%, then 5%.
4. **Refresh the views.** The glue reads memory through typed arrays (`HEAPU8` and others) whose length is fixed when they are made. If
   one thread grows memory, the other threads' arrays are too short. So every use is wrapped:

   ```js
   W[x]          // before
   (Gh(),W)[x]   // after: Gh rebuilds the arrays if the memory has grown
   function Gh(){ if (De && (!W || W.length !== De.buffer.byteLength)) mn() }
   ```

The code is minified and reuses short names like `W` for local variables, so search and replace would break it. The tool parses the
file with **acorn**, follows which names are in scope, and changes only uses of the real arrays: 532 places.

**Result**, in the largest game: memory went from 512 MB to 899 MB and stayed there, where before the whole block counted.
`GROWABLE_HEAP=0` serves the original.

### Other fixes from outside

- `wt-polyfill.js` also makes the engine's fullscreen take the whole page, not only the canvas; otherwise text entry disappeared.
- `boot.js` watches the engine's log: it rejoins after a server restart, and switches to WebGL when WebGPU can't start.
- iPhones use WebGL (Safari's WebGPU refused the engine's commands) and at most 1.25 GB, because Safari ended the page at about
  1.86 GB.
- `integrity.js`, `boot.js` and `topbar.js` each check that the browser's WebAssembly functions haven't been replaced and report it. This
  only flags; it can't stop a changed client ([section 19](#19-limits-and-unknowns)).

## 7. Step 5: the join

1. The page opens with a place id. The engine sends `POST /v1/join-game` with `placeId` and `gameJoinAttemptId`.
2. The server checks who the player is, picks or starts a game server, and makes a one-time ticket.
3. It answers with status 2 and a `joinScript` (`gameserver/join.mjs`).

The field names came from the text inside the WASM, near `NetStackConfig`, `ServerConnections` and `MachineAddress`. What had to be
exactly right:

| Field | Requirement |
| --- | --- |
| `GameId` | A **string** job id, separate from the numeric `UniverseId` |
| `NetStackPort`, `NetStackTokenValue` | At the top level |
| `NetStackConfig` | **URL-encoded JSON**: `{"port":…,"caps":"1a0ddbc750f3189e","certHashes":[]}` |
| `UserId`, `UserName`, `DisplayName` | Must match the Player object sent later, or: `Received unexpected player instance!` |
| `GameChatType: "Enabled"` | Without it the chat window never opens |

`caps` was the decisive one for movement: with it the client uses the same transport mode as on Roblox. With our first plain JSON form it
fell back to another mode.

## 8. Step 6: the transport

The web client doesn't use RakNet like the desktop client. It uses **WebTransport** (HTTP/3), which Roblox calls RNA. Running HTTP/3
locally is a lot of work, so `public/wt-polyfill.js` replaces `globalThis.WebTransport` with an object that behaves the
same but uses a **WebSocket**.

1. The engine calls `new WebTransport(url)`. Ours keeps the port from that URL, which says which game server to use.
2. It fetches a one-time token from `POST /api/rna/token` and opens `/rna?token=…&port=…`.
3. Everything is packed in binary frames. Numbers are little-endian:

| Type | Name | Content |
| --- | --- | --- |
| `01` | OPEN | u32 stream id |
| `02` | DATA | u32 stream id, bytes |
| `03` | FIN | u32 stream id |
| `04` | RESET | u32 stream id, u32 code |
| `05` | DATAGRAM | bytes |
| `06` | CLOSE | u16 code, reason as text |
| `07` | OPEN_ACK | u32 stream id |

Client streams are numbered 0, 4, 8…, server streams 3, 7, 11…. `getStats()` gives fixed, good network values, because the
engine skips its statistics without it.

**The cost of this shortcut:** datagrams should be allowed to get lost, but a WebSocket delivers everything in order. One lost packet
delays all that follow.

On the server, `gameserver/rna.mjs` unpacks the frames; in Rust it is `native/net`.

### Control streams and lanes

Before the game data, both sides agree on numbered "lanes" for datagrams (`gameserver/rna-control.mjs`):

- The client opens streams that begin with `06 01 04 "ctrl"` and `06 01 00 "ctrl"`.
- It sends `02 <class> <u32 kind> <u32 its id>`, big-endian. The server answers with its own id (class 4: client id + 3).

So a datagram's first byte is a **lane number, not a fixed type**. Assuming fixed types was an early mistake.

## 9. Step 7: the game protocol

### Records and handshake

A game stream starts with `06 01 04 00 00 00 01`. Each packet then has a 4-byte big-endian prefix: `0x80000000 + length`.

| Direction | Packet | Meaning |
| --- | --- | --- |
| Client → server | `90` | Protocol sync |
| | `92` | Place id check |
| | `8A` | Ticket: user id (zigzag varint), length, ticket |
| | `8F` | Preferred spawn |
| Server → client | `97` | **Schema**: every class, property and event, zstd |
| | `81` | **Globals**: settings, the client's peer id, the services |
| | `F1` + `8D` | **Objects**, in batches of 128 |
| | `8D` packets | Terrain voxels, 16 × 16 × 16 cells each |
| | `F1` + `72` | "Complete" tags 12 and 13; the loading screen ends |

### The schema

The schema lists classes in order, with each property's name and type number. It is saved in
`gameserver/schema/version-1ef59424f70d4932.bin` (633 classes). Class numbers are positions in this list, so they belong to it:
Roblox's live servers had 651 classes, and 590 of the shared ones had another number.

### Globals (`81`)

```
81 | 7 settings bytes (00 01 00 00 00 00 00) | u8 the client's peer id = 5 | u32 0 | u8 number of services
   | per service: reference | u16 class id | 01 01
```

The meaning of the two last bytes per service is still unconfirmed.

### An object

```
reference (u8 peer = 1, u32 id) | u16 class id | per property: u8 number, value | FF | reference of the parent
```

A batch is `F1 8D | u32 count | u32 packed size | u32 size | zstd(records, then shared strings) | 00`.

### Value types

| Type | Value | Bytes |
| --- | --- | --- |
| 2, 8 | string, binary string | varint length, bytes |
| 7 | enum | varint |
| 9 | bool | 1 byte |
| 10, 44 | integers | zigzag varint |
| 11, 12 | float, double | 4, 8 bytes |
| 13, 14 | UDim, UDim2 | f32 + i32 each |
| 19, 20 | Color3, Color3uint8 | 3 × f32, 3 bytes |
| 21, 22 | Vector2, Vector3 | f32 each |
| 27 | CFrame | position 3 × f32, then a 7-byte rotation (quaternion without its largest part, 15 bits each) |
| 28 | object reference | `00` for none, or peer + u32 id |
| 34 | network owner | varint peer id |
| 35, 37, 38 | NumberSequence, NumberRange, ColorSequence | f32 values, the sequences with a u32 count |
| 41 | PhysicalProperties | flag, then 5 × f32 |
| 46, 47 | shared string, script source | 16-byte key ([section 10](#10-step-8-running-scripts-on-the-client)) |
| 54 | Font | u16 weight, u8 style, two strings |
| 61 | Content (asset address) | `01`, string |

### Changes after the join

| Item | Meaning | Layout |
| --- | --- | --- |
| `8D` | Create or move | The same as at the join. A known id with another parent is a move |
| `93` | Property change | reference, u16 **global** property number, `00`, value |
| `75` | Delete | u32 1, reference |
| `19` | Event (RemoteEvents and more) | reference, u16 global event number, values |
| `83` | Attribute | reference, name, length, type + value |

The global property number counts all properties of all classes in schema order. `gameserver/live-replication.mjs` sends changes about 30
times a second and slows down for a client that can't keep up; one batch of 157,000 objects used to disconnect it.

## 10. Step 8: running scripts on the client

This was the first big blocker. Roblox's servers send clients compiled **Luau bytecode**, never source. The client ignores a
script without it, so no controls, no camera and no game code ran. Code: `gameserver/script-codec.mjs`.

### Step by step

**1. Compile.** `tools/rbxcompile` is the open-source Luau compiler with a small patch. The client accepts bytecode versions 3 to 14.

**2. Encode the opcodes.** Roblox multiplies each instruction's opcode by 227:

```c
word = (word & ~0xffu) | uint8_t(op * 227);      // luau-opcode-encoding.patch
```

Multiplying by 203 undoes it, since 227 × 203 = 1 modulo 256.

**3. Add the 24-byte trailer** when the bytecode is 256 bytes or longer:

| Bytes | Content |
| --- | --- |
| 0–3 | `V xor 0x74171870` |
| 4–15 | not checked; we send zeros |
| 16–19 | `V` |
| 20–23 | `V xor 0x757DDC42` |

`V` can be any 32-bit number. We use the XXH32 of the bytecode. It is neither a signature nor a checksum.

**4. Wrap it in "RSB1":**

```
plain = "RSB1" | u32 bytecode size | zstd(bytecode)
key   = XXH32(plain, seed 42), as 4 little-endian bytes
out[i] = plain[i] xor (key[i % 4] + i * 41)
```

**5. Make the key.** BLAKE2b with a 16-byte result, over the wrapped content.

**6. Send it.** The script's `Source` property (type 47) holds only that key. The content follows the objects in the same batch:

```
key[16] | 00 | varint length | content
```

Sending the same content twice disconnects the client (`duplicate entry`, error 260), so the server remembers what each player has.

**7. Never send server scripts.** Only LocalScripts, ModuleScripts and scripts with RunContext Client get a `Source`.

### How it was found

1. A LocalScript without source produced an error from the client's script system, so it did try to run it.
2. Putting source text in the property failed with `Invalid property id`, whatever the layout. The property had to be something else.
3. Reading the WASM: function 10243 decodes properties, and its case 47 calls 9649, which reads **16 bytes**. Function 9627 reads the
   dictionary with the contents.
4. Trying hashes: MD5, SHA-1, SHA-256, BLAKE3 and XXH128 gave `Invalid shared string data`. BLAKE2b-128 was accepted.
5. With normal opcodes the script ran as nonsense (`attempt to perform arithmetic (sub) on nil`). With ×227, `probe-ok` was printed.
6. **The 280-byte wall.** Anything of 280 bytes or more failed with `bytecode corrupted`. 279 bytes worked, 280 didn't, whatever was in
   them. Compression, debug info, flags and patch 2 made no difference.
7. For a day, client scripts were written to fit in 256 bytes each, with a small stand-in for walking, camera and animation.
8. A recording of a real session had 66 scripts. All 57 large ones ended in 24 extra bytes; the 9 small ones didn't. So the loader
   takes off the last 24 bytes from 280 up, and it had been eating the end of our bytecode.
9. Changing one byte at a time showed only bytes 0–3 and 16–23 are checked. In 52 samples, `head xor u32@16` and
   `head xor u32@20` were always the same: those are the two constants.

### The default scripts

Roblox's server also places PlayerModule (controls and camera). Ours does the same with the scripts of exactly this client version,
from the public Roblox-Client-Tracker (`vendor/playerscripts/0.748.0.7481526/`, 43 files). The client copies them to the player and
walking works as on Roblox.

## 11. Step 9: movement and physics

The client simulates its own character. The server says who owns what, and passes positions on.

### Getting the client to send its position

It walked, but sent nothing. The cause took dozens of runs to find: **the peer id**. We gave the client number 1, which is
also the server's number on its own objects. Roblox gives 5. With peer 5 in the globals, and the character's
`NetworkOwnerV3` set to 5, it starts sending.

### The packets

Code: `gameserver/physics.mjs`. Everything was checked by holding the character at known positions and comparing.

- **Datagram:** lane, sequence number, length, data. Numbers from 64 up take two bytes with the flag `0x40`. Big packets are split.
- **Client → server is item `1B`;** the client refuses that item from a server. **Server → client is item `A1`.**
- **A record:** flags, joint angles, a section byte, position, then rotation, speed and spin if present, and the part it stands on.
  When there is such a part, the position is relative to it.

| Value | Encoding |
| --- | --- |
| Position | A byte with the range (a power of two) and the signs, then 10, 16 or 21 bits per axis by distance |
| Rotation | 6 bytes: a quaternion without its largest component (15, 16 and 15 bits, 2 bits for which one is missing) |
| Speed, spin | 5 bytes: a range and 12 bits per axis |
| Joint angle | 10 bits, in units of π/1024 |

The rotation was first read as whole 16-bit numbers. Small angles were right, but other players sometimes turned upside down. The top bits
belong to the middle component; that was fixed on 12-05.

### Other players

`gameserver/movement-relay.mjs` sends each player the others' positions every 50 ms when they are near (120 studs), four times
slower to 400 studs and ten times slower beyond. Limbs go as `ReplicateCurrentAngle6D` on the joints.

### Touches

`Touched` runs on the server: `gameserver/touch.mjs` moves the character's copy and tests its boxes against parts that listen.
There is no full physics engine on the server; loose parts are simulated by one player's client.

## 12. Step 10: the game server

A place file is read, its scripts run, and changes are sent to the players.

**The Node.js version** (`gameserver/`) came first and does everything:

- `place-source.mjs`, `rbx-binary.mjs` read `.rbxl` and `.rbxlx`.
- `server-runtime.mjs` holds the objects. `tools/luau-host` is a C++ program with the Luau VM that runs the scripts and
  asks Node for everything about objects. `prelude.luau` builds Roblox's types on top.
- `remotes.mjs` (RemoteEvents), `attributes.mjs`, `unions.mjs`, `terrain.mjs`, `asset-store.mjs`, and more.
- `server-pool.mjs` gives every game server its own process, so a busy one doesn't slow the others.

**The Rust version** (`native/`, program `reggie-game`) does the same with far less memory:

| Crate | Job |
| --- | --- |
| `place` | Reads place files |
| `model` | The objects, copied only when changed |
| `replication` | Join packets and live changes |
| `net` | Transport, protocol and physics formats |
| `scripts` | Luau in the same process |
| `game-server` | The program itself |

It was built by comparison: both servers got the same input and their output had to be **identical**. Among the checks were 40,611 encoded
values, 1,105 recorded sessions and 3,482 files, with 0 differences. For the largest place: 50 MB instead of 219 MB, and ready in
2.4 s instead of 13.9 s.

Host Online uses Rust for the two big places and Node for the rest. If the Rust server fails, that place falls back to Node.

## 13. How the unknown parts were found

| Method | Tool | What it gave |
| --- | --- | --- |
| **Text in the WASM** | string search | Join field names, error messages, hints like `Assigned peer id` |
| **The engine's own logs** | `?flog=…` | Where a join stops |
| **Reading WASM functions** | disassembly, `tools/wasm-trace.mjs` (breakpoints and stack traces through Chrome's debugger) | Which function reads what |
| **Trial packets** | `tools/item-probe.sh`, `prop-probe.sh` | Sending one item and reading the error it causes. Item numbers `60`–`A0` were swept this way |
| **Copying the client** | `LOG_CLIENT_PACKETS=1` | The client sends `93` items too; its own bytes showed the layout |
| **Recording a real session** | `tools/capture/roblox-capture.user.js` | The trailer, peer id 5, `NetStackConfig`, delete, attributes, events |
| **Known answers** | `tools/client-scripts/*-probe` | Positions and angles set by a script, compared with the bytes |
| **Comparing with Roblox** | `tools/testplace.mjs` | A test place ran on real Roblox and here; its printed lines were compared |

The binary has no function names, so numbers are used. They are only valid for this build:

| Function | Job |
| --- | --- |
| 10005 | Reads packets |
| 10243 → 9649 | Reads a property; type 47 |
| 9627 | Reads shared strings |
| 9419 | Reads a property change (`93`) |
| 9521, 10017, 9520 | Terrain packet, its zstd, its chunks |
| 99836 → 99890 → 99892 | Loads a script (`LoaderFacet::addScript`) |
| 138059 | The list of trusted domains |
| 8210, 9983 | Log "Assigned peer id", "Join snapshot timer" |

The recordings contain a real account's join ticket. They stay on the machine that made them (`logs/stock-capture/` is ignored by git) and
must never be committed.

## 14. The Experimental client

`lite/` is not a patched engine. No code from `WebClient.wasm` runs in it. It joins the same servers with the same protocol, which was possible
only because sections 7 to 11 had been worked out. It uses much less memory and runs on phones and weak PCs. It is about 11,000 lines in
52 modules, bundled into one file of about 1 MB.

It does use Roblox's data: material textures, fonts, water and sky pictures, and lighting formulas read from the engine's shaders.

### Step by step

1. **Join** (`net.js`). `POST /v1/join-game`, a token, the `/rna` WebSocket, the control streams, `90`, `92` and `8A`: the
   same as the full client, but written directly on the WebSocket.
2. **Read** (`wire.js`). Schema, globals, objects, changes and physics. zstd is unpacked in JavaScript (`fzstd`).
3. **Remember** (`world.js`, `computed.js`). The object tree. Only what the picture needs, or what differs from Roblox's default, is kept.
4. **Load** (`assets.js`). Meshes and textures by asset id, once each.
5. **Draw** (`scene.js`, `look.js`, `light.js`, `terrain.js`, `water.js`, `effects.js`, `skin.js`). three.js on WebGL 2. Parts with the
   same shape and material become one draw.
6. **Move** (`character.js`, `controls.js`, `collide.js`, `input.js`, `stick.js`). Its own walking, jumping, climbing, swimming and camera. The
   position is sent in the same physics format.
7. **Run the games' scripts** (`vm.js`, `script.js`, `api.js`, `methods.js`, `stage.js`). See below.
8. **Menus** (`gui.js`, `text.js`, `fonts.js`, `core.js`, `menu.js`). ScreenGuis by Roblox's layout rules, drawn again only where they
   changed. The top bar, chat, player list and Esc menu are made to look like Roblox's.
9. **The rest:** animations (`animate.js`), tweens, sound, loose parts, name tags, highlights, 3D views in menus.

### Its own Luau

`lite/luau/build.sh` compiles the open-source Luau VM to `public/lite/luau.wasm` (378 KB) with clang. The server sends already
compiled bytecode, so there is no compiler in the page. Four changes are made to Luau's source while building:

- `lvmload.cpp`: opcodes are multiplied by **203** when a script is loaded, which undoes the server's ×227.
- `ltm.cpp`, `lbuiltins.cpp`, `lbaselib.cpp`: `type()` and `typeof()` name Roblox's types as Roblox does.

`host.cpp` connects it with the page. An Instance in Luau is only a number; what it is lives in JavaScript. A script that never pauses is
stopped after its time is up. `vm.js` takes the RSB1 envelope and the trailer off before
loading. It doesn't need the envelope's key: the first four bytes are always `RSB1`, which gives it away.

### Light

The formulas are the ones in Roblox's own shaders (the "Future" lighting). The numbers they get (sun direction and strength, ambient,
sky colours, fog, exposure) were read off the full client while it drew the same place at several hours of the day. Then
pictures of both were compared.

- The sun has 4 shadow maps by distance. The nearest 12 lamps cast shadows, as in Roblox.
- `room.js` works out how much sky each 4-stud cell sees, so it is darker under a roof. Its rules were measured with some 140 test shapes.
- `lite/README.md` ("Light") lists every rule, and what is close but not exact.

### Loose parts

`physics.js` uses the Rapier library (Apache-2.0) and is loaded only when something is loose. `bonds.js` is our own solver for Roblox's
constraints and body movers. One player's client moves the parts and tells the server.

### Making three.js smaller and faster

`lite/three.mjs` bundles three.js 0.187.0 from its source and changes it while building. Nothing in `node_modules` is touched.

- Left out: VR, its own shadow maps, its output pass, baked surroundings and the shaders of unused materials.
- Quicker: finding an object's vertex array, and checking whether it changed.
- Every change states the text it expects. After an update that no longer matches, the build stops and says which.

### Low Graphics

`quality.js`, made for 60 FPS on an Intel UHD 620. No shadow maps, shine, bumps, bloom or blur, and 500 studs of view.
Far characters move less often. `Pace` lowers the sharpness as soon as frames come late and raises it again when there is room.

Since 12-28 it switches **in the middle of a game** (`switchGraphics` in `main.js`): materials and light are made again and everything else
stays. `lite/README.md` still says in one place that it needs a new join; that is outdated.

### Offline file

`lite/offline/` packs the client, the Node game server (in a web worker) and the Luau compiler into one HTML file that opens a place file without a
server.

## 15. The native Windows player

`native-player/` runs the same engine without a browser.

1. **WASM to C.** `wasm2c` (from wabt, commit `4fdb5de`) turns `WebClient.wasm` into 2.3 GB of C in 64 files: 156,418
   functions.
2. **Patch wasm2c** (`wabt-wasm2c.patch`). Two things were missing: atomic wait and notify, and SIMD loads and stores on shared
   memory (about 250,000 places).
3. **Patch the C** (`patch-c.sh`). Each patch checks that it finds exactly what it expects:
   - **Memory base in a local variable.** Every access went through three pointers. The memory never moves here, so it is read once
     per function.
   - **Plain loads and stores.** They were written as volatile atomics, which stops the compiler from optimising. Real atomic operations
     stay as they are.
   - **TextBox text.** In a browser, an HTML field covers a focused TextBox and the engine hides its own text. Here there is no such
     field, so the function that sets this switch (byte +2038 of a TextBox) always stores 0. It is found by its shape.
4. **Compile** with clang. There is a second version for newer processors (AVX2), with link-time optimisation and a profile from real
   play. The launcher picks one.
5. **The host** (`host/*.c`) provides the 342 functions the browser would:

| Browser | Here |
| --- | --- |
| WebGL | OpenGL ES 3 through ANGLE; optional WebGPU through wgpu-native |
| Workers | Native threads |
| Pausing WASM (JSPI) | Windows fibers |
| Input, window | SDL2 |
| `wt-polyfill.js` and the network glue | `rna.c`, `ws.c` |
| Browser storage | A folder on disk |
| Audio | SDL, fed by the engine's own mixer |

The trusted-domain patch and the growable-memory glue are not part of this build script: it reads the unpatched file and replaces the
glue with its own C.

`launcher/` and `native-player/launcher` hold the program that shows the site in a window and hands Play to the player. The notes still list several
in-game checks of this player as open.

## 16. The website

`cloudflare/`; the site stays up while the host PC is off.

| Part | Job |
| --- | --- |
| Worker | Accounts, avatars, friends, games, admin panel, Roblox's web APIs, asset delivery |
| Static files | Pages and the patched engine. Files over 25 MiB are stored in pieces of 20 MiB and joined by the Worker |
| D1 | Accounts and other records, encrypted with AES-256-GCM. Usernames and sessions are found by a keyed hash |
| R2 | Asset files, pictures, places |
| KV | Where the host PC is right now |
| Host PC | `Host Online.bat`: the game servers, through a Cloudflare tunnel |

`GET /play/…` serves the full client and `/lite/…` the Experimental one. `/v1/join-game` and `/rna` are passed on to the host with
the signed-in player. The host refuses anything from the tunnel that doesn't carry the site's secret header. Places marked 18+ need
an age check, also for their files.

Keys are Worker secrets or files outside git. None are in this document.

## 17. Building, running, testing, deploying

**Run it locally** (Node.js 20 or newer):

```bash
npm install
npm run mirror
npm start
```

Then open `http://localhost:8080/?placeId=1818`. On Windows, `Setup.bat` and `Play.bat` do this.

**Build the parts:**

| What | How |
| --- | --- |
| Growable glue | `node tools/webclient/growable-heap.mjs` |
| Luau compiler | Patch and build Luau, then `tools/rbxcompile/build.sh` (steps in the file) |
| Server's Luau host | `tools/luau-host/build.sh` |
| Rust game server | `native/build.sh` |
| Experimental client | `node lite/build.mjs` |
| Its Luau | `lite/luau/build.sh` |
| Native player | `native-player/build-c.sh`, then `build-host.sh` |
| Whole site | `node tools/cloudflare/build.mjs` |

**Test:** `npm test` (join, walking, jumping, scripts, physics), `npm run test:multiplayer`, `test:touch`, `test:gear`,
`test:tycoon`, `test:place`. For the Experimental client there are nine tests in `lite/tests/`; run `boot.mjs` before every deploy.

**Deploy:** build the site, start an asset upload session, send only the files Cloudflare doesn't have
(`tools/cloudflare/upload.mjs`), then publish the Worker with the upload's token. Secrets stay as they are. The steps are in
`cloudflare/README.md`. Game server changes reach the host PC with `reggie update`.

## 18. What didn't work

| Tried | Why it was dropped |
| --- | --- |
| The bytecode table byte | No effect in this build |
| Sending script source as text | The property only takes a key |
| Splitting client scripts to 256 bytes | Worked, but not needed after the trailer was found |
| Moving the character and camera from JavaScript | Not real movement: no collisions |
| Replaying Roblox's own physics datagrams | They hold clocks and ids of another session |
| 12 runs changing settings bytes to start physics | It was the peer id |
| Sending `1B` items from the server | `Read past end`; servers must send `A1` |
| Safari's WebGPU | Refused the engine's command encoders; iPhones use WebGL |
| Engine 0.751.11 | See section 20 |

## 19. Limits and unknowns

- **A player can change their own client.** The loader's checks can be patched out in the browser. Nothing in a browser can
  prevent that, so the server treats every message as untrusted: it checks ownership, distance and allowed events.
- **Not a full Roblox server.** Missing API calls are added as games need them. There is no server-side physics engine.
- **WebSocket instead of datagrams:** a bad connection stalls more than on Roblox.
- **Unknown:** what the bytecode table byte does, the last two bytes per service in `81`, some orientation codes in physics records, and the
  wire layout of a model's `WorldPivotData`.
- **Experimental client, not done** (`lite/README.md`): motors of VehicleSeats, collision groups, buoyancy, breaking joints, and stacking and
  bouncing exactly as in Roblox.
- **Legal:** `WebClient.wasm` and its content belong to Roblox. This project isn't connected with Roblox.

## 20. Moving to another engine build

0.751.11 (`version-d9ee426f8fd444d9`) was tried on 12-21 because it runs better on iPhones. It starts, connects, accepts our
schema and gets its peer id. Then it **stops before applying the first objects**, without an error. The reason isn't known.
`docs/CLIENT-0751-UPGRADE.md` has the findings and a checklist.

What has to be redone for any new build:

1. Get all files and record their hashes; split the WASM.
2. Save its settings and record its schema.
3. Check the trusted-domain pattern. The patch reports it when it isn't found exactly once.
4. Update the exact texts in `webclient-patch.mjs` and `growable-heap.mjs`, whose minified names change. Both stop with an error if they
   don't match.
5. Check opcodes, trailer and RSB1 with one small and one large script.
6. Get the PlayerModule of the same version.
7. For the native player: the 11 shared accesses, the TextBox function and new imports.

The Experimental client doesn't need any of this, because it doesn't contain the engine. That is the main reason to finish it.

## 21. File map

| Path | What |
| --- | --- |
| `mirror.mjs` | Gets the engine |
| `server.mjs` | Local host and main process |
| `gameserver/engine-patch.mjs` | **WASM patches** |
| `gameserver/webclient-patch.mjs` | `WasmPlayer.js` patches |
| `tools/webclient/growable-heap.mjs` | Growable memory |
| `public/boot.js`, `local-urls.js`, `wt-polyfill.js` | Start, URL rewriting, transport |
| `gameserver/join.mjs` | The join answer |
| `gameserver/rna.mjs`, `rna-control.mjs`, `rna-game.mjs`, `datagrams.mjs` | Transport and session |
| `gameserver/world-replication.mjs`, `live-replication.mjs` | Objects at the join and after |
| `gameserver/script-codec.mjs` | Script format |
| `gameserver/physics.mjs`, `physics-sender.mjs`, `movement-relay.mjs`, `touch.mjs` | Movement |
| `gameserver/server-runtime.mjs`, `tools/luau-host/` | Server scripts |
| `native/` | Rust game server |
| `lite/` | Experimental client |
| `native-player/`, `launcher/` | Windows |
| `cloudflare/`, `tools/cloudflare/` | Website and deploy |
| `tools/capture/`, `tools/client-scripts/`, `tools/wasm-trace.mjs` | Research tools |
| `CHECKLIST.md`, `CONTINUE.md`, `lite/README.md` | Notes with the evidence |
