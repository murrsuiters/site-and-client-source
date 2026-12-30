//! The place's strings: each different string once, in one arena (script
//! sources, names, mesh ids and binary data a place repeats thousands of
//! times are stored once). Long strings are kept zstd-compressed and
//! decompressed when read.

use std::borrow::Cow;
use std::sync::Arc;

use crate::spill::Spill;

/// A string of the place's [`Strings`].
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub struct StrId(pub(crate) u32);

impl StrId {
    /// The id of the i-th string of a [`Strings`] (0 is the empty string).
    pub fn from_index(i: u32) -> StrId {
        StrId(i)
    }

    /// Its index.
    pub fn index(self) -> u32 {
        self.0
    }
}

/// How a stored string's bytes read as the JavaScript string the Node.js
/// reader gives.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum Encoding {
    /// One character per byte (binary data, and text that is not valid UTF-8).
    Latin1,
    /// UTF-8 text (WTF-8: lone surrogates of XML character references kept).
    Utf8,
}

#[derive(Copy, Clone)]
struct Entry {
    /// Offset in the arena, or in the spill file when `SPILLED`.
    at: u64,
    /// Length as stored (compressed length when `packed`).
    stored: u32,
    /// Length of the string.
    len: u32,
    flags: u8,
}
const UTF8: u8 = 1;
const PACKED: u8 = 2;
const SPILLED: u8 = 4;

/// Strings at least this long are kept compressed when that saves a quarter.
pub const PACK_MIN: usize = 512;
/// Binary strings (Latin-1) stored at least this long go to the spill file
/// when there is one (physics data of meshes and unions, terrain).
pub const SPILL_MIN: usize = 1024;

/// The place's strings (see the module docs).
pub struct Strings {
    data: Vec<u8>,
    entries: Vec<Entry>,
    /// Build-time hash index: StrId + 1 per slot, 0 = empty.
    slots: Vec<u32>,
    hashes: Vec<u32>,
    /// While the place is read: the spill file being written.
    building: Option<Spill>,
    /// Afterwards: the spill file.
    spill: Option<Arc<Spill>>,
    spilled: u64,
    pack: bool,
}

/// A string read from [`Strings`]: its bytes and how they read as text.
#[derive(Clone, Debug)]
pub struct Str<'a> {
    pub bytes: Cow<'a, [u8]>,
    pub encoding: Encoding,
}

impl<'a> Str<'a> {
    /// The text the Node.js server sends for it (Latin-1 bytes become their characters).
    pub fn text(&self) -> Cow<'_, str> {
        match self.encoding {
            Encoding::Utf8 => String::from_utf8_lossy(&self.bytes),
            Encoding::Latin1 => {
                if self.bytes.is_ascii() {
                    Cow::Borrowed(std::str::from_utf8(&self.bytes).unwrap())
                } else {
                    Cow::Owned(self.bytes.iter().map(|&b| b as char).collect())
                }
            }
        }
    }

    /// The bytes as Node's `Buffer.from(value, "latin1")` gives them (binary
    /// properties: the file's bytes).
    pub fn latin1_bytes(&self) -> Cow<'_, [u8]> {
        match self.encoding {
            Encoding::Latin1 => Cow::Borrowed(&self.bytes),
            Encoding::Utf8 => {
                if self.bytes.is_ascii() {
                    Cow::Borrowed(&self.bytes)
                } else {
                    Cow::Owned(crate::js::wtf8_units(&self.bytes).map(|u| u as u8).collect())
                }
            }
        }
    }

    /// The JavaScript string's UTF-16 code units.
    pub fn units(&self) -> Box<dyn Iterator<Item = u16> + '_> {
        match self.encoding {
            Encoding::Latin1 => Box::new(self.bytes.iter().map(|&b| b as u16)),
            Encoding::Utf8 => Box::new(crate::js::wtf8_units(&self.bytes)),
        }
    }

    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }
}

fn hash(bytes: &[u8], utf8: bool) -> u32 {
    // FxHash over 8-byte words, then a final mix.
    const K: u64 = 0x517c_c1b7_2722_0a95;
    let mut h: u64 = (bytes.len() as u64) ^ ((utf8 as u64) << 63);
    let mut chunks = bytes.chunks_exact(8);
    for c in &mut chunks {
        h = (h.rotate_left(5) ^ u64::from_le_bytes(c.try_into().unwrap())).wrapping_mul(K);
    }
    let mut tail = 0u64;
    for (i, &b) in chunks.remainder().iter().enumerate() {
        tail |= (b as u64) << (8 * i);
    }
    h = (h.rotate_left(5) ^ tail).wrapping_mul(K);
    h ^= h >> 29;
    h = h.wrapping_mul(0xbf58_476d_1ce4_e5b9);
    (h ^ (h >> 32)) as u32
}

impl Default for Strings {
    fn default() -> Self {
        Self::new()
    }
}

impl Strings {
    pub fn new() -> Self {
        Self::building(None, true)
    }

    /// Strings of a place being read: long binary strings go to `spill` as
    /// they are added; `pack`: long strings are compressed.
    pub(crate) fn building(spill: Option<Spill>, pack: bool) -> Self {
        let mut s = Strings { data: Vec::new(), entries: Vec::new(), slots: vec![0; 1024], hashes: Vec::new(), building: spill, spill: None, spilled: 0, pack };
        // StrId(0) is always the empty string.
        s.intern(b"", Encoding::Latin1);
        s
    }

    /// The spill file being written while the place is read.
    pub(crate) fn spill_mut(&mut self) -> Option<&mut Spill> {
        self.building.as_mut()
    }

    /// Whether a stored entry holds these bytes.
    fn holds(&self, e: &Entry, bytes: &[u8]) -> bool {
        if e.flags & SPILLED == 0 {
            return &self.data[e.at as usize..e.at as usize + e.stored as usize] == bytes;
        }
        self.read_entry(e).as_ref() == bytes
    }

    /// An entry's bytes, read back and decompressed as needed.
    fn read_entry(&self, e: &Entry) -> Cow<'_, [u8]> {
        let stored: Cow<'_, [u8]> = if e.flags & SPILLED != 0 {
            let mut buf = vec![0u8; e.stored as usize];
            let spill = self.spill.as_deref().or(self.building.as_ref()).expect("the place's spill file");
            spill.read(e.at, &mut buf).expect("reading the place's spill file");
            Cow::Owned(buf)
        } else {
            Cow::Borrowed(&self.data[e.at as usize..e.at as usize + e.stored as usize])
        };
        if e.flags & PACKED != 0 {
            let mut out = vec![0u8; e.len as usize];
            let mut decoder = ruzstd::decoding::FrameDecoder::new();
            let n = decoder.decode_all(&stored, &mut out).expect("a packed place string");
            debug_assert_eq!(n, out.len());
            Cow::Owned(out)
        } else {
            stored
        }
    }

    /// The empty string.
    pub const EMPTY: StrId = StrId(0);

    /// The id of a string, adding it if it is new.
    pub fn intern(&mut self, bytes: &[u8], encoding: Encoding) -> StrId {
        // ASCII reads the same either way: one entry.
        let utf8 = encoding == Encoding::Utf8 && !bytes.is_ascii();
        if bytes.is_empty() && !self.entries.is_empty() {
            return StrId(0);
        }
        let h = hash(bytes, utf8);
        let mask = self.slots.len() - 1;
        let mut i = h as usize & mask;
        loop {
            let slot = self.slots[i];
            if slot == 0 {
                break;
            }
            let id = slot - 1;
            if self.hashes[id as usize] == h {
                let e = self.entries[id as usize];
                if (e.flags & UTF8 != 0) == utf8 && e.len as usize == bytes.len() && self.holds(&e, bytes) {
                    return StrId(id);
                }
            }
            i = (i + 1) & mask;
        }
        let id = self.entries.len() as u32;
        let flags = if utf8 { UTF8 } else { 0 };
        let mut entry = None;
        if let Some(spill) = self.building.as_mut().filter(|_| !utf8 && bytes.len() >= SPILL_MIN) {
            // Long binary strings go to the spill file at once (compressed when that pays).
            // Compressed when that pays; tried only from 4 KB (most are physics
            // data of about 1 KB that does not compress), and for large ones only
            // when a 16 KB sample compresses.
            let worth = |b: &[u8]| ruzstd::encoding::compress_to_vec(b, ruzstd::encoding::CompressionLevel::Fastest);
            let sample_ok = bytes.len() < 64 << 10 || worth(&bytes[..16 << 10]).len() * 4 < (16 << 10) * 3;
            let packed = if self.pack && bytes.len() >= 4 << 10 && sample_ok { Some(worth(bytes)).filter(|p| p.len() * 4 < bytes.len() * 3) } else { None };
            let stored: &[u8] = packed.as_deref().unwrap_or(bytes);
            if let Ok(at) = spill.write(stored) {
                self.spilled += stored.len() as u64;
                let flags = flags | SPILLED | if packed.is_some() { PACKED } else { 0 };
                entry = Some(Entry { at, stored: stored.len() as u32, len: bytes.len() as u32, flags });
            }
        }
        let entry = entry.unwrap_or_else(|| {
            let at = self.data.len();
            self.data.extend_from_slice(bytes);
            Entry { at: at as u64, stored: bytes.len() as u32, len: bytes.len() as u32, flags }
        });
        self.entries.push(entry);
        self.hashes.push(h);
        self.slots[i] = id + 1;
        if self.entries.len() * 2 > self.slots.len() {
            self.grow();
        }
        StrId(id)
    }

    fn grow(&mut self) {
        let size = self.slots.len() * 2;
        let mut slots = vec![0u32; size];
        let mask = size - 1;
        for (id, &h) in self.hashes.iter().enumerate() {
            let mut i = h as usize & mask;
            while slots[i] != 0 {
                i = (i + 1) & mask;
            }
            slots[i] = id as u32 + 1;
        }
        self.slots = slots;
    }

    /// Ends adding: drops the index, compresses long strings kept in
    /// memory, and closes the spill file for writing (returned, to share
    /// with the columns kept there).
    pub(crate) fn finish(&mut self) -> Option<Arc<Spill>> {
        self.slots = Vec::new();
        self.hashes = Vec::new();
        if self.pack {
            let mut data = Vec::with_capacity(self.data.len() / 2);
            for e in self.entries.iter_mut() {
                if e.flags & SPILLED != 0 {
                    continue;
                }
                let bytes = &self.data[e.at as usize..e.at as usize + e.stored as usize];
                let mut packed = None;
                if bytes.len() >= PACK_MIN {
                    let p = ruzstd::encoding::compress_to_vec(bytes, ruzstd::encoding::CompressionLevel::Fastest);
                    if p.len() * 4 < bytes.len() * 3 {
                        packed = Some(p);
                    }
                }
                let stored: &[u8] = packed.as_deref().unwrap_or(bytes);
                let at = data.len() as u64;
                data.extend_from_slice(stored);
                *e = Entry { at, stored: stored.len() as u32, len: e.len, flags: e.flags | if packed.is_some() { PACKED } else { 0 } };
            }
            self.data = data;
        }
        self.data.shrink_to_fit();
        self.entries.shrink_to_fit();
        self.spill = self.building.take().filter(|s| s.size() > 0).map(Arc::new);
        self.spill.clone()
    }

    /// A string.
    pub fn get(&self, id: StrId) -> Str<'_> {
        let e = self.entries[id.0 as usize];
        let encoding = if e.flags & UTF8 != 0 { Encoding::Utf8 } else { Encoding::Latin1 };
        Str { bytes: self.read_entry(&e), encoding }
    }

    /// A string's length in bytes (without decompressing it).
    pub fn len_of(&self, id: StrId) -> usize {
        self.entries[id.0 as usize].len as usize
    }

    /// How many different strings there are.
    pub fn count(&self) -> usize {
        self.entries.len()
    }

    /// Bytes in the spill file.
    pub fn spilled(&self) -> u64 {
        self.spilled
    }

    /// Bytes held: (arena, strings' own length, entries).
    pub fn memory(&self) -> (usize, usize, usize) {
        let raw = self.entries.iter().map(|e| e.len as usize).sum();
        (self.data.capacity(), raw, self.entries.capacity() * std::mem::size_of::<Entry>() + self.slots.capacity() * 4 + self.hashes.capacity() * 4)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interning_and_packing() {
        let mut s = Strings::new();
        let a = s.intern(b"hello", Encoding::Latin1);
        let b = s.intern(b"hello", Encoding::Utf8); // ASCII: the same
        assert_eq!(a, b);
        let c = s.intern("h\u{e9}".as_bytes(), Encoding::Utf8);
        let d = s.intern("h\u{e9}".as_bytes(), Encoding::Latin1);
        assert_ne!(c, d);
        let long: Vec<u8> = b"local x = 1\n".iter().cycle().take(5000).copied().collect();
        let e = s.intern(&long, Encoding::Utf8);
        for i in 0..3000 {
            s.intern(format!("name{i}").as_bytes(), Encoding::Latin1);
        }
        assert_eq!(s.intern(b"name17", Encoding::Latin1), s.intern(b"name17", Encoding::Latin1));
        s.finish();
        assert_eq!(&*s.get(e).bytes, &long[..]);
        assert_eq!(s.get(c).text(), "h\u{e9}");
        assert_eq!(s.get(d).text(), "h\u{c3}\u{a9}");
        assert_eq!(s.get(Strings::EMPTY).len(), 0);
        assert!(s.memory().0 < 3000 * 8 + 1000);
    }
}
