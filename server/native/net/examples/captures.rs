//! The Rust side of tools/rust/net-captures.mjs: reads session names on
//! stdin and answers each with one JSON line, the session's captured streams
//! (in <dir>) decoded and replayed by this crate, as the script does with
//! the Node.js code.
//!
//!   cargo build --release -p rbx-net --example captures
#[path = "../tests/support/replay.rs"]
mod replay;

use rbx_net::{bridge, protocol};
use replay::hex;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{BufRead, Write};
use std::path::Path;

fn fnv(s: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for b in s.as_bytes() {
        h = (h ^ *b as u32).wrapping_mul(0x0100_0193);
    }
    format!("{h:08x}")
}

fn bits(x: f64) -> String {
    format!("{:016x}", if x.is_nan() { 0x7ff8_0000_0000_0000 } else { x.to_bits() })
}

/// One stream's bytes decoded on their own.
fn decode_stream(name: &str, buf: &[u8]) -> Value {
    let ctrl = buf.len() >= 7 && buf[0] == 6 && buf[1] == 1 && &buf[3..7] == b"ctrl";
    let game = buf.len() >= 7 && buf[..7] == rbx_net::GAME_CHANNEL;
    let channel = if game { "game".to_string() } else if ctrl { format!("ctrl{}", buf[2]) } else { "other".to_string() };
    let (mut ids, mut bytes) = (String::new(), 0u64);
    let (mut sync, mut tickets, mut data, mut lanes) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut o = buf.len().min(7);
    while buf.len() - o >= 4 {
        let size = u32::from_be_bytes(buf[o..o + 4].try_into().unwrap()) as i64 - 0x8000_0000i64;
        if size <= 0 || size > 8 * 1024 * 1024 || ((buf.len() - o) as i64) < 4 + size {
            break;
        }
        let p = &buf[o + 4..o + 4 + size as usize];
        o += 4 + size as usize;
        ids.push_str(&format!("{:02x}", p[0]));
        bytes += size as u64;
        if ctrl {
            if p.len() == 10 && p[0] == 2 {
                lanes.push(json!([p[1], u32::from_be_bytes(p[2..6].try_into().unwrap()), u32::from_be_bytes(p[6..10].try_into().unwrap())]));
            }
            continue;
        }
        if !game {
            continue;
        }
        match p[0] {
            0x90 => sync.push(match protocol::parse_protocol_sync(&p[1..]) {
                Ok(s) => json!({ "marker": s.marker, "schemaVersion": s.schema_version, "flags": s.flags,
                    "requestedFlags": fnv(&s.requested_flags.join("\u{0}")), "count": s.requested_flags.len(),
                    "joinData": fnv(&s.join_data), "versionId": s.version_id }),
                Err(_) => json!("error"),
            }),
            0x8a => tickets.push(match protocol::parse_submit_ticket(p) {
                Some((user_id, ticket)) => json!({ "userId": bits(user_id), "length": ticket.chars().count(), "ticket": fnv(&ticket) }),
                None => Value::Null,
            }),
            0x83 => data.push(match protocol::scan_data(&p[1..]) {
                Ok(subs) => json!(subs.iter().map(|s| json!([s.id, s.name(), s.at])).collect::<Vec<_>>()),
                Err(_) => json!("error"),
            }),
            _ => {}
        }
    }
    json!({ "name": name, "size": buf.len(), "head": hex(&buf[..buf.len().min(7)]), "channel": channel, "ids": ids, "bytes": bytes,
        "rest": buf.len() - o, "sync": sync, "tickets": tickets, "data": data, "lanes": lanes })
}

/// net-captures.mjs chunkSizes: an LCG both sides share.
fn chunk_sizes(length: usize, id: u32) -> Vec<usize> {
    let mut sizes = Vec::new();
    let mut s = (length as u32).wrapping_mul(0x9e37_79b1).wrapping_add(id);
    let mut left = length;
    while left > 0 {
        s = s.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let n = left.min(1 + (s % 4096) as usize);
        sizes.push(n);
        left -= n;
    }
    sizes
}

/// A float as net-traffic.mjs writes it: its bits, or "NaN".
fn fnum(x: f64) -> Value {
    if x.is_nan() {
        json!("NaN")
    } else {
        json!(bits(x))
    }
}
fn fnums(list: &[f64]) -> Value {
    Value::Array(list.iter().map(|x| fnum(*x)).collect())
}

fn record_json(id: u32, r: &rbx_net::physics::Record) -> Value {
    json!({ "id": id, "flags": r.flags, "section": r.section,
        "joints": Value::Array(r.joints.iter().map(|j| j.map_or(Value::Null, fnum)).collect()),
        "position": fnums(&r.position), "rotation": r.rotation.map_or(Value::Null, |x| fnums(&x)), "orientationCode": r.orientation_code,
        "velocity": r.velocity.map_or(Value::Null, |x| fnums(&x)), "angularVelocity": r.angular_velocity.map_or(Value::Null, |x| fnums(&x)),
        "relativeTo": r.relative_to, "end": r.end })
}

/// tools/rust/net-traffic.mjs: scenarios (one JSON per line) in, each one's replay and physics decodes out.
fn scenarios() {
    let mut stdout = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let line = line.unwrap();
        if line.trim().is_empty() {
            continue;
        }
        let scenario: Value = serde_json::from_str(&line).unwrap();
        let mut out = replay::run_session(&scenario, true, true);
        // The ticket itself isn't kept.
        let tickets: Vec<Value> = out["tickets"].as_array().unwrap().iter().map(|l| json!(l.as_str().unwrap().split_once(' ').map_or("", |x| x.1))).collect();
        out["tickets"] = json!(tickets);
        let decoded: Vec<Value> = out["game"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|g| g.as_str().unwrap().strip_prefix("phys "))
            .map(|h| {
                let d = replay::unhex(h);
                let records: Vec<Value> = rbx_net::physics::parse_physics_records(&d).iter().map(|(id, r)| record_json(*id, r)).collect();
                let first = rbx_net::physics::parse_physics_datagram(&d, None).map_or(Value::Null, |(id, r)| record_json(id, &r));
                json!({ "records": records, "first": first })
            })
            .collect();
        writeln!(stdout, "{}", json!({ "out": out, "decoded": decoded })).unwrap();
    }
}

fn main() {
    let dir = std::env::args().nth(1).expect("captures directory, or --scenarios");
    if dir == "--scenarios" {
        return scenarios();
    }
    let mut sessions: BTreeMap<String, Vec<(u32, String, bool)>> = BTreeMap::new();
    for entry in std::fs::read_dir(&dir).unwrap() {
        let name = entry.unwrap().file_name().to_string_lossy().into_owned();
        let Some(base) = name.strip_suffix(".bin") else { continue };
        let (base, partial) = match base.strip_suffix("-partial") {
            Some(b) => (b, true),
            None => (base, false),
        };
        let Some(at) = base.rfind("-stream-") else { continue };
        let Ok(id) = base[at + 8..].parse::<u32>() else { continue };
        sessions.entry(base[..at].to_string()).or_default().push((id, name.clone(), partial));
    }
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let session = line.unwrap();
        let mut streams = sessions.get(&session).cloned().unwrap_or_default();
        streams.sort_by_key(|s| s.0);
        let (mut decoded, mut steps, mut t) = (Vec::new(), Vec::new(), 0u64);
        for (id, name, partial) in &streams {
            let buf = std::fs::read(Path::new(&dir).join(name)).unwrap();
            decoded.push(decode_stream(name, &buf));
            steps.push(json!({ "t": t, "f": hex(&bridge::open(*id)) }));
            t += 1;
            let mut at = 0;
            for n in chunk_sizes(buf.len(), *id) {
                steps.push(json!({ "t": t, "f": hex(&bridge::data(*id, &buf[at..at + n])) }));
                t += 1;
                at += n;
            }
            if !partial {
                steps.push(json!({ "t": t, "f": hex(&bridge::fin(*id)) }));
                t += 1;
            }
        }
        let scenario = json!({ "origin": "http://localhost:8080", "tickets": [], "acceptAny": true, "steps": steps });
        let mut out = replay::run_session(&scenario, true, true);
        // Tickets only as hashes.
        let hashed: Vec<Value> = out["tickets"]
            .as_array()
            .unwrap()
            .iter()
            .map(|l| {
                let l = l.as_str().unwrap();
                let (ticket, rest) = l.split_once(' ').unwrap_or((l, ""));
                json!(format!("{} {rest}", fnv(ticket)))
            })
            .collect();
        out["tickets"] = json!(hashed);
        let answer = json!({ "session": session, "streams": decoded, "out": out });
        writeln!(stdout, "{answer}").unwrap();
        stdout.flush().unwrap();
    }
}
