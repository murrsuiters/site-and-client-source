//! The RNA WebSocket transport and the game protocol's codecs: the Rust
//! side of `gameserver/rna.mjs`, `rna-control.mjs`, `datagrams.mjs`,
//! `rna-game.mjs` (its network half), `protocol.mjs`, `physics.mjs`,
//! `physics-sender.mjs`, `movement-relay.mjs` and `local-motion.mjs`
//!.
//!
//! RakNet (`gameserver/raknet.mjs`, UDP) is not ported: only the standalone
//! `node gameserver/index.mjs` and `gameserver/test-raknet.mjs` use it; the
//! web client never does (it speaks WebTransport, which client/web/wt-polyfill.js
//! carries over a WebSocket).
//!
//! Every codec follows the JavaScript byte for byte (tools/rust/net-vectors.mjs
//! writes the JS results that `tests/vectors.rs` checks), and the session
//! decodes the captured client streams exactly as Node.js does
//! (tools/rust/net-captures.mjs).

//! Layout:
//!   bridge     the WebSocket bridge's frames (OPEN, DATA, FIN, RESET, DATAGRAM, CLOSE, OPEN_ACK)
//!   records    channel headers and records on streams (GAME_CHANNEL, encode_record, the game channel)
//!   control    control streams and the datagram lanes they negotiate
//!   datagrams  datagram ping/pong, time sync, physics reassembly
//!   session    one player's session (sans I/O) and its handle; `Config::from_env`
//!   socket     a session on a tokio-tungstenite WebSocket
//!   game       the boundary to the game (`Game`, `Join`): stages L.2/L.3 plug in here
//!   protocol   protocol.mjs (Writer, Reader, ID_DATA, join data, protocol sync, SUBMIT_TICKET)
//!   physics    physics.mjs (positions, rotations, velocities, records, A1 items)
//!   sender     physics-sender.mjs
//!   relay      movement-relay.mjs
//!   motion     local-motion.mjs
//!   js         JavaScript number semantics the ports need

pub mod bridge;
pub mod control;
pub mod datagrams;
pub mod game;
pub mod js;
pub mod motion;
pub mod physics;
pub mod protocol;
pub mod records;
pub mod relay;
pub mod sender;
pub mod session;
pub mod socket;

pub use game::{Game, Join};
pub use records::{encode_record, GAME_CHANNEL, REPLY_STREAM};
pub use session::{Config, Session};
