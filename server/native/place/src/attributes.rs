//! Instance attributes as place files save them (the AttributesSerialize
//! property), decoded as `gameserver/attributes.mjs` `decodeAttributes`
//! does: u32 count, then per attribute a u32-length name, a type byte and
//! the value. Reading stops at an unknown type; a truncated blob keeps what
//! was read before the value that does not fit.

/// An attribute value (the forms of `decodeAttributes`'s Luau values).
#[derive(Clone, Debug, PartialEq)]
pub enum Attribute {
    /// 0x02
    String(String),
    /// 0x03
    Bool(bool),
    /// 0x05 (a float32) and 0x06 (a float64).
    Number(f64),
    /// 0x09: scale, offset.
    UDim(f32, i32),
    /// 0x0A: x scale, x offset, y scale, y offset.
    UDim2(f32, i32, f32, i32),
    /// 0x0E
    BrickColor(u32),
    /// 0x0F
    Color3([f32; 3]),
    /// 0x10
    Vector2([f32; 2]),
    /// 0x11
    Vector3([f32; 3]),
    /// 0x14: position and rotation, as a CFrame value's 12 numbers.
    CFrame([f64; 12]),
    /// 0x15: the enum's name and the item's value.
    Enum(String, u32),
    /// 0x17: keypoints [time, value, envelope].
    NumberSequence(Vec<[f32; 3]>),
    /// 0x19: keypoints [time, r, g, b].
    ColorSequence(Vec<[f32; 4]>),
    /// 0x1B: min, max (infinities as ±1e308).
    NumberRange([f64; 2]),
    /// 0x1C
    Rect([f32; 4]),
    /// 0x21: family, weight, italic.
    Font(String, u16, bool),
}

struct Reader<'a> {
    b: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn u8(&mut self) -> Option<u8> {
        // Past the end Node reads `undefined` here (no error).
        let v = self.b.get(self.at).copied();
        self.at += 1;
        v
    }
    fn word(&mut self) -> Result<[u8; 4], ()> {
        let v = self.b.get(self.at..self.at + 4).ok_or(())?.try_into().unwrap();
        self.at += 4;
        Ok(v)
    }
    fn u32(&mut self) -> Result<u32, ()> {
        Ok(u32::from_le_bytes(self.word()?))
    }
    fn i32(&mut self) -> Result<i32, ()> {
        Ok(i32::from_le_bytes(self.word()?))
    }
    fn f32(&mut self) -> Result<f32, ()> {
        Ok(f32::from_le_bytes(self.word()?))
    }
    fn f64(&mut self) -> Result<f64, ()> {
        let v = f64::from_le_bytes(self.b.get(self.at..self.at + 8).ok_or(())?.try_into().unwrap());
        self.at += 8;
        Ok(v)
    }
    fn str(&mut self) -> Result<String, ()> {
        let n = self.u32()? as usize;
        // Buffer.toString clamps the end to the buffer.
        let start = self.at.min(self.b.len());
        let end = self.at.saturating_add(n).min(self.b.len());
        let s = String::from_utf8_lossy(&self.b[start..end]).into_owned();
        self.at = self.at.saturating_add(n);
        Ok(s)
    }
    fn vec<const N: usize>(&mut self) -> Result<[f32; N], ()> {
        let mut out = [0f32; N];
        for v in out.iter_mut() {
            *v = self.f32()?;
        }
        Ok(out)
    }
}

const FACES: [[f64; 3]; 6] = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.], [-1., 0., 0.], [0., -1., 0.], [0., 0., -1.]];

/// The attributes in an AttributesSerialize value's bytes, in order (a name
/// given twice keeps its first place and its last value).
pub fn decode(bytes: &[u8]) -> Vec<(String, Attribute)> {
    let mut out: Vec<(String, Attribute)> = Vec::new();
    if bytes.len() < 4 {
        return out;
    }
    let mut r = Reader { b: bytes, at: 0 };
    let _ = (|| -> Result<(), ()> {
        let count = r.u32()?;
        for _ in 0..count {
            let name = r.str()?;
            let value = match r.u8() {
                Some(0x02) => Attribute::String(r.str()?),
                Some(0x03) => Attribute::Bool(r.u8() != Some(0)),
                Some(0x05) => Attribute::Number(r.f32()? as f64),
                Some(0x06) => Attribute::Number(r.f64()?),
                Some(0x09) => {
                    let s = r.f32()?;
                    Attribute::UDim(s, r.i32()?)
                }
                Some(0x0A) => {
                    let (xs, xo, ys, yo) = (r.f32()?, r.i32()?, r.f32()?, r.i32()?);
                    Attribute::UDim2(xs, xo, ys, yo)
                }
                Some(0x0E) => Attribute::BrickColor(r.u32()?),
                Some(0x0F) => Attribute::Color3(r.vec::<3>()?),
                Some(0x10) => Attribute::Vector2(r.vec::<2>()?),
                Some(0x11) => Attribute::Vector3(r.vec::<3>()?),
                Some(0x14) => {
                    let position = r.vec::<3>()?;
                    let mut cf = [0f64; 12];
                    for k in 0..3 {
                        cf[k] = position[k] as f64;
                    }
                    match r.u8() {
                        Some(0) => {
                            let m = r.vec::<9>()?;
                            for k in 0..9 {
                                cf[3 + k] = m[k] as f64;
                            }
                        }
                        Some(id) if (1..=36).contains(&id) => {
                            let right = FACES[(id as usize - 1) / 6];
                            let up = FACES[(id as usize - 1) % 6];
                            let back = [right[1] * up[2] - up[1] * right[2], right[2] * up[0] - up[2] * right[0], right[0] * up[1] - up[0] * right[1]];
                            for row in 0..3 {
                                cf[3 + row * 3] = right[row];
                                cf[4 + row * 3] = up[row];
                                cf[5 + row * 3] = back[row];
                            }
                        }
                        _ => return Err(()),
                    }
                    Attribute::CFrame(cf)
                }
                Some(0x15) => {
                    let name = r.str()?;
                    Attribute::Enum(name, r.u32()?)
                }
                Some(0x17) => {
                    let n = r.u32()?;
                    let mut keys = Vec::new();
                    for _ in 0..n {
                        let (envelope, time, value) = (r.f32()?, r.f32()?, r.f32()?);
                        keys.push([time, value, envelope]);
                    }
                    Attribute::NumberSequence(keys)
                }
                Some(0x19) => {
                    let n = r.u32()?;
                    let mut keys = Vec::new();
                    for _ in 0..n {
                        r.f32()?;
                        let time = r.f32()?;
                        let [cr, cg, cb] = r.vec::<3>()?;
                        keys.push([time, cr, cg, cb]);
                    }
                    Attribute::ColorSequence(keys)
                }
                Some(0x1B) => {
                    let v = r.vec::<2>()?;
                    let fix = |x: f32| -> f64 {
                        let x = x as f64;
                        if x.is_finite() || x.is_nan() {
                            x
                        } else {
                            x.signum() * 1e308
                        }
                    };
                    Attribute::NumberRange([fix(v[0]), fix(v[1])])
                }
                Some(0x1C) => Attribute::Rect(r.vec::<4>()?),
                Some(0x21) => {
                    let weight = u16::from_le_bytes(r.b.get(r.at..r.at + 2).ok_or(())?.try_into().unwrap());
                    r.at += 2;
                    let style = r.u8();
                    let family = r.str()?;
                    r.str()?;
                    Attribute::Font(family, weight, style == Some(1))
                }
                _ => return Err(()),
            };
            match out.iter_mut().find(|(n, _)| *n == name) {
                Some(slot) => slot.1 = value,
                None => out.push((name, value)),
            }
        }
        Ok(())
    })();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_and_stops() {
        let mut b = Vec::new();
        b.extend_from_slice(&3u32.to_le_bytes());
        b.extend_from_slice(&1u32.to_le_bytes());
        b.push(b'a');
        b.push(0x06);
        b.extend_from_slice(&2.5f64.to_le_bytes());
        b.extend_from_slice(&1u32.to_le_bytes());
        b.push(b'b');
        b.push(0x03);
        b.push(1);
        b.extend_from_slice(&1u32.to_le_bytes());
        b.push(b'c');
        b.push(0x11);
        b.extend_from_slice(&1f32.to_le_bytes()); // truncated Vector3
        let d = decode(&b);
        assert_eq!(d, vec![("a".into(), Attribute::Number(2.5)), ("b".into(), Attribute::Bool(true))]);
    }
}
