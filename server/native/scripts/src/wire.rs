//! Client events on the wire (`gameserver/remotes.mjs`, `variant.mjs`):
//! event items (0x19) in the client's game packets and datagrams, decoded
//! to the values Luau receives, and the server's events to a client
//! encoded the same way.
//!
//! ```text
//! event item 0x19: 01 <u32 instance id> <u16 global event id> <parameters>
//! ```
//!
//! Events are numbered across classes in schema order; each parameter is
//! encoded by its schema type (a Tuple is a count and Variants). Client
//! packets are not parsed item by item: event items are found by their
//! signature (0x19, peer 1, an instance the client has, an event of that
//! instance's class), as Node.js does.

use crate::json::{self, Js, Obj};
use rbx_model::NodeId;
use rbx_replication::schema::Schema;
use std::collections::HashMap;
use std::sync::OnceLock;

/// An event of the schema.
#[derive(Clone, Debug)]
pub struct EventDef {
    pub global: u16,
    pub class: String,
    pub name: String,
    pub types: Vec<u8>,
}

/// The schema's events and the properties clients may set (`eventIndex()`).
pub struct EventIndex {
    pub by_global: HashMap<u16, EventDef>,
    pub by_name: HashMap<String, EventDef>,
    /// The Parent property's id (one past the last property).
    pub parent_id: u32,
    /// Global property id -> (class, name, wire type) a client may set on its own character.
    pub client_properties: HashMap<u32, (String, String, u8)>,
}

/// Properties the owning client may set on its own character (classic gear reads Humanoid.TargetPoint).
const CLIENT_PROPERTIES: [&str; 1] = ["Humanoid.TargetPoint"];

pub fn event_index() -> &'static EventIndex {
    static INDEX: OnceLock<EventIndex> = OnceLock::new();
    INDEX.get_or_init(|| build(rbx_replication::schema::schema()))
}

fn build(schema: &Schema) -> EventIndex {
    let mut classes: Vec<_> = schema.classes.iter().collect();
    classes.sort_by_key(|c| c.id);
    let (mut by_global, mut by_name, mut client_properties) = (HashMap::new(), HashMap::new(), HashMap::new());
    let (mut global, mut properties) = (0u32, 0u32);
    for c in classes {
        for p in &c.properties {
            if CLIENT_PROPERTIES.contains(&format!("{}.{}", c.name, p.name).as_str()) {
                client_properties.insert(properties + p.index as u32, (c.name.to_string(), p.name.to_string(), p.wire_type));
            }
        }
        properties += c.properties.len() as u32;
        for e in &c.events {
            let def = EventDef { global: global as u16, class: c.name.to_string(), name: e.name.clone(), types: e.args.iter().map(|a| a[0]).collect() };
            by_global.insert(global as u16, def.clone());
            by_name.insert(format!("{}.{}", c.name, e.name), def);
            global += 1;
        }
    }
    EventIndex { by_global, by_name, parent_id: properties, client_properties }
}

/// Events the server acts on.
pub const HANDLED: [&str; 15] = [
    "ClickDetector.MouseActionReplicated",
    "ProximityPrompt.TriggeredActionReplicated",
    "ProximityPrompt.TriggerEndedActionReplicated",
    "ProximityPrompt.ButtonHoldBeganActionReplicated",
    "ProximityPrompt.ButtonHoldEndedActionReplicated",
    "RemoteEvent.OnRemoteServerEvent",
    "UnreliableRemoteEvent.OnRemoteServerEvent",
    "RemoteFunction.RemoteOnInvokeServer",
    "RemoteFunction.RemoteOnInvokeSuccess",
    "RemoteFunction.RemoteOnInvokeError",
    "Tool.Activated",
    "Tool.Deactivated",
    "TextChatService.ClientToServerMessageReplicateSignalV2",
    "TextChatService.ClientToServerMessageReplicateSignalV3",
    "TextChatService.ClientToServerMessageReplicateSignalV4",
];

/// A Variant / typed parameter reader (`VariantReader`).
pub struct Reader<'a> {
    pub b: &'a [u8],
    pub o: usize,
    /// How deep the tuples, arrays and dictionaries being read are nested (a client could nest them until the stack ends).
    pub depth: u32,
}

/// The deepest nesting of arrays, dictionaries and tuples a client may send.
const MAX_DEPTH: u32 = 32;

impl Reader<'_> {
    fn need(&self, n: usize) -> Result<(), String> {
        if self.o + n > self.b.len() {
            Err("variant past end".into())
        } else {
            Ok(())
        }
    }
    fn u8(&mut self) -> Result<u8, String> {
        self.need(1)?;
        self.o += 1;
        Ok(self.b[self.o - 1])
    }
    fn u16(&mut self) -> Result<u16, String> {
        self.need(2)?;
        let v = u16::from_le_bytes(self.b[self.o..self.o + 2].try_into().unwrap());
        self.o += 2;
        Ok(v)
    }
    fn u32(&mut self) -> Result<u32, String> {
        self.need(4)?;
        let v = u32::from_le_bytes(self.b[self.o..self.o + 4].try_into().unwrap());
        self.o += 4;
        Ok(v)
    }
    fn f32(&mut self) -> Result<f64, String> {
        Ok(f32::from_bits(self.u32()?) as f64)
    }
    fn f64(&mut self) -> Result<f64, String> {
        self.need(8)?;
        let v = f64::from_le_bytes(self.b[self.o..self.o + 8].try_into().unwrap());
        self.o += 8;
        Ok(v)
    }
    fn varint(&mut self) -> Result<f64, String> {
        let (mut value, mut shift) = (0f64, 0i32);
        loop {
            let byte = self.u8()?;
            value += (byte & 0x7f) as f64 * rbx_net::js::pow2(shift);
            shift += 7;
            if byte & 0x80 == 0 {
                return Ok(value);
            }
        }
    }
    fn string(&mut self) -> Result<String, String> {
        let n = self.varint()? as usize;
        self.need(n)?;
        let s = String::from_utf8_lossy(&self.b[self.o..self.o + n]).into_owned();
        self.o += n;
        Ok(s)
    }
}

fn round6(v: f64) -> f64 {
    rbx_net::js::round(v * 1e6) / 1e6
}

/// The 24 rotations a CFrame can send as one byte (row by row), keyed by that byte.
const AXIS_ROTATIONS: [(u8, [f64; 9]); 24] = [
    (0x02, [1., 0., 0., 0., 1., 0., 0., 0., 1.]),
    (0x03, [1., 0., 0., 0., 0., -1., 0., 1., 0.]),
    (0x05, [1., 0., 0., 0., -1., 0., 0., 0., -1.]),
    (0x06, [1., 0., 0., 0., 0., 1., 0., -1., 0.]),
    (0x07, [0., 1., 0., 1., 0., 0., 0., 0., -1.]),
    (0x09, [0., 0., 1., 1., 0., 0., 0., 1., 0.]),
    (0x0a, [0., -1., 0., 1., 0., 0., 0., 0., 1.]),
    (0x0c, [0., 0., -1., 1., 0., 0., 0., -1., 0.]),
    (0x0d, [0., 1., 0., 0., 0., 1., 1., 0., 0.]),
    (0x0e, [0., 0., -1., 0., 1., 0., 1., 0., 0.]),
    (0x10, [0., -1., 0., 0., 0., -1., 1., 0., 0.]),
    (0x11, [0., 0., 1., 0., -1., 0., 1., 0., 0.]),
    (0x14, [-1., 0., 0., 0., 1., 0., 0., 0., -1.]),
    (0x15, [-1., 0., 0., 0., 0., 1., 0., 1., 0.]),
    (0x17, [-1., 0., 0., 0., -1., 0., 0., 0., 1.]),
    (0x18, [-1., 0., 0., 0., 0., -1., 0., -1., 0.]),
    (0x19, [0., 1., 0., -1., 0., 0., 0., 0., 1.]),
    (0x1b, [0., 0., -1., -1., 0., 0., 0., 1., 0.]),
    (0x1c, [0., -1., 0., -1., 0., 0., 0., 0., -1.]),
    (0x1e, [0., 0., 1., -1., 0., 0., 0., -1., 0.]),
    (0x1f, [0., 1., 0., 0., 0., -1., -1., 0., 0.]),
    (0x20, [0., 0., 1., 0., 1., 0., -1., 0., 0.]),
    (0x22, [0., -1., 0., 0., 0., 1., -1., 0., 0.]),
    (0x23, [0., 0., -1., 0., -1., 0., -1., 0., 0.]),
];

/// The rotation (row by row) of a compressed quaternion: the u16 holds the first kept component (15 bits), the u32 the largest's
/// index (top 2 bits) and the other two kept components (15 bits each). Each kept component is c * sign * sqrt(2) * 16383.
fn quaternion_matrix(a: u16, word: u32) -> [f64; 9] {
    let signed = |v: u32| -> f64 {
        let v = (v & 0x7fff) as i32;
        (if v >= 0x4000 { v - 0x8000 } else { v }) as f64
    };
    let scale = std::f64::consts::SQRT_2 * 16383.0;
    let kept = [signed(a as u32) / scale, signed(word >> 15) / scale, signed(word) / scale];
    let largest = (word >> 30) as usize;
    let rest = (1.0 - kept.iter().map(|c| c * c).sum::<f64>()).max(0.0).sqrt();
    let mut q = [0.0f64; 4]; // x, y, z, w
    let mut k = 0;
    for (i, slot) in q.iter_mut().enumerate() {
        if i == largest {
            *slot = rest;
        } else {
            *slot = kept[k];
            k += 1;
        }
    }
    let l = q.iter().map(|c| c * c).sum::<f64>().sqrt();
    if l > 0.0 {
        for c in q.iter_mut() {
            *c /= l;
        }
    }
    let [x, y, z, w] = q;
    [
        1.0 - 2.0 * (y * y + z * z),
        2.0 * (x * y - z * w),
        2.0 * (x * z + y * w),
        2.0 * (x * y + z * w),
        1.0 - 2.0 * (x * x + z * z),
        2.0 * (y * z - x * w),
        2.0 * (x * z - y * w),
        2.0 * (y * z + x * w),
        1.0 - 2.0 * (x * x + y * y),
    ]
    .map(round6)
}

/// A rotation (row by row) as a unit quaternion [x, y, z, w] (as the server writes CFrame properties).
fn matrix_quaternion(m: &[f64]) -> [f64; 4] {
    let (x, y, z, w);
    let trace = m[0] + m[4] + m[8];
    if trace > 0.0 {
        let s = 0.5 / (trace + 1.0).sqrt();
        w = 0.25 / s;
        x = (m[7] - m[5]) * s;
        y = (m[2] - m[6]) * s;
        z = (m[3] - m[1]) * s;
    } else if m[0] > m[4] && m[0] > m[8] {
        let s = 2.0 * (1.0 + m[0] - m[4] - m[8]).sqrt();
        w = (m[7] - m[5]) / s;
        x = 0.25 * s;
        y = (m[1] + m[3]) / s;
        z = (m[2] + m[6]) / s;
    } else if m[4] > m[8] {
        let s = 2.0 * (1.0 + m[4] - m[0] - m[8]).sqrt();
        w = (m[2] - m[6]) / s;
        x = (m[1] + m[3]) / s;
        y = 0.25 * s;
        z = (m[5] + m[7]) / s;
    } else {
        let s = 2.0 * (1.0 + m[8] - m[0] - m[4]).sqrt();
        w = (m[3] - m[1]) / s;
        x = (m[2] + m[6]) / s;
        y = (m[5] + m[7]) / s;
        z = 0.25 * s;
    }
    let l = (x * x + y * y + z * z + w * w).sqrt();
    if l == 0.0 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    [x / l, y / l, z / l, w / l]
}

/// A CFrame variant (after its type byte): the position, a 0 byte, and the rotation as a compressed quaternion.
fn encode_cframe(out: &mut Vec<u8>, c: &[f64]) {
    for &p in &c[..3] {
        out.extend_from_slice(&(p as f32).to_le_bytes());
    }
    let q = matrix_quaternion(&c[3..12]);
    let mut largest = 0;
    for i in 1..4 {
        if q[i].abs() > q[largest].abs() {
            largest = i;
        }
    }
    let sign = if q[largest] < 0.0 { -1.0 } else { 1.0 };
    let scale = sign * std::f64::consts::SQRT_2 * 16383.0;
    let mut kept = [0u32; 3];
    let mut k = 0;
    for (i, &c) in q.iter().enumerate() {
        if i != largest {
            kept[k] = ((c * scale).round() as i32 & 0x7fff) as u32;
            k += 1;
        }
    }
    out.push(0);
    out.extend_from_slice(&(kept[0] as u16).to_le_bytes());
    let word = ((largest as u32) << 30) | (kept[1] << 15) | kept[2];
    out.extend_from_slice(&word.to_le_bytes());
}

/// One value of a typed parameter (`readTyped`), in the form Luau receives.
pub fn read_typed(r: &mut Reader, ty: u8, node_of: &dyn Fn(u32) -> Option<NodeId>) -> Result<Js, String> {
    if r.depth >= MAX_DEPTH {
        return Err("variant nested too deep".into());
    }
    r.depth += 1;
    let out = read_typed_inner(r, ty, node_of);
    r.depth -= 1;
    out
}

fn read_typed_inner(r: &mut Reader, ty: u8, node_of: &dyn Fn(u32) -> Option<NodeId>) -> Result<Js, String> {
    Ok(match ty {
        0 => Js::Null,
        2 => Js::from(r.string()?),
        9 => Js::Bool(r.u8()? != 0),
        10 => {
            let z = r.varint()?;
            Js::Num(if z % 2.0 != 0.0 { -(z + 1.0) / 2.0 } else { z / 2.0 })
        }
        7 => Js::Num(r.varint()?),
        11 => Js::Num(round6(r.f32()?)),
        12 => Js::Num(r.f64()?),
        22 => {
            let v = [r.f32()?, r.f32()?, r.f32()?].map(round6);
            json::obj([("$v3", Js::nums(&v))])
        }
        // A CFrame: the position (3 floats), then a rotation byte: 0 = a compressed quaternion follows (a u16 and a u32, as the
        // server's CFrame properties are written), else the id of one of the 24 axis aligned rotations.
        27 => {
            let pos = [r.f32()?, r.f32()?, r.f32()?];
            let marker = r.u8()?;
            let rotation = if marker == 0 {
                let a = r.u16()?;
                let word = r.u32()?;
                quaternion_matrix(a, word)
            } else {
                *AXIS_ROTATIONS.iter().find(|(id, _)| *id == marker).map(|(_, m)| m).ok_or_else(|| format!("unknown CFrame rotation id {marker}"))?
            };
            let mut n = [0.0f64; 12];
            n[..3].copy_from_slice(&pos.map(round6));
            n[3..].copy_from_slice(&rotation);
            json::obj([("$cf", Js::nums(&n))])
        }
        // A Color3: three floats.
        19 => {
            let c = [r.f32()?, r.f32()?, r.f32()?].map(round6);
            json::obj([("$c3", Js::nums(&c))])
        }
        28 => {
            let peer = r.u8()?;
            if peer == 0 {
                Js::Null
            } else {
                let id = r.u32()?;
                node_of(id).map(crate::runtime::ref_of).unwrap_or(Js::Null)
            }
        }
        29 => read_tuple(r, node_of)?,
        30 => {
            let n = r.varint()? as usize;
            let mut out = Vec::new();
            for _ in 0..n {
                out.push(read_variant(r, node_of)?);
            }
            Js::arr(out)
        }
        31 => {
            let n = r.varint()? as usize;
            let mut out = Obj::new();
            for _ in 0..n {
                let k = r.string()?;
                let v = read_variant(r, node_of)?;
                // "$i", "$v3", ... are how the scripts' side marks an Instance or a Vector3: a client
                // can't make its dictionary one (it would hand the script any node of the server).
                if k.starts_with('$') {
                    continue;
                }
                out.set(&k, v);
            }
            Js::object(out)
        }
        other => return Err(format!("no variant decoder for type {other}")),
    })
}

pub fn read_variant(r: &mut Reader, node_of: &dyn Fn(u32) -> Option<NodeId>) -> Result<Js, String> {
    let t = r.u8()?;
    // In a Variant, type 7 is an EnumItem: the enum's index in the schema's enum list (u16), then the item's value (varint). (A typed
    // event parameter of type 7 is a plain varint: that is `read_typed`.) `remotes.rs` gives it its name.
    if t == 7 {
        let index = r.u16()?;
        let value = r.varint()?;
        return Ok(json::obj([("$enumIndex", Js::Num(index as f64)), ("v", Js::Num(value))]));
    }
    read_typed(r, t, node_of)
}

pub fn read_tuple(r: &mut Reader, node_of: &dyn Fn(u32) -> Option<NodeId>) -> Result<Js, String> {
    let n = r.varint()? as usize;
    let mut out = Vec::new();
    for _ in 0..n {
        out.push(read_variant(r, node_of)?);
    }
    Ok(Js::arr(out))
}

fn varint(out: &mut Vec<u8>, mut value: f64) {
    loop {
        let mut byte = (value % 128.0) as u8;
        value = (value / 128.0).floor();
        if value != 0.0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0.0 {
            break;
        }
    }
}

fn str_(out: &mut Vec<u8>, s: &str) {
    varint(out, s.len() as f64);
    out.extend_from_slice(s.as_bytes());
}

fn zigzag(out: &mut Vec<u8>, n: f64) {
    varint(out, if n < 0.0 { -2.0 * n - 1.0 } else { 2.0 * n });
}

/// `encodeVariant(value, idOf)`.
pub fn encode_variant(out: &mut Vec<u8>, v: &Js, id_of: &dyn Fn(u32) -> Option<u32>) {
    match v {
        Js::Undef | Js::Null => out.push(0),
        Js::Str(s) => {
            out.push(2);
            str_(out, s);
        }
        Js::Bool(b) => out.extend_from_slice(&[9, *b as u8]),
        Js::Num(n) => {
            out.push(12);
            out.extend_from_slice(&n.to_le_bytes());
        }
        Js::Arr(a) => {
            out.push(30);
            varint(out, a.len() as f64);
            for x in a.iter() {
                encode_variant(out, x, id_of);
            }
        }
        Js::Node(n) => encode_variant(out, &crate::runtime::ref_of(*n), id_of),
        Js::Obj(o) => {
            if v.get("$v3").truthy() {
                out.push(22);
                for i in 0..3 {
                    out.extend_from_slice(&(v.get("$v3").at(i).to_number() as f32).to_le_bytes());
                }
                return;
            }
            if o.has("$i") {
                match v.get("$i").as_num().and_then(|i| id_of(i as u32)) {
                    Some(id) => {
                        out.extend_from_slice(&[28, 1]);
                        out.extend_from_slice(&id.to_le_bytes());
                    }
                    None => out.push(0),
                }
                return;
            }
            if o.has("$enumIndex") {
                out.push(7);
                out.extend_from_slice(&(v.get("$enumIndex").to_number() as u16).to_le_bytes());
                varint(out, v.get("v").to_number());
                return;
            }
            if o.has("$enum") {
                out.push(12);
                out.extend_from_slice(&v.get("v").to_number().to_le_bytes());
                return;
            }
            if o.has("$i64") {
                out.push(44);
                zigzag(out, v.get("$i64").to_number());
                return;
            }
            if v.get("$cf").truthy() && v.get("$cf").is_nums(12) {
                out.push(27);
                let c: Vec<f64> = (0..12).map(|i| v.get("$cf").at(i).to_number()).collect();
                encode_cframe(out, &c);
                return;
            }
            if v.get("$c3").truthy() && v.get("$c3").is_nums(3) {
                out.push(19);
                for i in 0..3 {
                    out.extend_from_slice(&(v.get("$c3").at(i).to_number() as f32).to_le_bytes());
                }
                return;
            }
            if ["$cf", "$c3", "$bc", "$ud2", "$ud"].iter().any(|k| v.get(k).truthy()) {
                out.push(0);
                return;
            }
            out.push(31);
            varint(out, o.len() as f64);
            for (k, x) in o.iter() {
                str_(out, k);
                encode_variant(out, x, id_of);
            }
        }
    }
}

/// `encodeTyped(type, value, idOf)`.
pub fn encode_typed(out: &mut Vec<u8>, ty: u8, v: &Js, id_of: &dyn Fn(u32) -> Option<u32>) -> Result<(), String> {
    match ty {
        29 => {
            let items = v.as_arr().unwrap_or(&[]);
            varint(out, items.len() as f64);
            for x in items {
                encode_variant(out, x, id_of);
            }
        }
        31 => {
            let o = v.as_obj().cloned().unwrap_or_default();
            varint(out, o.len() as f64);
            for (k, x) in o.iter() {
                str_(out, k);
                encode_variant(out, x, id_of);
            }
        }
        10 | 44 => zigzag(out, v.to_number()),
        2 => str_(out, &v.to_js_string()),
        9 => out.push(v.truthy() as u8),
        7 => varint(out, v.to_number()),
        28 => match v.get("$i").as_num().and_then(|i| id_of(i as u32)) {
            Some(id) => {
                out.push(1);
                out.extend_from_slice(&id.to_le_bytes());
            }
            None => out.push(0),
        },
        other => return Err(format!("no encoder for event parameter type {other}")),
    }
    Ok(())
}

/// The event item (0x19) of a server event to a client; None when the
/// client doesn't have the instance or the class has no such event.
pub fn event_item(class: &str, event: &str, wire_id: Option<u32>, values: &[Js], id_of: &dyn Fn(u32) -> Option<u32>) -> Option<Vec<u8>> {
    let def = event_index().by_name.get(&format!("{class}.{event}"))?;
    let id = wire_id?;
    let mut out = vec![0x19, 1];
    out.extend_from_slice(&id.to_le_bytes());
    out.extend_from_slice(&def.global.to_le_bytes());
    for (i, &t) in def.types.iter().enumerate() {
        encode_typed(&mut out, t, values.get(i).unwrap_or(json::undef()), id_of).ok()?;
    }
    Some(out)
}

/// Animator.OnCombinedUpdate's end (`animatorUpdateEnd`), or None.
pub fn animator_update_end(p: &[u8], mut at: usize) -> Option<usize> {
    let varint = |at: &mut usize| -> bool {
        let mut n = 0;
        while *at < p.len() && p[*at] & 0x80 != 0 {
            *at += 1;
            n += 1;
            if n > 9 {
                return false;
            }
        }
        *at += 1;
        *at <= p.len()
    };
    if p.get(at) != Some(&0x0b) {
        return None;
    }
    at += 1;
    if !varint(&mut at) {
        return None;
    }
    at += 1 + 16;
    if !varint(&mut at) {
        return None;
    }
    at += 1;
    if !varint(&mut at) {
        return None;
    }
    (at <= p.len()).then_some(at)
}

/// What a client packet held (`scan`), in order.
#[derive(Debug)]
pub enum ClientItem {
    /// The client reparented one of its tools.
    ToolParent { tool: NodeId, parent: NodeId },
    /// A property the client may set on its own character (not recorded).
    Property { node: NodeId, name: String, value: Js },
    /// A handled event: "Class.Event" and its decoded values.
    Event { node: NodeId, key: String, values: Vec<Js> },
    /// An Animator track update of its character, to forward to the others as is.
    Animation(Vec<u8>),
    /// A decode error.
    Error(String),
}

/// Scans a client's 0xF1 packet (from byte `from`) for the items above.
/// `class_of(node)`, `parent_of(node)`: the DataModel's; `is_mine(node)`:
/// the player, its children, or its character; `is_character(node)`.
pub fn scan(packet: &[u8], from: usize, node_of: &dyn Fn(u32) -> Option<NodeId>, class_of: &dyn Fn(NodeId) -> String, parent_of: &dyn Fn(NodeId) -> Option<NodeId>, is_mine: &dyn Fn(NodeId) -> bool, is_character: &dyn Fn(Option<NodeId>) -> bool, relay: bool) -> Vec<ClientItem> {
    let idx = event_index();
    let u16le = |i: usize| u16::from_le_bytes([packet[i], packet[i + 1]]);
    let u32le = |i: usize| u32::from_le_bytes(packet[i..i + 4].try_into().unwrap());
    let mut out = Vec::new();
    let mut i = from;
    while i + 8 <= packet.len() {
        if packet[i] == 0x93 && packet[i + 1] == 1 && i + 10 <= packet.len() && u16le(i + 6) as u32 == idx.parent_id && packet[i + 8] == 0 {
            if let Some(node) = node_of(u32le(i + 2)) {
                if class_of(node) == "Tool" {
                    let peer = packet[i + 9];
                    let parent = if peer != 0 && i + 14 <= packet.len() { node_of(u32le(i + 10)) } else { None };
                    if let Some(p) = parent {
                        if is_mine(p) {
                            out.push(ClientItem::ToolParent { tool: node, parent: p });
                        }
                    }
                }
            }
            i += 1;
            continue;
        }
        if packet[i] == 0x93 && packet[i + 1] == 1 && i + 9 <= packet.len() && packet[i + 8] == 0 {
            if let Some((class, name, ty)) = idx.client_properties.get(&(u16le(i + 6) as u32)) {
                if let Some(node) = node_of(u32le(i + 2)) {
                    if &class_of(node) == class && is_character(parent_of(node)) && *ty == 22 && i + 21 <= packet.len() {
                        let mut r = Reader { b: packet, o: i + 9, depth: 0 };
                        if let Ok(v) = read_typed(&mut r, 22, node_of) {
                            out.push(ClientItem::Property { node, name: name.clone(), value: v.get("$v3").clone() });
                            i = r.o;
                            continue;
                        }
                    }
                }
            }
        }
        if packet[i] != 0x19 || packet[i + 1] != 1 {
            i += 1;
            continue;
        }
        let Some(node) = node_of(u32le(i + 2)) else {
            i += 1;
            continue;
        };
        let Some(event) = idx.by_global.get(&u16le(i + 6)).filter(|e| e.class == class_of(node)) else {
            i += 1;
            continue;
        };
        let key = format!("{}.{}", event.class, event.name);
        if key == "Animator.OnCombinedUpdate" && relay {
            if let Some(end) = animator_update_end(packet, i + 8) {
                // Only the sender's own character's Animator (character > Humanoid > Animator): a changed client could otherwise play
                // animations on anyone's character for everyone.
                let owner = parent_of(node).and_then(|h| parent_of(h));
                if is_character(owner) {
                    out.push(ClientItem::Animation(packet[i..end].to_vec()));
                }
                i = end;
                continue;
            }
            i += 1;
            continue;
        }
        if !HANDLED.contains(&key.as_str()) {
            i += 1;
            continue;
        }
        let mut r = Reader { b: packet, o: i + 8, depth: 0 };
        let mut values = Vec::new();
        let mut failed = None;
        for &t in &event.types {
            match read_typed(&mut r, t, node_of) {
                Ok(v) => values.push(v),
                Err(e) => {
                    failed = Some(e);
                    break;
                }
            }
        }
        match failed {
            None => {
                out.push(ClientItem::Event { node, key, values });
                i = r.o;
            }
            Some(e) => {
                out.push(ClientItem::Error(format!("could not decode {key}: {e}")));
                i += 1;
            }
        }
    }
    out
}
