//! Server-side character position and Touched (`gameserver/touch.mjs`).
//!
//! The client owns and simulates its character; its physics give the
//! HumanoidRootPart's world position. Each update moves the server's copy
//! of the character by the same offset (body parts rigid with the root)
//! without recording a change, so live replication doesn't echo it back.
//! Then every part with a server Touched connection (and every seat) is
//! tested against the body parts (oriented boxes, separating axes), and
//! Touched / TouchEnded fire on contact changes. Loose parts the client
//! simulates are checked the same way ([`PartTracker`]).

use crate::json::Js;
use crate::runtime::Runtime;
use crate::values::*;
use rbx_model::{sym, DataModel, NodeId, Value};

/// Whether node is in the game tree (not removed, not destroyed).
fn in_game(m: &DataModel, n: NodeId) -> bool {
    let mut p = Some(n);
    while let Some(x) = p {
        if x == NodeId::ROOT {
            return !m.is_destroyed(n);
        }
        p = m.parent(x);
    }
    false
}

/// A list kept in insertion order with set semantics (a JavaScript Set).
#[derive(Default, Clone, Debug)]
struct Keys(Vec<(NodeId, NodeId)>);

impl Keys {
    fn has(&self, k: (NodeId, NodeId)) -> bool {
        self.0.contains(&k)
    }
    fn add(&mut self, k: (NodeId, NodeId)) {
        if !self.has(k) {
            self.0.push(k);
        }
    }
    fn delete(&mut self, k: (NodeId, NodeId)) {
        self.0.retain(|x| *x != k);
    }
}

#[derive(Default, Clone, Debug)]
pub struct TouchStats {
    pub updates: u64,
    pub touches: u64,
    pub touch_ends: u64,
    pub checks: u64,
}

/// How long a player's client may take to get to a seat a script put them on (ms).
const SEAT_REACH_MS: f64 = 10000.0;

/// `createCharacterTracker`: one player's character.
pub struct CharacterTracker {
    pub character: NodeId,
    pub root: NodeId,
    touching: Keys,
    offsets: Vec<(NodeId, Option<[f64; 12]>)>,
    seats: Vec<NodeId>,
    seats_at: f64,
    /// The sitting (its `sat_at`) in which this player's client was seen at the seat, and when its last position came.
    at_seat: Option<f64>,
    heard: f64,
    pub stats: TouchStats,
}

fn touched_event(e: &str) -> bool {
    e.eq_ignore_ascii_case("touched")
}

/// Parts with a server Touched connection that are in the tree (`touchTargets` / `targets`), in connection order.
fn touch_targets(r: &Runtime, m: &DataModel) -> Vec<NodeId> {
    let mut out: Vec<NodeId> = Vec::new();
    for c in &r.conns {
        if touched_event(&c.event) && is_part_class(&m.class_name(c.node)) && m.parent(c.node).is_some() && !out.contains(&c.node) {
            out.push(c.node);
        }
    }
    out
}

/// A joint's C0 or C1 (identity when missing).
fn joint_frame(m: &DataModel, n: NodeId, name: &str) -> [f64; 12] {
    match m.get(n, sym(name)) {
        Some(Value::CFrame(c)) => *c,
        Some(other) => array_numbers(&other).and_then(|v| cf_of(&v)).unwrap_or(IDENTITY),
        None => IDENTITY,
    }
}

/// The rest offsets of a character's parts from its root, from the rig's
/// joints (Motor6D, Weld): Part1 = Part0 * C0 * C1^-1, animation left out
/// (`rigOffsets` in touch.mjs). The server's copy of the character can have
/// its root and limbs apart when tracking starts (GOATED(ECH)'s intro moves
/// the root alone): offsets taken from that put the limbs ~1,600 studs from
/// the player, so no seat or part was ever touched.
pub fn rig_offsets(m: &DataModel, character: NodeId, root: NodeId) -> Vec<(NodeId, [f64; 12])> {
    let parts: Vec<NodeId> = m.children(character).filter(|&c| is_part_class(&m.class_name(c))).collect();
    let mut joints: Vec<(NodeId, NodeId, [f64; 12], [f64; 12])> = Vec::new();
    fn walk(m: &DataModel, n: NodeId, parts: &[NodeId], out: &mut Vec<(NodeId, NodeId, [f64; 12], [f64; 12])>) {
        for c in m.children(n) {
            let k = m.class_name(c);
            if k == "Motor6D" || k == "Weld" {
                let part = |name: &str, internal: &str| match m.get(c, sym(name)).or_else(|| m.get(c, sym(internal))) {
                    Some(Value::Ref(p)) => Some(p),
                    _ => None,
                };
                if let (Some(a), Some(b)) = (part("Part0", "Part0Internal"), part("Part1", "Part1Internal")) {
                    if a != b && parts.contains(&a) && parts.contains(&b) {
                        out.push((a, b, joint_frame(m, c, "C0"), joint_frame(m, c, "C1")));
                    }
                }
            }
            if m.child_count(c) > 0 {
                walk(m, c, parts, out);
            }
        }
    }
    walk(m, character, &parts, &mut joints);
    let mut known: Vec<(NodeId, [f64; 12])> = vec![(root, IDENTITY)];
    loop {
        let mut grew = false;
        for &(a, b, c0, c1) in &joints {
            let ka = known.iter().find(|(p, _)| *p == a).map(|(_, o)| *o);
            let kb = known.iter().find(|(p, _)| *p == b).map(|(_, o)| *o);
            match (ka, kb) {
                (Some(oa), None) => {
                    known.push((b, cf_multiply(&cf_multiply(&oa, &c0), &cf_inverse(&c1))));
                    grew = true;
                }
                (None, Some(ob)) => {
                    known.push((a, cf_multiply(&cf_multiply(&ob, &c1), &cf_inverse(&c0))));
                    grew = true;
                }
                _ => {}
            }
        }
        if !grew {
            return known;
        }
    }
}

impl CharacterTracker {
    pub fn new(m: &DataModel, character: NodeId, root: NodeId) -> CharacterTracker {
        let offsets = rig_offsets(m, character, root).into_iter().map(|(p, o)| (p, Some(o))).collect();
        let mut t = CharacterTracker { character, root, touching: Keys::default(), offsets, seats: Vec::new(), seats_at: f64::NEG_INFINITY, at_seat: None, heard: f64::NEG_INFINITY, stats: TouchStats::default() };
        for p in t.body_parts(m) {
            t.offset_of(m, p);
        }
        t
    }

    fn body_parts(&self, m: &DataModel) -> Vec<NodeId> {
        m.children(self.character).filter(|&c| is_part_class(&m.class_name(c))).collect()
    }

    fn offset_of(&mut self, m: &DataModel, part: NodeId) -> Option<[f64; 12]> {
        if let Some((_, o)) = self.offsets.iter().find(|(p, _)| *p == part) {
            return *o;
        }
        let o = match (cframe_of(m, self.root), cframe_of(m, part)) {
            (Some(rf), Some(cf)) => Some(cf_multiply(&cf_inverse(&rf), &cf)),
            _ => None,
        };
        self.offsets.push((part, o));
        o
    }

    fn seat_list(&mut self, m: &DataModel, clock: f64) -> Vec<NodeId> {
        if std::env::var("SEATS").is_ok_and(|v| v == "0") {
            return self.seats.clone();
        }
        if clock - self.seats_at > 2000.0 {
            self.seats_at = clock;
            self.seats.clear();
            fn walk(m: &DataModel, n: NodeId, out: &mut Vec<NodeId>) {
                for c in m.children(n) {
                    let k = m.class_name(c);
                    if k == "Seat" || k == "VehicleSeat" {
                        out.push(c);
                    }
                    if m.child_count(c) > 0 {
                        walk(m, c, out);
                    }
                }
            }
            if let Some(ws) = m.service("Workspace") {
                walk(m, ws, &mut self.seats);
            }
        }
        self.seats.clone()
    }

    fn humanoid(&self, m: &DataModel) -> Option<NodeId> {
        m.children(self.character).find(|&c| m.class_name(c) == "Humanoid")
    }

    /// The root part's decoded world position, its rotation (9 numbers, or
    /// None when the packet left it out) and velocities.
    pub fn update(&mut self, r: &mut Runtime, m: &mut DataModel, position: [f64; 3], rotation: Option<[f64; 9]>, velocity: Option<[f64; 3]>, angular: Option<[f64; 3]>, log: &mut dyn FnMut(String)) {
        if let Some(v) = velocity {
            m.put(self.root, sym("Velocity"), Value::Vector3(v));
        }
        if let Some(v) = angular {
            m.put(self.root, sym("RotVelocity"), Value::Vector3(v));
        }
        let Some(root_frame) = m.get(self.root, sym("CFrame")).filter(is_array).as_ref().and_then(array_numbers) else { return };
        if !in_game(m, self.character) {
            return;
        }
        if let Some(h) = self.humanoid(m) {
            if let Some(seat) = r.st(h).and_then(|s| s.seat_part) {
                let sat_at = r.st(h).and_then(|s| s.sat_at).unwrap_or(0.0);
                let seat_frame = m.get(seat, sym("CFrame")).filter(is_array).as_ref().and_then(array_numbers);
                let size = size_of(m, seat).unwrap_or_else(|| vec![2.0, 1.0, 2.0]);
                let here = m.parent(seat).is_some();
                let away = match &seat_frame {
                    Some(sf) if here => {
                        let g = |v: &Vec<f64>, i: usize| v.get(i).copied().unwrap_or(f64::NAN);
                        rbx_net::js::hypot(&[position[0] - g(sf, 0), position[1] - (g(sf, 1) + g(&size, 1) / 2.0 + 1.5), position[2] - g(sf, 2)]) > 3.0
                    }
                    _ => true,
                };
                let quiet = r.clock - self.heard > 1000.0;
                if !away {
                    self.at_seat = Some(sat_at);
                } else if r.clock - sat_at > 1500.0 && (!here || quiet || self.at_seat == Some(sat_at) || r.clock - sat_at > SEAT_REACH_MS) {
                    r.unsit(m, h);
                } else if here && self.at_seat != Some(sat_at) {
                    // The seat (Seat:Sit) hasn't reached this player's client yet, a slow connection: it still tells where it stood
                    // before. They stay seated (after 1.5 s they were taken off the seat again: GOATED's autoseat "didn't work for some").
                    self.heard = r.clock;
                    return;
                }
            }
        }
        self.heard = r.clock;
        let rot: Vec<f64> = match rotation {
            Some(rt) => rt.to_vec(),
            None => (3..12).map(|i| root_frame.get(i).copied().unwrap_or(f64::NAN)).collect(),
        };
        let mut new_root = [0.0; 12];
        new_root[..3].copy_from_slice(&position);
        new_root[3..].copy_from_slice(&rot);
        self.stats.updates += 1;
        for part in self.body_parts(m) {
            if part == self.root {
                continue;
            }
            if let Some(offset) = self.offset_of(m, part) {
                m.put(part, sym("CFrame"), Value::cframe(cf_multiply(&new_root, &offset)));
            }
        }
        m.put(self.root, sym("CFrame"), Value::cframe(new_root));
        // Touch detection.
        let parts = self.body_parts(m);
        let body: Vec<(NodeId, Box3)> = parts.iter().filter(|&&p| p != self.root).filter_map(|&p| box_of(m, p).map(|b| (p, b))).collect();
        let mut now = Keys::default();
        let mut targets = touch_targets(r, m);
        for s in self.seat_list(m, r.clock) {
            if m.parent(s).is_some() && !targets.contains(&s) {
                targets.push(s);
            }
        }
        for target in targets {
            if target == self.root || parts.contains(&target) || !in_game(m, target) {
                continue;
            }
            let Some(tb) = box_of(m, target) else { continue };
            let reach = rbx_net::js::hypot(&tb.half) + 4.0;
            let c = tb.center;
            if rbx_net::js::hypot(&[c[0] - position[0], c[1] - position[1], c[2] - position[2]]) > reach {
                continue;
            }
            let k = m.class_name(target);
            let is_seat = k == "Seat" || k == "VehicleSeat";
            // A seat a script just placed isn't touched yet (NEW_SEAT_MS): on
            // Roblox the client detects the touch once the seat has reached it.
            if is_seat && r.seat_ready_at(target).is_some() {
                continue;
            }
            for (part, pb) in &body {
                if !boxes_overlap(pb, &tb, 0.05) {
                    continue;
                }
                let key = (target, *part);
                now.add(key);
                if !self.touching.has(key) {
                    self.touching.add(key);
                    self.stats.touches += 1;
                    log(format!("touch: {} touched {}", m.full_name(*part), m.full_name(target)));
                    r.emit(m, target, "Touched", vec![Js::Node(*part)]);
                    if is_seat {
                        if let Some(h) = self.humanoid(m) {
                            r.sit(m, target, h);
                        }
                    }
                }
                break;
            }
        }
        for key in self.touching.0.clone() {
            if now.has(key) {
                continue;
            }
            self.touching.delete(key);
            self.stats.touch_ends += 1;
            r.emit(m, key.0, "TouchEnded", vec![Js::Node(key.1)]);
        }
    }
}

/// `createPartTouchTracker`: loose parts against parts with Touched connections.
#[derive(Default)]
pub struct PartTracker {
    touching: Keys,
    hitting: Keys,
    pub stats: TouchStats,
}

impl PartTracker {
    pub fn new() -> PartTracker {
        PartTracker::default()
    }

    /// After moving a loose part: its touches.
    pub fn check(&mut self, r: &mut Runtime, m: &mut DataModel, part: NodeId, log: &mut dyn FnMut(String)) {
        let Some(pb) = box_of(m, part) else { return };
        if !in_game(m, part) {
            return;
        }
        self.stats.checks += 1;
        if r.conns.iter().any(|c| c.node == part && touched_event(&c.event)) {
            self.check_own(r, m, part, &pb);
        }
        let reach = rbx_net::js::hypot(&pb.half);
        for target in touch_targets(r, m) {
            if target == part || !in_game(m, target) {
                continue;
            }
            let key = (target, part);
            let Some(tb) = box_of(m, target) else { continue };
            let d = [tb.center[0] - pb.center[0], tb.center[1] - pb.center[1], tb.center[2] - pb.center[2]];
            let near = rbx_net::js::hypot(&d) <= reach + rbx_net::js::hypot(&tb.half) + 0.1;
            let hit = near && boxes_overlap(&pb, &tb, 0.05);
            if hit && !self.touching.has(key) {
                self.touching.add(key);
                self.stats.touches += 1;
                log(format!("touch: {} touched {}", m.full_name(part), m.full_name(target)));
                r.emit(m, target, "Touched", vec![Js::Node(part)]);
            } else if !hit && self.touching.has(key) {
                self.touching.delete(key);
                self.stats.touch_ends += 1;
                r.emit(m, target, "TouchEnded", vec![Js::Node(part)]);
            }
        }
    }

    /// A moving part with its own Touched handler (a projectile): what it hits.
    fn check_own(&mut self, r: &mut Runtime, m: &mut DataModel, part: NodeId, pb: &Box3) {
        let reach = rbx_net::js::hypot(&pb.half);
        let mut now = Keys::default();
        let mut hits = Vec::new();
        fn walk(m: &DataModel, n: NodeId, part: NodeId, pb: &Box3, reach: f64, out: &mut Vec<NodeId>) {
            for other in m.children(n) {
                if other != part && is_part_class(&m.class_name(other)) {
                    let cf = m.get(other, sym("CFrame")).filter(is_array).as_ref().and_then(array_numbers);
                    if let (Some(cf), Some(size)) = (cf, size_of(m, other)) {
                        let g = |i: usize| cf.get(i).copied().unwrap_or(f64::NAN);
                        if rbx_net::js::hypot(&[g(0) - pb.center[0], g(1) - pb.center[1], g(2) - pb.center[2]]) <= reach + rbx_net::js::hypot(&size) / 2.0 + 0.1 {
                            if let Some(ob) = box_of(m, other) {
                                if boxes_overlap(pb, &ob, 0.05) {
                                    out.push(other);
                                }
                            }
                        }
                    }
                }
                if m.child_count(other) > 0 {
                    walk(m, other, part, pb, reach, out);
                }
            }
        }
        if let Some(ws) = m.service("Workspace") {
            walk(m, ws, part, pb, reach, &mut hits);
        }
        for other in hits {
            let key = (part, other);
            now.add(key);
            if !self.hitting.has(key) {
                self.hitting.add(key);
                self.stats.touches += 1;
                r.emit(m, part, "Touched", vec![Js::Node(other)]);
            }
        }
        for key in self.hitting.0.clone() {
            if key.0 == part && !now.has(key) {
                self.hitting.delete(key);
            }
        }
    }
}
