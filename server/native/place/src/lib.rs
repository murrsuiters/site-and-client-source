//! Place files (binary `.rbxl`/`.rbxm` and XML `.rbxlx`/`.rbxmx`) read into
//! compact storage: the Rust side of `gameserver/place-reader.mjs`,
//! `rbx-binary.mjs` and `rbx-reader-patch.mjs`. See also
//! `native/place/README.md` (storage, the Node.js reader's quirks kept, checks).
//!
//! # Reading
//!
//! [`read_file`] (binary files a chunk at a time) or [`read_bytes`] give a
//! [`Place`]: immutable once read, `Send + Sync`, so the servers of one place
//! can share it (as K.9 shares what was read in Node.js) and keep their own
//! changes on top of it.
//!
//! # Instances
//!
//! An instance is an [`InstId`]. Ids number the instances class by class: a
//! [`Class`] is a range of ids, and an instance's row in its class's columns
//! is its id minus the class's first ([`Place::row`]). The file's own order
//! is [`Place::file_id`] (binary: the referent; XML: the item's index in the
//! document) and [`Place::instances_in_file_order`]; [`Place::roots`] and
//! [`Place::children`] are in the file's order (binary: PRNT order, as the
//! Node.js reader's `result` and `Children`).
//!
//! # Properties
//!
//! [`Place::get`] and [`Place::properties`] give [`Value`]s exactly as the
//! Node.js reader gives them: numbers are its JavaScript numbers (f64),
//! strings its JavaScript strings ([`Str`]: bytes plus [`Encoding`]), types
//! rbx-reader's names ([`NodeType`]). `ClassName` and `Name` (default
//! "Instance") come first, then the file's properties in file order (binary:
//! AttributesSerialize last). Values the Node.js reader leaves out are kept
//! and marked ([`NodeType::RustOnly`], [`Value::rust_only`]).
//!
//! Column by column ([`Class::columns`], [`Column::get`]) is the fast way
//! to read one property of every instance of a class (replication encodes a
//! class's instances together).
//!
//! # Also here
//!
//! - [`attributes::decode`]: AttributesSerialize as `gameserver/attributes.mjs` decodes it.
//! - [`schema`]: the engine's replication schema (classes, properties' wire
//!   types, events) and [`schema::binary_property`].
//! - [`dump`]: the canonical text dump `tools/rust/compare-place.mjs`
//!   compares with the Node.js reader's (`tools/rust/place-dump.mjs`).
//! - [`spill`]: the temporary file large, rarely read data is kept in.
//! - [`js`]: JavaScript number and string semantics the values follow.

pub mod attributes;
mod binary;
mod column;
pub mod dump;
pub mod js;
mod lz4;
mod place;
pub mod schema;
pub mod spill;
mod strings;
mod value;
mod xml;

use std::io::{BufReader, Read};
use std::path::Path;

pub use column::Column;
pub use place::{Class, Format, Memory, Place, Property, SharedString};
pub use strings::{Encoding, Str, StrId, Strings};
pub use value::{type_id, Font, NodeType, Physical, Value};

/// An instance of a [`Place`]: instances are numbered class by class (see the crate docs).
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub struct InstId(pub u32);

/// How to read.
#[derive(Clone, Debug)]
pub struct ReadOptions {
    /// Keep long strings (script sources, binary data) zstd-compressed (default true).
    pub compress_strings: bool,
    /// Keep long binary strings and very large columns in a temporary file
    /// instead of memory ([`spill`]; default true).
    pub spill: bool,
    /// Hand the memory reading used back to the system afterwards ([`trim_heap`]; default true).
    pub trim_heap: bool,
    /// With `spill`: a column with at least this many bytes of different
    /// records is kept in the spill file, in compressed blocks (default 8 MB).
    pub cold_column_min: usize,
}

impl Default for ReadOptions {
    fn default() -> Self {
        ReadOptions { compress_strings: true, spill: true, trim_heap: true, cold_column_min: column::COLD_MIN }
    }
}

/// Hands memory the allocator keeps but no longer uses back to the system
/// (glibc's `malloc_trim`; nothing elsewhere). Reading a place frees about
/// as much as it keeps, which glibc would otherwise hold on to.
pub fn trim_heap() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        extern "C" {
            fn malloc_trim(pad: usize) -> i32;
        }
        // SAFETY: malloc_trim only releases free heap memory.
        unsafe {
            malloc_trim(0);
        }
    }
}

/// A file that could not be read.
#[derive(Debug)]
pub enum Error {
    Io(std::io::Error),
    /// Not a place file, or one the Node.js reader cannot read either.
    Format(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Io(e) => write!(f, "{e}"),
            Error::Format(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Error::Io(e)
    }
}

/// Reads a place or model file: binary files a chunk at a time, XML files whole.
pub fn read_file(path: impl AsRef<Path>, options: &ReadOptions) -> Result<Place, Error> {
    let mut file = std::fs::File::open(path)?;
    let mut head = [0u8; 8];
    let n = file.read(&mut head)?;
    use std::io::Seek;
    file.seek(std::io::SeekFrom::Start(0))?;
    let place = if n == 8 && &head == b"<roblox!" {
        binary::read(BufReader::with_capacity(1 << 16, file), options)
    } else {
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        xml::read(&bytes, options)
    };
    if options.trim_heap {
        trim_heap();
    }
    place
}

/// Reads a place or model file in memory.
pub fn read_bytes(bytes: &[u8], options: &ReadOptions) -> Result<Place, Error> {
    let place = if bytes.len() >= 8 && &bytes[..8] == b"<roblox!" { binary::read(bytes, options) } else { xml::read(bytes, options) };
    if options.trim_heap {
        trim_heap();
    }
    place
}

/// RBX_PLACE_TRACE=1: memory at points of reading (Linux), on stderr.
pub(crate) fn trace(what: &str) {
    if std::env::var_os("RBX_PLACE_TRACE").is_none() {
        return;
    }
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let field = |k: &str| status.lines().find(|l| l.starts_with(k)).and_then(|l| l.split_whitespace().nth(1)).unwrap_or("").to_string();
    eprintln!("[rbx-place] {what}: rss {} kB, peak {} kB", field("VmRSS:"), field("VmHWM:"));
}
