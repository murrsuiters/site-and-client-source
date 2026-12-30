//! Gzipped asset blobs (`gunzipSync` in server-runtime.mjs `#assetTemplate`).
//! The asset store holds none (tools/assets/extract.mjs stores files as
//! downloaded, and Roblox serves them plain), so this reports it instead of
//! carrying an inflater.

pub fn gunzip(_bytes: &[u8]) -> Result<Vec<u8>, String> {
    Err("gzipped assets are not supported by this server".into())
}
