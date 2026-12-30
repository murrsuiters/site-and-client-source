//! Binary place files (`<roblox!`, .rbxl / .rbxm), read a chunk at a time
//! from the file, with the values `gameserver/place-reader.mjs` gives:
//! rbx-reader's property decoding as `rbx-reader-patch.mjs` patches it
//! (exact floats, UTF-8 text by the schema) and as `rbx-binary.mjs`
//! `upgradeChunk` upgrades newer chunk layouts (Content and Font as strings,
//! the newer PhysicalProperties layout, Vector3int16, AttributesSerialize
//! kept raw and put last).

use std::collections::HashMap;
use std::io::Read;

use crate::column::{Column, Layout, NONE};
use crate::js::{rbx_float, rbx_int};
use crate::place::{Builder, Format, Place, SharedString};
use crate::schema::binary_property;
use crate::strings::{Encoding, StrId};
use crate::value::{type_id as t, NodeType};
use crate::{Error, ReadOptions};

const ATTRIBUTES: &str = "AttributesSerialize";

/// A chunk's bytes, read the way rbx-reader's ByteReader reads them (but
/// failing instead of reading past the end).
struct Bytes<'a> {
    data: &'a [u8],
    at: usize,
}

fn short() -> Error {
    Error::Format("chunk ends early".into())
}

impl<'a> Bytes<'a> {
    fn new(data: &'a [u8], at: usize) -> Self {
        Bytes { data, at }
    }
    fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.at)
    }
    fn take(&mut self, n: usize) -> Result<&'a [u8], Error> {
        let s = self.data.get(self.at..self.at + n).ok_or_else(short)?;
        self.at += n;
        Ok(s)
    }
    fn u8(&mut self) -> Result<u8, Error> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> Result<u16, Error> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))
    }
    fn u32(&mut self) -> Result<u32, Error> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    /// count big-endian words stored as four byte planes.
    fn interleaved(&mut self, count: usize) -> Result<Vec<u32>, Error> {
        let b = self.take(count * 4)?;
        Ok((0..count).map(|i| u32::from_be_bytes([b[i], b[i + count], b[i + 2 * count], b[i + 3 * count]])).collect())
    }
}

/// Zigzag-decoded interleaved i32 (the format's own, as place-reader.mjs reads INST and PRNT).
fn zigzag(word: u32) -> i64 {
    ((word >> 1) as i32 ^ -((word & 1) as i32)) as i64
}

fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| b as char).collect()
}

/// Referents to instance slots (the order instances are made in).
enum RefMap {
    Dense(Vec<u32>),
    Sparse(HashMap<i64, u32>),
}

impl RefMap {
    fn get(&self, referent: i64) -> Option<u32> {
        match self {
            RefMap::Dense(v) => usize::try_from(referent).ok().and_then(|r| v.get(r)).copied().filter(|&s| s != NONE),
            RefMap::Sparse(m) => m.get(&referent).copied(),
        }
    }
    fn set(&mut self, referent: i64, slot: u32) {
        if let RefMap::Dense(v) = self {
            if referent >= 0 && (referent as usize) < (1 << 24).max(v.len() * 2 + 1024) {
                let r = referent as usize;
                if r >= v.len() {
                    v.resize(r + 1, NONE);
                }
                v[r] = slot;
                return;
            }
            let sparse: HashMap<i64, u32> = v.iter().enumerate().filter(|(_, &s)| s != NONE).map(|(r, &s)| (r as i64, s)).collect();
            *self = RefMap::Sparse(sparse);
        }
        if let RefMap::Sparse(m) = self {
            m.insert(referent, slot);
        }
    }
}

struct Reader {
    b: Builder,
    /// INST group id -> class index.
    groups: HashMap<u32, u32>,
    refs: RefMap,
    /// Per instance (numbered as made: class by class), its referent.
    referents: Vec<u32>,
    /// PRNT records: child, and parent (ROOT: -1, a root; NONE: no such instance).
    link_child: Vec<u32>,
    link_parent: Vec<u32>,
}

const ROOT: u32 = NONE - 1;

/// Reads a binary file from `input` (positioned after nothing: the whole file).
pub(crate) fn read<R: Read>(mut input: R, options: &ReadOptions) -> Result<Place, Error> {
    let mut header = [0u8; 32];
    input.read_exact(&mut header).map_err(|_| Error::Format("not a place file".into()))?;
    if &header[..8] != b"<roblox!" {
        return Err(Error::Format("not a binary place file".into()));
    }
    let mut r = Reader { b: Builder::new(options), groups: HashMap::new(), refs: RefMap::Dense(Vec::new()), referents: Vec::new(), link_child: Vec::new(), link_parent: Vec::new() };
    let mut raw: Vec<u8> = Vec::new();
    let mut data: Vec<u8> = Vec::new();
    let mut zstd = ruzstd::decoding::FrameDecoder::new();
    loop {
        let mut head = [0u8; 16];
        if !read_full(&mut input, &mut head)? {
            break;
        }
        let name = &head[..4];
        let compressed = u32::from_le_bytes(head[4..8].try_into().unwrap()) as usize;
        let size = u32::from_le_bytes(head[8..12].try_into().unwrap()) as usize;
        if name == b"END\0" {
            break;
        }
        let length = if compressed != 0 { compressed } else { size };
        raw.resize(length, 0);
        input.read_exact(&mut raw).map_err(|_| Error::Format("file ends inside a chunk".into()))?;
        if !matches!(name, b"INST" | b"PROP" | b"PRNT" | b"SSTR" | b"META") {
            continue;
        }
        data.clear();
        data.resize(size, 0);
        if compressed == 0 {
            data.copy_from_slice(&raw[..size.min(raw.len())]);
        } else if raw.len() >= 4 && raw[..4] == [0x28, 0xB5, 0x2F, 0xFD] {
            let n = zstd.decode_all(&raw, &mut data).map_err(|e| Error::Format(format!("zstd chunk: {e}")))?;
            if n != size {
                return Err(Error::Format("zstd chunk size mismatch".into()));
            }
        } else {
            crate::lz4::decompress_block(&raw, &mut data).map_err(|e| Error::Format(e.into()))?;
        }
        if std::env::var_os("RBX_PLACE_TRACE").is_some() && size > 4 << 20 {
            crate::trace(&format!("chunk {} {} -> {}", String::from_utf8_lossy(name), length, size));
        }
        match name {
            b"INST" => r.inst(&data)?,
            b"PROP" => r.prop(&data)?,
            b"PRNT" => r.prnt(&data)?,
            b"SSTR" => r.sstr(&data)?,
            b"META" => r.meta(&data)?,
            _ => {}
        }
        // A large chunk's buffers are not kept for the rest of the file.
        if data.capacity() > 8 << 20 {
            data = Vec::new();
        }
        if raw.capacity() > 8 << 20 {
            raw = Vec::new();
        }
    }
    crate::trace("chunks read");
    drop((raw, data));
    Ok(r.finish())
}

/// Fills buf, or returns false at the end of the input (fewer than its length left).
fn read_full<R: Read>(input: &mut R, buf: &mut [u8]) -> Result<bool, Error> {
    let mut n = 0;
    while n < buf.len() {
        match input.read(&mut buf[n..]) {
            Ok(0) => return Ok(false),
            Ok(k) => n += k,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(Error::Io(e)),
        }
    }
    Ok(true)
}

impl Reader {
    fn inst(&mut self, data: &[u8]) -> Result<(), Error> {
        let mut c = Bytes::new(data, 0);
        let group = c.u32()?;
        let n = c.u32()? as usize;
        let name = latin1(c.take(n)?);
        c.u8()?;
        let count = c.u32()? as usize;
        let words = c.interleaved(count)?;
        let class = self.b.new_class(name);
        self.groups.insert(group, class);
        let mut referent = 0i64;
        self.b.classes[class as usize].count = count as u32;
        for w in words {
            referent += zigzag(w);
            if !(0..ROOT as i64).contains(&referent) {
                return Err(Error::Format("referent out of range".into()));
            }
            if self.refs.get(referent).is_some() {
                return Err(Error::Format(format!("referent {referent} used twice")));
            }
            let slot = self.referents.len() as u32;
            self.referents.push(referent as u32);
            self.refs.set(referent, slot);
        }
        Ok(())
    }

    fn prnt(&mut self, data: &[u8]) -> Result<(), Error> {
        let mut c = Bytes::new(data, 1);
        let count = c.u32()? as usize;
        let children = c.interleaved(count)?;
        let parents = c.interleaved(count)?;
        let (mut child, mut parent) = (0i64, 0i64);
        for i in 0..count {
            child += zigzag(children[i]);
            parent += zigzag(parents[i]);
            let Some(slot) = self.refs.get(child) else { continue };
            let target = if parent == -1 { ROOT } else { self.refs.get(parent).unwrap_or(NONE) };
            self.link_child.push(slot);
            self.link_parent.push(target);
        }
        Ok(())
    }

    fn sstr(&mut self, data: &[u8]) -> Result<(), Error> {
        let mut c = Bytes::new(data, 0);
        c.u32()?;
        let count = c.u32()? as usize;
        // rbx-reader numbers them from 0 in each SSTR chunk.
        let mut list = Vec::with_capacity(count);
        for _ in 0..count {
            let md5: [u8; 16] = c.take(16)?.try_into().unwrap();
            let n = c.u32()? as usize;
            let value = self.b.strings.intern(c.take(n)?, Encoding::Latin1);
            list.push(SharedString { md5, value });
        }
        for (i, s) in list.into_iter().enumerate() {
            if i < self.b.shared.len() {
                self.b.shared[i] = s;
            } else {
                self.b.shared.push(s);
            }
        }
        Ok(())
    }

    fn meta(&mut self, data: &[u8]) -> Result<(), Error> {
        let mut c = Bytes::new(data, 0);
        let count = c.u32()?;
        for _ in 0..count {
            let n = c.u32()? as usize;
            let key = latin1(c.take(n)?);
            let n = c.u32()? as usize;
            let value = latin1(c.take(n)?);
            self.b.meta.push((key, value));
        }
        Ok(())
    }

    fn string(&mut self, bytes: &[u8], text: bool) -> StrId {
        let encoding = if text && std::str::from_utf8(bytes).is_ok() { Encoding::Utf8 } else { Encoding::Latin1 };
        self.b.strings.intern(bytes, encoding)
    }

    fn prop(&mut self, data: &[u8]) -> Result<(), Error> {
        let mut c = Bytes::new(data, 0);
        let group = c.u32()?;
        let n = c.u32()? as usize;
        let name = latin1(c.take(n)?);
        let class = *self.groups.get(&group).ok_or_else(|| Error::Format(format!("property {name} of an unknown class")))?;
        let count = self.b.classes[class as usize].count as usize;
        if c.remaining() == 0 || count == 0 {
            return Ok(());
        }
        if name == "UniqueId" || name == "HistoryId" {
            // Left out, as by the Node.js reader: 16 random bytes per instance nothing reads.
            return Ok(());
        }
        let class_name = self.b.classes[class as usize].name.clone();
        let text = !binary_property(&class_name, &name);
        let at = c.at;
        let ty = data[at];
        // rbx-binary.mjs upgradeChunk: newer layouts as rbx-reader reads them.
        let upgraded = match ty {
            t::CONTENT => self.content(&name, data, at + 1, count, text)?,
            t::FONT => self.font(&name, data, at + 1, count)?,
            t::PHYSICAL_PROPERTIES => physical_new(&name, data, at + 1, count),
            t::VECTOR3_INT16 => vector3int16(&name, data, at + 1, count),
            _ => None,
        };
        let mut column = match upgraded {
            Some(column) => column,
            None => self.plain(name, data, at, count, text)?,
        };
        // Binary files' values are final: packed now, so a large column is
        // small (or on disk) before the next is read.
        self.b.pack(&mut column, count);
        let columns = &mut self.b.classes[class as usize].columns;
        match columns.iter().position(|c| c.name == column.name) {
            Some(i) => {
                if columns[i].node_type != column.node_type {
                    return Err(Error::Format(format!("Property type mismatch: {} !== {}", column.node_type.name(), columns[i].node_type.name())));
                }
                columns[i] = column;
            }
            None => columns.push(column),
        }
        Ok(())
    }

    /// Content (0x22): source kinds, then the URIs, then object references;
    /// the Node.js reader has the URI or "" (strings).
    fn content(&mut self, name: &str, data: &[u8], at: usize, count: usize, text: bool) -> Result<Option<Column>, Error> {
        let mut c = Bytes::new(data, at);
        let Ok(kinds) = c.interleaved(count) else { return Ok(None) };
        let kinds: Vec<i64> = kinds.into_iter().map(zigzag).collect();
        let Ok(uri_count) = c.u32() else { return Ok(None) };
        if uri_count as usize != kinds.iter().filter(|&&k| k == 1).count() {
            return Ok(None);
        }
        let mut uris = Vec::with_capacity(uri_count as usize);
        for _ in 0..uri_count {
            let Ok(n) = c.u32() else { return Ok(None) };
            let Ok(bytes) = c.take(n as usize) else { return Ok(None) };
            uris.push(bytes);
        }
        let mut column = Column::new(name.to_string(), NodeType::String, Layout::Str, count);
        let mut next = 0;
        for (row, kind) in kinds.into_iter().enumerate() {
            let id = if kind == 1 {
                next += 1;
                self.string(uris[next - 1], text)
            } else {
                StrId(0)
            };
            column.row_mut(row).copy_from_slice(&id.0.to_le_bytes());
        }
        Ok(Some(column))
    }

    /// Font (0x20): the Node.js reader has `{"family","weight","italic"}` JSON text.
    fn font(&mut self, name: &str, data: &[u8], at: usize, count: usize) -> Result<Option<Column>, Error> {
        let mut c = Bytes::new(data, at);
        let mut rows = Vec::with_capacity(count);
        for _ in 0..count {
            let read = (|| -> Result<_, Error> {
                let n = c.u32()? as usize;
                let family = c.take(n)?;
                let weight = c.u16()?;
                let style = c.u8()?;
                let n = c.u32()? as usize;
                let face = c.take(n)?;
                Ok((family, weight, style, face))
            })();
            match read {
                Ok(r) => rows.push(r),
                Err(_) => return Ok(None),
            }
        }
        if c.at != data.len() {
            return Ok(None);
        }
        let mut column = Column::new(name.to_string(), NodeType::String, Layout::Font, count);
        for (row, (family, weight, style, face)) in rows.into_iter().enumerate() {
            let family = self.b.strings.intern(family, Encoding::Utf8);
            let face = self.b.strings.intern(face, Encoding::Latin1);
            let out = column.row_mut(row);
            out[0..4].copy_from_slice(&family.0.to_le_bytes());
            out[4..6].copy_from_slice(&weight.to_le_bytes());
            out[6] = style;
            out[7..11].copy_from_slice(&face.0.to_le_bytes());
        }
        Ok(Some(column))
    }

    /// A chunk rbx-reader reads itself (rbx-reader's parsePROP).
    fn plain(&mut self, name: String, data: &[u8], at: usize, count: usize, text: bool) -> Result<Column, Error> {
        let mut c = Bytes::new(data, at);
        let mut ty = c.u8()?;
        let optional = ty == t::OPTIONAL;
        if optional {
            ty = c.u8()?;
        }
        let mut column = self.values(&name, &mut c, ty, count, text, data)?;
        if optional {
            // A bool array follows; without it every value is "<Optional>".
            let ok = c.remaining() > 0 && data[c.at] == t::BOOL && c.remaining() - 1 == count;
            if ok {
                c.at += 1;
                for row in 0..count {
                    let present = data[c.at + row] != 0;
                    column.set_present(row, count, present);
                }
            } else if column.node_type != NodeType::RustOnly {
                column = Column::new(name, column.node_type, Layout::Placeholder("<Optional>"), count);
            }
        }
        Ok(column)
    }

    /// Values of one type for every instance of the class (rbx-reader's switch).
    fn values(&mut self, name: &str, c: &mut Bytes, ty: u8, count: usize, text: bool, data: &[u8]) -> Result<Column, Error> {
        let name = name.to_string();
        let floats = |c: &mut Bytes, column: &mut Column, n: usize| -> Result<(), Error> {
            for k in 0..n {
                let words = c.interleaved(count)?;
                for (row, w) in words.into_iter().enumerate() {
                    column.row_mut(row)[4 * k..4 * k + 4].copy_from_slice(&rbx_float(w).to_le_bytes());
                }
            }
            Ok(())
        };
        let words_into = |c: &mut Bytes, column: &mut Column, offset: usize| -> Result<(), Error> {
            let words = c.interleaved(count)?;
            for (row, w) in words.into_iter().enumerate() {
                column.row_mut(row)[offset..offset + 4].copy_from_slice(&w.to_le_bytes());
            }
            Ok(())
        };
        let column = match ty {
            t::STRING => {
                let mut column = Column::new(name, NodeType::String, Layout::Str, count);
                for row in 0..count {
                    let n = c.u32()? as usize;
                    let bytes = c.take(n)?;
                    let id = self.string(bytes, text);
                    column.row_mut(row).copy_from_slice(&id.0.to_le_bytes());
                }
                column
            }
            t::BOOL => {
                let mut column = Column::new(name, NodeType::Bool, Layout::Bool, count);
                for row in 0..count {
                    column.row_mut(row)[0] = (c.u8()? != 0) as u8;
                }
                column
            }
            t::INT => {
                let mut column = Column::new(name, NodeType::Int, Layout::RbxInt, count);
                words_into(c, &mut column, 0)?;
                column
            }
            t::FLOAT => {
                let mut column = Column::new(name, NodeType::Float, Layout::F32(1), count);
                floats(c, &mut column, 1)?;
                column
            }
            t::DOUBLE => {
                let mut column = Column::new(name, NodeType::Double, Layout::DoubleBits, count);
                for row in 0..count {
                    let b = c.take(8)?;
                    column.row_mut(row).copy_from_slice(b);
                }
                column
            }
            t::UDIM => {
                let mut column = Column::new(name, NodeType::UDim, Layout::UDim, count);
                floats(c, &mut column, 1)?;
                words_into(c, &mut column, 4)?;
                column
            }
            t::UDIM2 => {
                let mut column = Column::new(name, NodeType::UDim2, Layout::UDim2, count);
                floats(c, &mut column, 2)?;
                words_into(c, &mut column, 8)?;
                words_into(c, &mut column, 12)?;
                column
            }
            t::RAY => {
                let mut column = Column::new(name, NodeType::Ray, Layout::F32(6), count);
                for row in 0..count {
                    for k in 0..6 {
                        let v = rbx_float(c.u32()?);
                        column.row_mut(row)[4 * k..4 * k + 4].copy_from_slice(&v.to_le_bytes());
                    }
                }
                column
            }
            t::FACES | t::AXES => {
                let (node_type, layout) = if ty == t::FACES { (NodeType::Faces, Layout::Faces) } else { (NodeType::Axes, Layout::Axes) };
                let mut column = Column::new(name, node_type, layout, count);
                for row in 0..count {
                    column.row_mut(row)[0] = c.u8()?;
                }
                column
            }
            t::BRICK_COLOR | t::ENUM => {
                let node_type = if ty == t::ENUM { NodeType::Enum } else { NodeType::BrickColor };
                let mut column = Column::new(name, node_type, Layout::RbxUint, count);
                words_into(c, &mut column, 0)?;
                column
            }
            t::COLOR3 | t::VECTOR2 | t::VECTOR3 | t::RECT | t::NUMBER_RANGE => {
                let (node_type, n) = match ty {
                    t::COLOR3 => (NodeType::Color3, 3),
                    t::VECTOR2 => (NodeType::Vector2, 2),
                    t::VECTOR3 => (NodeType::Vector3, 3),
                    t::RECT => (NodeType::Rect2D, 4),
                    _ => (NodeType::NumberRange, 2),
                };
                let mut column = Column::new(name, node_type, Layout::F32(n as u8), count);
                if ty == t::NUMBER_RANGE {
                    for row in 0..count {
                        for k in 0..2 {
                            let v = f32::from_bits(c.u32()?);
                            column.row_mut(row)[4 * k..4 * k + 4].copy_from_slice(&v.to_le_bytes());
                        }
                    }
                } else {
                    floats(c, &mut column, n)?;
                }
                column
            }
            t::CFRAME => {
                let mut column = Column::new(name, NodeType::CFrame, Layout::F32(12), count);
                for row in 0..count {
                    let id = c.u8()?;
                    let mut m = [0f64; 9];
                    if id != 0 {
                        const FACES: [[f64; 3]; 6] = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.], [-1., 0., 0.], [0., -1., 0.], [0., 0., -1.]];
                        let k = id as usize - 1;
                        let right = *FACES.get(k / 6).ok_or_else(|| Error::Format(format!("CFrame rotation id {id}")))?;
                        let up = FACES[k % 6];
                        let back = [right[1] * up[2] - up[1] * right[2], right[2] * up[0] - up[2] * right[0], right[0] * up[1] - up[0] * right[1]];
                        for i in 0..3 {
                            m[i * 3] = right[i];
                            m[i * 3 + 1] = up[i];
                            m[i * 3 + 2] = back[i];
                        }
                        let out = column.row_mut(row);
                        for (i, v) in m.iter().enumerate() {
                            out[12 + 4 * i..16 + 4 * i].copy_from_slice(&(*v as f32).to_le_bytes());
                        }
                    } else {
                        let b = c.take(36)?;
                        column.row_mut(row)[12..48].copy_from_slice(b);
                    }
                }
                floats(c, &mut column, 3)?;
                column
            }
            t::REF => {
                let mut column = Column::new(name, NodeType::Instance, Layout::Ref, count);
                let words = c.interleaved(count)?;
                let mut referent = 0f64;
                for (row, w) in words.into_iter().enumerate() {
                    referent += rbx_int(w);
                    let slot = if referent >= 0.0 && referent.fract() == 0.0 && referent < 9e15 { self.refs.get(referent as i64).unwrap_or(NONE) } else { NONE };
                    column.row_mut(row).copy_from_slice(&slot.to_le_bytes());
                }
                column
            }
            t::NUMBER_SEQUENCE | t::COLOR_SEQUENCE => {
                let (node_type, layout, per) = if ty == t::NUMBER_SEQUENCE { (NodeType::NumberSequence, Layout::NumSeq, 3) } else { (NodeType::ColorSequence, Layout::ColorSeq, 5) };
                let mut column = Column::new(name, node_type, layout, count);
                let mut extra = Vec::new();
                for row in 0..count {
                    let n = c.u32()? as usize;
                    let start = (extra.len() / 4) as u32;
                    extra.extend_from_slice(c.take(n * per * 4)?);
                    let out = column.row_mut(row);
                    out[0..4].copy_from_slice(&start.to_le_bytes());
                    out[4..8].copy_from_slice(&(n as u32).to_le_bytes());
                }
                column.extra = extra;
                column
            }
            t::PHYSICAL_PROPERTIES => {
                // The older layout rbx-reader knows (reached when the newer one does not fit).
                let mut column = Column::new(name, NodeType::PhysicalProperties, Layout::Phys, count);
                for row in 0..count {
                    let enabled = c.u8()? != 0;
                    column.row_mut(row)[0] = enabled as u8;
                    if enabled {
                        for k in 0..5 {
                            let v = rbx_float(c.u32()?);
                            column.row_mut(row)[1 + 4 * k..5 + 4 * k].copy_from_slice(&v.to_le_bytes());
                        }
                    }
                }
                column
            }
            t::COLOR3_UINT8 => {
                let mut column = Column::new(name, NodeType::Color3, Layout::Color3u8, count);
                let b = c.take(count * 3)?;
                for row in 0..count {
                    column.row_mut(row).copy_from_slice(&[b[row], b[row + count], b[row + 2 * count]]);
                }
                column
            }
            t::INT64 => {
                let mut column = Column::new(name, NodeType::Int64, Layout::Int64, count);
                let b = c.take(count * 8)?;
                for row in 0..count {
                    let mut z = 0u64;
                    for k in 0..8 {
                        z = (z << 8) | b[row + k * count] as u64;
                    }
                    let v = ((z >> 1) as i64) ^ -((z & 1) as i64);
                    column.row_mut(row).copy_from_slice(&v.to_le_bytes());
                }
                column
            }
            t::SHARED_STRING => {
                let mut column = Column::new(name, NodeType::SharedString, Layout::Shared, count);
                let words = c.interleaved(count)?;
                for (row, w) in words.into_iter().enumerate() {
                    if w as usize >= self.b.shared.len() {
                        return Err(Error::Format("Cannot read properties of undefined (reading 'value'): shared string index".into()));
                    }
                    column.row_mut(row).copy_from_slice(&w.to_le_bytes());
                }
                column
            }
            t::BYTECODE => Column::new(name, NodeType::UnknownScriptFormat, Layout::Placeholder("<UnknownScriptFormat>"), count),
            t::UNIQUE_ID => {
                let mut column = Column::new(name, NodeType::UniqueId, Layout::UniqueId, count);
                let b = c.take(count * 16)?;
                for row in 0..count {
                    for j in 0..16 {
                        column.row_mut(row)[j] = b[j * count + row];
                    }
                }
                column
            }
            t::VECTOR2_INT16 if c.remaining() >= count * 4 => {
                // Not read by the Node.js reader: two little-endian i16 per instance.
                let mut column = Column::new(name, NodeType::RustOnly, Layout::V2i16, count);
                let b = c.take(count * 4)?;
                for row in 0..count {
                    column.row_mut(row).copy_from_slice(&b[4 * row..4 * row + 4]);
                }
                column
            }
            _ => {
                // A type the Node.js reader leaves out: the column's bytes, kept as they are.
                let mut column = Column::new(name, NodeType::RustOnly, Layout::Raw(ty), count);
                column.extra = data[c.at..].to_vec();
                c.at = data.len();
                if column.extra.iter().all(|&b| b == 0) {
                    let n = column.extra.len();
                    column.extra = Vec::new();
                    column.extra.extend_from_slice(&(n as u32).to_le_bytes());
                    column.layout = Layout::Raw(ty | 0x80);
                }
                column
            }
        };
        Ok(column)
    }

    fn finish(mut self) -> Place {
        // AttributesSerialize last (place-reader.mjs sets it after everything else).
        for class in &mut self.b.classes {
            if let Some(i) = class.columns.iter().position(|c| c.name == ATTRIBUTES) {
                let mut column = class.columns.remove(i);
                column.node_type = if column.node_type == NodeType::RustOnly { NodeType::RustOnly } else { NodeType::String };
                class.columns.push(column);
            }
        }
        // The tree: a child's parent is the last PRNT record that gives it one;
        // it is among that parent's children where that record puts it.
        let n = self.referents.len();
        self.refs = RefMap::Dense(Vec::new());
        let mut parents = vec![NONE; n];
        let mut last = vec![u32::MAX; n];
        let mut roots = Vec::new();
        for (i, (&child, &parent)) in self.link_child.iter().zip(&self.link_parent).enumerate() {
            if parent == ROOT {
                roots.push(child);
            } else {
                parents[child as usize] = parent;
                last[child as usize] = i as u32;
            }
        }
        let child_order: Vec<u32> = self
            .link_child
            .iter()
            .zip(&self.link_parent)
            .enumerate()
            .filter(|&(i, (&child, &parent))| parent != ROOT && last[child as usize] == i as u32 && parents[child as usize] != NONE)
            .map(|(_, (&child, _))| child)
            .collect();
        drop(last);
        self.link_child = Vec::new();
        self.link_parent = Vec::new();
        let referents = std::mem::take(&mut self.referents);
        self.b.finish(Format::Binary, parents, referents, child_order, roots, true)
    }
}

/// PhysicalProperties (0x19) in either layout: 00 / 01 + five floats, or
/// 02 / 03 + six (the sixth AcousticAbsorption). None: not this layout
/// (rbx-reader's older reading applies).
fn physical_new(name: &str, data: &[u8], at: usize, count: usize) -> Option<Column> {
    let mut column = Column::new(name.to_string(), NodeType::PhysicalProperties, Layout::Phys, count);
    let mut i = at;
    for row in 0..count {
        let flag = *data.get(i)?;
        match flag {
            0 | 2 => i += 1,
            1 | 3 => {
                let n = if flag == 3 { 6 } else { 5 };
                let b = data.get(i + 1..i + 1 + 4 * n)?;
                let out = column.row_mut(row);
                out[0] = if flag == 3 { 3 } else { 1 };
                out[1..1 + 4 * n].copy_from_slice(b);
                i += 1 + 4 * n;
            }
            _ => return None,
        }
    }
    (i == data.len()).then_some(column)
}

/// Vector3int16 (0x14): three little-endian i16 per instance (the Node.js reader: a Vector3).
fn vector3int16(name: &str, data: &[u8], at: usize, count: usize) -> Option<Column> {
    if data.len() != at + 6 * count {
        return None;
    }
    let mut column = Column::new(name.to_string(), NodeType::Vector3, Layout::V3i16, count);
    for row in 0..count {
        column.row_mut(row).copy_from_slice(&data[at + 6 * row..at + 6 * row + 6]);
    }
    Some(column)
}
