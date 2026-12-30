//! zstd compression as Node.js's `zlib.zstdCompressSync` does it: libzstd
//! 1.5.7 (the version Node.js 22 bundles), default parameters (level 3),
//! the whole input given at once with `ZSTD_e_end` and the output taken in
//! 16 KB pieces (`processChunkSync`'s loop). The same library called the same
//! way gives the same frames, so the join's packets are byte for byte the
//! Node.js server's.

use zstd_sys as z;

/// Node's zlib chunk size (`Z_DEFAULT_CHUNK`).
const CHUNK: usize = 16 * 1024;

/// `zstdCompressSync(data)` (level 3, Node's default).
pub fn compress(data: &[u8]) -> Vec<u8> {
    compress_level(data, None)
}

/// `zstdCompressSync(data, { params: { [ZSTD_c_compressionLevel]: level } })`.
pub fn compress_level(data: &[u8], level: Option<i32>) -> Vec<u8> {
    // SAFETY: plain libzstd calls on buffers owned here; the context is freed below.
    unsafe {
        let cctx = z::ZSTD_createCCtx();
        assert!(!cctx.is_null(), "ZSTD_createCCtx");
        if let Some(level) = level {
            z::ZSTD_CCtx_setParameter(cctx, z::ZSTD_cParameter::ZSTD_c_compressionLevel, level);
        }
        let mut out = Vec::with_capacity(data.len() / 3 + 64);
        let mut chunk = vec![0u8; CHUNK];
        let mut input = z::ZSTD_inBuffer { src: data.as_ptr() as *const _, size: data.len(), pos: 0 };
        loop {
            let mut output = z::ZSTD_outBuffer { dst: chunk.as_mut_ptr() as *mut _, size: CHUNK, pos: 0 };
            let ret = z::ZSTD_compressStream2(cctx, &mut output, &mut input, z::ZSTD_EndDirective::ZSTD_e_end);
            if z::ZSTD_isError(ret) != 0 {
                z::ZSTD_freeCCtx(cctx);
                panic!("zstd compression failed");
            }
            out.extend_from_slice(&chunk[..output.pos]);
            // Node goes on while the output piece came back full.
            if output.pos < CHUNK {
                break;
            }
        }
        z::ZSTD_freeCCtx(cctx);
        out
    }
}

/// Decompresses a zstd frame that declares its size (tests, checks).
pub fn decompress(data: &[u8]) -> Option<Vec<u8>> {
    // SAFETY: libzstd decompression of a whole frame into a buffer of its declared size.
    unsafe {
        let size = z::ZSTD_getFrameContentSize(data.as_ptr() as *const _, data.len());
        if size == z::ZSTD_CONTENTSIZE_ERROR as u64 || size == z::ZSTD_CONTENTSIZE_UNKNOWN as u64 || size > 1 << 31 {
            return None;
        }
        let mut out = vec![0u8; size as usize];
        let n = z::ZSTD_decompress(out.as_mut_ptr() as *mut _, out.len(), data.as_ptr() as *const _, data.len());
        if z::ZSTD_isError(n) != 0 {
            return None;
        }
        out.truncate(n);
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn round_trip() {
        let data: Vec<u8> = (0..100_000u32).flat_map(|i| (i % 251).to_le_bytes()).collect();
        let c = super::compress(&data);
        assert!(c.len() < data.len() / 4);
        assert_eq!(super::decompress(&c).unwrap(), data);
    }
}
