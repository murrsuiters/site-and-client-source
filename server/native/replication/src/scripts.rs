//! Client scripts' content (`gameserver/script-codec.mjs`): which scripts
//! the client may get (LocalScripts, ModuleScripts, Scripts with
//! RunContext Client), and their content as the client loads it: Luau
//! bytecode from `tools/rbxcompile` (opcodes encoded), a 24-byte trailer
//! from 256 bytes on, in the RSB1 envelope (zstd, XOR-keyed with
//! XXH32(plain, 42)). The content travels as a shared string; its key is
//! BLAKE2b-128 of the content.
//!
//! SCRIPT_SOURCE=omit leaves Source out (it is "compiled" when the compiler
//! is there, as in Node.js). Each different source is compiled once
//! ([`compile_all`] compiles many at once, on several threads).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use rbx_model::Value;

use crate::hash::xxh32;

/// The script compiler (tools/rbxcompile).
fn compiler() -> PathBuf {
    let exe = if cfg!(windows) { "rbxcompile.exe" } else { "rbxcompile" };
    crate::assets::root().join("tools").join("rbxcompile").join(exe)
}

/// Whether client scripts carry their content (SCRIPT_SOURCE, default
/// "compiled" when the compiler exists).
pub fn compiled_mode() -> bool {
    static MODE: OnceLock<bool> = OnceLock::new();
    *MODE.get_or_init(|| match std::env::var("SCRIPT_SOURCE") {
        Ok(m) if !m.is_empty() => m == "compiled",
        _ => compiler().exists(),
    })
}

/// `isClientScript`: LocalScript, ModuleScript, or a Script with RunContext Client (2).
pub fn is_client_script(class: &str, run_context: Option<&Value>) -> bool {
    match class {
        "LocalScript" | "ModuleScript" => true,
        "Script" => run_context.is_some_and(|v| v.to_js_number() == 2.0),
        _ => false,
    }
}

/// The 24-byte trailer of bytecode of 256 bytes or more (`bytecodeTrailer`).
fn trailer(bytecode: &[u8]) -> [u8; 24] {
    let v = xxh32(bytecode, 0);
    let mut t = [0u8; 24];
    t[0..4].copy_from_slice(&(v ^ 0x74171870).to_le_bytes());
    t[16..20].copy_from_slice(&v.to_le_bytes());
    t[20..24].copy_from_slice(&(v ^ 0x757ddc42).to_le_bytes());
    t
}

/// The RSB1 envelope (`rsb1Envelope`).
fn rsb1(bytecode: &[u8]) -> Vec<u8> {
    let mut plain = Vec::with_capacity(bytecode.len() / 2 + 16);
    plain.extend_from_slice(b"RSB1");
    plain.extend_from_slice(&(bytecode.len() as u32).to_le_bytes());
    plain.extend_from_slice(&crate::zstd::compress_level(bytecode, Some(3)));
    let key = xxh32(&plain, 42).to_le_bytes();
    plain.iter().enumerate().map(|(i, &b)| b ^ (key[i % 4].wrapping_add((i.wrapping_mul(41)) as u8))).collect()
}

/// Compiles Luau source to client bytecode (`compileLuau`, debug level 0).
fn compile(source: &[u8]) -> Result<Vec<u8>, String> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let debug = std::env::var("BYTECODE_DEBUG").unwrap_or_else(|_| "0".into());
    let mut child = Command::new(compiler())
        .arg(format!("-g{debug}"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Luau compile failed: {e}"))?;
    let mut stdin = child.stdin.take().unwrap();
    let input = source.to_vec();
    let writer = std::thread::spawn(move || {
        let _ = stdin.write_all(&input);
    });
    let output = child.wait_with_output().map_err(|e| format!("Luau compile failed: {e}"))?;
    let _ = writer.join();
    if !output.status.success() {
        let text = String::from_utf8_lossy(output.stdout.get(1..).unwrap_or(&[])).into_owned();
        return Err(format!("Luau compile failed: {}", if text.is_empty() { "compiler error".into() } else { text }));
    }
    Ok(output.stdout)
}

/// The client content of a source (`clientBytecode`): trailer, envelope.
fn client_bytecode(source: &[u8]) -> Result<Arc<[u8]>, String> {
    let mut bytecode = compile(source)?;
    if std::env::var("BYTECODE_TRAILER").as_deref() != Ok("0") && bytecode.len() >= 256 {
        let t = trailer(&bytecode);
        bytecode.extend_from_slice(&t);
    }
    Ok(Arc::from(if std::env::var("BYTECODE_ENVELOPE").as_deref() == Ok("raw") { bytecode } else { rsb1(&bytecode) }))
}

/// Compiled content by a hash of the source (sources are not kept twice).
type Cache = Mutex<HashMap<[u8; 32], Option<Arc<[u8]>>>>;

fn source_key(source: &[u8]) -> [u8; 32] {
    crate::hash::blake2b(source, 32).try_into().unwrap()
}

fn cache() -> &'static Cache {
    static CACHE: OnceLock<Cache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// A script source's client content, compiled once (None: it does not
/// compile; Node.js then leaves Source out, with a warning).
pub fn payload_for_source(source: &[u8], name: &str) -> Option<Arc<[u8]>> {
    if let Some(found) = cache().lock().unwrap().get(&source_key(source)) {
        return found.clone();
    }
    let result = client_bytecode(source);
    if let Err(e) = &result {
        eprintln!("[scripts] {name}: compile failed, Source left out: {}", e.chars().take(160).collect::<String>());
    }
    let value = result.ok();
    cache().lock().unwrap().insert(source_key(source), value.clone());
    value
}

/// A script's Source as the compiler gets it (`sourceText`: a string, else "").
pub fn source_bytes(source: Option<&Value>) -> Vec<u8> {
    match source {
        Some(Value::Str(t)) => t.js_utf8().into_owned(),
        _ => Vec::new(),
    }
}

/// The content of a client script (`payloadFor` in compiled mode), or None.
pub fn payload(class: &str, run_context: Option<&Value>, source: Option<&Value>, name: &str) -> Option<Arc<[u8]>> {
    if !is_client_script(class, run_context) || !compiled_mode() {
        return None;
    }
    if let Ok(only) = std::env::var("SCRIPT_SOURCE_ONLY") {
        if !only.is_empty() && !only.split(',').any(|n| n == name) {
            return None;
        }
    }
    payload_for_source(&source_bytes(source), name)
}

/// Compiles these sources (not compiled yet) on a few threads, so that the
/// encoder then finds them ready.
pub fn compile_all(sources: Vec<Vec<u8>>) {
    if !compiled_mode() {
        return;
    }
    let mut todo: Vec<Vec<u8>> = {
        let c = cache().lock().unwrap();
        let mut seen = std::collections::HashSet::new();
        sources.into_iter().filter(|s| { let k = source_key(s); !c.contains_key(&k) && seen.insert(k) }).collect()
    };
    if todo.is_empty() {
        return;
    }
    let threads = std::thread::available_parallelism().map_or(2, |n| n.get()).clamp(1, 8);
    let queue = Mutex::new(std::mem::take(&mut todo));
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| loop {
                let Some(source) = queue.lock().unwrap().pop() else { break };
                let result = client_bytecode(&source).ok();
                cache().lock().unwrap().insert(source_key(&source), result);
            });
        }
    });
}
