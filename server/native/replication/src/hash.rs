//! The hashes replication needs: BLAKE2b with a 16-byte digest (a shared
//! string's key, which the client recomputes; `script-codec.mjs`
//! `sharedStringKey`, hash-wasm's `blake2b(data, 128)`) and xxHash32 (the
//! RSB1 envelope's key and the bytecode trailer, `script-codec.mjs` `xxh32`).

const IV: [u64; 8] = [
    0x6a09e667f3bcc908,
    0xbb67ae8584caa73b,
    0x3c6ef372fe94f82b,
    0xa54ff53a5f1d36f1,
    0x510e527fade682d1,
    0x9b05688c2b3e6c1f,
    0x1f83d9abfb41bd6b,
    0x5be0cd19137e2179,
];

const SIGMA: [[usize; 16]; 12] = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
    [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
    [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
    [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
    [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
    [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
    [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
    [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
    [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
];

fn compress(h: &mut [u64; 8], block: &[u8; 128], t: u128, last: bool) {
    let mut m = [0u64; 16];
    for (i, w) in m.iter_mut().enumerate() {
        *w = u64::from_le_bytes(block[i * 8..i * 8 + 8].try_into().unwrap());
    }
    let mut v = [0u64; 16];
    v[..8].copy_from_slice(h);
    v[8..].copy_from_slice(&IV);
    v[12] ^= t as u64;
    v[13] ^= (t >> 64) as u64;
    if last {
        v[14] = !v[14];
    }
    for s in &SIGMA {
        let mut g = |a: usize, b: usize, c: usize, d: usize, x: u64, y: u64| {
            v[a] = v[a].wrapping_add(v[b]).wrapping_add(x);
            v[d] = (v[d] ^ v[a]).rotate_right(32);
            v[c] = v[c].wrapping_add(v[d]);
            v[b] = (v[b] ^ v[c]).rotate_right(24);
            v[a] = v[a].wrapping_add(v[b]).wrapping_add(y);
            v[d] = (v[d] ^ v[a]).rotate_right(16);
            v[c] = v[c].wrapping_add(v[d]);
            v[b] = (v[b] ^ v[c]).rotate_right(63);
        };
        g(0, 4, 8, 12, m[s[0]], m[s[1]]);
        g(1, 5, 9, 13, m[s[2]], m[s[3]]);
        g(2, 6, 10, 14, m[s[4]], m[s[5]]);
        g(3, 7, 11, 15, m[s[6]], m[s[7]]);
        g(0, 5, 10, 15, m[s[8]], m[s[9]]);
        g(1, 6, 11, 12, m[s[10]], m[s[11]]);
        g(2, 7, 8, 13, m[s[12]], m[s[13]]);
        g(3, 4, 9, 14, m[s[14]], m[s[15]]);
    }
    for i in 0..8 {
        h[i] ^= v[i] ^ v[i + 8];
    }
}

/// BLAKE2b (unkeyed) with a digest of `out_len` bytes (1..=64).
pub fn blake2b(data: &[u8], out_len: usize) -> Vec<u8> {
    let mut h = IV;
    h[0] ^= 0x0101_0000 ^ out_len as u64;
    let mut t: u128 = 0;
    let mut block = [0u8; 128];
    if data.is_empty() {
        compress(&mut h, &block, 0, true);
    } else {
        let full = (data.len() - 1) / 128;
        for i in 0..full {
            block.copy_from_slice(&data[i * 128..i * 128 + 128]);
            t += 128;
            compress(&mut h, &block, t, false);
        }
        let rest = &data[full * 128..];
        block = [0u8; 128];
        block[..rest.len()].copy_from_slice(rest);
        t += rest.len() as u128;
        compress(&mut h, &block, t, true);
    }
    let mut out = Vec::with_capacity(64);
    for w in h {
        out.extend_from_slice(&w.to_le_bytes());
    }
    out.truncate(out_len);
    out
}

/// A shared string's key: BLAKE2b-128 of its content.
pub fn shared_key(data: &[u8]) -> [u8; 16] {
    blake2b(data, 16).try_into().unwrap()
}

const P1: u32 = 0x9e3779b1;
const P2: u32 = 0x85ebca77;
const P3: u32 = 0xc2b2ae3d;
const P4: u32 = 0x27d4eb2f;
const P5: u32 = 0x165667b1;

/// xxHash32.
pub fn xxh32(buf: &[u8], seed: u32) -> u32 {
    let round = |acc: u32, lane: u32| acc.wrapping_add(lane.wrapping_mul(P2)).rotate_left(13).wrapping_mul(P1);
    let word = |p: usize| u32::from_le_bytes(buf[p..p + 4].try_into().unwrap());
    let len = buf.len();
    let mut p = 0;
    let mut h;
    if len >= 16 {
        let (mut v1, mut v2, mut v3, mut v4) = (seed.wrapping_add(P1).wrapping_add(P2), seed.wrapping_add(P2), seed, seed.wrapping_sub(P1));
        while p + 16 <= len {
            v1 = round(v1, word(p));
            v2 = round(v2, word(p + 4));
            v3 = round(v3, word(p + 8));
            v4 = round(v4, word(p + 12));
            p += 16;
        }
        h = v1.rotate_left(1).wrapping_add(v2.rotate_left(7)).wrapping_add(v3.rotate_left(12)).wrapping_add(v4.rotate_left(18));
    } else {
        h = seed.wrapping_add(P5);
    }
    h = h.wrapping_add(len as u32);
    while p + 4 <= len {
        h = h.wrapping_add(word(p).wrapping_mul(P3)).rotate_left(17).wrapping_mul(P4);
        p += 4;
    }
    while p < len {
        h = h.wrapping_add((buf[p] as u32).wrapping_mul(P5)).rotate_left(11).wrapping_mul(P1);
        p += 1;
    }
    h = (h ^ (h >> 15)).wrapping_mul(P2);
    h = (h ^ (h >> 13)).wrapping_mul(P3);
    h ^ (h >> 16)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    #[test]
    fn known_values() {
        // RFC 7693 test vector: BLAKE2b-512("abc").
        assert_eq!(&hex(&blake2b(b"abc", 64))[..32], "ba80a53f981c4d0d6a2797b69f12f6e9");
        assert_eq!(hex(&blake2b(b"", 16)), "cae66941d9efbd404e4d88758ea67670");
        assert_eq!(xxh32(b"", 0), 0x02cc5d05);
        assert_eq!(xxh32(b"abc", 0), 0x32d153ff);
        // hash-wasm's blake2b(data, 128), as the Node.js server computes keys.
        let long: Vec<u8> = (0..1000u32).map(|i| (i * 7) as u8).collect();
        assert_eq!(hex(&blake2b(&long, 16)), "8095a6f38992fefe1c12ac8ec5e70791");
        assert_eq!(hex(&blake2b(&[5u8; 128], 16)), "f591a3801547302b6e5c6deff3369841");
        assert_eq!(hex(&blake2b(&[5u8; 129], 16)), "364fcf990b8054913c8d1cc65882466c");
    }
}
