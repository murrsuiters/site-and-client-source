//! Replays a Node.js RPC trace (gameserver/rpc-trace.mjs) into the Rust
//! runtime and compares the answers (tools/rust/rpc-trace.mjs runs it).
//!
//!     trace-replay <trace.jsonl> [--json]
//!
//! Prints the number of requests, lines compared and differences (the
//! first ones in full); with --json, one JSON object.

use rbx_scripts::json::{self, Js};
use rbx_scripts::trace::Replay;
use std::io::BufRead;
use std::rc::Rc;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let Some(path) = args.get(1) else {
        eprintln!("usage: trace-replay <trace.jsonl> [--json]");
        std::process::exit(2);
    };
    let as_json = args.iter().any(|a| a == "--json");
    let file = std::fs::File::open(path).unwrap_or_else(|e| {
        eprintln!("{path}: {e}");
        std::process::exit(2)
    });
    let mut lines = std::io::BufReader::new(file).lines();
    let first = lines.next().and_then(|l| l.ok()).unwrap_or_default();
    let start = json::parse(&first).unwrap_or(Js::Null);
    if start.get("t").as_str() != Some("start") {
        eprintln!("{path}: the first entry is not the trace's start");
        std::process::exit(2);
    }
    let place_id = start.get("placeId").to_number();
    std::env::set_var("RPC_DETERMINISTIC", "1");
    // The settings the Node.js game ran with that shape the place and its players.
    const GAME_ENV: [&str; 33] = [
        "SERVER_SET", "AVATAR_USER", "BUBBLES", "CHARACTER_ANIMATE", "CHARACTER_OWNER", "CHARACTER_SCRIPTS", "CHAT", "CHAT_UI",
        "DEFAULT_PLAYER_SCRIPTS", "GLOBALS_PEER", "JOIN_SURFACES", "LOOSE_OWNER", "PLACE_FILE", "REMOTE_ANIMATE", "STARTER_PLAYER_SCRIPTS",
        "TOPBAR", "VELOCITY_RELAY", "ATTRIBUTES", "FONT_FACE", "LOOSE_SHARED", "SERVICE_PROPS", "STREAMING", "TERRAIN", "DROP_HEIGHT",
        "LATE_CHARACTER", "SCRIPT_SOURCE", "SCRIPT_SOURCE_FIELD", "SCRIPT_SOURCE_ONLY", "SEATS", "PLACE_ID", "DATASTORE_SAVE_MS", "CANARY", "MP_RELAY",
    ];
    if let Some(env) = start.get("env").as_obj() {
        for k in GAME_ENV {
            match env.get(k) {
                Some(Js::Str(v)) => std::env::set_var(k, &**v),
                Some(Js::Null) => {}
                _ => std::env::remove_var(k),
            }
        }
    }
    let t0 = std::time::Instant::now();
    let file = rbx_replication::prepare::place_file_for(place_id).unwrap_or_else(|| {
        eprintln!("no place file for {place_id}");
        std::process::exit(2)
    });
    let prepared = rbx_replication::prepare(&file, place_id).unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(2)
    });
    let world = Rc::new(rbx_replication::World::build(prepared).unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(2)
    }));
    let server = rbx_replication::server::Server::new(world, true);
    let api = Rc::new(rbx_scripts::api::Api::load().unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(2)
    }));
    let started_at = start.get("startedAt").to_number();
    let mut runtime = rbx_scripts::Runtime::new(api, Some(place_id), None, started_at);
    runtime.log = Box::new(|_| {});
    let mut replay = Replay::new(server, runtime);
    replay.prepare();
    let loaded = t0.elapsed().as_secs_f64();
    let t1 = std::time::Instant::now();
    for line in lines {
        let Ok(line) = line else { break };
        if line.is_empty() {
            continue;
        }
        match json::parse(&line) {
            Ok(e) => replay.entry(&e),
            Err(e) => eprintln!("bad trace line: {e}"),
        }
    }
    replay.finish();
    let r = &replay.report;
    if as_json {
        let first = Js::arr(r.first.iter().map(|s| Js::str(s)).collect());
        let out = json::obj([
            ("entries", Js::Num(r.entries as f64)),
            ("requests", Js::Num(r.requests as f64)),
            ("lines", Js::Num(r.lines_compared as f64)),
            ("differences", Js::Num(r.differences as f64)),
            ("unmapped", Js::Num(r.unmapped as f64)),
            ("detached", Js::Num(r.detached as f64)),
            ("livePackets", Js::Num(r.live_packets as f64)),
            ("liveBytes", Js::Num(r.live_bytes as f64)),
            ("loadSeconds", Js::Num(loaded)),
            ("replaySeconds", Js::Num(t1.elapsed().as_secs_f64())),
            ("first", first),
        ]);
        println!("{}", out.to_json());
    } else {
        let detached = if r.detached > 0 { format!(", {} calls about removed parts skipped", r.detached) } else { String::new() };
        let live = if r.live_packets > 0 { format!(", {} live replication packets the same ({} bytes)", r.live_packets, r.live_bytes) } else { String::new() };
        println!("{path}: {} entries, {} requests, {} lines compared{live}, {} differences{detached} (place read in {loaded:.1} s, replayed in {:.1} s)", r.entries, r.requests, r.lines_compared, r.differences, t1.elapsed().as_secs_f64());
        for d in &r.first {
            println!("  {d}");
        }
    }
    std::process::exit(if r.differences == 0 { 0 } else { 1 });
}
