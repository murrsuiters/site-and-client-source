//! The world as every joining player gets it (`world-replication.mjs`
//! `buildWorldReplication`): wire ids for the client services and what is
//! in them (services first: Workspace is 1; then breadth first, service by
//! service), the schema packet, the globals packet (0x81: settings, the
//! client's peer id, the bound services), the initial data (0xF1/0x8D
//! batches of 128 records, zstd, with the shared strings they need), the
//! completion tags, the services' own properties (0x93 items), terrain
//! cluster packets, and each player's character packet.
//!
//! A [`World`] is built once per place and shared by its servers (K.9):
//! wire ids of the prepared place are the same in every server's DataModel
//! (each is a copy of the prepared one); ids of what a server adds later
//! come from the same counter ([`WireIds`] per server).

use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use rbx_model::{sym, DataModel, NodeId, Sym, Value};

use crate::character::{make_character, Identity, Made};
use crate::encode::{encode_property, encode_record, Context, Record, Shared};
use crate::prepare::{Prepared, ServiceList};
use crate::schema::{schema, ClassInfo, Schema};
use crate::wire::object_ref;

/// The peer id the client is assigned in 0x81 (GLOBALS_PEER, stock 5).
pub fn client_peer() -> f64 {
    std::env::var("GLOBALS_PEER").ok().filter(|s| !s.is_empty()).map(|s| Value::str(&s).to_js_number()).unwrap_or(5.0)
}

const RECORDS_PER_PACKET: usize = 128;

/// Wire ids of instances: node -> id and back.
#[derive(Clone, Default)]
pub struct WireIds {
    map: HashMap<NodeId, u32>,
    by_wire: HashMap<u32, NodeId>,
    /// The next id this server gives ([`World::allocate`]); None: the
    /// world's first free one. Each server of a place counts on its own
    /// (ids only have to be unique within a server), so servers that make
    /// the same instances in the same order give them the same ids, and
    /// their records are the same bytes (the record cache keeps one copy).
    next: Option<u32>,
}

impl WireIds {
    pub fn get(&self, n: NodeId) -> Option<u32> {
        self.map.get(&n).copied()
    }

    pub fn node(&self, id: u32) -> Option<NodeId> {
        self.by_wire.get(&id).copied()
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }

    fn insert(&mut self, n: NodeId, id: u32) {
        self.map.insert(n, id);
        self.by_wire.insert(id, n);
    }
}

/// A packet with the shared strings its record references (0x93 Tags items).
#[derive(Clone, Debug)]
pub struct Item {
    pub bytes: Vec<u8>,
    pub shared: Option<Shared>,
}

/// A character made for a player, with its records.
pub struct Character {
    pub made: Made,
    pub records: Vec<Record>,
    /// Its packet (an initial-data batch) for the joining client.
    pub packet: Vec<u8>,
    /// The shared strings the client has after its join packets (no entry twice: Error 260).
    pub hashes: HashSet<[u8; 16]>,
    /// The HumanoidRootPart's wire id (its physics records are keyed by it).
    pub root_id: u32,
    /// Wire ids of its instances and their parents', as the client has them.
    pub known: Vec<(u32, u32)>,
    pub name: String,
    pub user_id: f64,
}

/// The place's world, shared by its servers (see the module docs).
/// The ReplicatedStorage folders a phone's client does not get the contents of (see `World::lite_packets`).
pub const LITE_TEMPLATES: [&str; 2] = ["Maps", "Morphs"];

/// Whether `n` is inside one of the LITE_TEMPLATES folders of ReplicatedStorage (not the folder itself).
pub fn lite_skipped(model: &DataModel, n: NodeId) -> bool {
    let mut child = n;
    while let Some(parent) = model.parent(child) {
        if let Some(grand) = model.parent(parent) {
            if grand != NodeId::ROOT && model.class_name(grand).as_str() == "ReplicatedStorage" && LITE_TEMPLATES.iter().any(|name| model.name(parent).is(name)) {
                return true;
            }
        }
        child = parent;
    }
    false
}

/// The Workspace folders whose children are maps (GOATED's ServerMaps, the rooms' RoomMaps): a phone's connection
/// gets only the parts of a map near its character (`crate::live` Near).
pub const MAP_FOLDERS: [&str; 2] = ["ServerMaps", "RoomMaps"];

/// The map `n` is inside (a child of a MAP_FOLDERS folder of Workspace), if any; `n` itself when it is one.
pub fn map_root_of(model: &DataModel, n: NodeId) -> Option<NodeId> {
    let mut child = n;
    while let Some(parent) = model.parent(child) {
        if MAP_FOLDERS.iter().any(|f| model.name(parent).is(f)) {
            if let Some(ws) = model.parent(parent) {
                if model.parent(ws) == Some(NodeId::ROOT) && model.class_name(ws).as_str() == "Workspace" {
                    return Some(child);
                }
            }
        }
        child = parent;
    }
    None
}

/// A map split into clusters: subtrees small enough (at most `max_count` instances, or at most `max_extent`
/// studs across) to be sent or parked as one, each with its centre and radius ([x, y, z, r]). What holds no part
/// (scripts, values, empty folders) is in no cluster: it is always sent.
pub fn map_clusters(model: &DataModel, root: NodeId, max_count: usize, max_extent: f64) -> HashMap<NodeId, [f64; 4]> {
    type Box3 = [f64; 6]; // min x, y, z, max x, y, z
    // Instance count and box of each subtree.
    fn measure(model: &DataModel, n: NodeId, out: &mut HashMap<NodeId, (usize, Option<Box3>)>) -> (usize, Option<Box3>) {
        let mut count = 1;
        let mut bb: Option<Box3> = None;
        let mut add = |b: Box3| {
            bb = Some(match bb {
                None => b,
                Some(a) => [a[0].min(b[0]), a[1].min(b[1]), a[2].min(b[2]), a[3].max(b[3]), a[4].max(b[4]), a[5].max(b[5])],
            });
        };
        let size = model.get(n, sym("size")).filter(|v| !v.is_nil()).or_else(|| model.get(n, sym("Size")));
        if let (Some(Value::CFrame(c)), Some(Value::Vector3(s))) = (model.get(n, sym("CFrame")), size) {
            let h = 0.5 * (s[0] * s[0] + s[1] * s[1] + s[2] * s[2]).sqrt();
            if c[0].is_finite() && c[1].is_finite() && c[2].is_finite() && h.is_finite() {
                add([c[0] - h, c[1] - h, c[2] - h, c[0] + h, c[1] + h, c[2] + h]);
            }
        }
        for k in model.child_list(n) {
            let (kc, kb) = measure(model, k, out);
            count += kc;
            if let Some(b) = kb {
                add(b);
            }
        }
        out.insert(n, (count, bb));
        (count, bb)
    }
    fn pick(model: &DataModel, n: NodeId, sizes: &HashMap<NodeId, (usize, Option<Box3>)>, max_count: usize, max_extent: f64, out: &mut HashMap<NodeId, [f64; 4]>) {
        let Some(&(count, Some(b))) = sizes.get(&n) else { return };
        let (dx, dy, dz) = (b[3] - b[0], b[4] - b[1], b[5] - b[2]);
        if count <= max_count || dx.max(dz) <= max_extent {
            out.insert(n, [(b[0] + b[3]) / 2.0, (b[1] + b[4]) / 2.0, (b[2] + b[5]) / 2.0, 0.5 * (dx * dx + dy * dy + dz * dz).sqrt()]);
            return;
        }
        for k in model.child_list(n) {
            pick(model, k, sizes, max_count, max_extent, out);
        }
    }
    let mut sizes = HashMap::new();
    measure(model, root, &mut sizes);
    let mut out = HashMap::new();
    for k in model.child_list(root) {
        pick(model, k, &sizes, max_count, max_extent, &mut out);
    }
    out
}

/// What a phone gets for these Lighting properties instead of the place's (and what changes of them it does not get):
/// lighting technology Voxel (1; GOATED(ECH) has Future, 4, per-pixel lights and shadows) and no shadows.
/// PHONE_LIGHTING=0: the place's.
pub fn phone_lighting(name: &str) -> Option<Value> {
    if env_is("PHONE_LIGHTING", "0") {
        return None;
    }
    match name {
        "Technology" => Some(Value::Number(1.0)),
        "GlobalShadows" => Some(Value::Bool(false)),
        _ => None,
    }
}

pub struct World {
    pub schema: &'static Schema,
    /// Schema, globals, initial data.
    pub packets: Vec<Vec<u8>>,
    pub completion: Vec<u8>,
    /// Service class -> wire id.
    pub roots: Vec<(&'static str, u32)>,
    /// Wire ids of the prepared place (and the prebuilt character).
    pub base: WireIds,
    next_id: Cell<u32>,
    /// Every client starts with the initial data: wire id -> parent id.
    pub initial_parents: HashMap<u32, u32>,
    /// The shared strings every client has after `packets`.
    pub packet_hashes: HashSet<[u8; 16]>,
    /// The lite variant of the initial data, for phones: the same without what is under ReplicatedStorage.Maps and
    /// ReplicatedStorage.Morphs (the folders themselves are sent, empty): 46,000 instances each in GOATED(ECH) that only the server
    /// clones from (Maps) or that a mouse-hover preview shows (Morphs), and a phone's browser holds them for nothing.
    pub lite_packets: Vec<Vec<u8>>,
    pub lite_parents: HashMap<u32, u32>,
    pub lite_hashes: HashSet<[u8; 16]>,
    pub lite_count: usize,
    /// The prepared DataModel (each server's starts as a copy).
    pub template: DataModel,
    pub services: Vec<ServiceList>,
    pub loose_parts: Vec<NodeId>,
    pub terrain: Option<NodeId>,
    /// The first player's character, made with the world (UserId 1, "local").
    pub prebuilt: Option<Arc<Character>>,
    /// The services' own properties (0x93 items), as the place has them.
    pub service_items: Vec<Item>,
    /// The same for phones (lite connections): Lighting as `PHONE_LIGHTING` has it (see `phone_lighting`).
    pub lite_service_items: Vec<Item>,
    /// Records of the initial data.
    pub instance_count: usize,
    pub skipped_classes: Vec<String>,
    pub legacy_physics: bool,
    pub drop_height: f64,
    /// The place file it was read from.
    pub file: std::path::PathBuf,
}

/// What encoding needs (wire ids: the world's, then the server's).
pub struct Encoding<'a> {
    pub base: &'a WireIds,
    pub own: Option<&'a WireIds>,
}

impl Context for Encoding<'_> {
    fn wire_id(&self, node: NodeId) -> Option<u32> {
        self.base.get(node).or_else(|| self.own.and_then(|o| o.get(node)))
    }

    fn script_payload(&self, class: &str, run_context: Option<&Value>, source: Option<&Value>, name: &str) -> Option<Arc<[u8]>> {
        crate::scripts::payload(class, run_context, source, name)
    }

    fn stored_asset(&self, content: &str) -> bool {
        crate::assets::stored_asset(content)
    }
}

/// `buildInitialData(records, sentHashes)`: one 0xF1/0x8D batch; shared
/// strings the client does not have yet follow the records.
pub fn instance_batch(records: &[&Record], sent: &mut HashSet<[u8; 16]>) -> Vec<u8> {
    let mut raw = Vec::new();
    for r in records {
        raw.extend_from_slice(&r.bytes);
    }
    for r in records {
        for s in &r.shared {
            if sent.insert(s.key) {
                s.entry(&mut raw);
            }
        }
    }
    let compressed = crate::zstd::compress(&raw);
    let mut out = Vec::with_capacity(compressed.len() + 16);
    out.push(0xf1);
    out.push(0x8d);
    out.extend_from_slice(&(records.len() as u32).to_le_bytes());
    out.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
    out.extend_from_slice(&(raw.len() as u32).to_le_bytes());
    out.extend_from_slice(&compressed);
    out.push(0);
    out
}

/// A block of only shared-string entries (`sharedBlock`).
pub fn shared_block(items: &[Shared]) -> Vec<u8> {
    let mut raw = Vec::new();
    for s in items {
        s.entry(&mut raw);
    }
    let compressed = crate::zstd::compress(&raw);
    let mut out = vec![0xf1, 0x8d];
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
    out.extend_from_slice(&(raw.len() as u32).to_le_bytes());
    out.extend_from_slice(&compressed);
    out.push(0);
    out
}

/// `liveItems(items)`: 0xF1, the items, 0.
pub fn live_items<'a>(items: impl IntoIterator<Item = &'a [u8]>) -> Vec<u8> {
    let mut out = vec![0xf1];
    for i in items {
        out.extend_from_slice(i);
    }
    out.push(0);
    out
}

/// The completion tags: ReplicatedFirst complete (12), initial replication complete (13).
pub fn completion() -> Vec<u8> {
    let mut out = vec![0xf1, 0x72];
    out.extend_from_slice(&12u32.to_le_bytes());
    out.push(0x72);
    out.extend_from_slice(&13u32.to_le_bytes());
    out.push(0);
    out
}

fn globals(bound: &[(u32, u16)]) -> Vec<u8> {
    let settings = std::env::var("GLOBALS_SETTINGS_HEX")
        .ok()
        .and_then(|h| (0..h.len() / 2).map(|i| u8::from_str_radix(&h[2 * i..2 * i + 2], 16).ok()).collect::<Option<Vec<u8>>>())
        .unwrap_or_else(|| vec![0, 1, 0, 0, 0, 0, 0]);
    let mut out = vec![0x81];
    out.extend_from_slice(&settings);
    out.push(rbx_net::js::to_int32(client_peer()) as u8);
    let word = std::env::var("GLOBALS_WORD").ok().map(|s| Value::str(&s).to_js_number()).unwrap_or(0.0);
    out.extend_from_slice(&rbx_net::js::to_uint32(word).to_le_bytes());
    out.push(bound.len() as u8);
    for &(id, class) in bound {
        object_ref(&mut out, id);
        out.extend_from_slice(&class.to_le_bytes());
        out.push(1);
        out.push(1);
    }
    out
}

/// The binary shared strings of the unions under these roots (PhysicalConfigData, MeshData2, AeroMeshData),
/// the MeshParts' collision shapes (PhysicalConfigData), and every CollectionService tag list (Tags):
/// a copy a script makes of a tagged part (GOATED(ECH)'s SmartBone morphs, tagged "SmartBone")
/// goes to clients with its tags only when their shared string was prepared.
pub fn union_payloads(model: &DataModel, roots: &[NodeId]) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut stack: Vec<NodeId> = roots.iter().rev().copied().collect();
    let mut seen = HashSet::new();
    while let Some(e) = stack.pop() {
        if !seen.insert(e) {
            continue;
        }
        if let Some(Value::Str(t)) = model.get(e, sym("Tags")) {
            if !t.is_empty() {
                out.push(t.js_utf8().into_owned());
            }
        }
        let class = model.class_name(e);
        // A MeshPart's collision shape (unions.mjs): without it the client collides with the mesh's whole box.
        if class.as_str() == "MeshPart" {
            match model.get(e, sym("PhysicalConfigData")) {
                Some(Value::Str(t)) if !t.is_empty() => out.push(t.latin1_bytes().into_owned()),
                Some(Value::Bytes(b)) if !b.is_empty() => out.push(b.bytes().into_owned()),
                _ => {}
            }
        }
        if matches!(class.as_str(), "UnionOperation" | "NegateOperation" | "IntersectOperation" | "PartOperation") {
            for name in ["PhysicalConfigData", "MeshData2", "AeroMeshData"] {
                match model.get(e, sym(name)) {
                    Some(Value::Str(t)) if !t.is_empty() => out.push(t.latin1_bytes().into_owned()),
                    Some(Value::Bytes(b)) if !b.is_empty() => out.push(b.bytes().into_owned()),
                    _ => {}
                }
            }
        }
        let kids = model.child_list(e);
        stack.extend(kids.into_iter().rev());
    }
    out
}

fn env_is(key: &str, value: &str) -> bool {
    std::env::var(key).is_ok_and(|v| v == value)
}

impl World {
    /// Builds the world of a prepared place.
    pub fn build(prepared: Prepared) -> Result<World, String> {
        let schema = schema();
        let Prepared { model, services, loose_parts, legacy_physics, file, .. } = prepared;
        let mut template = model;
        let mut base = WireIds::default();
        let next = Cell::new(1u32);
        let allocate = |ids: &mut WireIds, n: NodeId| -> u32 {
            if let Some(id) = ids.get(n) {
                return id;
            }
            let id = next.get();
            next.set(id + 1);
            ids.insert(n, id);
            id
        };
        // Client scripts' content, compiled on a few threads first.
        {
            let mut sources = Vec::new();
            for s in &services {
                for &(n, _) in &s.instances {
                    let class = template.class_name(n);
                    if crate::scripts::is_client_script(&class, template.get(n, sym("RunContext")).as_ref()) {
                        sources.push(crate::scripts::source_bytes(template.get(n, sym("Source")).as_ref()));
                    }
                }
            }
            crate::scripts::compile_all(sources.clone());
            for src in sources {
                if let Some(payload) = crate::scripts::payload_for_source(&src, "") {
                    crate::encode::prepare_payload(&payload);
                }
            }
            // Unions clients see: their binary shared strings (`prepareUnions` payloads).
            let visible: Vec<NodeId> = services.iter().map(|s| s.root).collect();
            for p in union_payloads(&template, &visible) {
                crate::encode::prepare_payload(&p);
            }
            // The rest's (`prepareUnionsLater`: ServerStorage's maps and morphs, for copies scripts make).
            let later: Vec<NodeId> = template.children(NodeId::ROOT).filter(|n| !visible.contains(n)).collect();
            for p in union_payloads(&template, &later) {
                crate::encode::prepare_payload(&p);
            }
        }
        let mut bound: Vec<(u32, u16)> = Vec::new();
        let mut roots = Vec::new();
        for s in &services {
            let class = schema.class_named(s.class).ok_or_else(|| format!("No descriptor for service {}", s.class))?;
            let id = allocate(&mut base, s.root);
            bound.push((id, class.id));
            roots.push((s.class, id));
        }
        let mut skipped: Vec<String> = Vec::new();
        let mut service_records: Vec<(NodeId, &ClassInfo, u32, bool)> = Vec::new();
        for s in &services {
            let mut parent_ids: Vec<u32> = Vec::with_capacity(s.instances.len());
            for (index, &(n, parent)) in s.instances.iter().enumerate() {
                if index == 0 {
                    parent_ids.push(base.get(n).unwrap());
                    continue;
                }
                let class = template.class_name(n);
                if schema.class(class).is_some() {
                    allocate(&mut base, n);
                } else if !skipped.iter().any(|c| c == class.as_str()) {
                    skipped.push(class.to_string());
                }
                let id = base.get(n).unwrap_or_else(|| parent_ids[parent]);
                parent_ids.push(id);
            }
            for &(n, parent) in s.instances.iter().skip(1) {
                if let Some(class) = schema.class(template.class_name(n)) {
                    service_records.push((n, class, parent_ids[parent], s.class != "Workspace"));
                }
            }
        }
        let ctx = Encoding { base: &base, own: None };
        let mut initial_parents = HashMap::new();
        let records: Vec<Record> = service_records
            .iter()
            .map(|&(n, class, parent, light)| {
                let id = base.get(n).unwrap();
                initial_parents.insert(id, parent);
                encode_record(id, class, &template.props(n), parent, light, &ctx)
            })
            .collect();
        let mut sent: HashSet<[u8; 16]> = HashSet::new();
        let mut packets = vec![crate::schema::packet().to_vec(), globals(&bound)];
        for chunk in records.chunks(RECORDS_PER_PACKET) {
            let refs: Vec<&Record> = chunk.iter().collect();
            packets.push(instance_batch(&refs, &mut sent));
        }
        let packet_hashes = sent.clone();
        // The lite variant: records whose ancestor is a LITE_TEMPLATES folder of ReplicatedStorage are left out.
        let (lite_packets, lite_parents, lite_hashes, lite_count) = {
            let rs_root = services.iter().find(|s| s.class == "ReplicatedStorage").and_then(|s| base.get(s.root));
            let mut roots: HashSet<u32> = HashSet::new();
            let mut skipped: HashSet<u32> = HashSet::new();
            let mut keep: Vec<bool> = Vec::with_capacity(service_records.len());
            for &(n, _, parent, _) in &service_records {
                let id = base.get(n).unwrap();
                if skipped.contains(&parent) || roots.contains(&parent) {
                    skipped.insert(id);
                    keep.push(false);
                    continue;
                }
                if Some(parent) == rs_root && LITE_TEMPLATES.iter().any(|name| template.name(n).is(name)) {
                    roots.insert(id);
                }
                keep.push(true);
            }
            let mut lite_sent: HashSet<[u8; 16]> = HashSet::new();
            let mut packets = vec![crate::schema::packet().to_vec(), globals(&bound)];
            let kept: Vec<&Record> = records.iter().zip(&keep).filter(|(_, k)| **k).map(|(r, _)| r).collect();
            for chunk in kept.chunks(RECORDS_PER_PACKET) {
                packets.push(instance_batch(chunk, &mut lite_sent));
            }
            let parents: HashMap<u32, u32> = initial_parents.iter().filter(|(id, _)| !skipped.contains(id)).map(|(&a, &b)| (a, b)).collect();
            (packets, parents, lite_sent, kept.len())
        };
        let workspace = services[0].root;
        let terrain = template.children(workspace).find(|&c| template.is_class(c, "Terrain"));
        let drop_height = std::env::var("DROP_HEIGHT").ok().map(|s| Value::str(&s).to_js_number()).filter(|v| v.is_finite()).unwrap_or(0.0);
        let mut world = World {
            schema,
            packets,
            completion: completion(),
            roots,
            base,
            next_id: Cell::new(next.get()),
            initial_parents,
            packet_hashes,
            lite_packets,
            lite_parents,
            lite_hashes,
            lite_count,
            template: DataModel::new(template.place().clone()),
            services,
            loose_parts,
            terrain,
            prebuilt: None,
            service_items: Vec::new(),
            lite_service_items: Vec::new(),
            instance_count: records.len(),
            skipped_classes: skipped,
            legacy_physics,
            drop_height,
            file,
        };
        // The prebuilt character (the first server's first UserId 1).
        let who = Identity { name: "local".into(), display_name: None, user_id: 1.0, avatar: None, verified: false, tag_age: None, tag_gender: None, tag_preference: None, tag_minutes: None, tag_free_use: false };
        let mut own = WireIds::default();
        let prebuilt = world.spawn(&mut template, &mut own, &who, &mut sent.clone());
        // Its ids are the world's (every server's copy of the template has these nodes);
        // servers count on from after them.
        for (&n, &id) in &own.map {
            world.base.insert(n, id);
        }
        world.next_id.set(world.next_wire_id(&own));
        world.prebuilt = prebuilt.map_err(|e| eprintln!("[place] character: {e}")).ok().map(Arc::new);
        world.service_items = world.compute_service_items(&template, false);
        world.lite_service_items = world.compute_service_items(&template, true);
        world.template = template;
        Ok(world)
    }

    /// The wire id a server's ids give a node (the world's first).
    pub fn wire_id(&self, own: &WireIds, n: NodeId) -> Option<u32> {
        self.base.get(n).or_else(|| own.get(n))
    }

    /// The node of a wire id.
    pub fn node_of(&self, own: &WireIds, id: u32) -> Option<NodeId> {
        self.base.node(id).or_else(|| own.node(id))
    }

    /// The next wire id [`World::allocate`] gives on the server with `own`.
    pub fn next_wire_id(&self, own: &WireIds) -> u32 {
        own.next.unwrap_or_else(|| self.next_id.get())
    }

    /// A wire id for a node (`allocate`): the one it has, or the server's next.
    pub fn allocate(&self, own: &mut WireIds, n: NodeId) -> u32 {
        if let Some(id) = self.wire_id(own, n) {
            return id;
        }
        let id = self.next_wire_id(own);
        own.next = Some(id + 1);
        own.insert(n, id);
        id
    }

    /// A service's wire id.
    pub fn root_id(&self, class: &str) -> Option<u32> {
        self.roots.iter().find(|(c, _)| *c == class).map(|(_, id)| *id)
    }

    /// A player's character and Player (`spawnLocal`), with fresh wire ids,
    /// and the packet that creates them on the joining client.
    pub fn spawn(&self, model: &mut DataModel, own: &mut WireIds, who: &Identity, hashes: &mut HashSet<[u8; 16]>) -> Result<Character, String> {
        let made = make_character(model, &self.services[0].instances, who, self.drop_height)?;
        // Objects the client has no class for are left out, with everything under them.
        let mut dropped: HashSet<NodeId> = HashSet::new();
        let mut entries = Vec::new();
        for &(n, parent) in &made.entries {
            if parent.is_some_and(|p| dropped.contains(&p)) || self.schema.class(model.class_name(n)).is_none() {
                dropped.insert(n);
                continue;
            }
            entries.push((n, parent));
        }
        if !dropped.is_empty() {
            eprintln!("[avatar] left out {} object(s) the client has no class for", dropped.len());
        }
        for &(n, _) in &entries {
            self.allocate(own, n);
        }
        let compile: Vec<Vec<u8>> = entries
            .iter()
            .filter(|&&(n, _)| crate::scripts::is_client_script(&model.class_name(n), model.get(n, sym("RunContext")).as_ref()))
            .map(|&(n, _)| crate::scripts::source_bytes(model.get(n, sym("Source")).as_ref()))
            .collect();
        crate::scripts::compile_all(compile.clone());
        for src in compile {
            if let Some(payload) = crate::scripts::payload_for_source(&src, "") {
                crate::encode::prepare_payload(&payload);
            }
        }
        let ctx = Encoding { base: &self.base, own: Some(own) };
        let mut records = Vec::new();
        let mut known = Vec::new();
        for &(n, parent) in &entries {
            let class = self.schema.class(model.class_name(n)).unwrap();
            let parent_id = match parent {
                None => self.root_id(if n == made.model { "Workspace" } else { "Players" }).unwrap_or(0),
                Some(p) => ctx.wire_id(p).unwrap_or(0),
            };
            let id = ctx.wire_id(n).unwrap();
            known.push((id, parent_id));
            records.push(encode_record(id, class, &model.props(n), parent_id, false, &ctx));
        }
        let refs: Vec<&Record> = records.iter().collect();
        let packet = instance_batch(&refs, hashes);
        let root_id = ctx.wire_id(made.root).unwrap_or(0);
        Ok(Character { made, records, packet, hashes: hashes.clone(), root_id, known, name: who.name.clone(), user_id: who.user_id })
    }

    /// `propertyUpdate(instance, key, value)`: a 0x93 item (ref, global property id, 0, value).
    /// A script set a classic asset property (TextureID, MeshId, SoundId, ...) the client's schema does not have (it only has
    /// "<Name>Content"): the change goes as the node's record again, which names the Content property (`classic_content`).
    /// A bare property update for a Content value is not understood by the client (Error while deserializing item).
    pub fn is_classic_content(&self, model: &DataModel, n: NodeId, key: &str, value: &Value) -> bool {
        let Some(class) = self.schema.class(model.class_name(n)) else { return false };
        class.property(key).is_none() && content_property_for(class, key, value).is_some()
    }

    pub fn property_update(&self, model: &DataModel, own: &WireIds, n: NodeId, key: &str, value: &Value) -> Option<Item> {
        let id = self.wire_id(own, n)?;
        let class = self.schema.class(model.class_name(n))?;
        let property = class.property(key)?;
        let mut head = vec![0x93];
        object_ref(&mut head, id);
        head.extend_from_slice(&((class.global_first + property.index as u32) as u16).to_le_bytes());
        if property.wire_type == 46 {
            // Tags: a shared-string key, flag 1; the entry goes first (item.shared).
            let text = match value {
                Value::Str(t) => t.clone(),
                _ => return None,
            };
            let shared = Shared::new(Arc::from(&*text.js_utf8()));
            head.push(1);
            head.extend_from_slice(&shared.key);
            return Some(Item { bytes: head, shared: Some(shared) });
        }
        let value = match (property.wire_type, value.numbers()) {
            (20, Some(n)) if n.iter().all(|&c| c <= 1.0) => Value::Vector3([0, 1, 2].map(|i| rbx_net::js::round(n.get(i).copied().unwrap_or(f64::NAN) * 255.0))),
            _ => value.clone(),
        };
        let ctx = Encoding { base: &self.base, own: Some(own) };
        let encoded = encode_property(property.wire_type, &value, &ctx)?;
        head.push(0);
        head.extend_from_slice(&encoded);
        Some(Item { bytes: head, shared: None })
    }

    /// `serviceItems()`: the services' place-file properties as 0x93 items
    /// (references and Tags left out; Workspace.StreamingEnabled unless STREAMING=1).
    pub fn service_items_of(&self, model: &DataModel, lite: bool) -> Vec<Item> {
        self.compute_service_items(model, lite)
    }

    fn compute_service_items(&self, model: &DataModel, lite: bool) -> Vec<Item> {
        let own = WireIds::default();
        let mut items = Vec::new();
        for s in &self.services {
            let Some(class) = self.schema.class(model.class_name(s.root)) else { continue };
            if self.base.get(s.root).is_none() {
                continue;
            }
            for (name, value) in model.props(s.root) {
                if name == "Name" || name == "Parent" {
                    continue;
                }
                if s.class == "Workspace" && name.lower() == "streamingenabled" && !env_is("STREAMING", "1") {
                    continue;
                }
                let Some(p) = class.property(&name) else { continue };
                if p.wire_type == 28 {
                    continue;
                }
                let value = if lite && s.class == "Lighting" { phone_lighting(name.as_str()).unwrap_or(value) } else { value };
                if let Some(item) = self.property_update(model, &own, s.root, &name, &value) {
                    if item.shared.is_none() {
                        items.push(item);
                    }
                }
            }
        }
        items
    }

    /// Cluster packets for a join, from a SmoothGrid value (the Terrain's as
    /// a server's scripts left it; [`World::terrain_packets`] without a grid
    /// uses the place's).
    pub fn terrain_packets_of(&self, own: &WireIds, smooth_grid: Option<Value>) -> Vec<Vec<u8>> {
        let Some(terrain) = self.terrain else { return Vec::new() };
        let Some(id) = self.wire_id(own, terrain) else { return Vec::new() };
        if env_is("TERRAIN", "0") {
            return Vec::new();
        }
        let mut reference = Vec::new();
        object_ref(&mut reference, id);
        let data = match smooth_grid {
            Some(Value::Str(t)) => Some(t.latin1_bytes().into_owned()),
            Some(Value::Bytes(b)) => Some(b.bytes().into_owned()),
            _ => None,
        };
        crate::terrain::TerrainGrid::join_packets(data.as_deref(), &reference).unwrap_or_else(|e| {
            eprintln!("[terrain] {e}");
            Vec::new()
        })
    }

    /// Cluster packets for the Terrain (all its chunks, or these), from its SmoothGrid.
    pub fn terrain_packets(&self, own: &WireIds, grid: Option<&crate::terrain::TerrainGrid>, keys: Option<&[[i32; 3]]>) -> Vec<Vec<u8>> {
        let Some(terrain) = self.terrain else { return Vec::new() };
        let Some(id) = self.wire_id(own, terrain) else { return Vec::new() };
        if env_is("TERRAIN", "0") {
            return Vec::new();
        }
        let mut reference = Vec::new();
        object_ref(&mut reference, id);
        let Some(grid) = grid else {
            // The place's terrain as the file has it: straight from SmoothGrid.
            return self.terrain_packets_of(own, self.template.get(terrain, sym("SmoothGrid")));
        };
        let all;
        let keys = match keys {
            Some(k) => k,
            None => {
                all = grid.all_net_chunks();
                &all
            }
        };
        grid.cluster_packets(&reference, keys)
    }

    /// An instance's record for live replication (`instanceRecord`): `props`
    /// are its values as sent (the caller's wire forms). Allocates its id.
    pub fn instance_record(&self, model: &DataModel, own: &mut WireIds, n: NodeId, props: &[(Sym, Value)], parent: u32, light: bool) -> Option<Record> {
        let class = self.schema.class(model.class_name(n))?;
        let id = self.allocate(own, n);
        let ctx = Encoding { base: &self.base, own: Some(own) };
        Some(encode_record(id, class, props, parent, light, &ctx))
    }
}

/// The "<Name>Content" property a classic asset property name stands for (`MeshId` -> `MeshContent`, `TextureID` ->
/// `TextureContent`, `SoundId` -> `AudioContent`, a Decal's `Texture`, ...), with the value as the client takes it:
/// "rbxassetid://<n>" for a bare number, an empty string for none.
fn content_property_for<'a>(class: &'a ClassInfo, key: &str, value: &Value) -> Option<(&'a crate::schema::Property, Value)> {
    let lower = key.to_lowercase();
    let candidate = match lower.as_str() {
        "soundid" => "audiocontent".to_string(),
        "skyboxbk" => "skyboxbackcontent".to_string(),
        "skyboxdn" => "skyboxdowncontent".to_string(),
        "skyboxft" => "skyboxfrontcontent".to_string(),
        "skyboxlf" => "skyboxleftcontent".to_string(),
        "skyboxrt" => "skyboxrightcontent".to_string(),
        "skyboxup" => "skyboxupcontent".to_string(),
        "video" => "videocontent".to_string(),
        k if k.ends_with("content") => return None,
        k => format!("{}content", k.strip_suffix("id").unwrap_or(k)),
    };
    let property = class.property(&candidate)?;
    if property.wire_type != 61 {
        return None;
    }
    let text = match value {
        Value::Number(n) if *n > 0.0 => rbx_net::js::number_to_string(*n).to_string(),
        v if v.is_js_string() => v.as_text()?.js_trim().to_string_lossy().into_owned(),
        Value::Nil => String::new(),
        _ => return None,
    };
    let text = if text == "0" { String::new() } else if !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()) { format!("rbxassetid://{text}") } else { text };
    Some((property, Value::str(&text)))
}
