//! JavaScript number semantics the Node.js code relies on, so the ports
//! give the same bytes: `Math.round` (ties toward +infinity), `Math.max` /
//! `Math.min` (NaN wins), `ToInt32` / `ToUint32` (`x | 0`, `x >>> 0`),
//! `2 ** n`, and V8's own `Math.log2` (fdlibm) and `Math.hypot` (Kahan sum),
//! whose last bit can differ from the C library's.

/// `Math.round(x)`: the nearest integer, ties toward +infinity (V8: ceil, then one less if that went more than half up).
pub fn round(x: f64) -> f64 {
    let c = x.ceil();
    if c - 0.5 > x {
        c - 1.0
    } else {
        c
    }
}

/// `Math.max(a, b)`: NaN if either is, +0 over -0.
pub fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a > b {
        a
    } else if b > a {
        b
    } else if a == 0.0 && (a.is_sign_negative() != b.is_sign_negative()) {
        0.0
    } else {
        a
    }
}

/// `Math.min(a, b)`: NaN if either is, -0 over +0.
pub fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a < b {
        a
    } else if b < a {
        b
    } else if a == 0.0 && (a.is_sign_negative() != b.is_sign_negative()) {
        -0.0
    } else {
        a
    }
}

/// ECMAScript ToInt32 (`x | 0`): NaN and infinities are 0, else truncated modulo 2^32.
pub fn to_int32(x: f64) -> i32 {
    to_uint32(x) as i32
}

/// ECMAScript ToUint32 (`x >>> 0`).
pub fn to_uint32(x: f64) -> u32 {
    if !x.is_finite() {
        return 0;
    }
    let t = x.trunc();
    let m = t.rem_euclid(4_294_967_296.0);
    m as u32
}

/// `2 ** n` for an integer n, exactly (subnormals included).
pub fn pow2(n: i32) -> f64 {
    if n > 1023 {
        f64::INFINITY
    } else if n >= -1022 {
        f64::from_bits(((n + 1023) as u64) << 52)
    } else if n >= -1074 {
        f64::from_bits(1u64 << (n + 1074))
    } else {
        0.0
    }
}

/// `2 ** e` for an e that is an integer, an infinity or NaN (what the codecs compute).
pub fn pow2f(e: f64) -> f64 {
    if e.is_nan() {
        f64::NAN
    } else if e == f64::INFINITY {
        f64::INFINITY
    } else if e == f64::NEG_INFINITY {
        0.0
    } else if e.fract() == 0.0 {
        pow2(e.clamp(-2000.0, 2000.0) as i32)
    } else {
        e.exp2()
    }
}

/// V8's `Math.log2` (src/base/ieee754.cc, from FreeBSD's e_log2.c).
pub fn log2(x: f64) -> f64 {
    const TWO54: f64 = 1.801_439_850_948_198_4e16;
    let ivln2hi = f64::from_bits(0x3ff7_1547_6520_0000);
    let ivln2lo = f64::from_bits(0x3de7_05fc_2eef_a200);
    let mut x = x;
    let bits = x.to_bits();
    let mut hx = (bits >> 32) as u32 as i32;
    let lx = bits as u32;
    let mut k: i32 = 0;
    if hx < 0x0010_0000 {
        if ((hx & 0x7fff_ffff) as u32 | lx) == 0 {
            return f64::NEG_INFINITY;
        }
        if hx < 0 {
            return f64::NAN;
        }
        k -= 54;
        x *= TWO54;
        hx = (x.to_bits() >> 32) as u32 as i32;
    }
    if hx >= 0x7ff0_0000 {
        return x + x;
    }
    if hx == 0x3ff0_0000 && lx == 0 {
        return 0.0;
    }
    k += (hx >> 20) - 1023;
    hx &= 0x000f_ffff;
    let i = (hx + 0x95f64) & 0x0010_0000;
    let high = (hx | (i ^ 0x3ff0_0000)) as u32 as u64;
    x = f64::from_bits((high << 32) | (x.to_bits() & 0xffff_ffff));
    k += i >> 20;
    let y = k as f64;
    let f = x - 1.0;
    let hfsq = 0.5 * f * f;
    let r = k_log1p(f);
    let mut hi = f - hfsq;
    hi = f64::from_bits(hi.to_bits() & 0xffff_ffff_0000_0000);
    let lo = (f - hi) - hfsq + r;
    let mut val_hi = hi * ivln2hi;
    let mut val_lo = (lo + hi) * ivln2lo + lo * ivln2hi;
    let w = y + val_hi;
    val_lo += (y - w) + val_hi;
    val_hi = w;
    val_lo + val_hi
}

fn k_log1p(f: f64) -> f64 {
    let lg1 = f64::from_bits(0x3fe5_5555_5555_5593);
    let lg2 = f64::from_bits(0x3fd9_9999_9997_fa04);
    let lg3 = f64::from_bits(0x3fd2_4924_9422_9359);
    let lg4 = f64::from_bits(0x3fcc_71c5_1d8e_78af);
    let lg5 = f64::from_bits(0x3fc7_4664_96cb_03de);
    let lg6 = f64::from_bits(0x3fc3_9a09_d078_c69f);
    let lg7 = f64::from_bits(0x3fc2_f112_df3e_5244);
    let s = f / (2.0 + f);
    let z = s * s;
    let w = z * z;
    let t1 = w * (lg2 + w * (lg4 + w * lg6));
    let t2 = z * (lg1 + w * (lg3 + w * (lg5 + w * lg7)));
    let r = t2 + t1;
    let hfsq = 0.5 * f * f;
    s * (hfsq + r)
}

/// V8's `Math.hypot(...values)`: scaled by the largest, Kahan-summed.
pub fn hypot(values: &[f64]) -> f64 {
    let mut max = 0.0f64;
    let mut nan = false;
    for &v in values {
        if v.is_nan() {
            nan = true;
        } else if v.abs() > max {
            max = v.abs();
        }
    }
    if max == f64::INFINITY {
        return f64::INFINITY;
    }
    if nan {
        return f64::NAN;
    }
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut compensation) = (0.0f64, 0.0f64);
    for &v in values {
        let n = v.abs() / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

/// `String(s).slice(0, n)` turned into UTF-8 as `Buffer.from(…, "utf8")` does:
/// at most n UTF-16 code units; a surrogate pair cut in half leaves its high
/// half, which Node writes as U+FFFD.
pub fn slice_utf16(s: &str, n: usize) -> String {
    let mut out = String::new();
    let mut units = 0;
    for c in s.chars() {
        let len = c.len_utf16();
        if units + len > n {
            if units < n {
                out.push('\u{fffd}');
            }
            break;
        }
        out.push(c);
        units += len;
    }
    out
}

/// A number as `String(n)` writes it, for the integers and simple values the messages carry.
pub fn number_to_string(n: f64) -> String {
    if n.is_nan() {
        "NaN".into()
    } else if n.is_infinite() {
        if n > 0.0 { "Infinity".into() } else { "-Infinity".into() }
    } else if n == n.trunc() && n.abs() < 1e21 {
        format!("{}", n as i128)
    } else {
        format!("{n}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basics() {
        assert_eq!(round(0.5), 1.0);
        assert_eq!(round(-0.5), -0.0);
        assert!(round(-0.5).is_sign_negative());
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(0.49999999999999994), 0.0);
        assert_eq!(to_int32(4294967295.0), -1);
        assert_eq!(to_uint32(-1.0), 4294967295);
        assert_eq!(to_uint32(f64::NAN), 0);
        assert_eq!(pow2(-1074), f64::from_bits(1));
        assert_eq!(log2(8.0), 3.0);
        assert_eq!(log2(1.0), 0.0);
        assert!(max(1.0, f64::NAN).is_nan());
        assert_eq!(slice_utf16("ab\u{1f600}", 3), "ab\u{fffd}");
        assert_eq!(number_to_string(12.0), "12");
    }
}
