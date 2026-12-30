# rbx-replication: the DataModel to players

What the Node.js game server sends players, byte for byte: the join
(`world-replication.mjs`, `rna-game.mjs`) and the live changes after it
(`live-replication.mjs`), with everything that goes into them: the place
made ready to serve (`place-source.mjs`: services, defaults, surface
joints, loose parts, linked sources; unions from the asset store; the
client scripts the server installs), the engine's schema, the record
encoding of every wire type, shared strings, client scripts' content
(`script-codec.mjs`: rbxcompile, trailer, RSB1, BLAKE2b keys), terrain
cluster packets (`terrain.mjs`), characters (`local-character.mjs`,
`avatar.mjs`).

    let prepared = rbx_replication::prepare(&file, place_id)?;   // the place, ready to serve
    let world = Rc::new(rbx_replication::World::build(prepared)?); // the join's packets (shared by the place's servers)
    let mut server = Server::new(world, true);                     // one server: its DataModel, its players
    let joining = server.join(session, &identity)?;                // the player's character, loose-part ownership
    for p in server.join_packets(&joining) { send(p) }             // schema, globals, initial data, terrain, character, ownership
    for p in server.completion_packets() { send(p) }               // completion tags, the services' properties
    let mut live = Live::attach(&mut server.model, &world, &server.ids, &joining.character.known, &joining.character.hashes, now, wall_ms);
    live.take_changes(&mut server.model, now); live.tick(&mut ctx, &own, now, &backlog, &mut send);   // every few ms

`native/game-server/src/game.rs` is the server doing this on players' RNA
sessions (rbx-net's `Game`).

## Modules

| module | what | Node.js |
|---|---|---|
| `prepare` | a place made ready to serve | place-source.mjs, unions.mjs, client-scripts.mjs, default-scripts.mjs |
| `world` | the join's packets, wire ids, characters' packets, 0x93 items | world-replication.mjs |
| `server` | one server: its DataModel, joins, loose-part ownership | rna-game.mjs (its join), game-host.mjs |
| `live` | live replication to one session | live-replication.mjs |
| `encode` | records and values by wire type, the property map, shared strings | world-replication.mjs |
| `schema` | the engine's schema (classes, properties, events, enums) | world-replication.mjs readDescriptors |
| `character` | a player's R6 character, avatar, Animate, Player | local-character.mjs, avatar.mjs |
| `scripts` | client scripts' content | script-codec.mjs |
| `terrain` | SmoothGrid, the voxel grid, cluster packets | terrain.mjs |
| `joints` | surface joints, CFrame multiply/inverse | joints.mjs |
| `attributes` | AttributesReplicate, item 0x83 | attributes.mjs |
| `zstd` | libzstd 1.5.7, called as Node.js calls it | node:zlib |
| `hash` | BLAKE2b-128, xxHash32 | hash-wasm, script-codec.mjs |
| `assets` | the repository root, the asset store, the client's content files | |

Dependencies: rbx-place, rbx-model, rbx-net (JavaScript number helpers),
serde_json (asset index, avatars), and `zstd-sys` pinned to libzstd 1.5.7,
the C library Node.js 22 bundles: the same library called the same way
(whole input, `ZSTD_e_end`, 16 KB output pieces) gives the same frames, so
the join's zstd blocks are the Node.js server's bytes. (A pure-Rust
compressor gives valid but different frames.) It builds for Windows with
cargo-zigbuild (zig's C compiler); the program still needs only system DLLs.

## What L.5 (scripts) uses

- The `DataModel` (rbx-model) of `Server::model`: scripts read and write
  properties by name, call methods, make, clone, move and destroy
  instances; every change is recorded for live replication.
- `Live` per session: on with scripts, as in Node.js (`RUST_LIVE=1`
  without them). reggie-game hands it the model's changes after each
  script step (`take_changes`), so a flush comes 33 ms after the change as
  Node.js's timer does, and ticks it when it is due; the completion tags
  go after the catch-up.
- `Warm` / `WarmFollow` (`warmRecords`): once the scripts started, the
  records of what clients see outside Workspace are encoded into the
  server's `RecordCache` (their wire ids allocated in Node.js's order), 40
  ms at a time; the server is ready for players after that. Then what the
  scripts put there, 500 ms after the last such change.
- Unions in containers clients don't see at the join (ServerStorage's maps
  and morphs) get their geometry and shared-string keys at load (Node.js:
  `prepareUnionsLater`, in the background), so a copy a script makes has it.
- `World::property_update` (0x93), `attributes::item` (0x83),
  `World::instance_record`, `world::instance_batch`, `world::live_items`
  for remote events and the movement relay (`rbx_net::relay`).
- `Server::ids` / `World::node_of`: wire ids and nodes both ways (physics
  records name instances by wire id).

## Checks (against the Node.js server)

    node tools/rust/join-compare.mjs --places 1818,9000001,9000002,9000003,1,9000010,9000021 --players 2
    node tools/rust/live-compare.mjs --places 1818,9000001,9000003,1
    cargo test --release -p rbx-replication          # tests/join.rs: the test place's join vs tools/rust/join-vectors.mjs (node)
    cargo run --release -p rbx-replication --example join -- 1 2 <dir>   # a join without a network, in the capture format

`join-capture.mjs` records a join on the wire: the game process (either
engine) started through the real server pool, a raw RNA player (control
stream, protocol sync, place verification, ticket), every reply-stream
record until the completion tags and quiet; `join-compare.mjs` compares
two engines' records (zstd blocks decompressed and records decoded with
gameserver/dump.mjs where they differ). Both run with SERVER_SCRIPTS=0.
The Node.js join is deterministic (two captures are the same bytes).

Results (SERVER_SCRIPTS=0, players 1 and 2: the prebuilt "local" and a
spawned Player2):

| place | records (p1 + p2) | bytes (p1) | the same |
|---|---|---|---|
| Crossroads (1818, XML) | 39 + 45 | 238,684 | all |
| Mansion Tycoon (9000001) | 210 + 211 | 572,245 | all |
| Run Fast To Win (9000002) | 20 + 21 | 207,115 | all |
| Retail Tycoon (9000003) | 42 + 43 | 446,372 | all |
| GOATED(ECH) (1) | 401 + 402 | 1,720,476 | all |
| NepGame (9000010, terrain) | 236 + 237 | 1,370,295 | all |
| OHIO (9000021, pasted terrain) | 209 + 209 | 1,744,104 | all |

With scripts, live replication is compared through the RPC traces
(native/scripts/README.md: every packet of every session the same on the
seven places and in the real client's regression runs) and by
`join-compare.mjs --scripts` (what the scripts built goes in the catch-up,
whose timing differs between runs).

`live-compare.mjs`: the same session (the first player) on both servers,
11 steps of changes (property sets with Color3uint8 fractions, CFrames,
names; new instances with properties and references; a folder of new
instances; a clone of a model with its references; reparenting; attributes
set and removed; tags; destroy; a new LocalScript with a ModuleScript
child, held and sent whole and disabled; moves to ServerStorage and nil):
every packet the same on Crossroads, Mansion Tycoon, Retail Tycoon and
GOATED(ECH).

## The Node.js server's behaviour that is kept

So that the bytes are the same; each is a candidate for a fix in both
(see also native/place/README.md for the reader's):

- Shared-string properties (Tags, a MeshPart's PhysicalConfigData and
  AeroMeshData, ModelMeshData, ...) are sent only if their key was
  "prepared" beforehand (union payloads, client scripts, live Tags changes):
  place-file Tags and mesh physics data never reach clients in the initial
  data or characters (`sharedStringKey` throws, the encoder catches it).
- Linked sources are resolved over the reader's `result`: every instance of
  an XML place, only the top-level ones of a binary place.
- A second linked LocalScript in one Tool adds a second TargetPointRelay.
- Live replication: a Color3uint8 whose components round to 0 or 1 after
  `wireValue` (e.g. 1/255) is taken for fractions again and sent as 255; a
  node whose attributes were all removed gets its file's AttributesSerialize
  back in its record; the Tags record goes with geometry outside Workspace.
- A client script's content key, once prepared, stays prepared in the
  process (a later identical script goes without waiting).
- An attribute's float components go out as `Number(v) || 0`: -0 as 0.

Not ported (experiments only): CANARY, PHYS_SEND_TEST, LATE_TEST,
PROBE_ITEM, STEP_ITEMS, LIVE_HOLDER, SCRIPT_SOURCE probe/empty/text/bytecode
modes, BYTECODE_HEX, SHARED_MARKER, SHARED_HASH, the join dump files
(logs/joins, logs/join-dump.json, logs/encoder-report-*.txt), localPose
(the host-only input diagnostic). (reggie-game has PHYS_SEND_TEST and
JOIN_DUMP, for tools/regression.mjs.)
