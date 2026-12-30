//! The first player's join of the capture test place (9000100,
//! tools/capture/test-place/PrivateServerTest.rbxlx, in the repository),
//! against the Node.js server's own (tools/rust/join-vectors.mjs, run with
//! node): every record byte for byte. The full comparison over the real
//! places and players is tools/rust/join-compare.mjs.

use std::process::Command;
use std::rc::Rc;

use rbx_replication::character::Identity;
use rbx_replication::server::Server;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[test]
fn test_place_join_is_the_node_servers() {
    let root = rbx_replication::assets::root();
    let output = Command::new("node").arg(root.join("tools").join("rust").join("join-vectors.mjs")).arg("9000100").current_dir(root).output();
    let Ok(output) = output else {
        eprintln!("node is not available: skipped");
        return;
    };
    assert!(output.status.success(), "join-vectors.mjs: {}", String::from_utf8_lossy(&output.stderr));
    let node: Vec<String> = String::from_utf8(output.stdout).unwrap().lines().map(str::to_string).collect();

    std::env::set_var("SERVER_SCRIPTS", "0");
    // The Rust server's own client script for phones (near-ground, with the distance filter Node.js doesn't have).
    std::env::set_var("NEAR_GROUND", "0");
    std::env::set_var("PHONE_GRAPHICS", "0");
    let file = rbx_replication::prepare::place_file_for(9000100.0).unwrap();
    let prepared = rbx_replication::prepare(&file, 9000100.0).unwrap();
    let world = Rc::new(rbx_replication::World::build(prepared).unwrap());
    let mut server = Server::new(world, true);
    let who = Identity { name: "local".into(), display_name: None, user_id: 1.0, avatar: None, verified: false, tag_age: None, tag_gender: None, tag_preference: None, tag_minutes: None, tag_free_use: false };
    let joining = server.join(1, &who).unwrap();
    let mut rust: Vec<String> = server.join_packets(&joining).into_iter().map(hex).collect();
    rust.extend(server.completion_packets().iter().map(|p| hex(p)));

    assert_eq!(rust.len(), node.len(), "record count");
    for (i, (a, b)) in rust.iter().zip(&node).enumerate() {
        assert!(a == b, "record {i} differs ({} / {} hex chars)", a.len(), b.len());
    }
}
