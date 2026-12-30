# Engine upgrade: 0.748.0 → 0.751.11 (`version-d9ee426f8fd444d9`)

Why: the newer client runs noticeably better on iPhones. It adds frame pacing on the browser's own frame callback
(`install_raf_frame_pacing`, `swap_raf_frame_now`, `set_rafs_per_swap`, `raf_interval_ms`), which the pinned build doesn't have.

Current build: `version-1ef59424f70d4932` (0.748.0.7481526, WebClient.wasm 102,268,042 B).
New build: `version-d9ee426f8fd444d9` (0.751.11.7511593, WebClient.wasm 108,802,010 B). Still on Roblox's CDN at
`https://setup.rbxcdn.com/webclient/version-d9ee426f8fd444d9-RobloxWebClient/` (not in the GitHub archive's reach from cloud
sessions; Roblox removes old builds, so get a copy into the repo early).

## What the first test showed (2026-12-21, Crossroads 1818, local server, one headless Chromium, WebGL)

Swapped in: WasmPlayer.js, WebClient.js, WebClient.wasm, WebClient.fsindex.txt, audio-processor-fast.js and the 22 content
files that differ; `GROWABLE_HEAP=0`; the old settings snapshot and the old schema.

- [x] The page starts the new engine; its JS glue covers the 71 new imports (none removed).
- [x] Join request, WebTransport shim, 12 streams open, "Connection accepted", "Replicator created".
- [x] The server's handshake is accepted: PROTOCOL_SYNC, PLACEID_VERIFICATION, SUBMIT_TICKET, PREFERRED_SPAWN_NAME.
- [x] Our 0x97 schema (the 0.748 one) is accepted: "Time taken to initialize schema = 25 ms", "Assigned peer id = 5".
- [ ] **Stall:** the server sends 4,313 Workspace descendants in 34 initial packets plus live records, and the client never
      applies them. Nothing in its log after "Join snapshot timer" (the old client goes on to the DataModel, sounds,
      scripts); no error, no disconnect; it keeps sending 0xf9 (45 B) for 2 minutes. Loading screen never clears.

## Checklist

### A. Get the build and the tools ready
- [x] A0. Side by side, local only (2026-12-21): `server/vendor/webclient-0751/` = the pinned tree (hard links) with the new build's 5 engine
      files and its 22 changed content files; `WEBCLIENT_DIR=webclient-0751 GROWABLE_HEAP=0 node server.mjs` serves it. Not in git
      (.gitignore): recreate it from the CDN files (see A1).
- [ ] A1. Download the full build (every file in its WebClient.fsindex.txt) while the CDN has it; keep the zip with its
      SHA-256. Add it to `mirror.mjs` as a second pinned build, selectable with an env var (e.g. `ENGINE=0.751`), so both
      builds can be served side by side while this is in progress.
- [ ] A2. Split the new WebClient.wasm into parts under `client/engine/webclient-wasm-parts/` (parts.json) like the current one.
- [ ] A3. Settings snapshot: fetch `application-WebClientApp.json` for the new build into `client/engine/client-settings/`;
      recheck every entry of `server/gameserver/fixtures/flag-overrides.json` still exists and means the same.
- [ ] A4. Replace the hard-coded build checks in `server.mjs` (`manifest?.upload === "version-1ef59424f70d4932"`, the
      settings route and `/local-look.js`) with "is a known build".

### B. Make the join finish (the blocker)

Found so far (2026-12-21, `CLIENT_TRAFFIC_DUMP` captures of both builds against the same server, 20 s each):
- The transport is byte for byte the same: the same 12 streams with the same channel headers, the same control records.
- The handshake is the same layout: PROTOCOL_SYNC (4,430 B against 4,482 B; 3,640 network flag names against 3,638, five renamed
  AnimGraph/terrain/lighting flags, same JSON join data with ClientRobloxVersion 0.751.11), PLACEID_VERIFICATION, SUBMIT_TICKET,
  PREFERRED_SPAWN_NAME.
- The client initialises our schema and logs "Assigned peer id"; so it reads our reply stream.
- After that the 0.748 client sends 0xF1 items within 2 s (0x93 property changes, 0x19 events: it has its Player and character).
  The 0.751 client sends none: only a new **0xF9 0x80** packet (45 B) every ~0.5 s: `f9 80 16 | u32le ms | 0 | u32le ms | 00 00 |
  3 x f32 | 0 | ±1 | 01 | u32le ms | f32 | 00` (times since connect and floats: looks like a stats/timing report, sent whether or
  not anything else happens). So it stops before it applies the initial data (0xF1 / 0x8D).
- Nothing in its log after "Join snapshot timer" even with the FLog channels Network, NetworkClient, NetworkTrace,
  ReplicationJoinBatchLog, JoinTimeLog, ClientReplicator, ReplicatorBacklog at level 6.
- Next: find the 0.751 replicator's packet handler in the wasm (the function that logs "Assigned peer id" / "Join snapshot
  timer") and compare it with 0.748's: what it waits for after the globals (0x81), and how it reads 0xF1 item 0x8D. Candidates seen
  in the new strings: `JoinDataItemV2ReserveInstanceInfos`, `DeferInitialSpawnPrediction`, `DeferInitialSpawnServer`,
  `EnableInterstitialAdDuringJoin`, `RbxTransportCloseUnclaimedAppStreams`.
- Second round (same day):
  - The functions that log these lines: 0.751 "Join snapshot timer" in wasm func 142780 (0.748: 9983), which also reads
    the top replication containers ("TopReplicationContainer (read)", "Too many top replication containers"); 0.751
    "Assigned peer id" in func 141092 (0.748: 8210); "Time taken to initialize schema" in func 141794. (Func 141832 also
    logs the snapshot timer, but it is the server-side join, ServerReplicator.) 142780 and 9983 have the same structure
    around the log call: no obvious new wait there.
  - No WebAssembly exception is thrown during the join (CDP pause-on-all-exceptions on the page and its workers, through
    client/tools/wasm-trace.mjs): the client isn't failing on our data, it is waiting.
  - **0xF9 is the client's ping**, under a new header: stock 0.6xx clients send it as item `f1 14 16 | u32 ms | 0 | u32 ms |
    3 x f32 (position) | ...` and stock servers answer `f1 9f 01 | ts | 0 | ts | 3 x u32 server ms | 22 zero bytes`. Our
    server never pinged the 0.748 client and it never sent these. Answering 0xF9 with that pong (tested) changes nothing.
    It also goes out as a datagram (`02 <seq u16> f9 80 ...`).
  - Sending the 0x88 step item stock servers send ~15 times a second (`STEP_ITEMS=1`) changes nothing either.
  - Stock servers send `f4 01 00 00 00` right after the globals (0x81); ours doesn't. Untested.
  - Tools (scratch): a string-to-function scanner that handles passive data segments (memory.init in the start function),
    and a disassembler that takes WASM/SEGMAP. wabt's wasm-objdump can't read either build (exception-handling types).
  - Next: break in the 0.751 client's packet dispatch with CDP breakpoints on the wasm functions to see whether the 0xF1
    batches reach the item reader at all, and which branch it takes; then try `f4 01 00 00 00` and a 0.751 schema (B5).
- [ ] B1. Capture what the new client expects: log every packet it sends after the schema (ids, sizes, first bytes) and
      every incoming stream it opens; compare with the same log from the 0.748 client.
- [ ] B2. Check whether 0.751 needs a step before it reads the initial data: a new packet id, a new PROTOCOL_SYNC
      field (flags, the five trailing u32s, joinData), a different stream for the initial batches, or a "ready" reply.
- [ ] B3. Decode 0xf9 (the 45-byte packet it repeats): ack, request, or complaint.
- [ ] B4. Check the 0x81 globals and 0xF1/0x8D initial-data layout against the new client's reader (compressed lengths,
      the two trailing bytes per service, completion tags 12 and 13).
- [ ] B5. Generate the 0.751 schema (0x97) from the new build and switch to it if the old one turns out to be the cause
      (class ids and property lists move: `server/gameserver/schema/`, `server/native/place/src/schema.rs`,
      `server/native/replication/src/schema.rs`, `world-replication.mjs`, `rna-game.mjs`, `remotes.mjs`, `server-runtime.mjs`).
- [ ] B6. Fix the Node engine first (Crossroads 1818, Crim 9000021), then the Rust engine (GOATED, place 1).
- [ ] B7. Done when: loading screen clears, character spawns and walks, other players visible, chat works.

### C. Browser client
- [ ] C1. Growable memory: rerun `client/tools/growable-heap.mjs` on the new WebClient.js; check `patchPlayer`
      (server/gameserver/webclient-patch.mjs) still finds its strings in the new WasmPlayer.js (memory start pages, about:blank,
      iPhone detection, `__reggieScale`, `__reggieResize`).
- [ ] C2. `client/web/boot.js`, `local-urls.js`, `wt-polyfill.js`: recheck the hooks into the engine's JS (the new build adds
      a WebTransport probe, `js_web_client_start_webtransport_probe`; make sure it takes our shim, not a real
      connection).
- [ ] C3. Text boxes: the new build has its own HTML text input (`html_text_input_*`, 17 imports). Check whether our
      TextBox and chat-bar fixes are still needed, and that they don't fight the new input.
- [ ] C4. Frame pacing on: confirm it is active on iPhone and isn't turned off by a flag override; compare fps against
      0.748 on the same phone.
- [ ] C5. Wasm byte patches served by `server.mjs` (`PATCH_BYTECODE_TABLE`, `TRUST_DOMAIN_PATCH`): find the same tables
      in the new wasm or drop them.
- [ ] C6. Engine cache in the page (`[engine cache]`): new key, so players download the new engine once.

### D. Games and in-game UI
- [ ] D1. CoreScripts changed (`ExtraContent/models/InExperience/InExperience.rbxm`, 16.5 MB): recheck the top bar and
      leaderboard patch, chat UI, and every `server/tools/coregui` change.
- [ ] D2. Client scripts in `server/tools/client-scripts` that touch engine UI (chat-bar, chat-ui, mobile-layout,
      phone-graphics, adaptive-quality): run each once.
- [ ] D3. New avatar animate scripts (`content/avatar/scripts/humanoidAnimateSAuth/`): check characters and GOATED's
      animations still play.
- [ ] D4. Shaders changed (both packs): check WebGPU and WebGL, the beach looks, name tags.
- [ ] D5. GOATED (autoseat, sync, morphs, rooms), Crim, Crossroads: one session each, two players.

### E. Site
- [ ] E1. `website/tools/build.mjs`: new engine version in the asset manifest (the engine pieces > 25 MB:
      WebClient.wasm, shaders_webgpu.pack).
- [ ] E2. Deploy behind a switch first (e.g. `?engine=0.751` or admins only), then everyone.

### F. Windows client (can stay on 0.748 until A–E are done; servers must then accept both builds)
- [ ] F1. wasm2c the new wasm; `client/windows/patch-c.sh` (the 11 shared accesses, the TextBox setter).
- [ ] F2. The 71 new imports in C (`host/`), `gen-stubs.mjs` for the rest; `emasm.c` redone for the new addresses.
- [ ] F3. PGO profile re-recorded, LTO build, zip.

### G. Rollback
- [ ] G1. Keep 0.748 selectable on the host and the site until 0.751 has run a week without new problems.
