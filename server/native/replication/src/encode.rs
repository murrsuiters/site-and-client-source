//! Instance records and property values as the Node.js server encodes them
//! (`world-replication.mjs` `encodeProperty`, `propertyMap`,
//! `classicContent`, `encodeRecord`), with its JavaScript value tests: a
//! value is encoded by its shape, whatever the property.

use std::collections::HashMap;
use std::sync::Arc;

use rbx_model::{sym, FontFace, NodeId, Sym, Text, Value};
use rbx_net::js;

use crate::schema::ClassInfo;
use crate::wire::{self, floats, is_safe_integer, object_ref, var_string, var_uint};

/// A shared string a record references: its key and content (the content
/// follows the block's records unless the client has it already).
#[derive(Clone, Debug)]
pub struct Shared {
    pub key: [u8; 16],
    pub payload: Arc<[u8]>,
}

/// Shared-string keys that are "prepared" (`script-codec.mjs` `prepareSharedKeys`).
/// The Node.js server computes keys ahead of encoding (its hash is
/// asynchronous) and leaves a property out when its key was not prepared
/// (`sharedStringKey` throws, the encoder catches it): Tags and a MeshPart's
/// PhysicalConfigData are sent only when the same content was prepared for
/// something else. The same set here gives the same records.
fn prepared() -> &'static std::sync::Mutex<std::collections::HashSet<[u8; 16]>> {
    static SET: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<[u8; 16]>>> = std::sync::OnceLock::new();
    SET.get_or_init(Default::default)
}

/// `prepareSharedKeys([payload])`.
pub fn prepare_payload(payload: &[u8]) {
    prepared().lock().unwrap().insert(crate::hash::shared_key(payload));
}

/// Whether a key was prepared.
pub fn is_prepared(key: &[u8; 16]) -> bool {
    prepared().lock().unwrap().contains(key)
}

impl Shared {
    pub fn new(payload: Arc<[u8]>) -> Shared {
        Shared { key: crate::hash::shared_key(&payload), payload }
    }

    /// The dictionary entry: key, 0 (new content), varint length, content (`sharedStringEntry`).
    pub fn entry(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.key);
        out.push(0);
        var_uint(out, self.payload.len() as u64);
        out.extend_from_slice(&self.payload);
    }
}

/// An encoded record and the shared strings it references.
#[derive(Clone, Debug, Default)]
pub struct Record {
    pub bytes: Vec<u8>,
    pub shared: Vec<Shared>,
}

/// What encoding needs from the replicator: wire ids, scripts' content, the asset store.
pub trait Context {
    /// An instance's wire id, if it has one.
    fn wire_id(&self, node: NodeId) -> Option<u32>;
    /// A client script's content (RSB1 bytecode), or None to leave Source out.
    fn script_payload(&self, class: &str, run_context: Option<&Value>, source: Option<&Value>, name: &str) -> Option<Arc<[u8]>>;
    /// Whether a Tool's icon is in the local asset store (or the client's own content).
    fn stored_asset(&self, content: &str) -> bool;
}

/// ENCODE_SKIP=35,38: wire types left out (experiments).
fn skipped(wire_type: u8) -> bool {
    use std::sync::OnceLock;
    static SKIP: OnceLock<Vec<u8>> = OnceLock::new();
    SKIP.get_or_init(|| std::env::var("ENCODE_SKIP").unwrap_or_default().split(',').filter_map(|s| s.trim().parse().ok()).collect()).contains(&wire_type)
}

/// `/^-?\d+$/.test(value.trim())` and `Number(value.trim())`.
fn integer_text(t: &Text) -> Option<f64> {
    let trimmed = t.js_trim();
    let s = trimmed.raw();
    let digits = s.strip_prefix(b"-").unwrap_or(s);
    if digits.is_empty() || !digits.iter().all(u8::is_ascii_digit) {
        return None;
    }
    let units: Vec<u16> = trimmed.units().collect();
    Some(rbx_place::js::to_number(&units))
}

/// The number a JavaScript value converts to when written as a float (`+value`).
fn plus(v: Option<f64>) -> f64 {
    v.unwrap_or(f64::NAN)
}

/// The keypoints of a NumberSequence / ColorSequence-typed value
/// (`sequence(value)`): [Time, Value, Envelope, Color?] as Node.js reads
/// them from whatever the value is.
enum Points<'a> {
    Number(&'a [[f64; 3]]),
    Color(&'a [[f64; 5]]),
    Constant(f64),
    /// An array of non-keypoint objects (arrays): each reads as all-undefined.
    Objects(usize),
}

fn sequence(value: &Value) -> Option<Points<'_>> {
    match value {
        Value::Number(n) => Some(Points::Constant(*n)),
        Value::NumberSequence(k) if !k.is_empty() => Some(Points::Number(k)),
        Value::ColorSequence(k) if !k.is_empty() => Some(Points::Color(k)),
        // Arrays whose items are all objects (truthy, typeof "object").
        Value::UDim2(_) => Some(Points::Objects(2)),
        Value::Ray(_) => Some(Points::Objects(2)),
        _ => None,
    }
}

/// `encodeProperty(type, value, ids)`.
pub fn encode_property(wire_type: u8, value: &Value, ctx: &dyn Context) -> Option<Vec<u8>> {
    if skipped(wire_type) {
        return None;
    }
    let mut out = Vec::new();
    match wire_type {
        2 => match value {
            Value::Bytes(b) => {
                var_uint(&mut out, b.len() as u64);
                out.extend_from_slice(&b.bytes());
            }
            v if v.is_js_string() => var_string(&mut out, &v.as_text().unwrap().js_utf8()),
            _ => return None,
        },
        7 | 34 => {
            let n = value.as_number().filter(|&n| is_safe_integer(n) && n >= 0.0)?;
            var_uint(&mut out, n as u64);
        }
        8 => {
            let bytes: Vec<u8> = match value {
                Value::Bytes(b) => b.bytes().into_owned(),
                v if v.is_js_string() => v.as_text().unwrap().latin1_bytes().into_owned(),
                _ => return None,
            };
            if bytes.is_empty() {
                return None;
            }
            var_uint(&mut out, bytes.len() as u64);
            out.extend_from_slice(&bytes);
        }
        9 => out.push(value.as_bool()? as u8),
        10 | 44 => {
            let n = match value {
                v if v.is_js_string() => match integer_text(&v.as_text().unwrap()) {
                    Some(n) => n,
                    None => return None,
                },
                Value::Number(n) => *n,
                _ => return None,
            };
            if !is_safe_integer(n) {
                return None;
            }
            wire::signed_int(&mut out, n as i64);
        }
        11 => {
            let n = value.as_number().filter(|n| n.is_finite())?;
            wire::f32le(&mut out, n);
        }
        12 => {
            let n = value.as_number().filter(|n| n.is_finite())?;
            out.extend_from_slice(&n.to_le_bytes());
        }
        18 => {
            let n = value.as_number().filter(|&n| is_safe_integer(n) && (0.0..=65535.0).contains(&n))?;
            out.extend_from_slice(&(n as u16).to_le_bytes());
        }
        19 | 22 => {
            if !value.is_vector(3) {
                return None;
            }
            floats(&mut out, value.numbers().unwrap());
        }
        21 => {
            if !value.is_vector(2) {
                return None;
            }
            floats(&mut out, value.numbers().unwrap());
        }
        40 => {
            if !value.is_vector(4) {
                return None;
            }
            floats(&mut out, value.numbers().unwrap());
        }
        13 => {
            if !value.is_vector(2) {
                return None;
            }
            let v = value.numbers().unwrap();
            wire::udim(&mut out, v[0], v[1]);
        }
        14 => match value {
            Value::UDim2(v) if v.iter().all(|u| u.iter().all(|x| x.is_finite())) => {
                wire::udim(&mut out, v[0][0], v[0][1]);
                wire::udim(&mut out, v[1][0], v[1][1]);
            }
            _ => return None,
        },
        54 => {
            let face = font_face(value)?;
            let weight = face.weight.unwrap_or(400.0);
            if !(0.0..=65535.0).contains(&weight) {
                return None;
            }
            out.extend_from_slice(&(js::to_uint32(weight) as u16).to_le_bytes());
            out.push(face.italic as u8);
            let family = face.family.js_utf8();
            out.extend_from_slice(&(family.len() as u32).to_le_bytes());
            out.extend_from_slice(&family);
            let cached = face.cached_face_id.as_ref().map(|t| t.js_utf8().into_owned()).unwrap_or_default();
            out.extend_from_slice(&(cached.len() as u32).to_le_bytes());
            out.extend_from_slice(&cached);
        }
        37 => {
            let range = match value {
                Value::Number(n) => [*n, *n],
                Value::NumberRange(r) => *r,
                v => match v.numbers() {
                    Some(n) if n.len() >= 2 => [n[0], n[1]],
                    _ => return None,
                },
            };
            if !range.iter().all(|x| x.is_finite()) {
                return None;
            }
            floats(&mut out, &range);
        }
        35 => {
            let points = sequence(value)?;
            match points {
                Points::Constant(v) => {
                    out.extend_from_slice(&2u32.to_le_bytes());
                    floats(&mut out, &[0.0, v, 0.0, 1.0, v, 0.0]);
                }
                Points::Number(k) => {
                    out.extend_from_slice(&(k.len() as u32).to_le_bytes());
                    for p in k {
                        floats(&mut out, p);
                    }
                }
                Points::Color(k) => {
                    out.extend_from_slice(&(k.len() as u32).to_le_bytes());
                    for p in k {
                        floats(&mut out, &[p[0], 0.0, 0.0]);
                    }
                }
                Points::Objects(n) => {
                    out.extend_from_slice(&(n as u32).to_le_bytes());
                    for _ in 0..n {
                        floats(&mut out, &[0.0, 0.0, 0.0]);
                    }
                }
            }
        }
        38 => {
            let points = sequence(value)?;
            match points {
                Points::Constant(v) => {
                    // { Time, Value: v }: c = v, c[0] is undefined (NaN).
                    out.extend_from_slice(&2u32.to_le_bytes());
                    let _ = v;
                    for t in [0.0, 1.0] {
                        floats(&mut out, &[t, f64::NAN, f64::NAN, f64::NAN, 0.0]);
                    }
                }
                Points::Number(k) => {
                    out.extend_from_slice(&(k.len() as u32).to_le_bytes());
                    for p in k {
                        floats(&mut out, &[p[0], f64::NAN, f64::NAN, f64::NAN, 0.0]);
                    }
                }
                Points::Color(k) => {
                    out.extend_from_slice(&(k.len() as u32).to_le_bytes());
                    for p in k {
                        floats(&mut out, &[p[0], p[1], p[2], p[3], 0.0]);
                    }
                }
                Points::Objects(n) => {
                    out.extend_from_slice(&(n as u32).to_le_bytes());
                    for _ in 0..n {
                        floats(&mut out, &[0.0, 1.0, 1.0, 1.0, 0.0]);
                    }
                }
            }
        }
        41 => match value {
            Value::PhysicalProperties(p) => {
                if !p.custom {
                    out.push(0);
                } else {
                    let v: Vec<f64> = p.values.iter().map(|x| plus(*x)).collect();
                    if !v.iter().all(|x| x.is_finite()) {
                        return None;
                    }
                    out.push(1);
                    floats(&mut out, &v);
                }
            }
            // Any other object: `!value.CustomPhysics` is true.
            Value::Nil | Value::Bool(_) | Value::Number(_) | Value::Str(_) | Value::Int64(_) => return None,
            _ => out.push(0),
        },
        20 => {
            if !value.is_vector(3) {
                return None;
            }
            let v = value.numbers().unwrap();
            let fractions = v.iter().all(|&c| c <= 1.0) && v.iter().any(|&c| (c > 0.0 && c < 1.0) || c == 1.0);
            for &c in v {
                let x = js::max(0.0, js::min(255.0, js::round(if fractions { c * 255.0 } else { c })));
                out.push(x as u8);
            }
        }
        27 => match value {
            Value::CFrame(v) if v.iter().all(|x| x.is_finite()) => wire::cframe(&mut out, v),
            _ => return None,
        },
        28 => {
            let id = match value {
                Value::Ref(n) => ctx.wire_id(*n).unwrap_or_else(|| {
                    if std::env::var("DEBUG_REFS").is_ok_and(|v| v == "1") {
                        eprintln!("[refs] reference to node {} written as nil (no wire id yet)", n.0);
                    }
                    0
                }),
                _ => 0,
            };
            object_ref(&mut out, id);
        }
        49 => {
            if !value.is_js_string() {
                return None;
            }
            let t = value.as_text().unwrap();
            let bytes = t.js_utf8();
            if bytes.len() < 127 {
                out.push(bytes.len() as u8);
            } else {
                out.push(127);
                var_uint(&mut out, bytes.len() as u64);
            }
            out.extend_from_slice(&bytes);
        }
        61 => {
            let t = value.as_text().filter(|t| !t.is_empty())?;
            out.push(1);
            var_string(&mut out, &t.js_utf8());
        }
        _ => return None,
    }
    Some(out)
}

/// A FontFace-typed value as Node.js reads it: an object with a string
/// family, or a place file's JSON text of one.
fn font_face(value: &Value) -> Option<FontFace> {
    match value {
        Value::Font(f) => Some((**f).clone()),
        Value::Str(t) if t.raw().first() == Some(&b'{') => {
            let parsed: serde_json::Value = serde_json::from_slice(&t.js_utf8()).ok()?;
            let obj = parsed.as_object()?;
            let text = |k: &str| obj.get(k).and_then(|v| v.as_str()).map(Text::new);
            let (family, weight, italic, cached) = match text("family") {
                Some(f) => (f, obj.get("weight"), obj.get("italic").is_some_and(json_truthy), text("cachedFaceId")),
                None => (text("Family")?, obj.get("Weight"), obj.get("Style").and_then(|s| s.as_str()) == Some("Italic"), None),
            };
            let weight = match weight {
                None | Some(serde_json::Value::Null) => None,
                Some(serde_json::Value::Number(n)) => n.as_f64(),
                Some(_) => return None,
            };
            Some(FontFace { family, weight, italic, cached_face_id: cached })
        }
        _ => None,
    }
}

fn json_truthy(v: &serde_json::Value) -> bool {
    match v {
        serde_json::Value::Null => false,
        serde_json::Value::Bool(b) => *b,
        serde_json::Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
        serde_json::Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

// ---- the property map --------------------------------------------------------

/// Enum.Font -> FontFace (Font.fromEnum): family, weight, italic.
const LEGACY_FONTS: [(&str, u16, bool); 52] = [
    ("LegacyArial", 400, false), ("Arial", 400, false), ("Arial", 700, false), ("SourceSansPro", 400, false), ("SourceSansPro", 700, false),
    ("SourceSansPro", 300, false), ("SourceSansPro", 400, true), ("AccanthisADFStd", 400, false), ("Guru", 400, false), ("ComicNeueAngular", 400, false),
    ("Inconsolata", 400, false), ("HighwayGothic", 400, false), ("Zekton", 400, false), ("PressStart2P", 400, false), ("Balthazar", 400, false),
    ("RomanAntique", 400, false), ("SourceSansPro", 600, false), ("Montserrat", 400, false), ("Montserrat", 500, false), ("Montserrat", 700, false),
    ("Montserrat", 900, false), ("AmaticSC", 400, false), ("Bangers", 400, false), ("Creepster", 400, false), ("DenkOne", 400, false),
    ("Fondamento", 400, false), ("FredokaOne", 400, false), ("GrenzeGotisch", 400, false), ("IndieFlower", 400, false), ("JosefinSans", 400, false),
    ("Jura", 400, false), ("Kalam", 400, false), ("LuckiestGuy", 400, false), ("Merriweather", 400, false), ("Michroma", 400, false),
    ("Nunito", 400, false), ("Oswald", 400, false), ("PatrickHand", 400, false), ("PermanentMarker", 400, false), ("Roboto", 400, false),
    ("RobotoCondensed", 400, false), ("RobotoMono", 400, false), ("Sarpanch", 400, false), ("SpecialElite", 400, false), ("TitilliumWeb", 400, false),
    ("Ubuntu", 400, false), ("BuilderSans", 400, false), ("BuilderSans", 500, false), ("BuilderSans", 700, false), ("BuilderSans", 800, false),
    ("Arimo", 400, false), ("Arimo", 700, false),
];

fn legacy_font(value: &Value) -> Option<Value> {
    let n = value.to_js_number();
    if !(n >= 0.0 && n <= 51.0 && n.trunc() == n) {
        return None;
    }
    let (family, weight, italic) = LEGACY_FONTS[n as usize];
    Some(Value::Font(Box::new(FontFace {
        family: Text::new(&format!("rbxasset://fonts/families/{family}.json")),
        weight: Some(weight as f64),
        italic,
        cached_face_id: None,
    })))
}

fn env_is(key: &str, value: &str) -> bool {
    std::env::var(key).is_ok_and(|v| v == value)
}

/// An instance's properties by lower-case name, with what replication adds
/// (`propertyMap`): Color3uint8 from BrickColor, AttributesReplicate from
/// AttributesSerialize, CollisionGroupReplicate, a FontFace for a legacy
/// Font, a Decal's TextureContent.
pub fn property_map(class: &str, props: &[(Sym, Value)]) -> HashMap<Sym, Value> {
    let mut map: HashMap<Sym, Value> = HashMap::with_capacity(props.len() + 2);
    for (name, value) in props {
        map.insert(name.lower(), value.clone());
    }
    let key = |s: &str| sym(s);
    if !map.contains_key(&key("color3uint8")) {
        if let Some(rgb) = map.get(&key("brickcolor")).and_then(brick_color) {
            map.insert(key("color3uint8"), Value::Vector3([((rgb >> 16) & 255) as f64, ((rgb >> 8) & 255) as f64, (rgb & 255) as f64]));
        }
    }
    if !map.contains_key(&key("attributesreplicate")) && !env_is("ATTRIBUTES", "0") {
        if let Some(Value::Str(saved)) = map.get(&key("attributesserialize")) {
            if saved.js_len() > 4 {
                map.insert(key("attributesreplicate"), Value::Bytes(rbx_model::Blob::from(&*saved.latin1_bytes())));
            }
        }
    }
    if map.contains_key(&key("collisiongroup")) && !map.contains_key(&key("collisiongroupreplicate")) {
        let v = map[&key("collisiongroup")].clone();
        map.insert(key("collisiongroupreplicate"), v);
    }
    if map.contains_key(&key("font")) && !map.contains_key(&key("fontface")) && !env_is("FONT_FACE", "0") {
        if let Some(face) = legacy_font(&map[&key("font")]) {
            map.insert(key("fontface"), face);
        }
    }
    if class == "Decal" && map.contains_key(&key("texture")) && !map.contains_key(&key("texturecontent")) {
        let v = map[&key("texture")].clone();
        map.insert(key("texturecontent"), v);
    }
    map
}

/// `brickColors[value]`: the BrickColor's RGB, for a number key the table has.
fn brick_color(value: &Value) -> Option<u32> {
    let n = match value {
        Value::Number(n) => *n,
        Value::Str(t) => {
            let units: Vec<u16> = t.units().collect();
            let s = String::from_utf16_lossy(&units);
            // A string key: only the table's own spelling of the number.
            let n: f64 = s.parse().ok()?;
            if js::number_to_string(n) != s {
                return None;
            }
            n
        }
        _ => return None,
    };
    if n < 0.0 || n.trunc() != n || n > u32::MAX as f64 {
        return None;
    }
    crate::colors::brick_color(n as u32)
}

/// The classic property names a "<Name>Content" property is filled from.
fn content_aliases(key: &str) -> &'static [&'static str] {
    match key {
        "audiocontent" => &["soundid"],
        "skyboxbackcontent" => &["skyboxbk"],
        "skyboxdowncontent" => &["skyboxdn"],
        "skyboxfrontcontent" => &["skyboxft"],
        "skyboxleftcontent" => &["skyboxlf"],
        "skyboxrightcontent" => &["skyboxrt"],
        "skyboxupcontent" => &["skyboxup"],
        "videocontent" => &["video"],
        _ => &[],
    }
}

/// `classicContent`: a Content property's value from its classic name.
fn classic_content(map: &HashMap<Sym, Value>, key: &str) -> Option<String> {
    let base = key.strip_suffix("content")?;
    let names: Vec<String> = content_aliases(key).iter().map(|s| s.to_string()).chain([base.to_string(), format!("{base}id")]).collect();
    for name in names {
        let Some(value) = map.get(&sym(&name)) else { continue };
        let text = match value {
            Value::Number(n) if *n > 0.0 => Text::new(&js::number_to_string(*n)),
            v if v.is_js_string() => v.as_text().unwrap().into_owned(),
            _ => continue,
        };
        let trimmed = text.js_trim();
        if trimmed.is_empty() || trimmed.is("0") {
            continue;
        }
        let s = trimmed.to_string_lossy().into_owned();
        return Some(if s.bytes().all(|b| b.is_ascii_digit()) { format!("rbxassetid://{s}") } else { s });
    }
    None
}

/// Geometry the client needs only for parts in Workspace (`HEAVY`).
const HEAVY: [&str; 6] = ["meshdata", "meshdata2", "physicalconfigdata", "aeromeshdata", "physicsdata", "modelmeshdata"];

/// Which type-47 property carries a script's content (SCRIPT_SOURCE_FIELD).
fn script_source_field() -> &'static str {
    use std::sync::OnceLock;
    static FIELD: OnceLock<String> = OnceLock::new();
    FIELD.get_or_init(|| std::env::var("SCRIPT_SOURCE_FIELD").unwrap_or_else(|_| "source".into()).to_lowercase())
}

/// `encodeRecord`: the instance's wire id and class id, each property the
/// schema has (index, value), 0xFF, the parent's reference. `light`: outside
/// Workspace, without geometry.
pub fn encode_record(id: u32, class: &ClassInfo, props: &[(Sym, Value)], parent: u32, light: bool, ctx: &dyn Context) -> Record {
    let map = property_map(class.name.as_str(), props);
    let mut out = Vec::with_capacity(64);
    let mut shared = Vec::new();
    object_ref(&mut out, id);
    out.extend_from_slice(&class.id.to_le_bytes());
    let is_tool = class.name == "Tool" || class.name == "HopperBin";
    for p in &class.properties {
        if p.index >= 255 {
            continue;
        }
        let key = p.lower.as_str();
        if light && HEAVY.contains(&key) {
            continue;
        }
        let value = map.get(&p.lower);
        let encoded: Option<Vec<u8>> = if p.wire_type == 47 && key == script_source_field() {
            let name = map.get(&sym("name")).and_then(|v| v.as_text().map(|t| t.to_string_lossy().into_owned())).unwrap_or_default();
            ctx.script_payload(class.name.as_str(), map.get(&sym("runcontext")), map.get(&sym("source")), &name).and_then(|payload| {
                let s = Shared::new(payload);
                if !is_prepared(&s.key) {
                    eprintln!("[scripts] {} {name} sent without its Source: shared string key was not prepared", class.name);
                    return None;
                }
                let key = s.key.to_vec();
                shared.push(s);
                Some(key)
            })
        } else if p.wire_type == 46 && value.is_some_and(|v| v.truthy() && matches!(v, Value::Str(_) | Value::Int64(_) | Value::Bytes(_)) && js_length(v) > 0) {
            let v = value.unwrap();
            let payload: Arc<[u8]> = match v {
                Value::Bytes(b) => Arc::from(&*b.bytes()),
                v if key == "tags" => Arc::from(&*v.as_text().unwrap().js_utf8()),
                v => Arc::from(&*v.as_text().unwrap().latin1_bytes()),
            };
            let s = Shared::new(payload);
            if is_prepared(&s.key) {
                let k = s.key.to_vec();
                shared.push(s);
                Some(k)
            } else {
                None
            }
        } else if let Some(v) = value {
            encode_property(p.wire_type, v, ctx)
        } else if p.wire_type == 61 {
            match classic_content(&map, key) {
                Some(content) if key == "texturecontent" && is_tool && !ctx.stored_asset(&content) => None,
                Some(content) => encode_property(61, &Value::str(&content), ctx),
                None => None,
            }
        } else {
            None
        };
        if let Some(e) = encoded {
            out.push(p.index as u8);
            out.extend_from_slice(&e);
        }
    }
    out.push(0xff);
    object_ref(&mut out, parent);
    Record { bytes: out, shared }
}

/// A string's or Buffer's `.length`.
fn js_length(v: &Value) -> usize {
    match v {
        Value::Bytes(b) => b.len(),
        v => v.as_text().map_or(0, |t| t.js_len()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct NoContext;
    impl Context for NoContext {
        fn wire_id(&self, node: NodeId) -> Option<u32> {
            Some(node.0)
        }
        fn script_payload(&self, _: &str, _: Option<&Value>, _: Option<&Value>, _: &str) -> Option<Arc<[u8]>> {
            None
        }
        fn stored_asset(&self, _: &str) -> bool {
            false
        }
    }

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    #[test]
    fn values() {
        let c = &NoContext;
        assert_eq!(hex(&encode_property(7, &Value::Number(300.0), c).unwrap()), "ac02");
        assert_eq!(hex(&encode_property(10, &Value::Number(-3.0), c).unwrap()), "05");
        assert_eq!(hex(&encode_property(44, &Value::str(" -1"), c).unwrap()), "01");
        assert!(encode_property(44, &Value::str("1.5"), c).is_none());
        assert_eq!(hex(&encode_property(20, &Value::Color3([1.0, 0.5, 0.0]), c).unwrap()), "ff8000");
        assert_eq!(hex(&encode_property(20, &Value::Vector3([255.0, 2.0, 0.0]), c).unwrap()), "ff0200");
        assert_eq!(hex(&encode_property(49, &Value::str("Part"), c).unwrap()), "0450617274");
        assert_eq!(hex(&encode_property(28, &Value::Nil, c).unwrap()), "00");
        assert_eq!(hex(&encode_property(41, &Value::Vector3([0.0; 3]), c).unwrap()), "00");
        assert!(encode_property(41, &Value::Number(1.0), c).is_none());
        // Identity CFrame: position, then 0, a = 0, word = 3 << 30 (w largest).
        assert_eq!(hex(&encode_property(27, &Value::identity(), c).unwrap()), "000000000000000000000000".to_owned() + "00" + "0000" + "000000c0");
    }
}
