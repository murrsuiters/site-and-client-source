//! A place's joins as the Rust server would send them, without a network:
//! the records players 1..n get, in the format tools/rust/join-capture.mjs
//! writes (u32le length + record), for quick comparisons.
//!
//!   cargo run --release -p rbx-replication --example join -- <placeId> <players> <out dir>
use std::rc::Rc;
use std::time::Instant;

use rbx_replication::character::Identity;
use rbx_replication::server::Server;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let place_id: f64 = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(1818.0);
    let players: usize = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(1);
    let out = std::path::PathBuf::from(args.get(3).cloned().unwrap_or_else(|| ".".into()));
    let started = Instant::now();
    let file = rbx_replication::prepare::place_file_for(place_id).expect("a place file");
    let prepared = rbx_replication::prepare(&file, place_id).expect("prepared");
    eprintln!("prepared in {:.2} s", started.elapsed().as_secs_f64());
    let world = Rc::new(rbx_replication::World::build(prepared).expect("world"));
    eprintln!("world in {:.2} s: {} records in {} packets", started.elapsed().as_secs_f64(), world.instance_count, world.packets.len());
    let mut server = Server::new(world.clone(), true);
    for p in 0..players {
        let user_id = (p + 1) as f64;
        let who = Identity { name: if p == 0 { "local".into() } else { format!("Player{}", p + 1) }, display_name: None, user_id, avatar: None, verified: false, tag_age: None, tag_gender: None, tag_preference: None, tag_minutes: None, tag_free_use: false };
        let joining = server.join(p as u64, &who).expect("join");
        let mut bytes = Vec::new();
        let mut records: Vec<Vec<u8>> = server.join_packets(&joining).into_iter().map(|r| r.to_vec()).collect();
        records.extend(server.completion_packets());
        for r in &records {
            bytes.extend_from_slice(&(r.len() as u32).to_le_bytes());
            bytes.extend_from_slice(r);
        }
        let path = out.join(format!("rust-{place_id}-p{}.bin", p + 1));
        std::fs::write(&path, bytes).unwrap();
        eprintln!("player {}: {} records -> {}", p + 1, records.len(), path.display());
    }
    if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
        for l in status.lines().filter(|l| l.starts_with("VmRSS") || l.starts_with("VmHWM")) {
            eprintln!("{l}");
        }
    }
}
