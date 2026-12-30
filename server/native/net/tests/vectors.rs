//! The Node.js server's own outputs (tools/rust/net-vectors.mjs, run first:
//! it needs `node`) against this crate's, input by input: bytes equal,
//! numbers equal bit for bit (NaN with NaN).
mod support {
    pub mod replay;
}

use rbx_net::control::Lanes;
use rbx_net::js;
use rbx_net::motion::LocalMotion;
use rbx_net::physics::{self, Assembly, Record};
use rbx_net::protocol::{self, ProtocolSync, Reader, Writer};
use rbx_net::relay::{JointValue, MovementRelay, RelayConfig, RelayHost, Root};
use rbx_net::sender::{PhysicsRecord, PhysicsSender};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::OnceLock;

// ---------------------------------------------------------------------------
// the vectors file

fn vectors() -> &'static Vec<Value> {
    static VECTORS: OnceLock<Vec<Value>> = OnceLock::new();
    VECTORS.get_or_init(|| {
        let native = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        let out = native.join("target").join("net-vectors.jsonl");
        let script = native.join("..").join("tools").join("rust").join("net-vectors.mjs");
        let status = std::process::Command::new("node")
            .arg(&script)
            .arg("--out")
            .arg(&out)
            .stdout(std::process::Stdio::null())
            .status()
            .expect("node (to run tools/rust/net-vectors.mjs)");
        assert!(status.success(), "tools/rust/net-vectors.mjs failed");
        let text = std::fs::read_to_string(&out).unwrap();
        text.lines().filter(|l| !l.is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect()
    })
}

fn of_kind(kinds: &[&str]) -> Vec<&'static Value> {
    vectors().iter().filter(|v| kinds.contains(&v["k"].as_str().unwrap())).collect()
}

/// Runs `check` on every vector of these kinds; fails listing the first mismatches.
fn check_all(kinds: &[&str], check: impl Fn(&Value) -> Result<(), String>) {
    let list = of_kind(kinds);
    assert!(!list.is_empty(), "no vectors of kind {kinds:?}");
    let mut failures = Vec::new();
    for v in &list {
        if let Err(e) = check(v) {
            failures.push(format!("{}: {e}\n  input: {}", v["k"], short(&v.to_string())));
        }
    }
    eprintln!("{kinds:?}: {} vectors, {} differences", list.len(), failures.len());
    assert!(failures.is_empty(), "{} of {} differ:\n{}", failures.len(), list.len(), failures.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}

fn short(s: &str) -> String {
    if s.len() > 600 {
        format!("{}...", &s[..600])
    } else {
        s.to_string()
    }
}

fn f(v: &Value) -> f64 {
    let bits = u64::from_str_radix(v.as_str().expect("float bits"), 16).unwrap();
    f64::from_bits(bits)
}
fn fopt(v: &Value) -> Option<f64> {
    if v.is_null() {
        None
    } else {
        Some(f(v))
    }
}
fn bits(x: f64) -> String {
    format!("{:016x}", if x.is_nan() { 0x7ff8_0000_0000_0000 } else { x.to_bits() })
}
fn fl(list: &[f64]) -> Value {
    Value::Array(list.iter().map(|x| json!(bits(*x))).collect())
}
fn flo(list: &[Option<f64>]) -> Value {
    Value::Array(list.iter().map(|x| x.map_or(Value::Null, |x| json!(bits(x)))).collect())
}
fn arr<const N: usize>(v: &Value) -> [f64; N] {
    let a = v.as_array().unwrap();
    std::array::from_fn(|i| f(&a[i]))
}
fn arr_opt<const N: usize>(v: &Value) -> Option<[f64; N]> {
    if v.is_null() {
        None
    } else {
        Some(arr(v))
    }
}
fn unhex(v: &Value) -> Vec<u8> {
    let s = v.as_str().unwrap();
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}
fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn same_f(a: f64, b: f64) -> bool {
    (a.is_nan() && b.is_nan()) || a.to_bits() == b.to_bits()
}
/// NaN is NaN whatever its sign and payload (V8 keeps a NaN's sign bit where Rust's arithmetic may not).
fn nan_free(v: &Value) -> Value {
    match v {
        Value::String(s) if s.len() == 16 && s.bytes().all(|c| c.is_ascii_hexdigit()) => {
            let b = u64::from_str_radix(s, 16).unwrap();
            if f64::from_bits(b).is_nan() { json!("NaN") } else { v.clone() }
        }
        Value::Array(a) => Value::Array(a.iter().map(nan_free).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, x)| (k.clone(), nan_free(x))).collect()),
        _ => v.clone(),
    }
}

fn expect(got: Value, want: &Value) -> Result<(), String> {
    let (got, want) = (nan_free(&got), nan_free(want));
    if got == want {
        Ok(())
    } else {
        Err(format!("got {} want {}", short(&got.to_string()), short(&want.to_string())))
    }
}
/// JS `{ ok }` / `{ err }` outcomes compared as such (the error kind isn't).
fn expect_outcome(got: Result<Value, String>, v: &Value) -> Result<(), String> {
    match (got, v.get("ok"), v.get("err")) {
        (Ok(g), Some(want), _) => expect(g, want),
        (Err(_), _, Some(_)) => Ok(()),
        (Ok(g), None, Some(e)) => Err(format!("got {g}, JS threw {e}")),
        (Err(e), Some(want), _) => Err(format!("failed ({e}), JS gave {want}")),
        (Err(e), None, None) => Err(format!("failed ({e}), no JS outcome")),
        (Ok(g), None, None) => Err(format!("got {g}, no JS outcome")),
    }
}

// ---------------------------------------------------------------------------
// JS number semantics

#[test]
fn math() {
    check_all(&["log2", "hypot", "round"], |v| {
        let ok = match v["k"].as_str().unwrap() {
            "log2" => same_f(js::log2(f(&v["x"])), f(&v["y"])),
            "hypot" => same_f(js::hypot(&[f(&v["x"][0]), f(&v["x"][1])]), f(&v["y"])),
            _ => {
                let x = f(&v["x"]);
                same_f(js::round(x), f(&v["y"])) && js::to_int32(x) as i64 == v["i32"].as_i64().unwrap() && js::to_uint32(x) as i64 == v["u32"].as_i64().unwrap()
            }
        };
        if ok {
            Ok(())
        } else {
            Err("differs".into())
        }
    });
}

// ---------------------------------------------------------------------------
// protocol.mjs

#[test]
fn writer() {
    check_all(&["writer"], |v| {
        let mut w = Writer::new();
        for op in v["ops"].as_array().unwrap() {
            let (name, arg) = (op[0].as_str().unwrap(), &op[1]);
            match name {
                "u8" => w.u8((js::to_int32(f(arg)) & 0xff) as u8),
                "u16be" => w.u16be((js::to_int32(f(arg)) & 0xffff) as u16),
                "u24le" => w.u24le(js::to_uint32(f(arg))),
                "u32be" => w.u32be(js::to_uint32(f(arg))),
                "u32le" => w.u32le(js::to_uint32(f(arg))),
                "u64be" => w.u64be(arg.as_str().unwrap().parse().unwrap()),
                "bytes" => w.bytes(&unhex(arg)),
                "varString" => w.var_string(arg.as_str().unwrap()),
                other => panic!("op {other}"),
            };
        }
        expect(json!(hex(&w.build())), &v["out"])
    });
}

#[test]
fn reader() {
    check_all(&["reader"], |v| {
        let buf = unhex(&v["buf"]);
        let mut r = Reader::new(&buf);
        let mut out = Vec::new();
        let mut err = Value::Null;
        for op in v["ops"].as_array().unwrap() {
            let res: Result<Value, protocol::Error> = match op[0].as_str().unwrap() {
                "u8" => Ok(r.u8().map_or(Value::Null, |b| json!(b))),
                "u16be" => r.u16be().map(|x| json!(x)),
                "u24le" => Ok(json!(r.u24le())),
                "u32be" => r.u32be().map(|x| json!(x)),
                "u32le" => r.u32le().map(|x| json!(x)),
                "u64be" => r.u64be().map(|x| json!(x.to_string())),
                "bytes" => Ok(json!(hex(r.bytes(op[1].as_i64().unwrap())))),
                "varString" => Ok(json!(r.var_string())),
                "remaining" => Ok(json!(r.remaining())),
                other => panic!("op {other}"),
            };
            match res {
                Ok(x) => out.push(x),
                Err(_) => {
                    err = json!("ERR_OUT_OF_RANGE");
                    break;
                }
            }
        }
        // Node says ERR_BUFFER_OUT_OF_BOUNDS or ERR_OUT_OF_RANGE: an error either way.
        let want_err = if v["err"].is_null() { Value::Null } else { json!("ERR_OUT_OF_RANGE") };
        expect(json!({ "out": out, "err": err, "offset": r.offset() }), &json!({ "out": v["out"], "err": want_err, "offset": v["offset"] }))
    });
}

#[test]
fn data_and_join_data() {
    check_all(&["buildData", "scanData", "joinData", "parseJoinData"], |v| match v["k"].as_str().unwrap() {
        "buildData" => {
            let subs: Vec<(u8, Vec<u8>)> = v["subs"].as_array().unwrap().iter().map(|s| (s[0].as_u64().unwrap() as u8, unhex(&s[1]))).collect();
            let refs: Vec<(u8, &[u8])> = subs.iter().map(|(i, p)| (*i, p.as_slice())).collect();
            expect(json!(hex(&protocol::build_data(&refs))), &v["out"])
        }
        "scanData" => {
            let got = protocol::scan_data(&unhex(&v["body"])).map(|subs| json!(subs.iter().map(|s| json!([s.id, s.name(), s.at])).collect::<Vec<_>>())).map_err(|e| e.to_string());
            expect_outcome(got, v)
        }
        "joinData" => {
            let records: Vec<Vec<u8>> = v["records"].as_array().unwrap().iter().map(unhex).collect();
            let body = unhex(&v["body"]);
            let refs: Vec<&[u8]> = records.iter().map(|r| r.as_slice()).collect();
            let raw = records.concat();
            if records.is_empty() {
                return expect(json!(hex(&protocol::build_join_data(&refs))), &v["body"]);
            }
            // The JS frame, re-assembled around its own compressed bytes: identical.
            let count = u32::from_be_bytes(body[0..4].try_into().unwrap());
            let raw_len = u32::from_be_bytes(body[8..12].try_into().unwrap());
            if protocol::build_join_data_compressed(count, raw_len, &body[12..]) != body {
                return Err("header differs".into());
            }
            // The JS frame decodes to the records.
            let parsed = protocol::parse_join_data(&body).map_err(|e| e.to_string())?;
            if parsed.raw != raw || parsed.count != records.len() as u32 {
                return Err("JS join data decodes differently".into());
            }
            // Ours: same header fields, same records once decoded.
            let ours = protocol::build_join_data(&refs);
            let back = protocol::parse_join_data(&ours).map_err(|e| e.to_string())?;
            if back.raw != raw || ours[0..4] != body[0..4] || ours[8..12] != body[8..12] {
                return Err("Rust join data differs".into());
            }
            Ok(())
        }
        _ => {
            let got = protocol::parse_join_data(&unhex(&v["body"])).map(|p| json!([p.count, hex(&p.raw)])).map_err(|e| e.to_string());
            expect_outcome(got, v)
        }
    });
}

fn sync_json(s: &ProtocolSync) -> Value {
    json!({ "marker": s.marker, "schemaVersion": s.schema_version, "flags": s.flags, "requestedFlags": s.requested_flags,
        "joinData": s.join_data, "versionId": s.version_id })
}

#[test]
fn protocol_sync() {
    check_all(&["buildSync", "parseSync"], |v| {
        if v["k"] == "buildSync" {
            let fl = &v["fields"];
            let vid = fl["versionId"].as_array().unwrap();
            let sync = ProtocolSync {
                marker: Some(fl["marker"].as_u64().unwrap() as u8),
                schema_version: fl["schemaVersion"].as_u64().unwrap() as u32,
                flags: Some(fl["flags"].as_u64().unwrap() as u8),
                requested_flags: fl["requestedFlags"].as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect(),
                join_data: fl["joinData"].as_str().unwrap().to_string(),
                version_id: std::array::from_fn(|i| vid[i].as_u64().unwrap() as u32),
            };
            expect(json!(hex(&protocol::build_protocol_sync(&sync))), &v["out"])
        } else {
            let got = protocol::parse_protocol_sync(&unhex(&v["payload"])).map(|s| sync_json(&s)).map_err(|e| e.to_string());
            expect_outcome(got, v)
        }
    });
}

#[test]
fn submit_ticket() {
    check_all(&["ticket"], |v| {
        let got = protocol::parse_submit_ticket(&unhex(&v["packet"]))
            .map_or(Value::Null, |(uid, t)| json!({ "userId": bits(uid), "ticket": hex(&t.chars().map(|c| c as u8).collect::<Vec<_>>()) }));
        expect(got, &v["out"])
    });
}

// ---------------------------------------------------------------------------
// physics.mjs

fn record_json(r: &Record) -> Value {
    json!({ "flags": r.flags, "section": r.section, "joints": flo(&r.joints), "position": fl(&r.position),
        "rotation": r.rotation.map_or(Value::Null, |x| fl(&x)), "orientationCode": r.orientation_code,
        "velocity": r.velocity.map_or(Value::Null, |x| fl(&x)), "angularVelocity": r.angular_velocity.map_or(Value::Null, |x| fl(&x)),
        "relativeTo": r.relative_to, "end": r.end })
}
fn with_id(id: u32, r: &Record) -> Value {
    let mut o = json!({ "id": id });
    o.as_object_mut().unwrap().extend(record_json(r).as_object().unwrap().clone());
    o
}
fn assembly(r: &Value) -> Assembly {
    Assembly { position: arr(&r["position"]), rotation: arr_opt(&r["rotation"]), velocity: arr_opt(&r["velocity"]), angular_velocity: arr_opt(&r["angularVelocity"]) }
}

#[test]
fn physics_decoders() {
    check_all(&["decodePosition", "decodeRotation", "decodeVector5", "parseRecord", "physicsRecords", "physicsDatagram", "toWorld"], |v| {
        let k = v["k"].as_str().unwrap();
        match k {
            "decodePosition" => {
                let got = physics::decode_position(&unhex(&v["buf"]), v["at"].as_u64().unwrap() as usize);
                expect(got.map_or(Value::Null, |p| json!({ "p": fl(&p.position), "len": p.length })), &v["out"])
            }
            "decodeRotation" => expect(fl(&physics::decode_rotation(&unhex(&v["buf"]), 0)), &v["out"]),
            "decodeVector5" => expect(fl(&physics::decode_vector5(&unhex(&v["buf"]), 0)), &v["out"]),
            "parseRecord" => {
                let got = physics::parse_character_record(&unhex(&v["buf"]), v["at"].as_u64().unwrap() as usize);
                expect(got.map_or(Value::Null, |r| record_json(&r)), &v["out"])
            }
            "physicsRecords" => {
                let got: Vec<Value> = physics::parse_physics_records(&unhex(&v["d"])).iter().map(|(id, r)| with_id(*id, r)).collect();
                expect(json!(got), &v["out"])
            }
            "physicsDatagram" => {
                let root = v["root"].as_u64().map(|r| r as u32);
                let got = physics::parse_physics_datagram(&unhex(&v["d"]), root);
                expect(got.map_or(Value::Null, |(id, r)| with_id(id, &r)), &v["out"])
            }
            _ => {
                let (p, c, r): ([f64; 3], [f64; 12], [f64; 9]) = (arr(&v["p"]), arr(&v["c"]), arr(&v["r"]));
                expect(json!({ "world": fl(&physics::to_world(&p, &c)), "rot": fl(&physics::rotation_to_world(&r, &c)) }), &json!({ "world": v["world"], "rot": v["rot"] }))
            }
        }
    });
}

#[test]
fn physics_encoders() {
    check_all(&["encodePosition", "encodeRotation", "encodeVector5", "encodeRecord", "encodeA1", "encodeItem"], |v| match v["k"].as_str().unwrap() {
        "encodePosition" => expect_outcome(physics::encode_position(&arr(&v["p"])).map(|b| json!(hex(&b))).map_err(|e| e.to_string()), v),
        "encodeRotation" => expect(json!(hex(&physics::encode_rotation(&arr(&v["m"])))), &v["out"]),
        "encodeVector5" => expect(json!(hex(&physics::encode_vector5(&arr(&v["v"])))), &v["out"]),
        "encodeRecord" => {
            let r = &v["r"];
            let rel = r["relativeTo"].as_u64().map(|x| x as u32);
            expect_outcome(physics::encode_record(r["flags"].as_u64().unwrap() as u8, &assembly(r), rel).map(|b| json!(hex(&b))).map_err(|e| e.to_string()), v)
        }
        "encodeA1" => {
            let r = &v["r"];
            let got = physics::encode_a1_item(
                r["step"].as_u64().unwrap() as u32,
                r["id"].as_u64().unwrap() as u32,
                r["classId"].as_u64().unwrap() as u16,
                &assembly(r),
                r["clockOffset"].as_i64().unwrap() as i32,
            );
            expect_outcome(got.map(|b| json!(hex(&b))).map_err(|e| e.to_string()), v)
        }
        _ => {
            let records: Vec<(u32, u8, Assembly, Option<u32>)> = v["records"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| (r["id"].as_u64().unwrap() as u32, r["flags"].as_u64().unwrap() as u8, assembly(r), r["relativeTo"].as_u64().map(|x| x as u32)))
                .collect();
            let got = physics::encode_physics_item(&records, v["clock"].as_u64().unwrap() as u32, v["seq"].as_u64().unwrap() as u32);
            expect_outcome(got.map(|b| json!(hex(&b))).map_err(|e| e.to_string()), v)
        }
    });
}

// ---------------------------------------------------------------------------
// sessions (rna.mjs + rna-game.mjs + datagrams.mjs + rna-control.mjs)

#[test]
fn sessions() {
    check_all(&["session"], |v| {
        let got = support::replay::run_session(&v["scenario"], v["config"]["control"].as_bool().unwrap(), v["config"]["ping"].as_bool().unwrap());
        for key in ["frames", "packets", "tickets", "game"] {
            let (g, w) = (got[key].as_array().unwrap(), v["out"][key].as_array().unwrap());
            if g != w {
                let at = g.iter().zip(w).position(|(a, b)| a != b).unwrap_or(g.len().min(w.len()));
                return Err(format!("{key} differ at {at} of {}/{}: got {:?} want {:?}", g.len(), w.len(), g.get(at).map(|x| short(&x.to_string())), w.get(at).map(|x| short(&x.to_string()))));
            }
        }
        Ok(())
    });
}

// ---------------------------------------------------------------------------
// physics-sender.mjs, movement-relay.mjs, local-motion.mjs

#[test]
fn physics_sender() {
    check_all(&["sender"], |v| {
        let lanes = Lanes { client: Vec::new(), server: v["server"].as_array().unwrap().iter().map(|e| (e[0].as_u64().unwrap() as u32, e[1].as_u64().unwrap() as u32)).collect() };
        let closed = v["closed"].as_bool().unwrap();
        let mut sender = PhysicsSender::new(0);
        for call in v["calls"].as_array().unwrap() {
            let records: Vec<PhysicsRecord> = call["records"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| PhysicsRecord {
                    id: r["id"].as_u64().unwrap() as u32,
                    class_id: match r["className"].as_str().unwrap() {
                        "Part" => Some(373),
                        "MeshPart" => Some(900),
                        _ => None,
                    },
                    assembly: assembly(r),
                })
                .collect();
            let mut sent = Vec::new();
            let res = sender.send(&lanes, closed, call["t"].as_u64().unwrap(), &records, &mut sent);
            let sent: Vec<String> = sent.iter().map(|b| hex(b)).collect();
            expect(json!(sent), &call["sent"])?;
            expect_outcome(res.map(|n| json!(n)).map_err(|e| e.to_string()), call)?;
        }
        Ok(())
    });
}

struct Peer {
    name: String,
    closed: Rc<RefCell<bool>>,
}

struct Host<'a> {
    out: &'a mut Vec<String>,
}

impl RelayHost<Rc<Peer>, String> for Host<'_> {
    fn closed(&mut self, peer: &Rc<Peer>) -> bool {
        *peer.closed.borrow()
    }
    fn send_root(&mut self, viewer: &Rc<Peer>, root: &Root) -> Result<(), ()> {
        if root.id == 666 {
            return Err(());
        }
        self.out.push(format!("root {} {}", viewer.name, root.id));
        Ok(())
    }
    fn send_items(&mut self, viewer: &Rc<Peer>, items: &[Rc<Vec<u8>>]) {
        let list: Vec<String> = items.iter().map(|b| String::from_utf8_lossy(b).into_owned()).collect();
        self.out.push(format!("items {} {}", viewer.name, list.join(";")));
    }
    fn property_update(&mut self, instance: &String, property: &str, value: JointValue) -> Option<Vec<u8>> {
        if instance == "bad" || instance == "none" {
            return None;
        }
        let value = match value {
            JointValue::Vector(v) => v.iter().map(|x| bits(*x)).collect::<Vec<_>>().join(","),
            JointValue::Angle(a) => bits(a),
        };
        Some(format!("{instance}|{property}|{value}").into_bytes())
    }
}

#[test]
fn movement_relay() {
    check_all(&["relay"], |v| {
        let mut relay: MovementRelay<Rc<Peer>, String> = MovementRelay::new(RelayConfig::default());
        let mut peers = Vec::new();
        let mut out = Vec::new();
        let mut timers = Vec::new();
        for op in v["ops"].as_array().unwrap() {
            match op[0].as_str().unwrap() {
                "add" => {
                    let peer = Rc::new(Peer { name: format!("p{}", peers.len()), closed: Rc::new(RefCell::new(false)) });
                    peers.push((relay.add(peer.clone()), peer));
                }
                "update" => {
                    let (id, r) = (peers[op[1].as_u64().unwrap() as usize].0, &op[2]);
                    let root = Root { id: r["id"].as_u64().unwrap() as u32, position: arr(&r["position"]), rotation: arr_opt(&r["rotation"]), velocity: arr_opt(&r["velocity"]), angular_velocity: arr_opt(&r["angularVelocity"]) };
                    if relay.update(id, root) {
                        timers.push("start 50".to_string());
                    }
                }
                "joints" => {
                    let id = peers[op[1].as_u64().unwrap() as usize].0;
                    let instances: Vec<Option<String>> = op[2].as_array().unwrap().iter().map(|i| i.as_str().map(String::from)).collect();
                    let angles: Vec<Option<f64>> = op[3].as_array().unwrap().iter().map(fopt).collect();
                    relay.joints(id, instances, &angles, op[4].as_u64().unwrap());
                }
                "close" => {
                    let (id, peer) = &peers[op[1].as_u64().unwrap() as usize];
                    *peer.closed.borrow_mut() = true;
                    if op[2].as_bool().unwrap() {
                        relay.remove(*id);
                    }
                }
                _ => {
                    relay.run(&mut Host { out: &mut out });
                    if relay.len() < 2 {
                        timers.push("stop".to_string());
                    }
                }
            }
        }
        let s = relay.stats;
        expect(json!(out), &v["out"])?;
        expect(json!(timers), &v["timers"])?;
        expect(
            json!({ "ticks": s.ticks, "roots": s.roots, "joints": s.joints, "writes": s.writes, "skippedIdle": s.skipped_idle, "overBudget": s.over_budget }),
            &v["stats"],
        )
    });
}

#[test]
fn local_motion() {
    check_all(&["motion"], |v| {
        let mut motion = LocalMotion::new();
        let mut out = Vec::new();
        for op in v["ops"].as_array().unwrap() {
            let now = f(&op[1]);
            let pose = if op[0] == "input" {
                let b = unhex(&op[2]);
                motion.input([b[0], b[1], b[2]], now)
            } else {
                motion.tick(now)
            };
            if let Some(p) = pose {
                out.push(format!("pose {}", [p.x, p.y, p.z, p.stride].iter().map(|x| bits(*x)).collect::<Vec<_>>().join(",")));
                out.push(format!("ws {}", hex(&rbx_net::bridge::local_pose(p.x, p.y, p.z))));
            }
        }
        expect(json!(out), &v["out"])
    });
}
