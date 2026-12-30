//! Server Scripts in the game process: the Rust side of
//! `gameserver/server-runtime.mjs`'s `LuauRuntime` and of
//! `tools/luau-host/luau-host`. See also `native/scripts/README.md`.
//!
//! - [`vm`]: Luau in the process, running `tools/luau-host/prelude.luau`
//!   unchanged (the whole API scripts see is there), with luau-host's
//!   natives (`__host_send`, `__host_call`, `__host_compile`).
//! - [`runtime`]: the host side of the prelude's requests over an rbx-model
//!   `DataModel` (index, set, calls, events, scripts starting and stopping),
//!   with [`call`] (methods), [`players`] (joining, leaving, characters,
//!   chat, shutdown, timers), [`terrain_api`], [`datastore`] (the
//!   data/datastores file format), [`touch`] (characters and Touched),
//!   [`remotes`] (client events).
//! - [`json`]: JavaScript values and JSON as Node.js has them, so the
//!   answers are the Node.js server's text for text.
//! - [`trace`]: the Node.js runtime's RPC traces replayed and compared.

pub mod api;
pub mod base64;
pub mod call;
pub mod datastore;
pub mod filetypes;
pub mod gzip;
pub mod json;
pub mod players;
pub mod remotes;
pub mod runtime;
pub mod terrain_api;
pub mod touch;
pub mod trace;
pub mod values;
pub mod vm;
pub mod wire;

pub use json::Js;
pub use runtime::{Outbound, Runtime, Timer};
