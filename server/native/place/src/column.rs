//! A property of every instance of a class, stored as a column: one
//! fixed-size record per instance (row), the records themselves when they
//! differ, one record when every instance has the same value, or a
//! dictionary of the different records and a small index per row. A very
//! large column whose records mostly differ (GOATED(ECH)'s 666,000 animation
//! Poses' CFrames, 32 MB) is kept in the spill file instead, in compressed
//! blocks of rows read back when used.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::spill::Spill;

use crate::strings::{StrId, Strings};
use crate::value::{Font, NodeType, Physical, Value};
use crate::InstId;

/// How a row's bytes hold its value.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub(crate) enum Layout {
    /// u32 [`StrId`].
    Str,
    /// u8.
    Bool,
    /// u32 interleaved word, read as rbx-reader's `RBXInterleavedInt32`.
    RbxInt,
    /// u32 word, read as rbx-reader's `RBXInterleavedUint32` (BrickColor, Enum).
    RbxUint,
    /// n f32.
    F32(u8),
    /// n f64 (XML numbers).
    F64(u8),
    /// u64 bits of a double, read as rbx-reader's `ParseDouble`.
    DoubleBits,
    /// f32 scale, u32 offset word.
    UDim,
    /// f32 x scale, f32 y scale, u32 x offset word, u32 y offset word.
    UDim2,
    /// 4 f64: x scale, x offset, y scale, y offset.
    UDim2F64,
    /// u8 bits.
    Faces,
    Axes,
    /// 3 u8.
    Color3u8,
    /// 3 i16.
    V3i16,
    /// 2 i16.
    V2i16,
    /// u32 [`InstId`] or [`NONE`].
    Ref,
    /// u32 start, u32 count into the column's f32 data (3 per keypoint).
    NumSeq,
    /// The same, 5 f32 per keypoint.
    ColorSeq,
    /// u8 flags (1 custom, 2 acoustic), 6 f32.
    Phys,
    /// u8 custom, u8 mask of the numbers given, 5 f64.
    PhysF64,
    /// i64.
    Int64,
    /// u32 index into the place's shared strings.
    Shared,
    /// 16 bytes.
    UniqueId,
    /// u32 family, u16 weight, u8 style, u32 cached face id.
    Font,
    /// No row data: every row is this text.
    Placeholder(&'static str),
    /// No row data: the column's bytes in the file (a type the Node.js reader leaves out).
    Raw(u8),
}

pub(crate) const NONE: u32 = u32::MAX;

impl Layout {
    pub(crate) fn stride(self) -> usize {
        match self {
            Layout::Str | Layout::RbxInt | Layout::RbxUint | Layout::Ref | Layout::Shared => 4,
            Layout::Bool | Layout::Faces | Layout::Axes => 1,
            Layout::F32(n) => 4 * n as usize,
            Layout::F64(n) => 8 * n as usize,
            Layout::DoubleBits | Layout::Int64 => 8,
            Layout::UDim => 8,
            Layout::UDim2 => 16,
            Layout::UDim2F64 => 32,
            Layout::Color3u8 => 3,
            Layout::V3i16 => 6,
            Layout::V2i16 => 4,
            Layout::NumSeq | Layout::ColorSeq => 8,
            Layout::Phys => 25,
            Layout::PhysF64 => 42,
            Layout::UniqueId => 16,
            Layout::Font => 11,
            Layout::Placeholder(_) | Layout::Raw(_) => 0,
        }
    }
}

enum Rows {
    Plain(Vec<u8>),
    Const(Box<[u8]>),
    Dict { values: Vec<u8>, index: Index },
    /// In the spill file: zstd blocks of BLOCK_ROWS rows (offset, length),
    /// and the last block read.
    Cold { blocks: Vec<(u64, u32)>, spill: Option<Arc<Spill>>, cache: Mutex<(usize, Vec<u8>)> },
}

/// Rows per compressed block of a cold column.
const BLOCK_ROWS: usize = 1024;
/// Columns with at least this many bytes of different records go to the
/// spill file (the default of [`crate::ReadOptions::cold_column_min`]).
pub const COLD_MIN: usize = 8 << 20;
/// The widest record (XML CFrame: 12 f64).
const MAX_STRIDE: usize = 96;

enum Index {
    U8(Vec<u8>),
    U16(Vec<u16>),
    U32(Vec<u32>),
}

/// One property of a class's instances (see the module docs).
pub struct Column {
    pub(crate) name: String,
    pub(crate) node_type: NodeType,
    pub(crate) layout: Layout,
    rows: Rows,
    /// Which rows have a value (None: all of them).
    present: Option<Vec<u64>>,
    /// Keypoints (f32) of sequences; the file's bytes of a Raw column.
    pub(crate) extra: Vec<u8>,
    /// Rows of a cold column.
    cold_rows: usize,
}

impl Column {
    pub(crate) fn new(name: String, node_type: NodeType, layout: Layout, rows: usize) -> Column {
        Column { name, node_type, layout, rows: Rows::Plain(vec![0; rows * layout.stride()]), present: None, extra: Vec::new(), cold_rows: 0 }
    }

    /// A column being built where rows have no value until given one (XML).
    pub(crate) fn new_sparse(name: String, node_type: NodeType, layout: Layout) -> Column {
        Column { name, node_type, layout, rows: Rows::Plain(Vec::new()), present: Some(Vec::new()), extra: Vec::new(), cold_rows: 0 }
    }

    /// Sizes the presence bits to `rows` rows (XML, when done).
    pub(crate) fn fit_present(&mut self, rows: usize) {
        if let Some(bits) = &mut self.present {
            bits.resize(rows.div_ceil(64), 0);
            if bits.iter().all(|&w| w == 0) && rows > 0 {
                return;
            }
            let full = (0..rows).all(|r| bits[r / 64] & (1 << (r % 64)) != 0);
            if full {
                self.present = None;
            }
        }
    }

    /// The property's name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Its type as the Node.js reader names it.
    pub fn node_type(&self) -> NodeType {
        self.node_type
    }

    /// The row's bytes to fill (a plain column being built).
    pub(crate) fn row_mut(&mut self, row: usize) -> &mut [u8] {
        let s = self.layout.stride();
        match &mut self.rows {
            Rows::Plain(v) => &mut v[row * s..(row + 1) * s],
            _ => panic!("column already packed"),
        }
    }

    /// Grows a column being built to `rows` rows (XML).
    pub(crate) fn grow(&mut self, rows: usize) {
        let s = self.layout.stride();
        if let Rows::Plain(v) = &mut self.rows {
            if v.len() < rows * s {
                v.resize(rows * s, 0);
            }
        }
    }

    /// Marks which rows have a value (every other row has none).
    pub(crate) fn set_present(&mut self, row: usize, rows: usize, present: bool) {
        let bits = self.present.get_or_insert_with(|| {
            let mut all = vec![!0u64; rows.div_ceil(64)];
            if !rows.is_multiple_of(64) {
                if let Some(last) = all.last_mut() {
                    *last = (1u64 << (rows % 64)) - 1;
                }
            }
            all
        });
        if bits.len() < rows.div_ceil(64) {
            bits.resize(rows.div_ceil(64), 0);
        }
        if present {
            bits[row / 64] |= 1 << (row % 64);
        } else {
            bits[row / 64] &= !(1 << (row % 64));
        }
    }

    /// Whether a row has a value.
    pub fn has(&self, row: usize) -> bool {
        match &self.present {
            None => true,
            Some(bits) => bits.get(row / 64).is_some_and(|w| w & (1 << (row % 64)) != 0),
        }
    }

    /// Calls f with the row's bytes.
    pub(crate) fn with_row<R>(&self, row: usize, f: impl FnOnce(&[u8]) -> R) -> R {
        let s = self.layout.stride();
        match &self.rows {
            Rows::Plain(v) => f(&v[row * s..(row + 1) * s]),
            Rows::Const(c) => f(c),
            Rows::Dict { values, index } => {
                let i = match index {
                    Index::U8(x) => x[row] as usize,
                    Index::U16(x) => x[row] as usize,
                    Index::U32(x) => x[row] as usize,
                };
                f(&values[i * s..(i + 1) * s])
            }
            Rows::Cold { blocks, spill, cache } => {
                let block = row / BLOCK_ROWS;
                let mut copy = [0u8; MAX_STRIDE];
                {
                    let mut cache = cache.lock().unwrap_or_else(|e| e.into_inner());
                    if cache.0 != block || cache.1.is_empty() {
                        let (at, len) = blocks[block];
                        let mut packed = vec![0u8; len as usize];
                        spill.as_ref().expect("the place's spill file").read(at, &mut packed).expect("reading the place's spill file");
                        let rows = BLOCK_ROWS.min(self.rows_total(blocks.len(), block));
                        cache.1.resize(rows * s, 0);
                        let mut decoder = ruzstd::decoding::FrameDecoder::new();
                        decoder.decode_all(&packed, &mut cache.1).expect("a cold column block");
                        cache.0 = block;
                    }
                    let at = (row % BLOCK_ROWS) * s;
                    copy[..s].copy_from_slice(&cache.1[at..at + s]);
                }
                f(&copy[..s])
            }
        }
    }

    /// Rows of the column from block `block` on (cold columns know their rows through `cold_rows`).
    fn rows_total(&self, _blocks: usize, block: usize) -> usize {
        self.cold_rows - block * BLOCK_ROWS
    }

    /// Stores the rows compactly: one record when they are all equal, else a
    /// dictionary when that is smaller, else (very large columns, with a
    /// spill file) compressed blocks in the spill file.
    pub(crate) fn pack(&mut self, rows: usize, spill: Option<&mut Spill>, cold_min: usize) {
        self.pack_memory(rows);
        let s = self.layout.stride();
        let Rows::Plain(data) = &self.rows else { return };
        if data.len() < cold_min || s == 0 {
            return;
        }
        let Some(spill) = spill else { return };
        let mut blocks = Vec::with_capacity(rows.div_ceil(BLOCK_ROWS));
        for chunk in data.chunks(BLOCK_ROWS * s) {
            let packed = ruzstd::encoding::compress_to_vec(chunk, ruzstd::encoding::CompressionLevel::Fastest);
            match spill.write(&packed) {
                Ok(at) => blocks.push((at, packed.len() as u32)),
                Err(_) => return,
            }
        }
        self.cold_rows = rows;
        self.rows = Rows::Cold { blocks, spill: None, cache: Mutex::new((usize::MAX, Vec::new())) };
    }

    /// The spill file a cold column is in.
    pub(crate) fn attach_spill(&mut self, file: &Arc<Spill>) {
        if let Rows::Cold { spill, .. } = &mut self.rows {
            *spill = Some(file.clone());
        }
    }

    /// Bytes of this column in the spill file.
    pub fn spilled(&self) -> usize {
        match &self.rows {
            Rows::Cold { blocks, .. } => blocks.iter().map(|b| b.1 as usize).sum(),
            _ => 0,
        }
    }

    fn pack_memory(&mut self, rows: usize) {
        let s = self.layout.stride();
        let Rows::Plain(data) = &self.rows else { return };
        if s == 0 || rows == 0 {
            self.rows = Rows::Const(vec![0; s].into_boxed_slice());
            return;
        }
        let first = &data[..s];
        if data.chunks_exact(s).all(|r| r == first) {
            self.rows = Rows::Const(first.to_vec().into_boxed_slice());
            return;
        }
        if rows < 16 {
            if let Rows::Plain(v) = &mut self.rows {
                v.shrink_to_fit();
            }
            return;
        }
        // A dictionary pays when there are few different records. A large
        // column is sampled first (its full table would be a large allocation
        // while reading, for nothing when most records differ).
        if rows > 1 << 16 {
            let step = rows / 4096;
            let mut sample: std::collections::HashSet<&[u8]> = std::collections::HashSet::with_capacity(4096);
            for r in data.chunks_exact(s).step_by(step) {
                sample.insert(r);
            }
            if sample.len() * 2 > rows.div_ceil(step) {
                if let Rows::Plain(v) = &mut self.rows {
                    v.shrink_to_fit();
                }
                return;
            }
        }
        let mut seen: HashMap<&[u8], u32> = HashMap::new();
        let limit = rows / 2;
        let mut ids: Vec<u32> = Vec::with_capacity(rows);
        for r in data.chunks_exact(s) {
            let n = seen.len() as u32;
            let id = *seen.entry(r).or_insert(n);
            ids.push(id);
            if seen.len() > limit {
                break;
            }
        }
        let distinct = seen.len();
        let width = if distinct <= 256 { 1 } else if distinct <= 65536 { 2 } else { 4 };
        if ids.len() < rows || distinct * s + rows * width >= rows * s * 9 / 10 {
            if let Rows::Plain(v) = &mut self.rows {
                v.shrink_to_fit();
            }
            return;
        }
        let mut values = vec![0u8; distinct * s];
        for (r, &id) in seen.iter() {
            values[id as usize * s..(id as usize + 1) * s].copy_from_slice(r);
        }
        let index = match width {
            1 => Index::U8(ids.iter().map(|&i| i as u8).collect()),
            2 => Index::U16(ids.iter().map(|&i| i as u16).collect()),
            _ => Index::U32(ids),
        };
        self.rows = Rows::Dict { values, index };
    }

    /// Bytes this column holds in memory.
    pub fn memory(&self) -> usize {
        let rows = match &self.rows {
            Rows::Plain(v) => v.capacity(),
            Rows::Const(c) => c.len(),
            Rows::Cold { blocks, cache, .. } => blocks.capacity() * 16 + cache.lock().map(|c| c.1.capacity()).unwrap_or(0),
            Rows::Dict { values, index } => {
                values.capacity()
                    + match index {
                        Index::U8(x) => x.capacity(),
                        Index::U16(x) => x.capacity() * 2,
                        Index::U32(x) => x.capacity() * 4,
                    }
            }
        };
        rows + self.present.as_ref().map_or(0, |b| b.capacity() * 8) + self.extra.capacity() + self.name.capacity() + std::mem::size_of::<Column>()
    }

    /// A row's value (None when the row has none); `place` is the column's place.
    pub fn get<'a>(&'a self, row: usize, place: &'a crate::Place) -> Option<Value<'a>> {
        self.value(row, &place.strings, &place.shared)
    }

    /// The row's value (None when the row has no value).
    pub(crate) fn value<'a>(&'a self, row: usize, strings: &'a Strings, shared: &'a [crate::SharedString]) -> Option<Value<'a>> {
        if !self.has(row) {
            return None;
        }
        Some(self.with_row(row, |b| self.decode(b, strings, shared)))
    }

    fn decode<'a>(&'a self, b: &[u8], strings: &'a Strings, shared: &'a [crate::SharedString]) -> Value<'a> {
        let u32_at = |i: usize| u32::from_le_bytes(b[i..i + 4].try_into().unwrap());
        let f32_at = |i: usize| f32::from_le_bytes(b[i..i + 4].try_into().unwrap()) as f64;
        let f64_at = |i: usize| f64::from_le_bytes(b[i..i + 8].try_into().unwrap());
        let floats = |n: usize, wide: bool| -> [f64; 12] {
            let mut out = [0.0; 12];
            for (k, slot) in out.iter_mut().enumerate().take(n) {
                *slot = if wide { f64_at(8 * k) } else { f32_at(4 * k) };
            }
            out
        };
        match self.layout {
            Layout::Str => Value::Str(strings.get(StrId(u32_at(0)))),
            Layout::Bool => Value::Bool(b[0] != 0),
            Layout::RbxInt => Value::Number(crate::js::rbx_int(u32_at(0))),
            Layout::RbxUint => Value::Number(crate::js::rbx_uint(u32_at(0))),
            Layout::DoubleBits => Value::Number(crate::js::rbx_double(u64::from_le_bytes(b[..8].try_into().unwrap()))),
            Layout::F32(n) | Layout::F64(n) => {
                let wide = matches!(self.layout, Layout::F64(_));
                let v = floats(n as usize, wide);
                match self.node_type {
                    NodeType::Color3 => Value::Color3([v[0], v[1], v[2]]),
                    NodeType::Vector2 => Value::Vector2([v[0], v[1]]),
                    NodeType::Vector3 => Value::Vector3([v[0], v[1], v[2]]),
                    NodeType::CFrame => Value::CFrame(v),
                    NodeType::NumberRange => Value::NumberRange([v[0], v[1]]),
                    NodeType::Rect2D => Value::Rect([v[0], v[1], v[2], v[3]]),
                    NodeType::Ray => Value::Ray([[v[0], v[1], v[2]], [v[3], v[4], v[5]]]),
                    _ => Value::Number(v[0]),
                }
            }
            Layout::UDim => Value::UDim([f32_at(0), crate::js::rbx_int(u32_at(4))]),
            Layout::UDim2 => Value::UDim2([[f32_at(0), crate::js::rbx_int(u32_at(8))], [f32_at(4), crate::js::rbx_int(u32_at(12))]]),
            Layout::UDim2F64 => Value::UDim2([[f64_at(0), f64_at(8)], [f64_at(16), f64_at(24)]]),
            Layout::Faces => Value::Faces(b[0]),
            Layout::Axes => Value::Axes(b[0]),
            Layout::Color3u8 => Value::Color3([b[0] as f64 / 255.0, b[1] as f64 / 255.0, b[2] as f64 / 255.0]),
            Layout::V3i16 => Value::Vector3int16([
                i16::from_le_bytes([b[0], b[1]]),
                i16::from_le_bytes([b[2], b[3]]),
                i16::from_le_bytes([b[4], b[5]]),
            ]),
            Layout::V2i16 => Value::Vector2int16([i16::from_le_bytes([b[0], b[1]]), i16::from_le_bytes([b[2], b[3]])]),
            Layout::Ref => match u32_at(0) {
                NONE => Value::Nil,
                id => Value::Ref(InstId(id)),
            },
            Layout::NumSeq | Layout::ColorSeq => {
                let start = u32_at(0) as usize;
                let count = u32_at(4) as usize;
                let per = if self.layout == Layout::NumSeq { 3 } else { 5 };
                let f = |k: usize| f32::from_le_bytes(self.extra[4 * k..4 * k + 4].try_into().unwrap());
                if per == 3 {
                    Value::NumberSequence((0..count).map(|i| [f(start + 3 * i), f(start + 3 * i + 1), f(start + 3 * i + 2)]).collect())
                } else {
                    Value::ColorSequence(
                        (0..count)
                            .map(|i| {
                                let k = start + 5 * i;
                                [f(k), f(k + 1), f(k + 2), f(k + 3), f(k + 4)]
                            })
                            .collect(),
                    )
                }
            }
            Layout::Phys => {
                let flags = b[0];
                let custom = flags & 1 != 0;
                let mut values = [None; 5];
                if custom {
                    for (k, v) in values.iter_mut().enumerate() {
                        *v = Some(f32_at(1 + 4 * k));
                    }
                }
                let acoustic = if flags & 2 != 0 { Some(f32::from_le_bytes(b[21..25].try_into().unwrap())) } else { None };
                Value::PhysicalProperties(Physical { custom, values, acoustic })
            }
            Layout::PhysF64 => {
                let mut values = [None; 5];
                for (k, v) in values.iter_mut().enumerate() {
                    if b[1] & (1 << k) != 0 {
                        *v = Some(f64_at(2 + 8 * k));
                    }
                }
                Value::PhysicalProperties(Physical { custom: b[0] != 0, values, acoustic: None })
            }
            Layout::Int64 => Value::Int64(i64::from_le_bytes(b[..8].try_into().unwrap())),
            Layout::Shared => Value::Str(strings.get(shared[u32_at(0) as usize].value)),
            Layout::UniqueId => Value::UniqueId(b[..16].try_into().unwrap()),
            Layout::Font => Value::Font(Font {
                family: strings.get(StrId(u32_at(0))),
                weight: u16::from_le_bytes([b[4], b[5]]),
                style: b[6],
                cached_face_id: strings.get(StrId(u32_at(7))),
            }),
            Layout::Placeholder(text) => Value::Placeholder(text),
            Layout::Raw(type_id) => Value::Raw(type_id, &self.extra),
        }
    }
}
