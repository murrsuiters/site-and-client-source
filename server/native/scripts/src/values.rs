//! Property values between the DataModel ([`Value`], the place file's
//! shapes) and the JavaScript values the Node.js runtime works with ([`Js`]),
//! attributes as Luau receives them, and the CFrame and box arithmetic of
//! server-runtime.mjs and touch.mjs (the same operations in the same order,
//! so the same bits come out).

use crate::json::{self, Js, Obj};
use rbx_model::{Attribute, DataModel, FontFace, NodeId, Physical, Text, Value};

/// A DataModel value as the Node.js server holds it (rbx-reader's shapes).
pub fn js_of(v: &Value) -> Js {
    match v {
        Value::Nil => Js::Null,
        Value::Bool(b) => Js::Bool(*b),
        Value::Number(n) => Js::Num(*n),
        Value::Str(t) => Js::from(text_string(t)),
        Value::Int64(n) => Js::from(n.to_string()),
        // A Buffer: an object whose first key is "0" (#out gives null).
        Value::Bytes(_) => opaque(),
        Value::UDim(u) => Js::nums(u),
        Value::UDim2(u) => Js::arr(vec![Js::nums(&u[0]), Js::nums(&u[1])]),
        Value::Ray(r) => Js::arr(vec![Js::nums(&r[0]), Js::nums(&r[1])]),
        Value::Faces(f) => {
            let mut o = Obj::new();
            for (i, k) in ["Right", "Top", "Back", "Left", "Bottom", "Front"].iter().enumerate() {
                o.set(k, Js::Bool(f & (1 << i) != 0));
            }
            Js::object(o)
        }
        Value::Axes(a) => {
            let mut o = Obj::new();
            for (i, k) in ["X", "Y", "Z"].iter().enumerate() {
                o.set(k, Js::Bool(a & (1 << i) != 0));
            }
            Js::object(o)
        }
        Value::Color3(c) | Value::Vector3(c) => Js::nums(c),
        Value::Vector2(c) => Js::nums(c),
        Value::CFrame(c) => Js::nums(&c[..]),
        Value::Rect(c) => Js::nums(c),
        Value::Ref(n) => Js::Node(*n),
        Value::NumberSequence(k) => Js::arr(k.iter().map(|p| json::obj([("Time", Js::Num(p[0])), ("Value", Js::Num(p[1])), ("Envelope", Js::Num(p[2]))])).collect()),
        Value::ColorSequence(k) => {
            Js::arr(k.iter().map(|p| json::obj([("Time", Js::Num(p[0])), ("Color", Js::nums(&p[1..4])), ("EnvelopeMaybe", Js::Num(p[4]))])).collect())
        }
        Value::NumberRange(r) => json::obj([("Min", Js::Num(r[0])), ("Max", Js::Num(r[1]))]),
        Value::PhysicalProperties(p) => {
            let mut o = Obj::new();
            o.set("CustomPhysics", Js::Bool(p.custom));
            for (i, k) in ["Density", "Friction", "Elasticity", "FrictionWeight", "ElasticityWeight"].iter().enumerate() {
                o.set(k, p.values[i].map(Js::Num).unwrap_or(Js::Undef));
            }
            Js::object(o)
        }
        Value::Font(f) => {
            let mut o = Obj::new();
            o.set("family", Js::from(text_string(&f.family)));
            o.set("weight", f.weight.map(Js::Num).unwrap_or(Js::Undef));
            o.set("italic", Js::Bool(f.italic));
            if let Some(c) = &f.cached_face_id {
                o.set("cachedFaceId", Js::from(text_string(c)));
            }
            Js::object(o)
        }
        Value::Js(text) => json::parse(text).unwrap_or(Js::Null),
    }
}

/// An object #out turns into null (a Buffer, a Content object).
pub fn opaque() -> Js {
    let mut o = Obj::new();
    o.set("0", Js::Num(0.0));
    Js::object(o)
}

/// A JavaScript string of a place value (Latin-1 text as its characters).
pub fn text_string(t: &Text) -> String {
    t.to_string_lossy().into_owned()
}

fn nums_of(a: &[Js]) -> Option<Vec<f64>> {
    a.iter().map(Js::as_num).collect()
}

/// A value scripts set (after #in), in the DataModel's shapes; anything
/// else is kept as its JSON text.
pub fn value_of(v: &Js) -> Value {
    match v {
        Js::Undef | Js::Null => Value::Nil,
        Js::Bool(b) => Value::Bool(*b),
        Js::Num(n) => Value::Number(*n),
        Js::Str(s) => Value::str(s),
        Js::Node(n) => Value::Ref(*n),
        Js::Arr(a) => {
            if let Some(n) = nums_of(a) {
                return match n.len() {
                    2 => Value::Vector2([n[0], n[1]]),
                    3 => Value::Vector3([n[0], n[1], n[2]]),
                    4 => Value::Rect([n[0], n[1], n[2], n[3]]),
                    12 => Value::cframe(n.try_into().unwrap()),
                    _ => Value::Js(v.to_json().into()),
                };
            }
            if a.len() == 2 {
                if let (Some(x), Some(y)) = (a[0].numbers(), a[1].numbers()) {
                    if x.len() == 2 && y.len() == 2 {
                        return Value::UDim2([[x[0], x[1]], [y[0], y[1]]]);
                    }
                    if x.len() == 3 && y.len() == 3 {
                        return Value::Ray(Box::new([[x[0], x[1], x[2]], [y[0], y[1], y[2]]]));
                    }
                }
            }
            if !a.is_empty() && a.iter().all(|k| k.has("Time") && k.has("Value") && k.has("Envelope") && k.as_obj().is_some_and(|o| o.len() == 3)) {
                let pts: Option<Vec<[f64; 3]>> = a.iter().map(|k| Some([k.get("Time").as_num()?, k.get("Value").as_num()?, k.get("Envelope").as_num()?])).collect();
                if let Some(p) = pts {
                    return Value::NumberSequence(p.into());
                }
            }
            if !a.is_empty() && a.iter().all(|k| k.has("Time") && k.has("Color") && k.has("EnvelopeMaybe") && k.as_obj().is_some_and(|o| o.len() == 3)) {
                let pts: Option<Vec<[f64; 5]>> = a
                    .iter()
                    .map(|k| {
                        let c = k.get("Color").numbers().filter(|c| c.len() == 3)?;
                        Some([k.get("Time").as_num()?, c[0], c[1], c[2], k.get("EnvelopeMaybe").as_num()?])
                    })
                    .collect();
                if let Some(p) = pts {
                    return Value::ColorSequence(p.into());
                }
            }
            Value::Js(v.to_json().into())
        }
        Js::Obj(o) => {
            let keys: Vec<&str> = o.iter().map(|(k, _)| k).collect();
            if keys == ["Min", "Max"] {
                if let (Some(a), Some(b)) = (o.get("Min").and_then(Js::as_num), o.get("Max").and_then(Js::as_num)) {
                    return Value::NumberRange([a, b]);
                }
            }
            if keys == ["family", "weight", "italic"] {
                if let (Some(f), Some(i)) = (o.get("family").and_then(Js::as_str), o.get("italic").and_then(Js::as_bool)) {
                    return Value::Font(Box::new(FontFace { family: Text::new(f), weight: o.get("weight").and_then(Js::as_num), italic: i, cached_face_id: None }));
                }
            }
            if keys.first() == Some(&"CustomPhysics") && keys.len() == 6 {
                let mut values = [None; 5];
                for (i, k) in ["Density", "Friction", "Elasticity", "FrictionWeight", "ElasticityWeight"].iter().enumerate() {
                    values[i] = o.get(k).and_then(Js::as_num);
                }
                return Value::PhysicalProperties(Box::new(Physical { custom: o.get("CustomPhysics").is_some_and(Js::truthy), values }));
            }
            if keys == ["Right", "Top", "Back", "Left", "Bottom", "Front"] && o.iter().all(|(_, v)| matches!(v, Js::Bool(_))) {
                let bits = o.iter().enumerate().fold(0u8, |b, (i, (_, v))| b | ((v.truthy() as u8) << i));
                return Value::Faces(bits);
            }
            if keys == ["X", "Y", "Z"] && o.iter().all(|(_, v)| matches!(v, Js::Bool(_))) {
                let bits = o.iter().enumerate().fold(0u8, |b, (i, (_, v))| b | ((v.truthy() as u8) << i));
                return Value::Axes(bits);
            }
            Value::Js(v.to_json().into())
        }
    }
}

/// An attribute as Luau receives it (attributes.mjs decodeAttributes).
pub fn attribute_raw(a: &Attribute, api: &crate::api::Api) -> Js {
    let f = |v: &[f32]| Js::arr(v.iter().map(|&x| Js::Num(x as f64)).collect());
    let tag = |k: &str, v: Js| json::obj([(k, v)]);
    match a {
        Attribute::String(s) => Js::str(s),
        Attribute::Bool(b) => Js::Bool(*b),
        Attribute::Number(n) => Js::Num(*n),
        Attribute::UDim(s, o) => tag("$ud", Js::nums(&[*s as f64, *o as f64])),
        Attribute::UDim2(a, b, c, d) => tag("$ud2", Js::nums(&[*a as f64, *b as f64, *c as f64, *d as f64])),
        Attribute::BrickColor(n) => tag("$bc", Js::Num(*n as f64)),
        Attribute::Color3(c) => tag("$c3", f(c)),
        Attribute::Vector2(c) => tag("$v2", f(c)),
        Attribute::Vector3(c) => tag("$v3", f(c)),
        Attribute::CFrame(c) => tag("$cf", Js::nums(c)),
        Attribute::Enum(e, v) => {
            let name = api.enum_item_name(e, *v as f64).unwrap_or_else(|| v.to_string());
            json::obj([("$enum", Js::from(format!("{e}.{name}"))), ("v", Js::Num(*v as f64))])
        }
        Attribute::NumberSequence(k) => tag("$ns", Js::arr(k.iter().map(|p| Js::nums(&[p[0] as f64, p[1] as f64, p[2] as f64])).collect())),
        Attribute::ColorSequence(k) => tag("$cs", Js::arr(k.iter().map(|p| Js::nums(&[p[0] as f64, p[1] as f64, p[2] as f64, p[3] as f64])).collect())),
        Attribute::NumberRange(r) => tag("$nr", Js::nums(r)),
        Attribute::Rect(r) => tag("$rect", f(r)),
        Attribute::Font(family, weight, italic) => tag("$font", Js::arr(vec![Js::str(family), Js::Num(*weight as f64), Js::str(if *italic { "Italic" } else { "Normal" })])),
    }
}

/// `plainAttribute(value)`: a Luau-form attribute in the shape the server keeps.
pub fn plain_attribute(v: &Js) -> Js {
    let Js::Obj(_) = v else { return v.clone() };
    for k in ["$v3", "$c3", "$cf", "$v2", "$ud"] {
        if v.get(k).truthy() {
            return v.get(k).clone();
        }
    }
    if v.get("$ud2").truthy() {
        let u = v.get("$ud2");
        return Js::arr(vec![Js::arr(vec![u.at(0).clone(), u.at(1).clone()]), Js::arr(vec![u.at(2).clone(), u.at(3).clone()])]);
    }
    if v.has("$bc") {
        return v.get("$bc").clone();
    }
    if v.has("$enum") {
        return v.get("v").clone();
    }
    if v.get("$nr").truthy() {
        return json::obj([("Min", v.get("$nr").at(0).clone()), ("Max", v.get("$nr").at(1).clone())]);
    }
    if v.get("$ns").truthy() {
        let pts = v.get("$ns").as_arr().unwrap_or(&[]).iter().map(|p| json::obj([("Time", p.at(0).clone()), ("Value", p.at(1).clone()), ("Envelope", p.at(2).clone())])).collect();
        return Js::arr(pts);
    }
    if v.get("$cs").truthy() {
        let pts = v
            .get("$cs")
            .as_arr()
            .unwrap_or(&[])
            .iter()
            .map(|p| json::obj([("Time", p.at(0).clone()), ("Color", Js::arr(vec![p.at(1).clone(), p.at(2).clone(), p.at(3).clone()])), ("EnvelopeMaybe", Js::Num(0.0))]))
            .collect();
        return Js::arr(pts);
    }
    if v.get("$rect").truthy() {
        return v.get("$rect").clone();
    }
    if v.get("$font").truthy() {
        let f = v.get("$font");
        return json::obj([("family", f.at(0).clone()), ("weight", f.at(1).clone()), ("italic", Js::Bool(f.at(2).as_str() == Some("Italic")))]);
    }
    v.clone()
}

/// The attribute replication sends for a raw (Luau-form) value
/// (`encodeAttributeValue`): None for what it can't encode.
pub fn attribute_of(v: &Js) -> Option<Attribute> {
    let f32s = |x: &Js, n: usize| -> Vec<f32> { (0..n).map(|i| { let v = x.at(i).to_number(); (if v.is_nan() { 0.0 } else { v }) as f32 }).collect() };
    match v {
        Js::Str(s) => return Some(Attribute::String(s.to_string())),
        Js::Bool(b) => return Some(Attribute::Bool(*b)),
        Js::Num(n) => return Some(Attribute::Number(*n)),
        Js::Obj(_) => {}
        _ => return None,
    }
    let round_i32 = |x: f64| rbx_net::js::to_int32(rbx_net::js::round(x));
    if v.get("$ud").truthy() {
        let u = v.get("$ud");
        return Some(Attribute::UDim(u.at(0).to_number() as f32, round_i32(u.at(1).to_number())));
    }
    if v.get("$ud2").truthy() {
        let u = v.get("$ud2");
        return Some(Attribute::UDim2(u.at(0).to_number() as f32, round_i32(u.at(1).to_number()), u.at(2).to_number() as f32, round_i32(u.at(3).to_number())));
    }
    if v.has("$bc") {
        return Some(Attribute::BrickColor(rbx_net::js::to_uint32(v.get("$bc").to_number())));
    }
    if v.get("$c3").truthy() {
        let c = f32s(v.get("$c3"), 3);
        return Some(Attribute::Color3([c[0], c[1], c[2]]));
    }
    if v.get("$v2").truthy() {
        let c = f32s(v.get("$v2"), 2);
        return Some(Attribute::Vector2([c[0], c[1]]));
    }
    if v.get("$v3").truthy() {
        let c = f32s(v.get("$v3"), 3);
        return Some(Attribute::Vector3([c[0], c[1], c[2]]));
    }
    if v.get("$cf").truthy() {
        let c = f32s(v.get("$cf"), 12);
        let mut out = [0.0f64; 12];
        for i in 0..12 {
            out[i] = c[i] as f64;
        }
        return Some(Attribute::CFrame(out));
    }
    if let Some(e) = v.get("$enum").as_str() {
        let n = v.get("v").to_number();
        return Some(Attribute::Enum(e.split('.').next().unwrap_or("").to_string(), rbx_net::js::to_uint32(if n.is_nan() { 0.0 } else { n })));
    }
    if v.get("$ns").truthy() {
        let pts = v.get("$ns").as_arr().unwrap_or(&[]).iter().map(|p| { let x = f32s(p, 3); [x[0], x[1], x[2]] }).collect();
        return Some(Attribute::NumberSequence(pts));
    }
    if v.get("$cs").truthy() {
        let pts = v.get("$cs").as_arr().unwrap_or(&[]).iter().map(|p| { let x = f32s(p, 4); [x[0], x[1], x[2], x[3]] }).collect();
        return Some(Attribute::ColorSequence(pts));
    }
    if v.get("$nr").truthy() {
        let x = f32s(v.get("$nr"), 2);
        return Some(Attribute::NumberRange([x[0] as f64, x[1] as f64]));
    }
    if v.get("$rect").truthy() {
        let x = f32s(v.get("$rect"), 4);
        return Some(Attribute::Rect([x[0], x[1], x[2], x[3]]));
    }
    if v.get("$font").truthy() {
        let f = v.get("$font");
        let w = f.at(1).to_number();
        let weight = if w.is_nan() || w == 0.0 { 400 } else { (rbx_net::js::to_uint32(w) & 0xffff) as u16 };
        return Some(Attribute::Font(f.at(0).as_str().map(str::to_string).unwrap_or_else(|| if f.at(0).is_nullish() { String::new() } else { f.at(0).to_js_string() }), weight, f.at(2).as_str() == Some("Italic")));
    }
    None
}

// ---- CFrames ---------------------------------------------------------------------------

pub const IDENTITY: [f64; 12] = [0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0., 1.];

/// `cfMultiply(a, b)`.
pub fn cf_multiply(a: &[f64; 12], b: &[f64; 12]) -> [f64; 12] {
    rbx_replication::joints::multiply(a, b)
}

/// `cfInverse(m)`.
pub fn cf_inverse(m: &[f64; 12]) -> [f64; 12] {
    rbx_replication::joints::inverse(m)
}

/// A 12-number array.
pub fn cf_of(v: &[f64]) -> Option<[f64; 12]> {
    (v.len() >= 12).then(|| v[..12].try_into().unwrap())
}

const DEG: f64 = 180.0 / std::f64::consts::PI;

/// `eulerOf(cf, order)`: degrees, rounded to 1e-4 (and -0 made 0).
pub fn euler_of(cf: &[f64], order: &str) -> [f64; 3] {
    let r = |i: usize, j: usize| cf[3 + i * 3 + j];
    let clamp = |v: f64| rbx_net::js::max(-1.0, rbx_net::js::min(1.0, v));
    let angles = if order == "YXZ" {
        [libm::asin(clamp(-r(1, 2))), libm::atan2(r(0, 2), r(2, 2)), libm::atan2(r(1, 0), r(1, 1))]
    } else {
        [libm::atan2(-r(1, 2), r(2, 2)), libm::asin(clamp(r(0, 2))), libm::atan2(-r(0, 1), r(0, 0))]
    };
    angles.map(|a| rbx_net::js::round(a * DEG * 1e4) / 1e4 + 0.0)
}

fn mat3(a: &[f64; 9], b: &[f64; 9]) -> [f64; 9] {
    let mut out = [0.0; 9];
    for i in 0..3 {
        for j in 0..3 {
            out[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
        }
    }
    out
}

/// `rotationFrom(degrees, order)`.
pub fn rotation_from(degrees: [f64; 3], order: &str) -> [f64; 9] {
    let [x, y, z] = degrees.map(|d| d / DEG);
    let (cx, sx, cy, sy, cz, sz) = (libm::cos(x), libm::sin(x), libm::cos(y), libm::sin(y), libm::cos(z), libm::sin(z));
    let xm = [1., 0., 0., 0., cx, -sx, 0., sx, cx];
    let ym = [cy, 0., sy, 0., 1., 0., -sy, 0., cy];
    let zm = [cz, -sz, 0., sz, cz, 0., 0., 0., 1.];
    if order == "YXZ" {
        mat3(&mat3(&ym, &xm), &zm)
    } else {
        mat3(&mat3(&xm, &ym), &zm)
    }
}

// ---- boxes (touch.mjs) --------------------------------------------------------------------

pub const PART_CLASSES: [&str; 11] = ["Part", "WedgePart", "CornerWedgePart", "TrussPart", "SpawnLocation", "Seat", "VehicleSeat", "MeshPart", "UnionOperation", "SkateboardPlatform", "FlagStand"];

pub fn is_part_class(class: &str) -> bool {
    PART_CLASSES.contains(&class)
}

/// An oriented box (`box(node)`).
#[derive(Clone, Debug)]
pub struct Box3 {
    pub center: [f64; 3],
    /// The box's local axes in world space (the rotation's columns).
    pub axes: [[f64; 3]; 3],
    pub half: Vec<f64>,
}

/// `node.props.get("size") ?? node.props.get("Size")` as numbers, if an array.
pub fn size_of(m: &DataModel, id: NodeId) -> Option<Vec<f64>> {
    let v = m.get(id, rbx_model::sym("size")).filter(|v| !matches!(v, Value::Nil)).or_else(|| m.get(id, rbx_model::sym("Size")))?;
    array_numbers(&v)
}

/// The JavaScript array a value is, if it is an array of numbers (any length).
pub fn array_numbers(v: &Value) -> Option<Vec<f64>> {
    match v {
        Value::Js(_) => js_of(v).numbers(),
        _ => v.numbers().map(|n| n.to_vec()),
    }
}

/// Whether a value is a JavaScript array.
pub fn is_array(v: &Value) -> bool {
    match v {
        Value::Js(_) => matches!(js_of(v), Js::Arr(_)),
        Value::UDim2(_) | Value::Ray(_) | Value::NumberSequence(_) | Value::ColorSequence(_) => true,
        _ => v.numbers().is_some(),
    }
}

/// The node's CFrame if it is an array of at least 12 numbers... (`Array.isArray(cf)` and its 12 numbers).
pub fn cframe_of(m: &DataModel, id: NodeId) -> Option<[f64; 12]> {
    match m.get(id, rbx_model::sym("CFrame"))? {
        Value::CFrame(c) => Some(*c),
        other => array_numbers(&other).and_then(|v| cf_of(&v)),
    }
}

/// `box(node)`.
pub fn box_of(m: &DataModel, id: NodeId) -> Option<Box3> {
    let cf = match m.get(id, rbx_model::sym("CFrame"))? {
        Value::CFrame(c) => *c,
        other => cf_of(&array_numbers(&other)?)?,
    };
    let size = size_of(m, id)?;
    let [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22] = cf;
    Some(Box3 { center: [x, y, z], axes: [[r00, r10, r20], [r01, r11, r21], [r02, r12, r22]], half: size.iter().map(|v| v / 2.0).collect() })
}

fn dot(a: &[f64; 3], b: &[f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: &[f64; 3], b: &[f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// `boxesOverlap(a, b, eps)`: separating-axis test; touching (gap <= eps) counts.
pub fn boxes_overlap(a: &Box3, b: &Box3, eps: f64) -> bool {
    let d = [b.center[0] - a.center[0], b.center[1] - a.center[1], b.center[2] - a.center[2]];
    let mut axes: Vec<[f64; 3]> = a.axes.iter().chain(b.axes.iter()).copied().collect();
    for u in &a.axes {
        for v in &b.axes {
            let c = cross(u, v);
            if dot(&c, &c) > 1e-9 {
                axes.push(c);
            }
        }
    }
    let h = |x: &Box3, i: usize| x.half.get(i).copied().unwrap_or(f64::NAN);
    for axis in &axes {
        let length = dot(axis, axis).sqrt();
        let n = [axis[0] / length, axis[1] / length, axis[2] / length];
        let mut ra = 0.0;
        for (i, ax) in a.axes.iter().enumerate().take(a.half.len()) {
            ra += h(a, i) * dot(ax, &n).abs();
        }
        let mut rb = 0.0;
        for (i, bx) in b.axes.iter().enumerate().take(b.half.len()) {
            rb += h(b, i) * dot(bx, &n).abs();
        }
        if dot(&d, &n).abs() > ra + rb + eps {
            return false;
        }
    }
    true
}
