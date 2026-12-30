//! The wire's small pieces (`world-replication.mjs`): variable-length
//! integers, object references, floats, CFrames (position and a compressed
//! quaternion), UDims.

use rbx_net::js;

/// The server's peer byte on instance references.
pub const SERVER_PEER: u8 = 1;

/// `variableUint`: 7 bits a byte, low first.
pub fn var_uint(out: &mut Vec<u8>, mut v: u64) {
    loop {
        let low = (v & 0x7f) as u8;
        v >>= 7;
        out.push(low | if v != 0 { 0x80 } else { 0 });
        if v == 0 {
            break;
        }
    }
}

/// `signedInteger`: zigzag, then `variableUint`.
pub fn signed_int(out: &mut Vec<u8>, v: i64) {
    let z = if v < 0 { (-2i128 * v as i128 - 1) as u64 } else { 2 * v as u64 };
    var_uint(out, z);
}

/// `objectReference`: the server peer and the id, or 0 for none.
pub fn object_ref(out: &mut Vec<u8>, id: u32) {
    if id != 0 {
        out.push(SERVER_PEER);
        out.extend_from_slice(&id.to_le_bytes());
    } else {
        out.push(0);
    }
}

/// `writeFloatLE`: the number rounded to a float.
pub fn f32le(out: &mut Vec<u8>, v: f64) {
    out.extend_from_slice(&(v as f32).to_le_bytes());
}

pub fn floats(out: &mut Vec<u8>, values: &[f64]) {
    for &v in values {
        f32le(out, v);
    }
}

/// `Writer.varString`: the UTF-8 length as a varint, then the bytes.
pub fn var_string(out: &mut Vec<u8>, utf8: &[u8]) {
    var_uint(out, utf8.len() as u64);
    out.extend_from_slice(utf8);
}

/// `Number.isSafeInteger`.
pub fn is_safe_integer(v: f64) -> bool {
    v.is_finite() && v.trunc() == v && v.abs() <= 9007199254740991.0
}

/// A rotation matrix (rows) as a unit quaternion [x, y, z, w] (three.js's
/// `setFromRotationMatrix().normalize()`, as `rotationQuaternion`).
#[allow(clippy::too_many_arguments)]
fn rotation_quaternion(m11: f64, m12: f64, m13: f64, m21: f64, m22: f64, m23: f64, m31: f64, m32: f64, m33: f64) -> [f64; 4] {
    let (x, y, z, w);
    let trace = m11 + m22 + m33;
    if trace > 0.0 {
        let s = 0.5 / (trace + 1.0).sqrt();
        w = 0.25 / s;
        x = (m32 - m23) * s;
        y = (m13 - m31) * s;
        z = (m21 - m12) * s;
    } else if m11 > m22 && m11 > m33 {
        let s = 2.0 * (1.0 + m11 - m22 - m33).sqrt();
        w = (m32 - m23) / s;
        x = 0.25 * s;
        y = (m12 + m21) / s;
        z = (m13 + m31) / s;
    } else if m22 > m33 {
        let s = 2.0 * (1.0 + m22 - m11 - m33).sqrt();
        w = (m13 - m31) / s;
        x = (m12 + m21) / s;
        y = 0.25 * s;
        z = (m23 + m32) / s;
    } else {
        let s = 2.0 * (1.0 + m33 - m11 - m22).sqrt();
        w = (m21 - m12) / s;
        x = (m13 + m31) / s;
        y = (m23 + m32) / s;
        z = 0.25 * s;
    }
    let l = (x * x + y * y + z * z + w * w).sqrt();
    if l == 0.0 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let l = 1.0 / l;
    [x * l, y * l, z * l, w * l]
}

/// `Math.sign`.
fn sign(v: f64) -> f64 {
    if v.is_nan() {
        f64::NAN
    } else if v > 0.0 {
        1.0
    } else if v < 0.0 {
        -1.0
    } else {
        v
    }
}

/// A CFrame: the position as three floats, then the rotation as a quaternion
/// whose largest component is left out (its index in the top two bits) and
/// the other three in 15 bits each (`cframe`).
pub fn cframe(out: &mut Vec<u8>, v: &[f64; 12]) {
    let q = rotation_quaternion(v[3], v[4], v[5], v[6], v[7], v[8], v[9], v[10], v[11]);
    let mut largest = 0;
    for i in 1..4 {
        if q[i].abs() > q[largest].abs() {
            largest = i;
        }
    }
    let scale = sign(q[largest]) * std::f64::consts::SQRT_2 * 16383.0;
    let mut kept = [0u32; 3];
    let mut k = 0;
    for (i, &c) in q.iter().enumerate() {
        if i != largest {
            kept[k] = (js::to_int32(js::round(c * scale)) & 0x7fff) as u32;
            k += 1;
        }
    }
    floats(out, &v[..3]);
    let mut packed = [0u8; 7];
    packed[1..3].copy_from_slice(&(kept[0] as u16).to_le_bytes());
    // (largest * 2 ** 30) + (b << 15) + c, as a u32.
    let word = (largest as f64 * 1073741824.0) + ((js::to_int32((kept[1] as f64) * 32768.0)) as f64) + kept[2] as f64;
    packed[3..7].copy_from_slice(&js::to_uint32(word).to_le_bytes());
    out.extend_from_slice(&packed);
}

/// A UDim: f32 scale, i32 offset (`Math.round(offset) | 0`).
pub fn udim(out: &mut Vec<u8>, scale: f64, offset: f64) {
    f32le(out, scale);
    out.extend_from_slice(&js::to_int32(js::round(offset)).to_le_bytes());
}
