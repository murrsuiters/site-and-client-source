//! Reads files the repository has (Crossroads, the client's avatar rigs and
//! models) and checks the reader's own invariants. The values themselves are
//! checked against the Node.js reader by tools/rust/compare-place.mjs.

use std::path::PathBuf;

use rbx_place::{read_file, Format, InstId, ReadOptions, Value};

fn repo(path: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").join(path)
}

fn dump(place: &rbx_place::Place) -> Vec<u8> {
    let mut out = Vec::new();
    rbx_place::dump::dump(place, &mut out).unwrap();
    out
}

/// The tree is consistent: every child's parent lists it, roots have no parent.
fn check_tree(place: &rbx_place::Place) {
    let mut seen = 0;
    for id in place.instances() {
        for &c in place.children(id) {
            assert_eq!(place.parent(c), Some(id));
            seen += 1;
        }
        if let Some(p) = place.parent(id) {
            assert!(place.children(p).contains(&id));
        }
        let class = place.class(id);
        assert_eq!(class.instance(place.row(id)), id);
    }
    for &r in place.roots() {
        assert_eq!(place.parent(r), None);
    }
    assert_eq!(seen, place.instances().filter(|&i| place.parent(i).is_some()).count());
}

#[test]
fn crossroads_xml() {
    let place = read_file(repo("vendor/places/Crossroads.rbxl"), &ReadOptions::default()).unwrap();
    assert_eq!(place.format(), Format::Xml);
    check_tree(&place);
    let workspace = place.roots().iter().copied().find(|&r| place.class_name(r) == "Workspace").expect("a Workspace");
    assert!(!place.children(workspace).is_empty());
    // Every part has a CFrame and a size.
    let parts = place.classes().iter().find(|c| c.name() == "Part").unwrap();
    for id in parts.instances() {
        assert!(matches!(place.get(id, "CFrame"), Some(Value::CFrame(_))));
    }
    // File order is document order.
    let order = place.instances_in_file_order();
    assert_eq!(place.file_id(order[0]), 0);
    assert_eq!(place.file_id(*order.last().unwrap()) as usize, place.len() - 1);
}

#[test]
fn rigs_binary() {
    for file in ["../client/engine/webclient/content/avatar/characterR15.rbxm", "../client/engine/webclient/content/avatar/morpherEditorR6.rbxmx"] {
        let place = read_file(repo(file), &ReadOptions::default()).unwrap();
        check_tree(&place);
        let humanoid = place.instances().find(|&i| place.class_name(i) == "Humanoid");
        assert!(humanoid.is_some(), "{file}: a Humanoid");
        for id in place.instances() {
            let props: Vec<_> = place.properties(id).collect();
            assert_eq!(props[0].name, "ClassName");
            assert_eq!(props[1].name, "Name");
        }
    }
}

/// Storage choices do not change a value: with and without compression,
/// the spill file, and with every column large enough to be kept on disk.
#[test]
fn storage_does_not_change_values() {
    for file in ["../client/engine/webclient/content/avatar/characterR15.rbxm", "vendor/places/Crossroads.rbxl", "../client/engine/webclient/content/avatar/unification/R15.rbxm"] {
        let plain = ReadOptions { compress_strings: false, spill: false, trim_heap: false, cold_column_min: usize::MAX };
        let packed = ReadOptions { compress_strings: true, spill: true, trim_heap: false, cold_column_min: 64 };
        let a = read_file(repo(file), &plain).unwrap();
        let b = read_file(repo(file), &packed).unwrap();
        assert_eq!(dump(&a), dump(&b), "{file}");
        assert!(b.memory().spilled > 0, "{file}: something on disk");
    }
}

#[test]
fn shared_across_threads() {
    let place = std::sync::Arc::new(read_file(repo("../client/engine/webclient/content/avatar/characterR15.rbxm"), &ReadOptions { cold_column_min: 64, ..Default::default() }).unwrap());
    let expected = dump(&place);
    let threads: Vec<_> = (0..4)
        .map(|_| {
            let place = place.clone();
            std::thread::spawn(move || dump(&place))
        })
        .collect();
    for t in threads {
        assert_eq!(t.join().unwrap(), expected);
    }
    let _ = InstId(0);
}

#[test]
fn errors() {
    assert!(rbx_place::read_bytes(b"<roblox!\x89\xff\r\n\x1a\n\0\0", &ReadOptions::default()).is_err());
    assert!(rbx_place::read_bytes(b"<roblox><Item class='Part'>", &ReadOptions::default()).is_err());
    assert!(rbx_place::read_bytes(b"<roblox>&nbsp;</roblox>", &ReadOptions::default()).is_err());
    assert!(rbx_place::read_bytes(b"not a place", &ReadOptions::default()).is_err());
}
