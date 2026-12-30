//! Property values as the server keeps them.
//!
//! The Node.js server keeps values in their place-file shapes (rbx-reader's
//! JavaScript values: numbers, strings, arrays of numbers, small objects),
//! and replication encodes them by those shapes (`world-replication.mjs`
//! `encodeProperty` asks "is it a string", "an array of 3 finite numbers",
//! ...). [`Value`] has a variant per shape that matters, typed so that
//! scripts (L.5) can tell a Vector2 from a UDim; [`Value::numbers`] gives
//! the JavaScript array a variant stands for.

use std::borrow::Cow;
use std::sync::Arc;

use rbx_place::{Encoding, Str};

use crate::NodeId;

/// A JavaScript string: its bytes, read either one character per byte
/// (Latin-1: binary data, as rbx-reader returns it) or as UTF-8 text (which
/// may hold lone surrogates, WTF-8, from XML character references).
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Text {
    bytes: Arc<[u8]>,
    latin1: bool,
}

impl std::fmt::Debug for Text {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.bytes.len() > 80 {
            write!(f, "{:?}... ({} bytes)", String::from_utf8_lossy(&self.bytes[..80]), self.bytes.len())
        } else {
            write!(f, "{:?}", self.to_string_lossy())
        }
    }
}

impl Text {
    /// UTF-8 text.
    pub fn new(s: &str) -> Text {
        Text { bytes: Arc::from(s.as_bytes()), latin1: false }
    }

    /// UTF-8 (or WTF-8) bytes.
    pub fn from_utf8_bytes(bytes: &[u8]) -> Text {
        Text { bytes: Arc::from(bytes), latin1: false }
    }

    /// One character per byte (binary data).
    pub fn latin1(bytes: &[u8]) -> Text {
        Text { bytes: Arc::from(bytes), latin1: true }
    }

    /// A place string.
    pub fn from_place(s: &Str<'_>) -> Text {
        Text { bytes: Arc::from(&*s.bytes), latin1: s.encoding == Encoding::Latin1 }
    }

    /// The stored bytes (UTF-8 for text, the characters for Latin-1).
    pub fn raw(&self) -> &[u8] {
        &self.bytes
    }

    /// Whether it reads one character per byte.
    pub fn is_latin1(&self) -> bool {
        self.latin1
    }

    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    /// The JavaScript string's UTF-16 code units.
    pub fn units(&self) -> Box<dyn Iterator<Item = u16> + '_> {
        if self.latin1 {
            Box::new(self.bytes.iter().map(|&b| b as u16))
        } else {
            Box::new(rbx_place::js::wtf8_units(&self.bytes))
        }
    }

    /// `value.length`: how many UTF-16 code units.
    pub fn js_len(&self) -> usize {
        if self.latin1 || self.bytes.is_ascii() {
            self.bytes.len()
        } else {
            self.units().count()
        }
    }

    /// `Buffer.from(value, "utf8")`: lone surrogates become U+FFFD.
    pub fn js_utf8(&self) -> Cow<'_, [u8]> {
        if self.bytes.is_ascii() {
            return Cow::Borrowed(&self.bytes);
        }
        if !self.latin1 && std::str::from_utf8(&self.bytes).is_ok() {
            return Cow::Borrowed(&self.bytes);
        }
        let units: Vec<u16> = self.units().collect();
        Cow::Owned(String::from_utf16_lossy(&units).into_bytes())
    }

    /// `Buffer.from(value, "latin1")`: each code unit's low byte.
    pub fn latin1_bytes(&self) -> Cow<'_, [u8]> {
        if self.latin1 || self.bytes.is_ascii() {
            Cow::Borrowed(&self.bytes)
        } else {
            Cow::Owned(self.units().map(|u| u as u8).collect())
        }
    }

    /// The text (lone surrogates and invalid bytes as U+FFFD).
    pub fn to_string_lossy(&self) -> Cow<'_, str> {
        match self.js_utf8() {
            Cow::Borrowed(b) => String::from_utf8_lossy(b),
            Cow::Owned(b) => Cow::Owned(String::from_utf8(b).unwrap_or_default()),
        }
    }

    /// Whether it is this text (as JavaScript compares strings).
    pub fn is(&self, s: &str) -> bool {
        if !self.latin1 || s.is_ascii() {
            if self.bytes.as_ref() == s.as_bytes() {
                return true;
            }
            if !self.latin1 {
                return false;
            }
        }
        self.units().eq(s.encode_utf16())
    }

    /// `String.prototype.trim()`.
    pub fn js_trim(&self) -> Text {
        let units: Vec<u16> = self.units().collect();
        let trimmed = rbx_place::js::trim(&units);
        if trimmed.len() == units.len() {
            return self.clone();
        }
        let mut out = Vec::new();
        rbx_place::js::units_to_wtf8(trimmed, &mut out);
        Text { bytes: Arc::from(out), latin1: false }
    }
}

impl From<&str> for Text {
    fn from(s: &str) -> Text {
        Text::new(s)
    }
}

/// Binary data that is not a place string (a Node.js Buffer): a union's
/// MeshData from the asset store, AttributesReplicate bytes. Large data
/// can be kept on disk ([`Blob::store`], as the Node.js server's
/// `spill.mjs` StoredBytes) and is read back when used.
#[derive(Clone)]
pub enum Blob {
    Memory(Arc<[u8]>),
    Disk(Arc<Stored>),
}

/// Bytes in a spill file.
pub struct Stored {
    file: Arc<std::sync::Mutex<rbx_place::spill::Spill>>,
    at: u64,
    len: usize,
}

impl Blob {
    /// Bytes kept on disk in `file` (falls back to memory if writing fails).
    pub fn store(file: &Arc<std::sync::Mutex<rbx_place::spill::Spill>>, bytes: &[u8]) -> Blob {
        match file.lock().unwrap().write(bytes) {
            Ok(at) => Blob::Disk(Arc::new(Stored { file: file.clone(), at, len: bytes.len() })),
            Err(_) => Blob::Memory(Arc::from(bytes)),
        }
    }

    /// The bytes (read back from disk when stored there).
    pub fn bytes(&self) -> Cow<'_, [u8]> {
        match self {
            Blob::Memory(b) => Cow::Borrowed(b),
            Blob::Disk(s) => {
                let mut out = vec![0u8; s.len];
                s.file.lock().unwrap().read(s.at, &mut out).expect("reading the spill file");
                Cow::Owned(out)
            }
        }
    }

    pub fn len(&self) -> usize {
        match self {
            Blob::Memory(b) => b.len(),
            Blob::Disk(s) => s.len,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Bytes it holds in memory.
    pub fn in_memory(&self) -> usize {
        match self {
            Blob::Memory(b) => b.len(),
            Blob::Disk(_) => 0,
        }
    }
}

impl From<Vec<u8>> for Blob {
    fn from(v: Vec<u8>) -> Blob {
        Blob::Memory(Arc::from(v))
    }
}

impl From<&[u8]> for Blob {
    fn from(v: &[u8]) -> Blob {
        Blob::Memory(Arc::from(v))
    }
}

impl From<Arc<[u8]>> for Blob {
    fn from(v: Arc<[u8]>) -> Blob {
        Blob::Memory(v)
    }
}

impl PartialEq for Blob {
    fn eq(&self, other: &Blob) -> bool {
        match (self, other) {
            (Blob::Disk(a), Blob::Disk(b)) if Arc::ptr_eq(a, b) => true,
            _ => self.len() == other.len() && self.bytes() == other.bytes(),
        }
    }
}

impl std::fmt::Debug for Blob {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Blob::Memory(b) => write!(f, "Blob({} bytes)", b.len()),
            Blob::Disk(s) => write!(f, "Blob({} bytes on disk)", s.len),
        }
    }
}

/// PhysicalProperties as rbx-reader gives them: `CustomPhysics` and five
/// numbers (Density, Friction, Elasticity, FrictionWeight, ElasticityWeight),
/// absent when not custom.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Physical {
    pub custom: bool,
    pub values: [Option<f64>; 5],
}

/// A FontFace that is an object (`{ family, weight, italic }`, as scripts and
/// the server's defaults make them; a binary place file's Font is the JSON
/// text of one, which replication parses the same way).
#[derive(Clone, Debug, PartialEq)]
pub struct FontFace {
    pub family: Text,
    pub weight: Option<f64>,
    pub italic: bool,
    pub cached_face_id: Option<Text>,
}

/// A property value (see the module docs). Numbers are JavaScript numbers.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    /// No value (`undefined` / `null`).
    Nil,
    Bool(bool),
    /// int, float, double, BrickColor and Enum values.
    Number(f64),
    /// A string (text, Content, SharedString, XML int64's text, ...).
    Str(Text),
    /// Binary data from outside the place file (a Node.js Buffer).
    Bytes(Blob),
    /// A binary file's int64 (Node.js: its decimal text, a string).
    Int64(i64),
    /// [scale, offset]
    UDim([f64; 2]),
    /// [[x scale, x offset], [y scale, y offset]]
    UDim2([[f64; 2]; 2]),
    /// `[[origin], [direction]]`
    Ray(Box<[[f64; 3]; 2]>),
    /// rbx-reader's { Right, Top, Back, Left, Bottom, Front } (bits 1, 2, 4, 8, 16, 32).
    Faces(u8),
    /// rbx-reader's { X, Y, Z } (bits 1, 2, 4).
    Axes(u8),
    Color3([f64; 3]),
    Vector2([f64; 2]),
    Vector3([f64; 3]),
    /// [x, y, z, R00, R01, R02, R10, R11, R12, R20, R21, R22]
    CFrame(Box<[f64; 12]>),
    /// An instance.
    Ref(NodeId),
    /// Keypoints { Time, Value, Envelope }.
    NumberSequence(Arc<[[f64; 3]]>),
    /// Keypoints { Time, Color: [r, g, b], EnvelopeMaybe }.
    ColorSequence(Arc<[[f64; 5]]>),
    /// { Min, Max }
    NumberRange([f64; 2]),
    /// [x0, y0, x1, y1]
    Rect([f64; 4]),
    PhysicalProperties(Box<Physical>),
    Font(Box<FontFace>),
    /// Any other value a script set (a table, an array of mixed values):
    /// its JSON text as the Node.js runtime has it (rbx-scripts). Replication
    /// has no encoding for it, as for such a value in Node.js.
    Js(Arc<str>),
}

impl Value {
    pub fn str(s: &str) -> Value {
        Value::Str(Text::new(s))
    }

    pub fn cframe(v: [f64; 12]) -> Value {
        Value::CFrame(Box::new(v))
    }

    /// The identity CFrame.
    pub fn identity() -> Value {
        Value::cframe([0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0., 1.])
    }

    pub fn is_nil(&self) -> bool {
        matches!(self, Value::Nil)
    }

    /// The JavaScript array of numbers this value is, if it is one
    /// (Vector2, UDim, Color3, Vector3, CFrame, Rect).
    pub fn numbers(&self) -> Option<&[f64]> {
        match self {
            Value::UDim(v) | Value::Vector2(v) => Some(v),
            Value::Color3(v) | Value::Vector3(v) => Some(v),
            Value::CFrame(v) => Some(&v[..]),
            Value::Rect(v) => Some(v),
            _ => None,
        }
    }

    /// `isVector(value, n)`: an array of n finite numbers.
    pub fn is_vector(&self, n: usize) -> bool {
        self.numbers().is_some_and(|v| v.len() == n && v.iter().all(|x| x.is_finite()))
    }

    /// `typeof value === "string"` (int64 values are their decimal text).
    pub fn is_js_string(&self) -> bool {
        matches!(self, Value::Str(_) | Value::Int64(_))
    }

    /// A number, if it is one.
    pub fn as_number(&self) -> Option<f64> {
        match self {
            Value::Number(n) => Some(*n),
            _ => None,
        }
    }

    /// The string, if it is one (an int64 as its decimal text).
    pub fn as_text(&self) -> Option<Cow<'_, Text>> {
        match self {
            Value::Str(t) => Some(Cow::Borrowed(t)),
            Value::Int64(n) => Some(Cow::Owned(Text::new(&n.to_string()))),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Value::Bool(b) => Some(*b),
            _ => None,
        }
    }

    pub fn as_ref(&self) -> Option<NodeId> {
        match self {
            Value::Ref(n) => Some(*n),
            _ => None,
        }
    }

    /// JavaScript truthiness (`if (value)`).
    pub fn truthy(&self) -> bool {
        match self {
            Value::Nil => false,
            Value::Bool(b) => *b,
            Value::Number(n) => *n != 0.0 && !n.is_nan(),
            Value::Str(t) => !t.is_empty(),
            _ => true,
        }
    }

    /// `Number(value)` for the values the server converts (numbers, booleans, strings, nothing).
    pub fn to_js_number(&self) -> f64 {
        match self {
            Value::Nil => f64::NAN,
            Value::Bool(b) => *b as u8 as f64,
            Value::Number(n) => *n,
            Value::Str(t) => {
                let units: Vec<u16> = t.units().collect();
                rbx_place::js::to_number(&units)
            }
            Value::Int64(n) => *n as f64,
            _ => f64::NAN,
        }
    }

    /// A place file's value (rbx-place), with references made nodes. None for
    /// what the Node.js reader leaves out (Vector2int16 and other Rust-only values).
    pub fn from_place(value: rbx_place::Value<'_>) -> Option<Value> {
        use rbx_place::Value as P;
        Some(match value {
            P::Nil => Value::Nil,
            P::Bool(b) => Value::Bool(b),
            P::Number(n) => Value::Number(n),
            P::Str(s) => Value::Str(Text::from_place(&s)),
            P::Int64(n) => Value::Int64(n),
            P::UniqueId(bytes) => {
                let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
                Value::Str(Text::new(&hex))
            }
            P::Font(f) => Value::Str(Text::new(&f.node_json())),
            P::Placeholder(s) => Value::str(s),
            P::UDim(v) => Value::UDim(v),
            P::UDim2(v) => Value::UDim2(v),
            P::Ray(v) => Value::Ray(Box::new(v)),
            P::Faces(f) => Value::Faces(f),
            P::Axes(a) => Value::Axes(a),
            P::Color3(v) => Value::Color3(v),
            P::Vector2(v) => Value::Vector2(v),
            P::Vector3(v) => Value::Vector3(v),
            P::Vector3int16(v) => Value::Vector3([v[0] as f64, v[1] as f64, v[2] as f64]),
            P::CFrame(v) => Value::cframe(v),
            P::Ref(id) => Value::Ref(NodeId::of_place(id)),
            P::NumberSequence(k) => Value::NumberSequence(k.iter().map(|p| [p[0] as f64, p[1] as f64, p[2] as f64]).collect()),
            P::ColorSequence(k) => Value::ColorSequence(k.iter().map(|p| [p[0] as f64, p[1] as f64, p[2] as f64, p[3] as f64, p[4] as f64]).collect()),
            P::NumberRange(v) => Value::NumberRange(v),
            P::Rect(v) => Value::Rect(v),
            P::PhysicalProperties(p) => Value::PhysicalProperties(Box::new(Physical { custom: p.custom, values: p.values })),
            P::Vector2int16(_) | P::Raw(..) => return None,
        })
    }

    /// Like [`Value::from_place`], for an instance of another file (a model
    /// read on its own: references are to instances of that file, which the
    /// caller maps; here they become `Nil` unless `map` knows them).
    pub fn from_file(value: rbx_place::Value<'_>, map: &dyn Fn(rbx_place::InstId) -> Option<NodeId>) -> Option<Value> {
        match value {
            rbx_place::Value::Ref(id) => Some(map(id).map(Value::Ref).unwrap_or(Value::Nil)),
            other => Value::from_place(other),
        }
    }
}

impl From<f64> for Value {
    fn from(n: f64) -> Value {
        Value::Number(n)
    }
}

impl From<bool> for Value {
    fn from(b: bool) -> Value {
        Value::Bool(b)
    }
}

impl From<&str> for Value {
    fn from(s: &str) -> Value {
        Value::str(s)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text() {
        let t = Text::latin1(&[0x41, 0xE9]);
        assert_eq!(t.js_utf8().as_ref(), "Aé".as_bytes());
        assert_eq!(t.latin1_bytes().as_ref(), &[0x41, 0xE9]);
        assert!(t.is("Aé"));
        let u = Text::new("é");
        assert_eq!(u.latin1_bytes().as_ref(), &[0xE9]);
        assert_eq!(u.js_len(), 1);
        // A lone surrogate (WTF-8) is U+FFFD in UTF-8.
        let lone = Text::from_utf8_bytes(&[0xED, 0xA0, 0x80]);
        assert_eq!(lone.js_utf8().as_ref(), "\u{fffd}".as_bytes());
        assert_eq!(Text::new("  a ").js_trim(), Text::new("a"));
        assert!(Value::Vector3([1., 2., 3.]).is_vector(3));
        assert!(!Value::Vector3([1., f64::NAN, 3.]).is_vector(3));
    }
}
