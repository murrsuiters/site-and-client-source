//! Attributes to clients (`gameserver/attributes.mjs` `encodeAttributeValue`,
//! `encodeAttributes`): the AttributesReplicate property of a record and the
//! 0x83 item of one attribute's change.

use rbx_model::Attribute;

use crate::wire::{object_ref, var_string, var_uint};

fn f32s(out: &mut Vec<u8>, values: &[f64]) {
    for v in values {
        // `Number(v) || 0`: NaN and -0 are 0.
        let v = if v.is_nan() || *v == 0.0 { 0.0 } else { *v };
        out.extend_from_slice(&(v as f32).to_le_bytes());
    }
}

fn len_string(out: &mut Vec<u8>, s: &str) {
    out.extend_from_slice(&(s.len() as u32).to_le_bytes());
    out.extend_from_slice(s.as_bytes());
}

/// One attribute value in attribute serialization, type byte first.
pub fn encode_value(value: &Attribute) -> Vec<u8> {
    let mut out = Vec::new();
    match value {
        Attribute::String(s) => {
            out.push(0x02);
            len_string(&mut out, s);
        }
        Attribute::Bool(b) => out.extend_from_slice(&[0x03, *b as u8]),
        Attribute::Number(n) => {
            out.push(0x06);
            out.extend_from_slice(&n.to_le_bytes());
        }
        Attribute::UDim(s, o) => {
            out.push(0x09);
            out.extend_from_slice(&s.to_le_bytes());
            out.extend_from_slice(&o.to_le_bytes());
        }
        Attribute::UDim2(xs, xo, ys, yo) => {
            out.push(0x0a);
            out.extend_from_slice(&xs.to_le_bytes());
            out.extend_from_slice(&xo.to_le_bytes());
            out.extend_from_slice(&ys.to_le_bytes());
            out.extend_from_slice(&yo.to_le_bytes());
        }
        Attribute::BrickColor(c) => {
            out.push(0x0e);
            out.extend_from_slice(&c.to_le_bytes());
        }
        Attribute::Color3(c) => {
            out.push(0x0f);
            f32s(&mut out, &c.map(|x| x as f64));
        }
        Attribute::Vector2(v) => {
            out.push(0x10);
            f32s(&mut out, &v.map(|x| x as f64));
        }
        Attribute::Vector3(v) => {
            out.push(0x11);
            f32s(&mut out, &v.map(|x| x as f64));
        }
        Attribute::CFrame(cf) => {
            out.push(0x14);
            f32s(&mut out, &cf[..3]);
            out.push(0);
            f32s(&mut out, &cf[3..12]);
        }
        Attribute::Enum(name, v) => {
            out.push(0x15);
            len_string(&mut out, name.split('.').next().unwrap_or(""));
            out.extend_from_slice(&v.to_le_bytes());
        }
        Attribute::NumberSequence(k) => {
            out.push(0x17);
            out.extend_from_slice(&(k.len() as u32).to_le_bytes());
            for p in k {
                f32s(&mut out, &[p[2] as f64, p[0] as f64, p[1] as f64]);
            }
        }
        Attribute::ColorSequence(k) => {
            out.push(0x19);
            out.extend_from_slice(&(k.len() as u32).to_le_bytes());
            for p in k {
                f32s(&mut out, &[0.0, p[0] as f64, p[1] as f64, p[2] as f64, p[3] as f64]);
            }
        }
        Attribute::NumberRange(r) => {
            out.push(0x1b);
            f32s(&mut out, r);
        }
        Attribute::Rect(r) => {
            out.push(0x1c);
            f32s(&mut out, &r.map(|x| x as f64));
        }
        Attribute::Font(family, weight, italic) => {
            out.push(0x21);
            let w = if *weight == 0 { 400 } else { *weight };
            out.extend_from_slice(&w.to_le_bytes());
            out.push(*italic as u8);
            len_string(&mut out, family);
            len_string(&mut out, "");
        }
    }
    out
}

/// A node's attributes as one blob (AttributesReplicate); None when there are none to send.
pub fn encode_all(attributes: &[(String, Option<Attribute>)]) -> Option<Vec<u8>> {
    let mut parts = Vec::new();
    let mut count = 0u32;
    for (name, value) in attributes {
        let Some(v) = value else { continue };
        len_string(&mut parts, name);
        parts.extend_from_slice(&encode_value(v));
        count += 1;
    }
    if count == 0 {
        return None;
    }
    let mut out = count.to_le_bytes().to_vec();
    out.extend_from_slice(&parts);
    Some(out)
}

/// The 0x83 item: reference, name, the value's length, the value (None
/// removes the attribute: type 0x01 alone).
pub fn item(id: u32, name: &str, value: Option<&Attribute>) -> Vec<u8> {
    let encoded = match value {
        None => vec![0x01],
        Some(v) => encode_value(v),
    };
    let mut out = vec![0x83];
    object_ref(&mut out, id);
    var_string(&mut out, name.as_bytes());
    var_uint(&mut out, encoded.len() as u64);
    out.extend_from_slice(&encoded);
    out
}
