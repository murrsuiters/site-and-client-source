//! Live replication driven by a script of DataModel changes, for
//! tools/rust/live-compare.mjs: the place's first player (prebuilt
//! character's ids and shared strings known, the loose parts' owner), the
//! catch-up, then each step's changes; every packet sent, step by step.
//!
//!   cargo run --release -p rbx-replication --example live -- <placeId> <script.json> <out.bin>
//!
//! out.bin: u32 steps, then per step u32 packets, each u32 length + bytes (little endian).
use std::collections::HashMap;
use std::rc::Rc;

use rbx_model::{sym, Attribute, NodeId, Value};
use rbx_replication::live::{Ctx, Live, Own};
use rbx_replication::server::Server;
use serde_json::Value as Json;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let place_id: f64 = args[1].parse().expect("a place id");
    let script: Json = serde_json::from_slice(&std::fs::read(&args[2]).expect("the script")).expect("JSON");
    let file = rbx_replication::prepare::place_file_for(place_id).expect("a place file");
    let prepared = rbx_replication::prepare(&file, place_id).expect("prepared");
    let world = Rc::new(rbx_replication::World::build(prepared).expect("world"));
    let mut server = Server::new(world.clone(), true);
    let prebuilt = world.prebuilt.clone().expect("the prebuilt character");
    let mut now: u64 = 1_000_000;
    let mut live = Live::attach(&mut server.model, &world, &server.ids, &prebuilt.known, &prebuilt.hashes, now, 0.0);
    let own = Own { character: None, player: None, owns_loose: true };
    let mut steps: Vec<Vec<Vec<u8>>> = Vec::new();

    let run = |live: &mut Live, server: &mut Server, now: &mut u64| -> Vec<Vec<u8>> {
        let mut sent: Vec<Vec<u8>> = Vec::new();
        live.take_changes(&mut server.model, *now);
        for _ in 0..100_000 {
            if live.idle() {
                break;
            }
            if let Some(due) = live.next_due() {
                *now = (*now).max(due);
            }
            let Server { world, model, ids, cache, .. } = server;
            let mut ctx = Ctx { world, model, ids, cache };
            live.tick(&mut ctx, &own, *now, &|| 0, &mut |p| sent.push(p.to_vec()));
            live.take_changes(&mut server.model, *now);
            *now += 1;
        }
        sent
    };
    steps.push(run(&mut live, &mut server, &mut now));

    let mut handles: HashMap<String, NodeId> = HashMap::new();
    let node_of = |server: &Server, handles: &HashMap<String, NodeId>, r: &Json| -> Option<NodeId> {
        if r.is_null() {
            return None;
        }
        if let Some(h) = r.get("h").and_then(|h| h.as_str()) {
            return handles.get(h).copied();
        }
        if let Some(s) = r.get("service").and_then(|s| s.as_str()) {
            return server.model.service(s);
        }
        let id = r.get("id")?.as_u64()? as u32;
        server.node_of(id)
    };
    for ops in script.as_array().expect("steps") {
        for op in ops.as_array().unwrap() {
            let kind = op["op"].as_str().unwrap();
            let node = node_of(&server, &handles, &op["node"]);
            let value_of = |server: &Server, handles: &HashMap<String, NodeId>, v: &Json| -> Value {
                match v {
                    Json::Null => Value::Nil,
                    Json::Bool(b) => Value::Bool(*b),
                    Json::Number(n) => Value::Number(n.as_f64().unwrap()),
                    Json::String(s) => Value::str(s),
                    Json::Object(o) => {
                        let nums = |k: &str| o[k].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect::<Vec<f64>>();
                        if o.contains_key("v3") {
                            let n = nums("v3");
                            Value::Vector3([n[0], n[1], n[2]])
                        } else if o.contains_key("c3") {
                            let n = nums("c3");
                            Value::Color3([n[0], n[1], n[2]])
                        } else if o.contains_key("cf") {
                            Value::cframe(nums("cf").try_into().unwrap())
                        } else if let Some(r) = o.get("ref") {
                            node_of(server, handles, r).map(Value::Ref).unwrap_or(Value::Nil)
                        } else {
                            Value::Nil
                        }
                    }
                    _ => Value::Nil,
                }
            };
            match kind {
                "set" => {
                    let v = value_of(&server, &handles, &op["value"]);
                    server.model.set(node.unwrap(), sym(op["key"].as_str().unwrap()), v);
                }
                "new" => {
                    let n = server.model.new_instance(op["class"].as_str().unwrap());
                    handles.insert(op["as"].as_str().unwrap().to_string(), n);
                }
                "parent" => {
                    let to = node_of(&server, &handles, &op["to"]);
                    if let Err(e) = server.model.set_parent(node.unwrap(), to) {
                        eprintln!("setParent: {e}");
                    }
                }
                "clone" => {
                    let n = server.model.clone_node(node.unwrap());
                    handles.insert(op["as"].as_str().unwrap().to_string(), n);
                }
                "destroy" => server.model.destroy(node.unwrap()),
                "attr" => {
                    let v = &op["value"];
                    let a = match v {
                        Json::Null => None,
                        Json::Bool(b) => Some(Attribute::Bool(*b)),
                        Json::Number(n) => Some(Attribute::Number(n.as_f64().unwrap())),
                        Json::String(s) => Some(Attribute::String(s.clone())),
                        Json::Object(o) => {
                            let n: Vec<f32> = o["v3"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap() as f32).collect();
                            Some(Attribute::Vector3([n[0], n[1], n[2]]))
                        }
                        _ => None,
                    };
                    server.model.set_attribute(node.unwrap(), op["name"].as_str().unwrap(), a);
                }
                "tag" => server.model.change_tag(node.unwrap(), op["tag"].as_str().unwrap(), op["add"].as_bool().unwrap()),
                other => panic!("unknown op {other}"),
            }
        }
        steps.push(run(&mut live, &mut server, &mut now));
    }
    let mut out = Vec::new();
    out.extend_from_slice(&(steps.len() as u32).to_le_bytes());
    for s in &steps {
        out.extend_from_slice(&(s.len() as u32).to_le_bytes());
        for p in s {
            out.extend_from_slice(&(p.len() as u32).to_le_bytes());
            out.extend_from_slice(p);
        }
    }
    std::fs::write(&args[3], out).unwrap();
    eprintln!("{:?}", live.stats);
}
