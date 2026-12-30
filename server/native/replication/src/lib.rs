//! Replication of the DataModel to players: the Rust
//! side of `gameserver/world-replication.mjs`, `live-replication.mjs`,
//! `script-codec.mjs`, `terrain.mjs`, `local-character.mjs`, `avatar.mjs`,
//! `unions.mjs`, `joints.mjs` and the place preparation of
//! `place-source.mjs`. See also `native/replication/README.md`.
//!
//! Every byte follows the Node.js server's (tools/rust/join-compare.mjs
//! compares joins record by record; live-compare.mjs live changes).
//!
//! Layout:
//!   prepare    a place made ready to serve (services, defaults, joints, linked sources, unions, client scripts)
//!   server     one server of a place: its DataModel, its players' joins, loose-part ownership
//!   world      the join's packets (schema, globals, initial data, completion, service properties), characters, 0x93 items
//!   live       live replication to one session (instances, properties, attributes, removals, terrain)
//!   encode     records and property values by wire type, the property map, shared strings
//!   schema     the engine's replication schema (classes, properties, events, enums)
//!   character  a player's character (R6 rig, avatar, Animate) and Player
//!   scripts    client scripts' content (rbxcompile, trailer, RSB1)
//!   terrain    SmoothGrid, the voxel grid and cluster packets
//!   joints     surface joints, CFrame multiply / inverse
//!   wire       varints, references, floats, CFrames
//!   zstd       libzstd 1.5.7 as Node.js calls it (the same frames)
//!   hash       BLAKE2b-128 (shared string keys), xxHash32
//!   assets     the repository root, the asset store, the client's content files
//!   colors     BrickColor RGB

pub mod assets;
pub mod attributes;
pub mod character;
pub mod colors;
pub mod encode;
pub mod hash;
pub mod joints;
pub mod live;
pub mod prepare;
pub mod schema;
pub mod scripts;
pub mod server;
pub mod terrain;
pub mod wire;
pub mod world;
pub mod zstd;

pub use prepare::{prepare, Prepared, CLIENT_SERVICES, SERVER_ONLY_SERVICES};
pub use world::{World, WireIds};
