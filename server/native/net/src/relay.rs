//! Players see each other move (gameserver/movement-relay.mjs). Each client
//! sends its own character's physics; the relay keeps the latest state of
//! each character and sends it on a tick:
//!   - 20 times a second each player gets one write holding the updates due for it;
//!   - a near character every tick, a mid-distance one every 4th, a far one every 10th;
//!   - one that hasn't moved once a second;
//!   - at most `budget` characters per player per tick, nearest and longest-waiting first;
//!   - limbs (joint angles) with a character's update, near and mid only,
//!     only the angles that changed for that viewer, at most `joint_budget` per tick.
//!
//! No DataModel here: the host (the game, L.3) sends roots and items and
//! encodes a joint's property update (`RelayHost`). It also runs the timer:
//! `update` says when to start ticking, `run` when to stop.

use std::rc::Rc;

/// RELAY_* settings (environment), as movement-relay.mjs reads them.
#[derive(Debug, Clone)]
pub struct RelayConfig {
    pub tick_ms: f64,
    pub near: f64,
    pub mid: f64,
    pub budget: usize,
    pub joint_budget: usize,
    /// MP_JOINT_PROPS: the properties a joint angle is sent as.
    pub joint_props: Vec<String>,
}

impl Default for RelayConfig {
    fn default() -> Self {
        Self { tick_ms: 50.0, near: 120.0, mid: 400.0, budget: 24, joint_budget: 36, joint_props: vec!["ReplicateCurrentAngle6D".into()] }
    }
}

impl RelayConfig {
    pub fn from_env() -> Self {
        let d = Self::default();
        let num = |name: &str, default: f64| std::env::var(name).ok().and_then(|v| v.trim().parse::<f64>().ok()).unwrap_or(default);
        Self {
            tick_ms: num("RELAY_TICK_MS", d.tick_ms),
            near: num("RELAY_NEAR", d.near),
            mid: num("RELAY_MID", d.mid),
            budget: num("RELAY_BUDGET", d.budget as f64) as usize,
            joint_budget: num("RELAY_JOINT_BUDGET", d.joint_budget as f64) as usize,
            joint_props: std::env::var("MP_JOINT_PROPS").map(|v| v.split(',').map(String::from).collect()).unwrap_or(d.joint_props),
        }
    }
    fn keepalive_ticks(&self) -> i64 {
        crate::js::round(1000.0 / self.tick_ms) as i64
    }
}

const EVERY: [i64; 3] = [1, 4, 10];
const JOINT_EPSILON: f64 = 0.01;

/// A character's root as its client last sent it (world space).
#[derive(Debug, Clone, PartialEq)]
pub struct Root {
    pub id: u32,
    pub position: [f64; 3],
    pub rotation: Option<[f64; 9]>,
    pub velocity: Option<[f64; 3]>,
    pub angular_velocity: Option<[f64; 3]>,
}

/// A joint property's value: ReplicateCurrentAngle6D (0, 0, angle), or the angle.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum JointValue {
    Vector([f64; 3]),
    Angle(f64),
}

/// What the relay needs from the game.
#[allow(clippy::result_unit_err)]
pub trait RelayHost<P, I> {
    /// The viewer's session is closed.
    fn closed(&mut self, peer: &P) -> bool;
    /// Server physics for `root` to `viewer` (physics-sender.mjs); Err stops this viewer's tick, as a throw in the JS.
    fn send_root(&mut self, viewer: &P, root: &Root) -> Result<(), ()>;
    /// Live items (reliable) to `viewer`, at most 256 at a time.
    fn send_items(&mut self, viewer: &P, items: &[Rc<Vec<u8>>]);
    /// A joint's property update, encoded (world-replication.mjs propertyUpdate); None when it can't be.
    fn property_update(&mut self, instance: &I, property: &str, value: JointValue) -> Option<Vec<u8>>;
}

/// A session's place in the relay.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct EntryId(u64);

struct Joints<I> {
    instances: Vec<Option<I>>,
    angles: Vec<Option<f64>>,
    cache: Vec<Option<(f64, Rc<Vec<Rc<Vec<u8>>>>)>>,
    epoch: u64,
}

#[derive(Clone)]
struct Seen {
    version: i64,
    tick: i64,
    epoch: Option<u64>,
    angles: Vec<Option<f64>>,
}

struct Entry<P, I> {
    id: EntryId,
    peer: P,
    root: Option<Root>,
    version: i64,
    joints: Option<Joints<I>>,
    seen: Vec<(EntryId, Seen)>,
}

/// Counters (movement-relay.mjs `stats`; the tick times are the host's).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct RelayStats {
    pub ticks: u64,
    pub roots: u64,
    pub joints: u64,
    pub writes: u64,
    pub skipped_idle: u64,
    pub over_budget: u64,
}

/// One per server (place instance).
pub struct MovementRelay<P, I> {
    config: RelayConfig,
    entries: Vec<Entry<P, I>>,
    next_id: u64,
    tick: i64,
    timer: bool,
    pub stats: RelayStats,
}

fn near(a: Option<&[f64]>, b: Option<&[f64]>, epsilon: f64) -> bool {
    match (a, b) {
        // `Math.abs(a - b) > epsilon` is false for NaN: NaN counts as near, as in the JS.
        #[allow(clippy::neg_cmp_op_on_partial_ord)]
        (Some(a), Some(b)) => a.len() == b.len() && a.iter().zip(b).all(|(x, y)| !((x - y).abs() > epsilon)),
        (None, None) => true,
        _ => false,
    }
}

fn get_angle(v: &[Option<f64>], i: usize) -> f64 {
    v.get(i).copied().flatten().unwrap_or(99.0)
}

fn set_at<T: Clone>(v: &mut Vec<Option<T>>, i: usize, value: T) {
    if v.len() <= i {
        v.resize(i + 1, None);
    }
    v[i] = Some(value);
}

impl<P, I: Clone> MovementRelay<P, I> {
    pub fn new(config: RelayConfig) -> Self {
        Self { config, entries: Vec::new(), next_id: 0, tick: 0, timer: false, stats: RelayStats::default() }
    }

    pub fn config(&self) -> &RelayConfig {
        &self.config
    }
    pub fn len(&self) -> usize {
        self.entries.len()
    }
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
    /// Whether the host's timer should be running.
    pub fn ticking(&self) -> bool {
        self.timer
    }

    /// A session joins the relay.
    pub fn add(&mut self, peer: P) -> EntryId {
        let id = EntryId(self.next_id);
        self.next_id += 1;
        self.entries.push(Entry { id, peer, root: None, version: 0, joints: None, seen: Vec::new() });
        id
    }

    /// The session closed (its "close" handler).
    pub fn remove(&mut self, id: EntryId) {
        self.entries.retain(|e| e.id != id);
        for other in &mut self.entries {
            other.seen.retain(|(k, _)| *k != id);
        }
    }

    /// The character's root as its client last sent it. True when the host should start its timer now.
    pub fn update(&mut self, id: EntryId, root: Root) -> bool {
        if let Some(entry) = self.entries.iter_mut().find(|e| e.id == id) {
            Self::set_root(entry, root);
        }
        if !self.timer && self.entries.len() >= 2 {
            self.timer = true;
            return true;
        }
        false
    }

    fn set_root(entry: &mut Entry<P, I>, root: Root) {
        let same = entry.root.as_ref().is_some_and(|before| {
            before.id == root.id
                && near(Some(&before.position), Some(&root.position), 0.01)
                && near(before.rotation.as_ref().map(|r| &r[..]), root.rotation.as_ref().map(|r| &r[..]), 0.002)
                && near(before.velocity.as_ref().map(|r| &r[..]), root.velocity.as_ref().map(|r| &r[..]), 0.05)
                && near(before.angular_velocity.as_ref().map(|r| &r[..]), root.angular_velocity.as_ref().map(|r| &r[..]), 0.05)
        });
        entry.root = Some(root);
        if !same {
            entry.version += 1;
        }
    }

    /// The character's joint angles: its Motor6Ds in the client's order, their
    /// angles (None: unchanged), and an epoch that changes with the character.
    pub fn joints(&mut self, id: EntryId, instances: Vec<Option<I>>, angles: &[Option<f64>], epoch: u64) {
        let Some(entry) = self.entries.iter_mut().find(|e| e.id == id) else { return };
        if entry.joints.as_ref().map(|j| j.epoch) != Some(epoch) {
            entry.joints = Some(Joints { instances, angles: Vec::new(), cache: Vec::new(), epoch });
        }
        let joints = entry.joints.as_mut().unwrap();
        let mut moved = false;
        for (i, angle) in angles.iter().enumerate() {
            let Some(angle) = *angle else { continue };
            if (get_angle(&joints.angles, i) - angle).abs() >= JOINT_EPSILON {
                moved = true;
            }
            set_at(&mut joints.angles, i, angle);
        }
        if moved {
            entry.version += 1;
        }
    }

    /// One tick. False when the host should stop its timer (fewer than two players).
    pub fn run<H: RelayHost<P, I>>(&mut self, host: &mut H) -> bool {
        self.tick += 1;
        self.stats.ticks += 1;
        let tick = self.tick;
        let keepalive = self.config.keepalive_ticks();
        let (near2, mid2) = (self.config.near * self.config.near, self.config.mid * self.config.mid);
        let mut v = 0;
        while v < self.entries.len() {
            if host.closed(&self.entries[v].peer) {
                self.entries.remove(v);
                continue;
            }
            // (other index, distance², age, tier)
            let mut due: Vec<(usize, f64, i64, usize)> = Vec::new();
            for o in 0..self.entries.len() {
                if o == v || self.entries[o].root.is_none() {
                    continue;
                }
                let other_id = self.entries[o].id;
                let other_version = self.entries[o].version;
                let (mut tier, mut distance2) = (0usize, 0.0f64);
                if let Some(vr) = &self.entries[v].root {
                    let (a, b) = (vr.position, self.entries[o].root.as_ref().unwrap().position);
                    let (dx, dy, dz) = (a[0] - b[0], a[1] - b[1], a[2] - b[2]);
                    distance2 = dx * dx + dy * dy + dz * dz;
                    tier = if distance2 < near2 { 0 } else if distance2 < mid2 { 1 } else { 2 };
                }
                let viewer = &mut self.entries[v];
                let seen = match viewer.seen.iter().position(|(k, _)| *k == other_id) {
                    Some(i) => &viewer.seen[i].1,
                    None => {
                        viewer.seen.push((other_id, Seen { version: -1, tick: -1_000_000_000, epoch: None, angles: Vec::new() }));
                        &viewer.seen.last().unwrap().1
                    }
                };
                let age = tick - seen.tick;
                let changed = seen.version != other_version;
                if if changed { age >= EVERY[tier] } else { age >= keepalive } {
                    due.push((o, distance2, age, tier));
                } else if !changed {
                    self.stats.skipped_idle += 1;
                }
            }
            if due.is_empty() {
                v += 1;
                continue;
            }
            if due.len() > self.config.budget {
                let key = |d: &(usize, f64, i64, usize)| d.1 / ((d.2 * d.2) as f64);
                due.sort_by(|x, y| key(x).partial_cmp(&key(y)).unwrap_or(std::cmp::Ordering::Equal));
                self.stats.over_budget += (due.len() - self.config.budget) as u64;
                due.truncate(self.config.budget);
            }
            let mut joint_items: Option<Vec<Rc<Vec<u8>>>> = None;
            let mut failed = false;
            for &(o, _, _, tier) in &due {
                let root = self.entries[o].root.clone().unwrap();
                if host.send_root(&self.entries[v].peer, &root).is_err() {
                    failed = true;
                    break;
                }
                let (other_id, other_version) = (self.entries[o].id, self.entries[o].version);
                {
                    let seen = &mut self.entries[v].seen.iter_mut().find(|(k, _)| *k == other_id).unwrap().1;
                    seen.version = other_version;
                    seen.tick = tick;
                }
                self.stats.roots += 1;
                if self.entries[o].joints.is_none() || tier == 2 || joint_items.as_ref().map_or(0, Vec::len) >= self.config.joint_budget {
                    continue;
                }
                let epoch = self.entries[o].joints.as_ref().unwrap().epoch;
                let angles = self.entries[o].joints.as_ref().unwrap().angles.clone();
                {
                    let seen = &mut self.entries[v].seen.iter_mut().find(|(k, _)| *k == other_id).unwrap().1;
                    if seen.epoch != Some(epoch) {
                        seen.epoch = Some(epoch);
                        seen.angles.clear();
                    }
                }
                for (i, angle) in angles.iter().enumerate() {
                    let Some(angle) = *angle else { continue };
                    let seen_angle = get_angle(&self.entries[v].seen.iter().find(|(k, _)| *k == other_id).unwrap().1.angles, i);
                    if (seen_angle - angle).abs() < JOINT_EPSILON {
                        continue;
                    }
                    let items = self.joint_items_of(o, i, angle, host);
                    if !items.is_empty() {
                        joint_items.get_or_insert_with(Vec::new).extend(items.iter().cloned());
                    }
                    let seen = &mut self.entries[v].seen.iter_mut().find(|(k, _)| *k == other_id).unwrap().1;
                    set_at(&mut seen.angles, i, angle);
                }
            }
            if !failed {
                if let Some(items) = joint_items {
                    for chunk in items.chunks(256) {
                        host.send_items(&self.entries[v].peer, chunk);
                    }
                    self.stats.joints += items.len() as u64;
                }
            }
            self.stats.writes += 1;
            v += 1;
        }
        if self.entries.len() < 2 {
            self.timer = false;
        }
        self.timer
    }

    /// The encoded items for one joint angle of a character, shared by every viewer that gets it.
    fn joint_items_of<H: RelayHost<P, I>>(&mut self, o: usize, index: usize, angle: f64, host: &mut H) -> Rc<Vec<Rc<Vec<u8>>>> {
        let props = self.config.joint_props.clone();
        let joints = self.entries[o].joints.as_mut().unwrap();
        if let Some(Some((cached, items))) = joints.cache.get(index) {
            if *cached == angle {
                return items.clone();
            }
        }
        let mut items = Vec::new();
        if let Some(Some(instance)) = joints.instances.get(index).cloned() {
            for prop in &props {
                let value = if prop == "ReplicateCurrentAngle6D" { JointValue::Vector([0.0, 0.0, angle]) } else { JointValue::Angle(angle) };
                if let Some(item) = host.property_update(&instance, prop, value) {
                    items.push(Rc::new(item));
                }
            }
        }
        let items = Rc::new(items);
        if joints.cache.len() <= index {
            joints.cache.resize(index + 1, None);
        }
        joints.cache[index] = Some((angle, items.clone()));
        items
    }
}
