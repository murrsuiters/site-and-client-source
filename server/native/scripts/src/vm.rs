//! The Luau VM, in the process: what `tools/luau-host/luau-host` was.
//!
//! The VM runs `tools/luau-host/prelude.luau` unchanged (the Lua side of the
//! API scripts see), with luau-host's three natives:
//!
//! - `__host_send(line)`: a notification to the host (`P` prints, `E` errors);
//! - `__host_call(line)`: a synchronous request (`C`); returns the host's
//!   answer (the reply line without its `R`);
//! - `__host_compile(source, chunkname)`: a function, or nil and the error.
//!
//! The host's lines to the prelude go to `__dispatch(line)`; `__step(now)`
//! runs the scheduler about 60 times a second. Luau is 0.748 (luau0-src),
//! scripts compiled as luau-host compiles them (optimization 1, debug 1).
//! The globals are luau-host's: the standard libraries, without the
//! `loadstring` and `require` mlua would add.

use mlua::{chunk::Compiler, Function, Lua, LuaString, MultiValue, Value};

/// The host the VM talks to.
pub struct Natives {
    /// `__host_send(line)`.
    pub send: Box<dyn Fn(&[u8])>,
    /// `__host_call(line)` -> the reply line (with its leading `R`).
    pub call: Box<dyn Fn(&[u8]) -> String>,
}

/// A Luau VM running the prelude (see the module docs).
pub struct Vm {
    lua: Lua,
    dispatch: Function,
    step: Function,
    clock: Function,
}

fn compiler() -> Compiler {
    Compiler::new().set_optimization_level(1).set_debug_level(1)
}

impl Vm {
    /// A VM with the prelude loaded and run (it makes its first requests while it loads).
    pub fn new(prelude: &str, natives: Natives) -> Result<Vm, String> {
        let lua = Lua::new();
        lua.set_compiler(compiler());
        let g = lua.globals();
        let e = |e: mlua::Error| e.to_string();
        g.raw_set("loadstring", Value::Nil).map_err(e)?;
        g.raw_set("require", Value::Nil).map_err(e)?;
        let Natives { send, call } = natives;
        let send_fn = lua
            .create_function(move |_, line: LuaString| {
                send(&line.as_bytes());
                Ok(())
            })
            .map_err(e)?;
        g.raw_set("__host_send", send_fn).map_err(e)?;
        let call_fn = lua
            .create_function(move |lua, line: LuaString| {
                let reply = call(&line.as_bytes());
                lua.create_string(reply.strip_prefix('R').unwrap_or(&reply))
            })
            .map_err(e)?;
        g.raw_set("__host_call", call_fn).map_err(e)?;
        let compile_fn = lua
            .create_function(|lua, (source, chunkname): (LuaString, Option<LuaString>)| {
                let name = chunkname.map(|c| c.to_string_lossy()).unwrap_or_else(|| "=script".into());
                match lua.load(source.as_bytes().to_vec()).set_name(name).set_compiler(compiler()).into_function() {
                    Ok(f) => Ok(MultiValue::from_vec(vec![Value::Function(f)])),
                    Err(err) => {
                        let text = match &err {
                            mlua::Error::SyntaxError { message, .. } => message.clone(),
                            other => other.to_string(),
                        };
                        Ok(MultiValue::from_vec(vec![Value::Nil, Value::String(lua.create_string(text)?)]))
                    }
                }
            })
            .map_err(e)?;
        g.raw_set("__host_compile", compile_fn).map_err(e)?;
        // The prelude's json.encode / json.decode done here (the same results): each request a script makes goes
        // through both, and in Luau they were most of its cost (about 19 us a property read or write).
        let encode_fn = lua
            .create_function(|lua, v: Value| {
                let mut out = Vec::with_capacity(64);
                json_encode(&v, &mut out, 0)?;
                lua.create_string(&out)
            })
            .map_err(e)?;
        g.raw_set("__host_json_encode", encode_fn).map_err(e)?;
        let decode_fn = lua
            .create_function(|lua, s: LuaString| {
                let bytes = s.as_bytes();
                let mut pos = 0usize;
                json_decode(lua, &bytes, &mut pos)
            })
            .map_err(e)?;
        g.raw_set("__host_json_decode", decode_fn).map_err(e)?;
        lua.load(prelude).set_name("=prelude").exec().map_err(|err| format!("prelude failed: {err}"))?;
        let dispatch: Function = g.get("__dispatch").map_err(e)?;
        let step: Function = g.get("__step").map_err(e)?;
        let os: mlua::Table = g.get("os").map_err(e)?;
        let clock: Function = os.get("clock").map_err(e)?;
        Ok(Vm { lua, dispatch, step, clock })
    }

    /// A line from the host (`__dispatch`); a Lua error comes back as its message (luau-host's `E` line).
    pub fn dispatch(&self, line: &str) -> Result<(), String> {
        let s = self.lua.create_string(line).map_err(|e| e.to_string())?;
        self.dispatch.call::<()>(s).map_err(error_text)
    }

    /// The scheduler's step at `os.clock()` (`__step`), then a GC step.
    pub fn step(&self) -> Result<(), String> {
        let now: f64 = self.clock.call(()).map_err(|e| e.to_string())?;
        let r = self.step.call::<()>(now).map_err(error_text);
        let _ = self.lua.gc_step();
        r
    }

    /// Memory the VM uses (bytes).
    pub fn memory(&self) -> usize {
        self.lua.used_memory()
    }
}

/// The prelude's encodeString: control characters, quote and backslash escaped, other bytes as they are.
fn encode_string(b: &[u8], out: &mut Vec<u8>) {
    out.push(b'"');
    for &c in b {
        match c {
            b'"' => out.extend_from_slice(b"\\\""),
            b'\\' => out.extend_from_slice(b"\\\\"),
            8 => out.extend_from_slice(b"\\b"),
            12 => out.extend_from_slice(b"\\f"),
            b'\n' => out.extend_from_slice(b"\\n"),
            b'\r' => out.extend_from_slice(b"\\r"),
            b'\t' => out.extend_from_slice(b"\\t"),
            c if c < 32 || c == 127 => out.extend_from_slice(format!("\\u{:04x}", c).as_bytes()),
            c => out.push(c),
        }
    }
    out.push(b'"');
}

fn encode_number(n: f64, out: &mut Vec<u8>) {
    if n.is_nan() || n.is_infinite() {
        out.extend_from_slice(b"null");
    } else if n == n.trunc() && n.abs() < 1e15 {
        out.extend_from_slice(format!("{}", n as i64).as_bytes());
    } else {
        out.extend_from_slice(format!("{:?}", n).as_bytes());
    }
}

/// Luau's tostring of a table key.
fn key_string(k: &Value) -> mlua::Result<Vec<u8>> {
    Ok(match k {
        Value::String(s) => s.as_bytes().to_vec(),
        Value::Integer(i) => i.to_string().into_bytes(),
        Value::Number(n) => {
            if *n == n.trunc() && n.abs() < 1e15 { (*n as i64).to_string().into_bytes() } else { format!("{}", n).into_bytes() }
        }
        Value::Boolean(b) => b.to_string().into_bytes(),
        other => return Err(mlua::Error::RuntimeError(format!("cannot encode a {} key", other.type_name()))),
    })
}

/// The prelude's json.encode: a table with [1] (or an empty one) is an array of 1..#t, else an object.
fn json_encode(v: &Value, out: &mut Vec<u8>, depth: usize) -> mlua::Result<()> {
    if depth > 200 {
        return Err(mlua::Error::RuntimeError("cannot encode a table this deep".into()));
    }
    match v {
        Value::Nil => out.extend_from_slice(b"null"),
        Value::Boolean(b) => out.extend_from_slice(if *b { b"true" } else { b"false" }),
        Value::Integer(i) => encode_number(*i as f64, out),
        Value::Number(n) => encode_number(*n, out),
        Value::String(s) => encode_string(&s.as_bytes(), out),
        Value::Table(t) => {
            let first: Value = t.raw_get(1)?;
            if !matches!(first, Value::Nil) || t.is_empty() {
                out.push(b'[');
                let n = t.raw_len();
                for i in 1..=n {
                    if i > 1 {
                        out.push(b',');
                    }
                    let item: Value = t.raw_get(i)?;
                    json_encode(&item, out, depth + 1)?;
                }
                out.push(b']');
            } else {
                out.push(b'{');
                let mut firstkey = true;
                t.for_each::<Value, Value>(|k, value| {
                    if !firstkey {
                        out.push(b',');
                    }
                    firstkey = false;
                    match &k {
                        Value::String(s) => encode_string(&s.as_bytes(), out),
                        other => encode_string(&key_string(other)?, out),
                    }
                    out.push(b':');
                    json_encode(&value, out, depth + 1)
                })?;
                out.push(b'}');
            }
        }
        other => return Err(mlua::Error::RuntimeError(format!("cannot encode {}", other.type_name()))),
    }
    Ok(())
}

fn skip_ws(b: &[u8], pos: &mut usize) {
    while *pos < b.len() && matches!(b[*pos], b' ' | b'\t' | b'\r' | b'\n') {
        *pos += 1;
    }
}

/// The prelude's str(): \uXXXX as the UTF-8 of that code (no surrogate pairs), other escapes as JSON's.
fn decode_string(b: &[u8], pos: &mut usize) -> Vec<u8> {
    let mut out = Vec::new();
    let mut i = *pos + 1;
    while i < b.len() {
        let c = b[i];
        if c == b'"' {
            break;
        }
        if c == b'\\' && i + 1 < b.len() {
            let e = b[i + 1];
            if e == b'u' {
                let hex = std::str::from_utf8(b.get(i + 2..i + 6).unwrap_or(b"0")).unwrap_or("0");
                let code = u32::from_str_radix(hex, 16).unwrap_or(0);
                let mut buf = [0u8; 4];
                match char::from_u32(code) {
                    Some(ch) => out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes()),
                    // (a lone surrogate, as Luau's utf8.char writes it)
                    None => out.extend_from_slice(&[0xE0 | (code >> 12) as u8, 0x80 | ((code >> 6) & 0x3F) as u8, 0x80 | (code & 0x3F) as u8]),
                }
                i += 6;
            } else {
                out.push(match e {
                    b'b' => 8,
                    b'f' => 12,
                    b'n' => b'\n',
                    b'r' => b'\r',
                    b't' => b'\t',
                    other => other,
                });
                i += 2;
            }
        } else {
            out.push(c);
            i += 1;
        }
    }
    *pos = i + 1;
    out
}

/// The prelude's json.decode: objects and arrays as tables (null leaves the key out), numbers as numbers.
fn json_decode(lua: &Lua, b: &[u8], pos: &mut usize) -> mlua::Result<Value> {
    skip_ws(b, pos);
    let Some(&c) = b.get(*pos) else { return Ok(Value::Nil) };
    match c {
        b'{' => {
            let t = lua.create_table()?;
            *pos += 1;
            skip_ws(b, pos);
            if b.get(*pos) == Some(&b'}') {
                *pos += 1;
                return Ok(Value::Table(t));
            }
            loop {
                skip_ws(b, pos);
                let k = decode_string(b, pos);
                skip_ws(b, pos);
                *pos += 1; // :
                let v = json_decode(lua, b, pos)?;
                if !matches!(v, Value::Nil) {
                    t.raw_set(lua.create_string(&k)?, v)?;
                }
                skip_ws(b, pos);
                let d = b.get(*pos).copied();
                *pos += 1;
                if d != Some(b',') {
                    return Ok(Value::Table(t));
                }
            }
        }
        b'[' => {
            let t = lua.create_table()?;
            *pos += 1;
            skip_ws(b, pos);
            if b.get(*pos) == Some(&b']') {
                *pos += 1;
                return Ok(Value::Table(t));
            }
            let mut n = 0i64;
            loop {
                n += 1;
                let v = json_decode(lua, b, pos)?;
                if !matches!(v, Value::Nil) {
                    t.raw_set(n, v)?;
                }
                skip_ws(b, pos);
                let d = b.get(*pos).copied();
                *pos += 1;
                if d != Some(b',') {
                    return Ok(Value::Table(t));
                }
            }
        }
        b'"' => Ok(Value::String(lua.create_string(decode_string(b, pos))?)),
        b't' if b[*pos..].starts_with(b"true") => {
            *pos += 4;
            Ok(Value::Boolean(true))
        }
        b'f' if b[*pos..].starts_with(b"false") => {
            *pos += 5;
            Ok(Value::Boolean(false))
        }
        b'n' if b[*pos..].starts_with(b"null") => {
            *pos += 4;
            Ok(Value::Nil)
        }
        _ => {
            let start = *pos;
            while *pos < b.len() && !matches!(b[*pos], b',' | b']' | b'}' | b' ' | b'\t' | b'\r' | b'\n') {
                *pos += 1;
            }
            let text = std::str::from_utf8(&b[start..*pos]).unwrap_or("");
            Ok(text.parse::<f64>().map(Value::Number).unwrap_or(Value::Nil))
        }
    }
}

fn error_text(e: mlua::Error) -> String {
    match e {
        mlua::Error::RuntimeError(m) => m,
        mlua::Error::CallbackError { cause, .. } => error_text((*cause).clone()),
        other => other.to_string(),
    }
}

/// The prelude's source (tools/luau-host/prelude.luau, the one the Node.js server runs).
pub fn prelude() -> Result<String, String> {
    let path = std::env::var("LUAU_PRELUDE").map(std::path::PathBuf::from).unwrap_or_else(|_| rbx_replication::assets::root().join("tools/luau-host/prelude.luau"));
    std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    #[test]
    fn natives() {
        let sent = Rc::new(RefCell::new(Vec::<String>::new()));
        let s = sent.clone();
        let natives = Natives { send: Box::new(move |l| s.borrow_mut().push(String::from_utf8_lossy(l).into())), call: Box::new(|l| format!("R{{\"echo\":{}}}", l.len())) };
        let src = r#"
            function __dispatch(line) __host_send("P" .. line .. #__host_call("C{}")) end
            function __step(now) local f, err = __host_compile("return 1 +", "=bad"); __host_send("E" .. tostring(err)) end
            assert(loadstring == nil and require == nil)
        "#;
        let vm = Vm::new(src, natives).unwrap();
        vm.dispatch("x").unwrap();
        vm.step().unwrap();
        let sent = sent.borrow();
        assert_eq!(sent[0], "Px10");
        assert!(sent[1].starts_with("Ebad:1:"), "{}", sent[1]);
    }
}
