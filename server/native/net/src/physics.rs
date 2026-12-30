//! Physics datagrams (gameserver/physics.mjs): the client's assembly
//! records (item 0x1B) decoded, and the server's own (item 0xA1, and 0x1B)
//! encoded. The arithmetic follows the JavaScript step by step (operation
//! order, `Math.round`, V8's `Math.log2`), so positions, rotations and
//! velocities come out bit for bit the same.
//!
//! Datagram, as handed on by the datagram layer (normalized):
//! `lane | seq low | 00 | item`, so the item starts at byte 3.

use crate::js;

/// A decoded position block: the position and the block's length (exponent byte included).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Position {
    pub position: [f64; 3],
    pub length: usize,
}

fn u32le(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(b[at..at + 4].try_into().unwrap())
}
fn u16le(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([b[at], b[at + 1]])
}

/// `decodePosition(buffer, at)`: exponent byte E, then the packed axes;
/// range 2^(E >> 3), sign flags E & 4 (X), 2 (Y), 1 (Z); a negative axis is
/// stored as 2^bits - magnitude. E >> 3 <= 4: one u32 with 10 bits per axis
/// (Z lowest); <= 10: three u16; else one u64 with 21 bits per axis
/// (Y high 11 bits = bits 0-10, X = 11-31, Z = 32-52, Y low 10 = 53-62).
/// None when the block runs past the end.
pub fn decode_position(buffer: &[u8], at: usize) -> Option<Position> {
    let exponent = buffer.get(at).copied().unwrap_or(0);
    let e = (exponent >> 3) as i32;
    let range = js::pow2(e);
    let axis = |raw: f64, bits: i32, sign_bit: u8| -> f64 {
        let negative = exponent & sign_bit != 0;
        let magnitude = (if negative { js::pow2(bits) - raw } else { raw }) / js::pow2(bits) * range;
        if negative {
            -magnitude
        } else {
            magnitude
        }
    };
    if e <= 4 {
        if at + 5 > buffer.len() {
            return None;
        }
        let word = u32le(buffer, at + 1);
        let (z, y, x) = (word & 0x3ff, (word >> 10) & 0x3ff, (word >> 20) & 0x3ff);
        return Some(Position { position: [axis(x as f64, 10, 4), axis(y as f64, 10, 2), axis(z as f64, 10, 1)], length: 5 });
    }
    if e <= 10 {
        if at + 7 > buffer.len() {
            return None;
        }
        let v = |i: usize, bit: u8| axis(u16le(buffer, at + 1 + i * 2) as f64, 16, bit);
        return Some(Position { position: [v(0, 4), v(1, 2), v(2, 1)], length: 7 });
    }
    if at + 9 > buffer.len() {
        return None;
    }
    let word = u64::from_le_bytes(buffer[at + 1..at + 9].try_into().unwrap());
    let field = |offset: u32, width: u32| ((word >> offset) & ((1u64 << width) - 1)) as f64;
    let x = field(11, 21);
    let z = field(32, 21);
    let y = (((field(0, 11) as u32) << 10) | field(53, 10) as u32) as f64;
    Some(Position { position: [axis(x, 21, 4), axis(y, 21, 2), axis(z, 21, 1)], length: 9 })
}

/// `decodeRotation(buffer, at)`: a quaternion in 6 bytes with its largest
/// component dropped; returns the 9 rotation numbers of a CFrame (r00 r01 ... r22).
pub fn decode_rotation(buffer: &[u8], at: usize) -> [f64; 9] {
    // physics.mjs decodeRotation: 15-bit signed first and third components;
    // the words' top bits are the 16-bit second component's two low bits.
    let w0 = u16le(buffer, at) as i32;
    let w1 = u16le(buffer, at + 2) as i32;
    let f2 = u16le(buffer, at + 4);
    let index = (f2 >> 14) as usize;
    let s15 = |w: i32| {
        let v = w & 0x7fff;
        if v >= 0x4000 { v - 0x8000 } else { v }
    };
    let low = (f2 & 0x3fff) as i32;
    let second = (((if low >= 0x2000 { low - 0x4000 } else { low }) * 4) + ((w0 >> 15) << 1) + (w1 >> 15)) as f64 / 46340.0;
    let kept = [s15(w0) as f64 / 23170.0, second, s15(w1) as f64 / 23170.0];
    let mut q = [0.0f64; 4];
    let mut k = 0;
    for (i, slot) in q.iter_mut().enumerate() {
        if i != index {
            *slot = kept[k];
            k += 1;
        }
    }
    let sum = kept.iter().fold(0.0, |sum, v| sum + v * v);
    q[index] = js::max(0.0, 1.0 - sum).sqrt();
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
}

/// `decodeVector5(buffer, at)`: a velocity in 5 bytes (range 2^(h - 1) from
/// the first byte's high nibble; three signed 12-bit axes).
pub fn decode_vector5(buffer: &[u8], at: usize) -> [f64; 3] {
    let head = buffer[at];
    let range = js::pow2((head >> 4) as i32 - 1);
    let word = u32le(buffer, at + 1);
    let s12 = |v: u32| if v >= 0x800 { v as f64 - 4096.0 } else { v as f64 };
    let x = s12(word >> 20);
    let y = s12((word >> 8) & 0xfff);
    let z = s12(((word & 0xff) << 4) | (head & 0x0f) as u32);
    [x / 2048.0 * range, y / 2048.0 * range, z / 2048.0 * range]
}

/// Built-in orientations (section low nibble).
pub fn orientation_code(code: u8) -> Option<[f64; 9]> {
    Some(match code {
        1 => [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
        6 => [0.0, 0.0, 1.0, 0.0, 1.0, 0.0, -1.0, 0.0, 0.0],
        10 => [0.0, 0.0, -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0],
        13 => [-1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, -1.0],
        _ => return None,
    })
}

/// One assembly record (`parseCharacterRecord`).
#[derive(Debug, Clone, PartialEq)]
pub struct Record {
    pub flags: u8,
    pub section: u8,
    /// Joint angles (radians); None: unchanged.
    pub joints: Vec<Option<f64>>,
    pub position: [f64; 3],
    /// None: an orientation code that isn't mapped (rotation unchanged).
    pub rotation: Option<[f64; 9]>,
    pub orientation_code: u8,
    pub velocity: Option<[f64; 3]>,
    pub angular_velocity: Option<[f64; 3]>,
    /// The part the position is relative to (None: absolute).
    pub relative_to: Option<u32>,
    /// Where the record ends.
    pub end: usize,
}

/// `parseCharacterRecord(buffer, at)`, at its 00 01:
/// `00 01 | flags | [joint count N | N joints] (absent when flags & 0x40) |
/// section | position | [rotation] | [velocity] | [angular velocity] | ref`.
pub fn parse_character_record(buffer: &[u8], at: usize) -> Option<Record> {
    let get = |i: usize| buffer.get(i).copied();
    let mut o = at;
    if get(o) != Some(0x00) || get(o + 1) != Some(0x01) {
        return None;
    }
    o += 2;
    let flags = get(o)?;
    o += 1;
    let mut joints = Vec::new();
    if flags & 0x40 == 0 {
        let count = get(o)?;
        o += 1;
        if count > 16 {
            return None;
        }
        for _ in 0..count {
            match get(o) {
                Some(2) => {
                    if o + 5 > buffer.len() {
                        return None;
                    }
                    let raw = (u32le(buffer, o + 1) & 0x3ff) as i32;
                    let signed = if raw >= 512 { raw - 1024 } else { raw };
                    joints.push(Some(signed as f64 * std::f64::consts::PI / 1024.0));
                    o += 5;
                }
                Some(0) => {
                    joints.push(None);
                    o += 1;
                }
                _ => return None,
            }
        }
    }
    let section = get(o)?;
    o += 1;
    let decoded = decode_position(buffer, o)?;
    o += decoded.length;
    let orientation = section & 0x0f;
    let rotation = if orientation == 0 {
        if o + 6 > buffer.len() {
            return None;
        }
        let r = decode_rotation(buffer, o);
        o += 6;
        Some(r)
    } else {
        orientation_code(orientation)
    };
    let compact = flags & 0x40 != 0;
    let size = if compact { 3 } else { 5 };
    let (mut velocity, mut angular_velocity) = (None, None);
    if section & 0x40 == 0 {
        if o + size > buffer.len() {
            return None;
        }
        if !compact {
            velocity = Some(decode_vector5(buffer, o));
        }
        o += size;
    }
    if section & 0x20 == 0 {
        if o + size > buffer.len() {
            return None;
        }
        if !compact {
            angular_velocity = Some(decode_vector5(buffer, o));
        }
        o += size;
    }
    let relative_to = match get(o) {
        Some(1) => {
            if o + 5 > buffer.len() {
                return None;
            }
            let id = u32le(buffer, o + 1);
            o += 5;
            Some(id)
        }
        Some(0) => {
            o += 1;
            None
        }
        _ => return None,
    };
    Some(Record { flags, section, joints, position: decoded.position, rotation, orientation_code: orientation, velocity, angular_velocity, relative_to, end: o })
}

/// `parsePhysicsRecords(datagram)`: every assembly record of a reassembled
/// 0x1B packet (20-byte header, F8, then lists `{ 01 <u32 id> <record> } ... 00`),
/// up to the first one that doesn't parse.
pub fn parse_physics_records(datagram: &[u8]) -> Vec<(u32, Record)> {
    let mut out = Vec::new();
    if datagram.len() < 22 || datagram[3] != 0x1b || datagram[20] != 0xf8 {
        return out;
    }
    let mut q = 21;
    while q < datagram.len() {
        if datagram[q] == 0 && datagram.get(q + 1) == Some(&1) {
            q += 1;
            continue;
        }
        if datagram[q] != 1 || q + 5 > datagram.len() {
            break;
        }
        let id = u32le(datagram, q + 1);
        let Some(record) = parse_character_record(datagram, q + 5) else { break };
        q = record.end;
        out.push((id, record));
    }
    out
}

/// `parsePhysicsDatagram(datagram, rootId)`: the record of `root_id` (the
/// character's HumanoidRootPart; the last one when there are several), or
/// without it the first record of an unfragmented 0x1B item.
pub fn parse_physics_datagram(datagram: &[u8], root_id: Option<u32>) -> Option<(u32, Record)> {
    let Some(root_id) = root_id else {
        if datagram.len() < 28 || datagram[3] != 0x1b || datagram[20] != 0xf8 || datagram[21] != 0x01 {
            return None;
        }
        let id = u32le(datagram, 22);
        return parse_character_record(datagram, 26).map(|r| (id, r));
    };
    if let Some(found) = parse_physics_records(datagram).into_iter().rev().find(|(id, _)| *id == root_id) {
        return Some(found);
    }
    let mut marker = [0u8; 7];
    marker[0] = 1;
    marker[1..5].copy_from_slice(&root_id.to_le_bytes());
    marker[6] = 1;
    let mut found = None;
    let mut from = 0;
    while let Some(i) = datagram[from.min(datagram.len())..].windows(7).position(|w| w == marker) {
        let at = from + i;
        if let Some(record) = parse_character_record(datagram, at + 5) {
            found = Some((root_id, record));
        }
        from = at + 1;
    }
    found
}

/// `rotationToWorld(rotation, cframe)`: a rotation relative to a part's CFrame, in world space.
pub fn rotation_to_world(rotation: &[f64; 9], cframe: &[f64; 12]) -> [f64; 9] {
    let a = &cframe[3..12];
    let b = rotation;
    let mut out = [0.0; 9];
    for r in 0..3 {
        for c in 0..3 {
            out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
        }
    }
    out
}

/// `toWorld(position, cframe)`: cframe is [x, y, z, r00, r01, r02, r10, ..., r22].
pub fn to_world(position: &[f64; 3], cframe: &[f64; 12]) -> [f64; 3] {
    let [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22] = *cframe;
    let [a, b, c] = *position;
    [x + r00 * a + r01 * b + r02 * c, y + r10 * a + r11 * b + r12 * c, z + r20 * a + r21 * b + r22 * c]
}

// ---------------------------------------------------------------------------
// Encoders (server -> client physics). Inverses of the decoders above.

/// A value the JS encoder throws on: a position beyond 2^31 studs, or NaN.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutOfRange;

impl std::fmt::Display for OutOfRange {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "position out of range")
    }
}
impl std::error::Error for OutOfRange {}

/// `encodePosition(position)`: the smallest range that fits.
pub fn encode_position(position: &[f64; 3]) -> Result<Vec<u8>, OutOfRange> {
    let max = position.iter().fold(1e-6f64, |m, v| js::max(m, v.abs()));
    // Math.max(...abs, 1e-6): any NaN wins, whatever its place.
    let max = if position.iter().any(|v| v.is_nan()) { f64::NAN } else { max };
    let e = js::max(1.0, js::log2(max * 1.0001).ceil());
    if e > 31.0 {
        return Err(OutOfRange);
    }
    let range = js::pow2f(e);
    let bits: i32 = if e <= 4.0 { 10 } else if e <= 10.0 { 16 } else { 21 };
    let full = js::pow2(bits);
    let signs = (if position[0] < 0.0 { 4 } else { 0 }) | (if position[1] < 0.0 { 2 } else { 0 }) | (if position[2] < 0.0 { 1 } else { 0 });
    let raw: Vec<f64> = position
        .iter()
        .map(|&v| {
            let r = js::min(full - 1.0, js::round(v.abs() / range * full));
            if v < 0.0 {
                (full - r) % full
            } else {
                r
            }
        })
        .collect();
    let head = ((js::to_int32(e) << 3) | signs) as u8;
    let mut out = vec![head];
    if bits == 10 {
        let r: Vec<i32> = raw.iter().map(|&v| js::to_int32(v)).collect();
        let word = js::to_uint32((r[0].wrapping_shl(20) | r[1].wrapping_shl(10) | r[2]) as f64);
        out.extend_from_slice(&word.to_le_bytes());
    } else if bits == 16 {
        for &r in &raw {
            out.extend_from_slice(&(r as u16).to_le_bytes());
        }
    } else {
        // BigInt(raw): throws on NaN.
        if raw.iter().any(|v| !v.is_finite()) {
            return Err(OutOfRange);
        }
        let [x, y, z] = [raw[0] as u64, raw[1] as u64, raw[2] as u64];
        let word = (y >> 10) | (x << 11) | (z << 32) | ((y & 0x3ff) << 53);
        out.extend_from_slice(&word.to_le_bytes());
    }
    Ok(out)
}

/// `Math.max(lo, Math.min(hi, Math.round(v)))` written as a 16-bit integer
/// (Node writes NaN as 0).
fn clamp_round(v: f64, lo: f64, hi: f64) -> f64 {
    js::max(lo, js::min(hi, js::round(v)))
}

/// `encodeRotation(m)`: a rotation matrix (9 numbers) as a 6-byte smallest-three quaternion.
pub fn encode_rotation(m: &[f64; 9]) -> [u8; 6] {
    let [r00, r01, r02, r10, r11, r12, r20, r21, r22] = *m;
    let (x, y, z, w);
    let trace = r00 + r11 + r22;
    if trace > 0.0 {
        let s = (trace + 1.0).sqrt() * 2.0;
        w = s / 4.0;
        x = (r21 - r12) / s;
        y = (r02 - r20) / s;
        z = (r10 - r01) / s;
    } else if r00 > r11 && r00 > r22 {
        let s = (1.0 + r00 - r11 - r22).sqrt() * 2.0;
        w = (r21 - r12) / s;
        x = s / 4.0;
        y = (r01 + r10) / s;
        z = (r02 + r20) / s;
    } else if r11 > r22 {
        let s = (1.0 + r11 - r00 - r22).sqrt() * 2.0;
        w = (r02 - r20) / s;
        x = (r01 + r10) / s;
        y = s / 4.0;
        z = (r12 + r21) / s;
    } else {
        let s = (1.0 + r22 - r00 - r11).sqrt() * 2.0;
        w = (r10 - r01) / s;
        x = (r02 + r20) / s;
        y = (r12 + r21) / s;
        z = s / 4.0;
    }
    let mut q = [x, y, z, w];
    let mut index = 3;
    for i in 0..4 {
        if q[i].abs() > q[index].abs() {
            index = i;
        }
    }
    if q[index] < 0.0 {
        for v in q.iter_mut() {
            *v = -*v;
        }
    }
    let kept: Vec<f64> = q.iter().enumerate().filter(|(i, _)| *i != index).map(|(_, v)| *v).collect();
    let mut out = [0u8; 6];
    // decode_rotation's layout (physics.mjs encodeRotation).
    let first = js::to_int32(clamp_round(kept[0] * 23170.0, -16384.0, 16383.0)) & 0x7fff;
    let third = js::to_int32(clamp_round(kept[2] * 23170.0, -16384.0, 16383.0)) & 0x7fff;
    let second = js::to_int32(clamp_round(kept[1] * 46340.0, -32768.0, 32767.0)) & 0xffff;
    out[0..2].copy_from_slice(&((first | ((second >> 1) & 1) << 15) as u16).to_le_bytes());
    out[2..4].copy_from_slice(&((third | (second & 1) << 15) as u16).to_le_bytes());
    out[4..6].copy_from_slice(&((((index as i32) << 14) | (second >> 2)) as u16).to_le_bytes());
    out
}

/// `encodeVector5(v)`: a velocity as 5 bytes.
pub fn encode_vector5(v: &[f64; 3]) -> [u8; 5] {
    let max = if v.iter().any(|c| c.is_nan()) { f64::NAN } else { v.iter().fold(1e-6f64, |m, c| js::max(m, c.abs())) };
    let h = js::min(15.0, js::max(1.0, js::log2(max * 1.0001).ceil() + 1.0));
    let range = js::pow2f(h - 1.0);
    let q: Vec<i32> = v.iter().map(|&c| js::to_int32(clamp_round(c / range * 2048.0, -2048.0, 2047.0)) & 0xfff).collect();
    let mut out = [0u8; 5];
    out[0] = ((js::to_int32(h) << 4) | (q[2] & 0x0f)) as u8;
    let word = js::to_uint32((q[0].wrapping_shl(20) | (q[1] << 8) | (q[2] >> 4)) as f64);
    out[1..5].copy_from_slice(&word.to_le_bytes());
    out
}

/// What `encodeRecord` and `encodeA1Item` take.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Assembly {
    pub position: [f64; 3],
    pub rotation: Option<[f64; 9]>,
    pub velocity: Option<[f64; 3]>,
    pub angular_velocity: Option<[f64; 3]>,
}

fn section_of(a: &Assembly) -> u8 {
    let mut section = 0;
    if a.rotation.is_none() {
        section |= 0x01;
    }
    if a.velocity.is_none() {
        section |= 0x40;
    }
    if a.angular_velocity.is_none() {
        section |= 0x20;
    }
    section
}

fn push_extras(out: &mut Vec<u8>, a: &Assembly) {
    if let Some(r) = &a.rotation {
        out.extend_from_slice(&encode_rotation(r));
    }
    if let Some(v) = &a.velocity {
        out.extend_from_slice(&encode_vector5(v));
    }
    if let Some(v) = &a.angular_velocity {
        out.extend_from_slice(&encode_vector5(v));
    }
}

/// `encodeRecord({ flags = 0x20, position, rotation, velocity, angularVelocity, relativeTo })`:
/// one assembly record without its leading `01 <u32 id>`. A relativeTo of 0 counts as none (as in JS).
pub fn encode_record(flags: u8, a: &Assembly, relative_to: Option<u32>) -> Result<Vec<u8>, OutOfRange> {
    let mut out = vec![0x00, 0x01, flags, 0x00, section_of(a)];
    out.extend_from_slice(&encode_position(&a.position)?);
    push_extras(&mut out, a);
    match relative_to {
        Some(id) if id != 0 => {
            out.push(1);
            out.extend_from_slice(&id.to_le_bytes());
        }
        _ => out.push(0),
    }
    Ok(out)
}

/// `encodePhysicsItem(records, { clock, seq })`: a 0x1B item, header
/// (`1B | u32 clock | u32 418 | u32 seq | 4 zero bytes | F8`), one list of
/// `{ 01 <u32 id> <record> }` and 00. Records: (id, flags, assembly, relativeTo).
pub fn encode_physics_item(records: &[(u32, u8, Assembly, Option<u32>)], clock: u32, seq: u32) -> Result<Vec<u8>, OutOfRange> {
    let mut out = vec![0u8; 18];
    out[0] = 0x1b;
    out[1..5].copy_from_slice(&clock.to_le_bytes());
    out[5..9].copy_from_slice(&418u32.to_le_bytes());
    out[9..13].copy_from_slice(&seq.to_le_bytes());
    out[17] = 0xf8;
    for (id, flags, a, rel) in records {
        out.push(1);
        out.extend_from_slice(&id.to_le_bytes());
        out.extend_from_slice(&encode_record(*flags, a, *rel)?);
    }
    out.push(0);
    Ok(out)
}

/// `encodeA1Item(...)`: server -> client physics as the stock server sends it:
/// `A1 | u32 step | u32 1 | i32 clock offset | u32 1 | u8 1 | u32 instance id |
/// u16 class id | u16 3 | u16 4 | u32 0 | u16 0 | u16 payload length | payload`,
/// the payload being `section | position | [rotation] | [velocity] | [angular velocity]`.
pub fn encode_a1_item(step: u32, id: u32, class_id: u16, a: &Assembly, clock_offset: i32) -> Result<Vec<u8>, OutOfRange> {
    let mut payload = vec![section_of(a)];
    payload.extend_from_slice(&encode_position(&a.position)?);
    push_extras(&mut payload, a);
    let mut out = Vec::with_capacity(36 + payload.len());
    out.push(0xa1);
    out.extend_from_slice(&step.to_le_bytes());
    out.extend_from_slice(&1u32.to_le_bytes());
    out.extend_from_slice(&clock_offset.to_le_bytes());
    out.extend_from_slice(&1u32.to_le_bytes());
    out.push(1);
    out.extend_from_slice(&id.to_le_bytes());
    out.extend_from_slice(&class_id.to_le_bytes());
    out.extend_from_slice(&3u16.to_le_bytes());
    out.extend_from_slice(&4u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(payload.len() as u16).to_le_bytes());
    out.extend_from_slice(&payload);
    Ok(out)
}

/// The default clock offset of an A1 item (not known yet).
pub const A1_CLOCK_UNKNOWN: i32 = 0x7fff_ffff;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn position_round_trip() {
        for p in [[5.0, 20.0, 5.0], [-200.0, 40.0, 300.0], [1500.0, -20.0, 10.0], [0.1, 0.2, -0.3]] {
            let bytes = encode_position(&p).unwrap();
            let back = decode_position(&bytes, 0).unwrap();
            for i in 0..3 {
                assert!((back.position[i] - p[i]).abs() < p[i].abs() / 500.0 + 0.01, "{p:?} {back:?}");
            }
        }
        assert!(encode_position(&[f64::NAN, 0.0, 0.0]).is_err());
        assert!(encode_position(&[f64::INFINITY, 0.0, 0.0]).is_err());
    }

    #[test]
    fn stock_a1_payload() {
        // The stock payload 60 | 21 80fd1018 | 1d0003 80ccff decodes as a 10-bit position.
        let p = decode_position(&[0x21, 0x80, 0xfd, 0x10, 0x18], 0).unwrap();
        assert_eq!(p.length, 5);
    }
}
