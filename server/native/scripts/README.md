# rbx-scripts: server Scripts in the game process

The Node.js game server runs a place's server Scripts in a separate
program, `tools/luau-host/luau-host` (a Luau VM running
`tools/luau-host/prelude.luau`, the whole Roblox API scripts see), and
answers its requests in `gameserver/server-runtime.mjs` (`LuauRuntime`)
over JSON lines on a pipe. This crate is both, in the game process:

    let mut runtime = Runtime::new(api, Some(place_id), data_file, now_ms);
    runtime.setup(&mut server.model);                 // the DataModel's changes and events, legacy physics, SERVER_SET
    runtime.started = true;
    let vm = Vm::new(&prelude()?, Natives { send, call })?;   // send/call: runtime.on_line(&mut model, line)
    runtime.run_server_scripts(&mut model);           // S lines for the prelude
    while let Some(line) = runtime.out.pop_front() { vm.dispatch(&line)?; }
    vm.step()?;                                       // about 60 times a second

`native/game-server/src/play.rs` is reggie-game doing this for each server
(one VM per server, on the process's single thread).

## The VM (`vm.rs`)

mlua with Luau 0.748 (luau0-src, built from source by cc: on Windows by
zig, as `native/build.sh` builds the rest). `prelude.luau` runs unchanged:
the same three natives as luau-host, `__host_send(line)` (prints, errors),
`__host_call(line)` (a request; returns the reply) and
`__host_compile(source, chunkname)` (scripts compiled as luau-host compiles
them: optimization level 1, debug level 1). The globals are luau-host's
(`luaL_openlibs`): mlua's own `loadstring` and `require` are taken away.
The host's lines go to the prelude's `__dispatch`, the scheduler's step is
`__step(os.clock())`, then a GC step, as luau-host's main loop. A request
is a call into Rust on the same thread: the pipe and the process are gone,
the JSON stays (the prelude speaks it).

## The host side (`runtime.rs`, `call.rs`, `players.rs`, ...)

server-runtime.mjs's `LuauRuntime`, line for line, over an rbx-model
`DataModel`:

| module | what | Node.js |
|---|---|---|
| `runtime` | requests, marshalling (`#out`, `#in`, `#typed`), index, set, computed properties, scripts starting and stopping, events to connections | server-runtime.mjs |
| `call` | methods: instances, models, parts, Humanoids, seats, Players, animations, HumanoidDescriptions and outfits, joints, pivots, bounding boxes, model scale, raycasts and part queries | `#call`, `#callClass`, `#humanoidCall` |
| `players` | addPlayer, removePlayer, loadCharacter, starter content, chat, friend notices, shutdown, settled, invokeCallback, timers, DataStore requests | |
| `terrain_api` | Terrain and TerrainRegion methods and properties, terrain raycasts | terrain-api.mjs |
| `datastore` | a place's DataStores, the same file format (data/datastores) | datastore-file.mjs |
| `touch` | the character tracked from client physics, Touched / TouchEnded, seats, loose parts' touches | touch.mjs |
| `remotes`, `wire` | client events (remote events and functions, tools, chat) and the server's events to clients, on the wire | remotes.mjs, variant.mjs |
| `api` | Roblox's API (gameserver/fixtures/roblox-api.json) | roblox-api.mjs |
| `json`, `values` | JavaScript values and JSON (key order, number text), the DataModel's values as JavaScript has them, CFrame and box arithmetic (fdlibm: libm) | |
| `trace` | RPC traces replayed (below) | rpc-trace.mjs |

The DataModel's changes and events reach the runtime in the order they
happened (rbx-model's journal): `Runtime::pump` handles them as
server-runtime.mjs's listeners do as they happen (a script that enters
Workspace starts, one that leaves stops, connections fire, a Humanoid's
death schedules the respawn; game-host.mjs's legacy velocity carriers).
What Node.js keeps on its Node objects (`ran`, callbacks, attributes as
scripts set them, worn items' asset ids, seat state, ...) is
`Runtime::nodes`. Timers (respawn, CharacterAdded, MoveTo, ...) are data
(`Runtime::timers`): the server fires them when due, a replay when the trace
says.

## Checks

    cargo test --release -p rbx-scripts
    node tools/rust/rpc-trace.mjs [--places 1818,1] [--players 2]
    RPC_TRACE=logs/rpc-trace/reg RPC_DETERMINISTIC=1 DATASTORES=memory node tools/regression.mjs [--touch|--gear|--tycoon]
    native/target/release/trace-replay logs/rpc-trace/reg-1818-1.jsonl

`rpc-trace.mjs` runs each place on the Node.js server with `RPC_TRACE` on
(gameserver/rpc-trace.mjs, off by default) while raw players join
(tools/rust/join-capture.mjs; they stay connected until the end, each
followed for 5 s after its completion tags), then replays each trace. A
trace has every line between the host and luau-host, every call into the
runtime from outside (players joining and leaving, remote events, touches,
client physics), every timer, and each session's live replication (the
attach, every flush with the next wire id, every packet queued; warmRecords'
steps), each with its time. `trace-replay` reads the place, makes the server
as reggie-game does (rbx-replication), replays the same inputs into this
runtime in the same order with its clock at the trace's times, attaches
rbx-replication's `Live` where Node.js attached and flushes it where Node.js
flushed, and compares every line it sends the prelude and every live
replication packet, byte for byte. Instance ids are matched as they appear
(Node.js numbers instances as it makes them; the DataModel numbers the
place's first); a part only the client names (in a model a script cloned)
is found by where it is in the tree. Both set `RPC_DETERMINISTIC=1` (the
JobId and BrickColor.random() from a fixed seed). `REPLAY_LIVE_DUMP=<dir>`
writes the first differing packets for gameserver/dump.mjs.

Startup and two players joining (2026-12-05):

| place | requests | lines compared | live packets (bytes) | differences |
|---|---|---|---|---|
| Crossroads (1818) | 709 | 756 | 8 (10,347) | 0 |
| Mansion Tycoon (9000001) | 15,666 | 16,917 | 967 (559,414) | 0 |
| Run Fast To Win (9000002) | 2,670 | 2,706 | 447 (35,609) | 0 |
| Retail Tycoon (9000003) | 115,510 | 115,557 | 226 (402,597) | 0 |
| GOATED(ECH) (1) | 95,902 | 96,447 | 934 (17,915,160) | 0 |
| NepGame (9000010) | 20,815 | 21,199 | 3,419 (90,195,927) | 0 |
| OHIO (9000021) | 807,992 | 808,050 | 227 (1,152,526) | 0 |

The real client (tools/regression.mjs on the Node.js server with the trace
on: walking, jumping, dying, touching, tools, buying in a tycoon):

| run | requests | lines compared | live packets | differences |
|---|---|---|---|---|
| default (Crossroads, 10 checks) | 11,498 | 12,562 | 284 | 0 |
| --touch | 5,029 | 5,459 | 62 | 0 |
| --gear | 13,238 | 14,148 | 287 | 0 |
| --tycoon (Mansion Tycoon) | 73,126 | 74,402 | 1,595 | 0 |

(Calls about a part the client still moves after the server removed it are
skipped: they change nothing on Node.js. The default run had 20.)

What the replays found in Rust (fixed): the replay's own -0 (a rewritten
request must keep it), a tracker lost on an unknown part; in
rbx-replication, unions outside what clients see at the join (ServerStorage)
without geometry, warmRecords not ported (the wire ids' order), attribute
floats' -0 (Node.js sends 0), and in reggie-game the live flush timer
starting at the next tick instead of at the change (a spinner at 16 Hz
instead of 30).
