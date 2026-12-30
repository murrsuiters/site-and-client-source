//! JavaScript semantics the Node.js reader's values depend on: its number
//! decoding (rbx-reader's integer and double quirks), `ToNumber` of XML
//! text, `String.prototype.trim`, and `JSON.stringify` of strings (the
//! canonical dump prints strings that way).

/// Whether a UTF-16 code unit is JavaScript white space or a line terminator
/// (`trim`, `ToNumber`, the regular expression class `\s`).
pub fn is_space(c: u16) -> bool {
    matches!(c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}

/// `String.prototype.trim` on code units.
pub fn trim(s: &[u16]) -> &[u16] {
    let mut a = 0;
    let mut b = s.len();
    while a < b && is_space(s[a]) {
        a += 1;
    }
    while b > a && is_space(s[b - 1]) {
        b -= 1;
    }
    &s[a..b]
}

/// `ToNumber(string)` (`+text`): JavaScript's number from text.
pub fn to_number(s: &[u16]) -> f64 {
    let s = trim(s);
    if s.is_empty() {
        return 0.0;
    }
    if s.iter().any(|&c| c > 0x7F) {
        return f64::NAN;
    }
    let text: String = s.iter().map(|&c| c as u8 as char).collect();
    let b = text.as_bytes();
    // 0x / 0o / 0b integers (no sign).
    if b.len() > 2 && b[0] == b'0' {
        let radix = match b[1] {
            b'x' | b'X' => 16,
            b'o' | b'O' => 8,
            b'b' | b'B' => 2,
            _ => 0,
        };
        if radix != 0 {
            return radix_integer(&b[2..], radix);
        }
    }
    let (sign, rest) = match b[0] {
        b'+' => (1.0, &b[1..]),
        b'-' => (-1.0, &b[1..]),
        _ => (1.0, b),
    };
    if rest == b"Infinity" {
        return sign * f64::INFINITY;
    }
    if !decimal_literal(rest) {
        return f64::NAN;
    }
    text.parse::<f64>().unwrap_or(f64::NAN)
}

/// StrUnsignedDecimalLiteral without "Infinity": digits [. digits] [e[+-]digits], or . digits [e..].
fn decimal_literal(b: &[u8]) -> bool {
    let mut i = 0;
    let int_start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let int_digits = i - int_start;
    let mut frac_digits = 0;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let f = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        frac_digits = i - f;
    }
    if int_digits == 0 && frac_digits == 0 {
        return false;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let e = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == e {
            return false;
        }
    }
    i == b.len()
}

fn radix_integer(digits: &[u8], radix: u32) -> f64 {
    if digits.is_empty() {
        return f64::NAN;
    }
    let mut big: u128 = 0;
    let mut overflow = false;
    let mut approx = 0.0f64;
    for &d in digits {
        let v = match (d as char).to_digit(radix) {
            Some(v) => v,
            None => return f64::NAN,
        };
        if !overflow {
            match big.checked_mul(radix as u128).and_then(|x| x.checked_add(v as u128)) {
                Some(x) => big = x,
                None => {
                    overflow = true;
                    approx = big as f64;
                }
            }
        }
        if overflow {
            approx = approx * radix as f64 + v as f64;
        }
    }
    if overflow {
        approx
    } else {
        big as f64
    }
}

/// `ToUint32` (`x >>> 0`).
pub fn to_uint32(x: f64) -> u32 {
    if !x.is_finite() {
        return 0;
    }
    let t = x.trunc();
    let m = t.rem_euclid(4294967296.0);
    m as u32
}

/// rbx-reader's `RBXInterleavedInt32` value for an interleaved word: the
/// zigzag decoding, but the word is first read as a signed 32-bit number
/// (`b0 << 24` is negative for b0 >= 128), so values of 2^30 and more in
/// size come out wrong (half the signed word, possibly x.5). Node parity.
pub fn rbx_int(word: u32) -> f64 {
    let r = word as i32 as f64;
    if r >= 0.0 && word & 1 == 1 {
        -(r + 1.0) / 2.0
    } else {
        r / 2.0
    }
}

/// rbx-reader's `RBXInterleavedUint32` value: the word as a signed number.
pub fn rbx_uint(word: u32) -> f64 {
    word as i32 as f64
}

/// The "RBX float": IEEE bits with the sign moved to bit 0.
pub fn rbx_float(word: u32) -> f32 {
    f32::from_bits(word.rotate_right(1))
}

/// rbx-reader's `ParseDouble` on a little-endian double's bits: exact for
/// normal numbers, but every zero is -0, an infinity is +Infinity whatever
/// its sign, and subnormal numbers are half their value. Node parity.
pub fn rbx_double(bits: u64) -> f64 {
    let hi = (bits >> 32) as u32;
    let exp = (hi >> 20) & 0x7FF;
    let mantissa = bits & ((1u64 << 52) - 1);
    let neg = hi & 0x8000_0000 != 0;
    if exp == 0 {
        if mantissa == 0 {
            return -0.0;
        }
        let frac = mantissa as f64 / 4503599627370496.0;
        let v = f64::from_bits(1u64 << 51) * frac; // 2 ** -1023 * frac
        return if neg { -v } else { v };
    }
    if exp == 2047 {
        return if mantissa == 0 { f64::INFINITY } else { f64::NAN };
    }
    f64::from_bits(bits)
}

/// A number in the dump: its f64 bits in hex, or `NaN`.
pub fn number_text(v: f64, out: &mut String) {
    use std::fmt::Write;
    if v.is_nan() {
        out.push_str("NaN");
    } else {
        let _ = write!(out, "{:x}", v.to_bits());
    }
}

/// `JSON.stringify` of a string given as UTF-16 code units, appended as UTF-8.
pub fn json_quote_units(units: impl IntoIterator<Item = u16>, out: &mut String) {
    use std::fmt::Write;
    out.push('"');
    let mut iter = units.into_iter().peekable();
    while let Some(u) = iter.next() {
        match u {
            0x22 => out.push_str("\\\""),
            0x5C => out.push_str("\\\\"),
            0x08 => out.push_str("\\b"),
            0x0C => out.push_str("\\f"),
            0x0A => out.push_str("\\n"),
            0x0D => out.push_str("\\r"),
            0x09 => out.push_str("\\t"),
            0..=0x1F => {
                let _ = write!(out, "\\u{:04x}", u);
            }
            0xD800..=0xDBFF => {
                if let Some(&low) = iter.peek() {
                    if (0xDC00..=0xDFFF).contains(&low) {
                        iter.next();
                        let c = 0x10000 + (((u as u32) - 0xD800) << 10) + ((low as u32) - 0xDC00);
                        out.push(char::from_u32(c).unwrap());
                        continue;
                    }
                }
                let _ = write!(out, "\\u{:04x}", u);
            }
            0xDC00..=0xDFFF => {
                let _ = write!(out, "\\u{:04x}", u);
            }
            _ => out.push(char::from_u32(u as u32).unwrap()),
        }
    }
    out.push('"');
}

/// Code units of WTF-8 (UTF-8 that may hold lone surrogates) text.
pub fn wtf8_units(bytes: &[u8]) -> impl Iterator<Item = u16> + '_ {
    let mut i = 0;
    let mut pending: Option<u16> = None;
    std::iter::from_fn(move || {
        if let Some(low) = pending.take() {
            return Some(low);
        }
        if i >= bytes.len() {
            return None;
        }
        let b0 = bytes[i] as u32;
        let (cp, n) = if b0 < 0x80 {
            (b0, 1)
        } else if b0 >> 5 == 0b110 && i + 1 < bytes.len() {
            (((b0 & 0x1F) << 6) | (bytes[i + 1] as u32 & 0x3F), 2)
        } else if b0 >> 4 == 0b1110 && i + 2 < bytes.len() {
            (((b0 & 0x0F) << 12) | ((bytes[i + 1] as u32 & 0x3F) << 6) | (bytes[i + 2] as u32 & 0x3F), 3)
        } else if b0 >> 3 == 0b11110 && i + 3 < bytes.len() {
            (
                ((b0 & 0x07) << 18) | ((bytes[i + 1] as u32 & 0x3F) << 12) | ((bytes[i + 2] as u32 & 0x3F) << 6) | (bytes[i + 3] as u32 & 0x3F),
                4,
            )
        } else {
            (0xFFFD, 1)
        };
        i += n;
        if cp >= 0x10000 {
            let c = cp - 0x10000;
            pending = Some((0xDC00 + (c & 0x3FF)) as u16);
            Some((0xD800 + (c >> 10)) as u16)
        } else {
            Some(cp as u16)
        }
    })
}

/// Code units as WTF-8 (surrogate pairs joined, lone surrogates kept).
pub fn units_to_wtf8(units: &[u16], out: &mut Vec<u8>) {
    let mut i = 0;
    while i < units.len() {
        let u = units[i] as u32;
        let cp = if (0xD800..=0xDBFF).contains(&u) && i + 1 < units.len() && (0xDC00..=0xDFFF).contains(&(units[i + 1] as u32)) {
            i += 1;
            0x10000 + ((u - 0xD800) << 10) + (units[i] as u32 - 0xDC00)
        } else {
            u
        };
        i += 1;
        if cp < 0x80 {
            out.push(cp as u8);
        } else if cp < 0x800 {
            out.push(0xC0 | (cp >> 6) as u8);
            out.push(0x80 | (cp & 0x3F) as u8);
        } else if cp < 0x10000 {
            out.push(0xE0 | (cp >> 12) as u8);
            out.push(0x80 | ((cp >> 6) & 0x3F) as u8);
            out.push(0x80 | (cp & 0x3F) as u8);
        } else {
            out.push(0xF0 | (cp >> 18) as u8);
            out.push(0x80 | ((cp >> 12) & 0x3F) as u8);
            out.push(0x80 | ((cp >> 6) & 0x3F) as u8);
            out.push(0x80 | (cp & 0x3F) as u8);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn n(s: &str) -> f64 {
        let u: Vec<u16> = s.encode_utf16().collect();
        to_number(&u)
    }

    #[test]
    fn to_number_like_javascript() {
        assert_eq!(n(""), 0.0);
        assert_eq!(n("  12 \n"), 12.0);
        assert_eq!(n("1.5e3"), 1500.0);
        assert_eq!(n(".5"), 0.5);
        assert_eq!(n("5."), 5.0);
        assert_eq!(n("+3"), 3.0);
        assert!(n("-0").is_sign_negative());
        assert_eq!(n("0x10"), 16.0);
        assert!(n("-0x10").is_nan());
        assert_eq!(n("-Infinity"), f64::NEG_INFINITY);
        assert!(n("inf").is_nan());
        assert!(n("1 2").is_nan());
        assert!(n("1e").is_nan());
        assert!(n(".").is_nan());
        assert!(n("\u{a0}7\u{feff}") == 7.0);
        assert_eq!(n("0.1"), 0.1);
    }

    #[test]
    fn rbx_quirks() {
        // zigzag 3 -> -2, 4 -> 2
        assert_eq!(rbx_int(3), -2.0);
        assert_eq!(rbx_int(4), 2.0);
        // a word of 2^31 or more is read as negative: half of it, not zigzag
        assert_eq!(rbx_int(0xFFFF_FFFF), -0.5);
        assert_eq!(rbx_double(0).to_bits(), (-0.0f64).to_bits());
        assert_eq!(rbx_double(f64::NEG_INFINITY.to_bits()), f64::INFINITY);
        assert_eq!(rbx_double(1.5f64.to_bits()), 1.5);
        assert_eq!(to_uint32(-1.0), 0xFFFF_FFFF);
        assert_eq!(to_uint32(f64::NAN), 0);
    }

    #[test]
    fn json_quoting() {
        let mut s = String::new();
        json_quote_units("a\"\\\n\u{1}é😀".encode_utf16(), &mut s);
        assert_eq!(s, "\"a\\\"\\\\\\n\\u0001é😀\"");
        s.clear();
        json_quote_units([0xD800u16, 0x41], &mut s);
        assert_eq!(s, "\"\\ud800A\"");
    }
}
