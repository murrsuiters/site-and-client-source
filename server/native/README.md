# The game server in Rust

A game server's process (a place's DataModel, its
scripts and its players' sessions) as a Rust program, `reggie-game`, in
place of `gameserver/game-worker.mjs`. The website and Host Online's main
process stay in Node.js; the main process starts `reggie-game` for each game
server when `GAME_ENGINE=rust` is set, and the Node.js game server otherwise.

| crate | what | stage |
|---|---|---|
| `game-server` | the process: messages with the main process, its loopback port, servers, players' joins, shutdown | L.0, L.3 |
| `place` (`rbx-place`) | place files read into compact storage | L.1 |
| `model` (`rbx-model`) | the server's DataModel over a place: nodes made on first write, copy on write | L.2 |
| `replication` (`rbx-replication`) | the place made ready to serve, the join's packets, characters, live replication | L.2, L.3 |
| `net` (`rbx-net`) | the RNA WebSocket transport, players' sessions, the protocol and physics codecs | L.4 |

## Building

    native/build.sh          # Linux (native/target/release) and Windows (tools/game-server/reggie-game.exe)
    native/build.sh linux    # only Linux

Needs Rust (`cargo`), and for Windows `rustup target add x86_64-pc-windows-gnu`
and `pip install ziglang cargo-zigbuild`. The Windows program uses only DLLs
every Windows 10/11 PC has.

## Running

    RUST_PLACES=1   # these places on Rust (Host Online's default: GOATED(ECH))
    GAME_ENGINE=rust      # every place on Rust

A place whose Rust server fails to start, or ends unexpectedly, runs on the
Node.js game server from then on (until the server restarts).

The main process looks for the program at `RUST_GAME_BIN`, then
`native/target/release/reggie-game[.exe]`, then
`tools/game-server/reggie-game[.exe]`; if none is there it says so and runs
the Node.js game server.

## Messages with the main process

The same as `game-worker.mjs`'s, one JSON object per line: the main process
writes to the program's stdin, the program answers on stdout; logs go to
stderr. (Node's own IPC channel is a named pipe with a Node-only handshake on
Windows.) When stdin ends, the main process is gone and the program stops.

    to the main process:   hello, listening {port}, ready {key, seconds},
                           joined {ticket, userId, placeId, server, userName},
                           left {userId}, stats {memoryMb, sessions, ...}
    from the main process: ticket {ticket, entry}, kick {userId, reason},
                           friend {change}, start {key}, stop-server {key},
                           gc, shutdown

Players' WebSockets come through the main process (server-pool.mjs `proxy`)
to the program's loopback port, with `X-Game-Internal: <GAME_INTERNAL_SECRET>`;
anything without it gets 403.

## Players' sessions (rbx-net, L.4)

The web client speaks WebTransport; client/web/wt-polyfill.js carries it over a
WebSocket as bridge frames (OPEN, DATA, FIN, RESET, DATAGRAM, CLOSE). A
session (`net/src/session.rs`) is the Node.js server's `RnaSession` with
rna-game.mjs, datagrams.mjs and rna-control.mjs attached, in their order:
the client's control streams answered (its datagram lanes), datagram ping,
pong and time sync, physics datagrams reassembled, the game channel's
records read, protocol sync and place verification, then the ticket. It
does no I/O itself (`net/src/socket.rs` runs it on a tokio-tungstenite
WebSocket); a `Session` is a handle the game keeps to send to the player.

RakNet (gameserver/raknet.mjs, UDP) isn't ported: only the standalone
`node gameserver/index.mjs` and gameserver/test-raknet.mjs use it, never the
web client.

Where the game plugs in (stages L.2/L.3): the `Game` trait (`net/src/game.rs`).

    accept_ticket(ticket, origin) -> Option<Join>   the ticket check (game-host.mjs acceptRnaJoinTicket)
    joined(session, join)        the reply stream (7) is open: send the join (rna-game.mjs after preparePlace)
    packet(session, packet)      every reliable game packet from the client
    physics(session, datagram)   whole physics packets (physics.rs decodes them), after the join
    datagram(session, payload)   any datagram, after the join (unreliable remotes)
    local_input(session, input)  host-only input frames (motion.rs)
    closed(session, join)        the player left

`Session::send_record(REPLY_STREAM, packet)` sends a game packet; `backlog()`
paces; `lanes()` + `sender::PhysicsSender` send server physics (A1 items);
`relay::MovementRelay` is movement-relay.mjs without the DataModel (the game
encodes joint properties and runs its tick).

`game-server/src/joins.rs` checks tickets as game-host.mjs does (origin,
single use, expiry) and tells the main process `joined`/`left`; `kick`
closes a player's session with the reason, as kickPlayer (the web client
never shows a close's text: see joins.rs). Settings read as in Node.js:
`RNA_CONTROL`, `DATAGRAM_PING`, `SESSION_TIMEOUT`, `RELAY_*`,
`MP_JOINT_PROPS`; `LOG_RNA=1` logs every game packet.

## The place and the join (rbx-model, rbx-replication: L.2, L.3)

`game-server/src/game.rs` is the game: a server's place is read
(rbx-place) and prepared once for all its servers in the process (K.9: its
`World`), each server has its own DataModel (rbx-model: a copy of the
prepared one, over the shared place), and a player with a valid ticket gets
the join as rna-game.mjs sends it (rbx-replication): the schema, the
globals, the initial data, terrain, their character (the first player of
the first server gets the prebuilt one), loose-part ownership, the
completion tags, the services' properties. A place without a file gets the
empty join data. Every byte is the Node.js server's with SERVER_SCRIPTS=0
(tools/rust/join-compare.mjs: Crossroads, the three tycoons, GOATED(ECH),
NepGame, OHIO, two players each). Live replication runs with
`RUST_LIVE=1` (the Node.js server runs it only with scripts, stage L.5:
then players see each other's characters and what scripts change; it is
byte for byte the Node.js server's, tools/rust/live-compare.mjs). See
model/README.md and replication/README.md.

Memory of the process (Linux RSS, tools/rust/memory-compare.mjs,
SERVER_SCRIPTS=0 on both): GOATED(ECH) 50 MB settled, 52-53 MB with one
and two players (peak 102 MB while loading; Node.js: 219 MB settled, 230 MB
with players, peak 804 MB); ready in 2.4 s (Node.js 13.9 s). NepGame 38 MB
settled, 42 MB with players; OHIO 43/45 MB; Crossroads 19/20 MB.

## Tests

    node tools/test-rust-worker.mjs      # the process through the real server pool, an RNA session through it, Crossroads' join
    cargo test --release                 # (in native/) the crates' own tests; net's run tools/rust/net-vectors.mjs, replication's tools/rust/join-vectors.mjs (need node)

The DataModel and replication against the Node.js server (tools/rust/):

    node tools/rust/join-compare.mjs --places 1818,9000001,9000002,9000003,1,9000010,9000021 --players 2
    node tools/rust/live-compare.mjs --places 1818,9000001,9000003,1   # (cargo build --release --examples first)
    node tools/rust/memory-compare.mjs --place 1
    node tools/rust/net-client.mjs --engine rust --place 1 --walk 15 --stay 180   # the real client: loads, walks, stays

The network layer against the Node.js code (tools/rust/):

    node tools/rust/net-vectors.mjs      # JS outputs for codecs, sessions, relay... (cargo test runs it)
    cargo build --release -p rbx-net --example captures      # (in native/) then:
    node tools/rust/net-captures.mjs logs/rna                # captured client streams, decoded and replayed by both
    node tools/rust/net-client.mjs --engine rust             # the real client (Playwright) against GAME_ENGINE=rust
    node tools/rust/net-client.mjs --engine node --dump --walk 60
    node tools/rust/net-join-compare.mjs logs/rust-net       # both joins' first frames side by side
    node tools/rust/net-traffic.mjs logs/rust-net/node-traffic.bin   # its datagrams and physics through both
    node tools/rust/net-load.mjs --sessions 500              # memory with many sessions

The place reader against the Node.js reader (native/place/README.md):

    node tools/rust/compare-place.mjs --places --rigs --vendor

Every stage is checked against the Node.js server's own output (the same
place read by both and compared, the same join packets byte for byte, the
same live changes giving the same packets), not only by playing.
