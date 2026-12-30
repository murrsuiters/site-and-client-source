//! Property types and values.

use crate::strings::Str;
use crate::InstId;

/// A property's type as the Node.js reader names it (rbx-reader's type
/// names: what `typesOf(className).get(name)` gives). Several file types
/// share one: Color3uint8 is `Color3`, Vector3int16 is `Vector3`, Content
/// and Font are `string`.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Hash)]
pub enum NodeType {
    String,
    Bool,
    Int,
    Float,
    Double,
    UDim,
    UDim2,
    Ray,
    Faces,
    Axes,
    BrickColor,
    Color3,
    Vector2,
    Vector3,
    CFrame,
    Enum,
    Instance,
    NumberSequence,
    ColorSequence,
    NumberRange,
    Rect2D,
    PhysicalProperties,
    Int64,
    SharedString,
    UnknownScriptFormat,
    UniqueId,
    /// Types the Node.js reader leaves out (Vector2int16, Quaternion,
    /// SecurityCapabilities, unknown type ids): kept by this reader only.
    RustOnly,
}

impl NodeType {
    /// rbx-reader's name.
    pub fn name(self) -> &'static str {
        use NodeType::*;
        match self {
            String => "string",
            Bool => "bool",
            Int => "int",
            Float => "float",
            Double => "double",
            UDim => "UDim",
            UDim2 => "UDim2",
            Ray => "Ray",
            Faces => "Faces",
            Axes => "Axes",
            BrickColor => "BrickColor",
            Color3 => "Color3",
            Vector2 => "Vector2",
            Vector3 => "Vector3",
            CFrame => "CFrame",
            Enum => "Enum",
            Instance => "Instance",
            NumberSequence => "NumberSequence",
            ColorSequence => "ColorSequence",
            NumberRange => "NumberRange",
            Rect2D => "Rect2D",
            PhysicalProperties => "PhysicalProperties",
            Int64 => "int64",
            SharedString => "SharedString",
            UnknownScriptFormat => "UnknownScriptFormat",
            UniqueId => "UniqueId",
            RustOnly => "",
        }
    }
}

/// The binary format's type ids (rbx-dom's numbering).
pub mod type_id {
    pub const STRING: u8 = 0x01;
    pub const BOOL: u8 = 0x02;
    pub const INT: u8 = 0x03;
    pub const FLOAT: u8 = 0x04;
    pub const DOUBLE: u8 = 0x05;
    pub const UDIM: u8 = 0x06;
    pub const UDIM2: u8 = 0x07;
    pub const RAY: u8 = 0x08;
    pub const FACES: u8 = 0x09;
    pub const AXES: u8 = 0x0A;
    pub const BRICK_COLOR: u8 = 0x0B;
    pub const COLOR3: u8 = 0x0C;
    pub const VECTOR2: u8 = 0x0D;
    pub const VECTOR3: u8 = 0x0E;
    pub const VECTOR2_INT16: u8 = 0x0F;
    pub const CFRAME: u8 = 0x10;
    pub const QUATERNION: u8 = 0x11;
    pub const ENUM: u8 = 0x12;
    pub const REF: u8 = 0x13;
    pub const VECTOR3_INT16: u8 = 0x14;
    pub const NUMBER_SEQUENCE: u8 = 0x15;
    pub const COLOR_SEQUENCE: u8 = 0x16;
    pub const NUMBER_RANGE: u8 = 0x17;
    pub const RECT: u8 = 0x18;
    pub const PHYSICAL_PROPERTIES: u8 = 0x19;
    pub const COLOR3_UINT8: u8 = 0x1A;
    pub const INT64: u8 = 0x1B;
    pub const SHARED_STRING: u8 = 0x1C;
    pub const BYTECODE: u8 = 0x1D;
    pub const OPTIONAL: u8 = 0x1E;
    pub const UNIQUE_ID: u8 = 0x1F;
    pub const FONT: u8 = 0x20;
    pub const SECURITY_CAPABILITIES: u8 = 0x21;
    pub const CONTENT: u8 = 0x22;
}

/// PhysicalProperties as the Node.js reader gives them: `CustomPhysics`
/// and five numbers, each absent (`undefined` from binary files, `null`
/// from XML) when not given.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct Physical {
    pub custom: bool,
    /// Density, Friction, Elasticity, FrictionWeight, ElasticityWeight.
    pub values: [Option<f64>; 5],
    /// AcousticAbsorption (newer files' sixth number): left out by the
    /// Node.js reader, kept here.
    pub acoustic: Option<f32>,
}

/// A binary file's Font, which the Node.js reader turns into the JSON text
/// `{"family":..,"weight":..,"italic":..}` ([`Font::node_json`]).
#[derive(Clone, Debug)]
pub struct Font<'a> {
    /// The family as the file has it (UTF-8).
    pub family: Str<'a>,
    pub weight: u16,
    /// 1 is italic.
    pub style: u8,
    /// The cached face id (left out by the Node.js reader).
    pub cached_face_id: Str<'a>,
}

impl Font<'_> {
    /// The string the Node.js reader has for it: `JSON.stringify({ family, weight, italic })`.
    pub fn node_json(&self) -> String {
        let family = String::from_utf8_lossy(&self.family.bytes);
        let mut out = String::from("{\"family\":");
        crate::js::json_quote_units(family.encode_utf16(), &mut out);
        out.push_str(&format!(",\"weight\":{},\"italic\":{}}}", self.weight, self.style == 1));
        out
    }
}

/// A property value, as the Node.js reader gives it: numbers are its
/// JavaScript numbers (f64), strings its JavaScript strings ([`Str`]).
#[derive(Clone, Debug)]
pub enum Value<'a> {
    /// No value: an empty reference (`undefined` or `null` in Node.js).
    Nil,
    Bool(bool),
    /// int, float, double, BrickColor and Enum values.
    Number(f64),
    /// string and SharedString values (and the Node.js reader's text for
    /// Content, UniqueId and XML int64).
    Str(Str<'a>),
    /// A binary file's int64 (Node.js: its decimal text).
    Int64(i64),
    /// A UniqueId-typed property other than UniqueId and HistoryId
    /// (Node.js: its 32 hex digits).
    UniqueId([u8; 16]),
    /// A binary file's Font (Node.js: [`Font::node_json`]).
    Font(Font<'a>),
    /// A constant text the Node.js reader puts in place of a value it cannot
    /// read (`<UnknownScriptFormat>`, `<Optional>`).
    Placeholder(&'static str),
    /// [scale, offset]
    UDim([f64; 2]),
    /// [[x scale, x offset], [y scale, y offset]]
    UDim2([[f64; 2]; 2]),
    /// [[origin], [direction]]
    Ray([[f64; 3]; 2]),
    /// Bits: Right 1, Top 2, Back 4, Left 8, Bottom 16, Front 32.
    Faces(u8),
    /// Bits: X 1, Y 2, Z 4.
    Axes(u8),
    Color3([f64; 3]),
    Vector2([f64; 2]),
    Vector3([f64; 3]),
    /// A binary file's Vector3int16 (Node.js: a Vector3 of these numbers).
    Vector3int16([i16; 3]),
    /// [x, y, z, R00, R01, R02, R10, R11, R12, R20, R21, R22]
    CFrame([f64; 12]),
    Ref(InstId),
    /// Keypoints [Time, Value, Envelope].
    NumberSequence(Vec<[f32; 3]>),
    /// Keypoints [Time, R, G, B, EnvelopeMaybe].
    ColorSequence(Vec<[f32; 5]>),
    /// [Min, Max]
    NumberRange([f64; 2]),
    /// [x0, y0, x1, y1]
    Rect([f64; 4]),
    PhysicalProperties(Physical),
    /// Kept by this reader only: Vector2int16.
    Vector2int16([i16; 2]),
    /// Kept by this reader only: a property of a type the Node.js reader
    /// leaves out, as the column's bytes in the file (type id, bytes).
    Raw(u8, &'a [u8]),
}

impl Value<'_> {
    /// Whether the Node.js reader leaves this value out.
    pub fn rust_only(&self) -> bool {
        matches!(self, Value::Vector2int16(_) | Value::Raw(..))
    }
}
