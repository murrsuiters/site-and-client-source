//! LZ4 block decompression (the binary format's chunk compression).

/// Decompresses an LZ4 block into `out` (its length is the expected size).
pub fn decompress_block(input: &[u8], out: &mut [u8]) -> Result<(), &'static str> {
    let mut i = 0usize;
    let mut o = 0usize;
    let err = "LZ4: corrupt block";
    while i < input.len() {
        let token = input[i];
        i += 1;
        let mut literal = (token >> 4) as usize;
        if literal == 15 {
            loop {
                let b = *input.get(i).ok_or(err)?;
                i += 1;
                literal += b as usize;
                if b != 255 {
                    break;
                }
            }
        }
        if i + literal > input.len() || o + literal > out.len() {
            return Err(err);
        }
        out[o..o + literal].copy_from_slice(&input[i..i + literal]);
        i += literal;
        o += literal;
        if i >= input.len() {
            break;
        }
        if i + 2 > input.len() {
            return Err(err);
        }
        let offset = input[i] as usize | (input[i + 1] as usize) << 8;
        i += 2;
        let mut matched = (token & 15) as usize;
        if matched == 15 {
            loop {
                let b = *input.get(i).ok_or(err)?;
                i += 1;
                matched += b as usize;
                if b != 255 {
                    break;
                }
            }
        }
        matched += 4;
        if offset == 0 || offset > o || o + matched > out.len() {
            return Err(err);
        }
        let start = o - offset;
        if offset >= matched {
            out.copy_within(start..start + matched, o);
        } else {
            for k in 0..matched {
                out[o + k] = out[start + k];
            }
        }
        o += matched;
    }
    if o != out.len() {
        return Err("LZ4: size mismatch");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn literals_and_matches() {
        // "abcabcabcabc": 3 literals, then a match of 9 at offset 3.
        let block = [0x35, b'a', b'b', b'c', 3, 0];
        let mut out = [0u8; 12];
        super::decompress_block(&block, &mut out).unwrap();
        assert_eq!(&out, b"abcabcabcabc");
    }
}
