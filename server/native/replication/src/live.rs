//! Live replication of a server's DataModel to one player
//! (`gameserver/live-replication.mjs`): after the join, what changes
//! reaches the client, about 30 times a second, paced:
//!
//! - an instance the client doesn't know gets its record (0xF1/0x8D: a
//!   record for an unknown id creates it), its subtree after it; a known
//!   instance under a new parent gets its record again (it moves);
//! - a removed instance: item 0x75 (count, reference);
//! - a property change: item 0x93 (Tags: the record again, its Tags a shared string);
//! - an attribute change: item 0x83 (removed: type 0x01; one with no
//!   encoding: the record again);
//! - terrain chunks that changed: cluster packets (0x8D).
//!
//! A new client script (it runs the moment its record arrives) waits until
//! the rest of the work at hand is encoded, then goes with its subtree in
//! one batch, disabled until that is there. Shared strings go once per
//! client (Error 260 on a duplicate). Records of parts a client owns are
//! sent server-owned to the other clients. At most 256 records a batch,
//! 4,000 nodes a tick, 100,000 records a second, and only while the
//! socket has under 1 MB waiting.
//!
//! The order and grouping of everything sent is the Node.js server's
//! (tools/rust/live-compare.mjs drives both with the same changes).

use std::collections::{HashMap, HashSet, VecDeque};

use rbx_model::{sym, Change, DataModel, NodeId, Subscriber, Sym, Value};

use crate::encode::{prepare_payload, Record};
use crate::prepare::CLIENT_SERVICES;
use crate::world::{instance_batch, live_items, WireIds, World};

fn env_num(key: &str, fallback: f64) -> f64 {
    std::env::var(key).ok().and_then(|v| v.parse().ok()).unwrap_or(fallback)
}

/// Delay of a flush after a change (FLUSH_MS).
pub const FLUSH_MS: u64 = 33;
const WORK_PER_TICK: usize = 4000;
/// A flush also stops after this many milliseconds of work (WORK_BUDGET_MS; 0 = no limit): the rest follows in the next tick. A
/// flush of 4000 instances (a map cloned, a player joining) took 90 to 190 ms in one go, and the server's thread, which also reads
/// everyone's movement and relays it, did nothing else meanwhile: other players' characters kept drifting on their last velocity.
/// A flush also stops once its new records come to this many bytes (LIVE_FLUSH_BYTES; 0 = no limit). A join's catch-up of
/// GOATED's maps and morphs (unions, meshes: 1.5 to 5.5 MB a flush) spent as long again compressing as syncing, 20 to 50 ms a tick.
fn flush_bytes() -> Option<usize> {
    static BYTES: std::sync::OnceLock<Option<usize>> = std::sync::OnceLock::new();
    *BYTES.get_or_init(|| {
        let n = std::env::var("LIVE_FLUSH_BYTES").ok().and_then(|v| v.trim().parse::<usize>().ok()).unwrap_or(512 * 1024);
        (n > 0).then_some(n)
    })
}

fn work_budget() -> Option<std::time::Duration> {
    static BUDGET: std::sync::OnceLock<Option<std::time::Duration>> = std::sync::OnceLock::new();
    *BUDGET.get_or_init(|| {
        let ms = std::env::var("WORK_BUDGET_MS").ok().and_then(|v| v.trim().parse::<u64>().ok()).unwrap_or(8);
        (ms > 0).then(|| std::time::Duration::from_millis(ms))
    })
}
const MAX_BACKLOG: usize = 1 << 20;

/// An insertion-ordered set (a JavaScript Set).
#[derive(Clone, Debug)]
pub struct OrderedSet<T: std::hash::Hash + Eq + Clone> {
    list: Vec<T>,
    set: HashSet<T>,
}

impl<T: std::hash::Hash + Eq + Clone> Default for OrderedSet<T> {
    fn default() -> Self {
        OrderedSet { list: Vec::new(), set: HashSet::new() }
    }
}

impl<T: std::hash::Hash + Eq + Clone> OrderedSet<T> {
    pub fn add(&mut self, v: T) {
        if self.set.insert(v.clone()) {
            self.list.push(v);
        }
    }
    pub fn delete(&mut self, v: &T) -> bool {
        if self.set.remove(v) {
            self.list.retain(|x| x != v);
            true
        } else {
            false
        }
    }
    pub fn has(&self, v: &T) -> bool {
        self.set.contains(v)
    }
    pub fn len(&self) -> usize {
        self.list.len()
    }
    pub fn is_empty(&self) -> bool {
        self.list.is_empty()
    }
    pub fn take(&mut self) -> Vec<T> {
        self.set.clear();
        std::mem::take(&mut self.list)
    }
    pub fn iter(&self) -> impl Iterator<Item = &T> {
        self.list.iter()
    }
}

/// Records every session of a server can reuse (`live.records`): node ->
/// (rev, parent id, light, record).
#[derive(Default)]
pub struct RecordCache {
    entries: HashMap<NodeId, (u32, u32, bool, std::rc::Rc<Record>)>,
}

/// One copy of each different record for the whole process: servers of a
/// place (K.9) encode the same instances to the same bytes, and each
/// server's cache holds the record GOATED(ECH) has 56,000 of (60 MB). Keyed
/// by a hash of the bytes, checked byte for byte; dead entries are dropped
/// as the table grows.
fn intern(record: Record) -> std::rc::Rc<Record> {
    use std::hash::{Hash, Hasher};
    use std::rc::{Rc, Weak};
    thread_local! {
        static TABLE: std::cell::RefCell<(HashMap<u64, Vec<Weak<Record>>>, usize)> = std::cell::RefCell::new((HashMap::new(), 0));
    }
    let mut h = std::collections::hash_map::DefaultHasher::new();
    record.bytes.hash(&mut h);
    for s in &record.shared {
        s.key.hash(&mut h);
    }
    let key = h.finish();
    TABLE.with(|t| {
        let mut t = t.borrow_mut();
        let (table, inserts) = &mut *t;
        let same = |r: &Record| r.bytes == record.bytes && r.shared.len() == record.shared.len() && r.shared.iter().zip(&record.shared).all(|(a, b)| a.key == b.key && a.payload == b.payload);
        if let Some(found) = table.get(&key).and_then(|v| v.iter().filter_map(Weak::upgrade).find(|r| same(r))) {
            return found;
        }
        let rc = Rc::new(record);
        table.entry(key).or_default().push(Rc::downgrade(&rc));
        *inserts += 1;
        if *inserts % 65536 == 0 {
            table.retain(|_, v| {
                v.retain(|w| w.strong_count() > 0);
                !v.is_empty()
            });
        }
        rc
    })
}

impl RecordCache {
    fn get(&self, model: &DataModel, n: NodeId, parent: u32, light: bool) -> Option<Record> {
        let (rev, p, l, r) = self.entries.get(&n)?;
        (*rev == model.rev(n) && *p == parent && *l == light).then(|| (**r).clone())
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// MEMORY_REPORT: how many of its records (and their bytes) another
    /// server of this process already has byte for byte (a measurement).
    pub fn shared_with_earlier(&self) -> (usize, usize) {
        use std::hash::{Hash, Hasher};
        thread_local! { static SEEN: std::cell::RefCell<HashSet<u64>> = std::cell::RefCell::new(HashSet::new()); }
        let mut mine = Vec::with_capacity(self.entries.len());
        for (_, _, _, r) in self.entries.values() {
            let mut h = std::collections::hash_map::DefaultHasher::new();
            r.bytes.hash(&mut h);
            r.shared.len().hash(&mut h);
            mine.push((h.finish(), r.bytes.len()));
        }
        SEEN.with(|seen| {
            let mut seen = seen.borrow_mut();
            let (mut n, mut b) = (0, 0);
            for (h, len) in &mine {
                if seen.contains(h) {
                    n += 1;
                    b += len;
                }
            }
            seen.extend(mine.iter().map(|(h, _)| *h));
            (n, b)
        })
    }

    /// Bytes its records hold with their bookkeeping (MEMORY_REPORT).
    pub fn held_bytes(&self) -> usize {
        self.entries.values().map(|(_, _, _, r)| 48 + r.bytes.capacity() + r.shared.capacity() * std::mem::size_of::<crate::encode::Shared>()).sum()
    }

    /// Of [`RecordCache::held_bytes`], what only this server holds (records no other cache shares).
    pub fn own_bytes(&self) -> usize {
        self.entries.values().filter(|(_, _, _, r)| std::rc::Rc::strong_count(r) == 1).map(|(_, _, _, r)| 48 + r.bytes.capacity()).sum()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Bytes of the records kept.
    pub fn bytes(&self) -> usize {
        self.entries.values().map(|(_, _, _, r)| r.bytes.len()).sum()
    }
}

/// What live replication needs from its server.
pub struct Ctx<'a> {
    pub world: &'a World,
    pub model: &'a DataModel,
    pub ids: &'a mut WireIds,
    pub cache: &'a mut RecordCache,
}

/// The player's own Player and character, and whether it simulates the loose parts.
#[derive(Clone, Copy, Debug, Default)]
pub struct Own {
    pub character: Option<NodeId>,
    pub player: Option<NodeId>,
    pub owns_loose: bool,
}

/// Counts (`stats`).
#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
    pub created: u64,
    pub moved: u64,
    pub removed: u64,
    pub properties: u64,
    pub terrain_chunks: u64,
}

/// What `sync` puts in a flush's list: a record, or a group kept whole (a new client script and its subtree).
enum Entry {
    One(Record),
    Group(Vec<Entry>),
}

/// What a phone's connection gets of the maps (Workspace.ServerMaps / RoomMaps, `crate::world::map_root_of`):
/// only the clusters (`crate::world::map_clusters`) within NEAR_RADIUS studs of its character,
/// sent as it comes near them and taken away once it is NEAR_RADIUS + NEAR_KEEP away. NEAR_RADIUS=0: everything.
struct Near {
    radius: f64,
    keep: f64,
    /// Each map's clusters ([x, z, r]), worked out the first time something of the map is sent.
    maps: HashMap<NodeId, HashMap<NodeId, [f64; 4]>>,
    wanted: HashSet<NodeId>,
    /// Where the character was at the last look (None: not known yet, everything wanted).
    at: Option<[f64; 3]>,
    /// Before there is a character: a spawn point, or the place's saved camera.
    fallback: Option<[f64; 3]>,
    next_look: u64,
    /// Maps something was added to or taken from directly: their clusters are worked out again.
    stale: HashSet<NodeId>,
    /// Clusters that came near or went away since the last flush (synced again: sent or taken away).
    changed: Vec<NodeId>,
    /// The character seen last, and since when (a new character's position is used once it settled:
    /// GOATED(ECH) spawns it at the origin, then teleports it to the beach).
    character: Option<NodeId>,
    character_since: u64,
    /// Clusters that went out of range, and since when: taken away after NEAR_DROP_MS still out of range
    /// (a teleport there and back, or GOATED(ECH)'s intro moving the character, takes nothing away).
    leaving: HashMap<NodeId, u64>,
    drop_ms: u64,
    now: u64,
}

const NEAR_LOOK_MS: u64 = 250;

fn dist(a: &[f64; 3], b: &[f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}
const NEAR_SETTLE_MS: u64 = 2000;
/// How far the character goes before the clusters are looked at again.
const NEAR_STEP: f64 = 16.0;

impl Near {
    fn new(model: &DataModel) -> Option<Near> {
        let radius = env_num("NEAR_RADIUS", 130.0);
        if radius <= 0.0 {
            return None;
        }
        Some(Near {
            radius,
            keep: env_num("NEAR_KEEP", 80.0),
            maps: HashMap::new(),
            wanted: HashSet::new(),
            at: None,
            fallback: Self::fallback(model),
            next_look: 0,
            stale: HashSet::new(),
            changed: Vec::new(),
            character: None,
            character_since: 0,
            leaving: HashMap::new(),
            drop_ms: env_num("NEAR_DROP_MS", 3000.0) as u64,
            now: 0,
        })
    }

    /// A SpawnLocation in Workspace (outside the maps), else Workspace's saved camera.
    fn fallback(model: &DataModel) -> Option<[f64; 3]> {
        let ws = model.children(NodeId::ROOT).find(|&s| model.is_class(s, "Workspace"))?;
        let pos = |n: NodeId| match model.get(n, sym("CFrame")) {
            Some(Value::CFrame(c)) if c[0].is_finite() && c[1].is_finite() && c[2].is_finite() => Some([c[0], c[1], c[2]]),
            _ => None,
        };
        let mut stack: Vec<NodeId> = model.child_list(ws);
        let mut camera = None;
        while let Some(n) = stack.pop() {
            if model.is_class(n, "SpawnLocation") {
                if let Some(p) = pos(n) {
                    return Some(p);
                }
            }
            if camera.is_none() && model.is_class(n, "Camera") {
                camera = pos(n);
            }
            if MAP_FOLDERS_SKIP.iter().any(|f| model.name(n).is(f)) || model.is_class(n, "Terrain") {
                continue;
            }
            stack.extend(model.child_list(n));
        }
        camera
    }

    /// The character's position (its HumanoidRootPart, else Torso).
    fn character_at(model: &DataModel, own: &Own) -> Option<[f64; 3]> {
        let c = own.character?;
        let root = model.children(c).find(|&k| model.name(k).is("HumanoidRootPart")).or_else(|| model.children(c).find(|&k| model.name(k).is("Torso")))?;
        match model.get(root, sym("CFrame")) {
            Some(Value::CFrame(f)) if f[0].is_finite() && f[1].is_finite() && f[2].is_finite() => Some([f[0], f[1], f[2]]),
            _ => None,
        }
    }

    fn wants(&self, cluster: &[f64; 4], was: bool) -> bool {
        let Some(at) = self.at else { return true };
        let d = dist(&[cluster[0], cluster[1], cluster[2]], &at) - cluster[3];
        d < if was { self.radius + self.keep } else { self.radius }
    }

    /// Works out a map's clusters (again); those whose state changed go in `changed`.
    fn build(&mut self, model: &DataModel, root: NodeId) {
        let clusters = crate::world::map_clusters(model, root, env_num("NEAR_CLUSTER_COUNT", 300.0) as usize, env_num("NEAR_CLUSTER_STUDS", 80.0));
        self.maps.insert(root, clusters);
        let changed = self.look(root);
        self.changed.extend(changed);
    }

    /// Looks at a map's clusters again; those that came near or were out of range NEAR_DROP_MS are returned.
    fn look(&mut self, root: NodeId) -> Vec<NodeId> {
        let mut changed = Vec::new();
        let Some(clusters) = self.maps.get(&root) else { return changed };
        let mut flips = Vec::new();
        for (&c, b) in clusters {
            let was = self.wanted.contains(&c);
            let wants = self.wants(b, was);
            if wants {
                self.leaving.remove(&c);
                if !was {
                    flips.push((c, true));
                }
            } else if was {
                let since = *self.leaving.entry(c).or_insert(self.now);
                if self.now >= since + self.drop_ms {
                    self.leaving.remove(&c);
                    flips.push((c, false));
                }
            }
        }
        for (c, now) in flips {
            if now {
                self.wanted.insert(c);
            } else {
                self.wanted.remove(&c);
            }
            changed.push(c);
        }
        changed
    }

    /// The cluster `n` is in (or is) under the map `root`, after working out the map's clusters if needed.
    fn cluster_of(&mut self, model: &DataModel, root: NodeId, n: NodeId) -> Option<NodeId> {
        if !self.maps.contains_key(&root) || self.stale.remove(&root) {
            self.build(model, root);
        }
        let clusters = &self.maps[&root];
        let mut x = n;
        loop {
            if clusters.contains_key(&x) {
                return Some(x);
            }
            if x == root {
                return None;
            }
            x = model.parent(x)?;
        }
    }
}

/// Folders not searched for a spawn point (the maps).
const MAP_FOLDERS_SKIP: [&str; 2] = crate::world::MAP_FOLDERS;

/// Live replication to one session (see the module docs).
pub struct Live {
    /// The catch-up walk of a newly attached client (`reconcile`), done a slice per flush.
    walk: Option<Box<Walk>>,
    /// A phone's connection: nothing under ReplicatedStorage.Maps / .Morphs goes to it (`crate::world::lite_skipped`).
    lite: bool,
    /// A phone's connection: the maps' parts near its character only.
    near: Option<Near>,
    /// A phone's connection: where what it has but should not see now goes (a far map cluster, a room its player
    /// left): a Folder with no parent ("__Far", this session's own node, sent once). Out of Workspace it is not drawn
    /// or simulated; when it is wanted again it moves back. (Destroying it, item 0x75, and later sending the same ids
    /// again left many of them missing on the client.) Something destroyed on the server is still removed.
    holder: Option<NodeId>,
    holder_sent: bool,
    parked: HashSet<NodeId>,
    sub: Option<Subscriber>,
    client_parent: HashMap<u32, u32>,
    dirty: OrderedSet<NodeId>,
    props: OrderedSet<(NodeId, Sym)>,
    attrs: OrderedSet<(NodeId, String)>,
    terrain_dirty: OrderedSet<[i32; 3]>,
    terrain_node: Option<NodeId>,
    work: VecDeque<NodeId>,
    queued: HashSet<NodeId>,
    held: OrderedSet<NodeId>,
    releasing: HashSet<NodeId>,
    /// Nodes being sent ahead because a new record refers to them (a guard against loops).
    referenced: HashSet<NodeId>,
    enable_after: Vec<NodeId>,
    awaiting_key: OrderedSet<NodeId>,
    removals: Vec<u32>,
    sent_hashes: HashSet<[u8; 16]>,
    queue: VecDeque<(Vec<u8>, usize)>,
    window_start: u64,
    debug_at: u64,
    count_keys: bool,
    key_counts: HashMap<String, u64>,
    stats_at: u64,
    stats_last: (u64, u64, u64, u64),
    window_records: usize,
    queued_records: usize,
    /// When the next flush is due (ms of the caller's clock).
    timer: Option<u64>,
    /// When the pump should try again.
    pumping: Option<u64>,
    attached_at: f64,
    burst: usize,
    /// `caughtUp()` is waiting (see [`Live::want_caught_up`]), and whether a
    /// pump has since left nothing to send.
    caught_up_wanted: bool,
    went_idle: bool,
    pub stats: Stats,
    rate: usize,
    batch: usize,
}

const PRIVATE_CONTAINERS: [&str; 2] = ["PlayerGui", "PlayerScripts"];

fn visible_service(class: &str) -> bool {
    CLIENT_SERVICES.contains(&class)
}

/// The catch-up walk (`Live::reconcile`) between flushes.
struct Walk {
    /// Visible services still to walk (the next last).
    services: Vec<NodeId>,
    service: Option<NodeId>,
    service_id: Option<u32>,
    /// Nodes still to visit, with whether they are in a Player's PlayerGui or PlayerScripts.
    stack: Vec<(NodeId, bool)>,
    visible: HashSet<NodeId>,
    /// Once the tree is done: the wire ids the client has, checked for ones no longer visible.
    known: Option<Vec<u32>>,
    known_at: usize,
}

impl Live {
    /// Attaches to a session (`attachLiveReplication`): what the client has
    /// (the initial data, its own character: `known`, the shared strings
    /// its join carried), then the catch-up (`reconcile`). `now` is the
    /// caller's clock in ms; `attached_at_ms` the wall clock (for released players).
    pub fn attach(model: &mut DataModel, world: &World, own_ids: &WireIds, known: &[(u32, u32)], known_hashes: &HashSet<[u8; 16]>, now: u64, attached_at_ms: f64) -> Live {
        Self::attach_as(model, world, own_ids, known, known_hashes, now, attached_at_ms, false)
    }

    /// `attach` for a phone's connection when `lite` (it got `World::lite_packets`).
    #[allow(clippy::too_many_arguments)]
    pub fn attach_as(model: &mut DataModel, world: &World, own_ids: &WireIds, known: &[(u32, u32)], known_hashes: &HashSet<[u8; 16]>, now: u64, attached_at_ms: f64, lite: bool) -> Live {
        let mut client_parent = if lite { world.lite_parents.clone() } else { world.initial_parents.clone() };
        for &(id, parent) in known {
            client_parent.insert(id, parent);
        }
        let sub = model.subscribe();
        let near = if lite { Near::new(model) } else { None };
        let holder = lite.then(|| model.synthesize("Folder", vec![("Name", Value::str("__Far"))], None));
        let mut live = Live {
            walk: None,
            lite,
            near,
            holder,
            holder_sent: false,
            parked: HashSet::new(),
            sub: Some(sub),
            client_parent,
            dirty: OrderedSet::default(),
            props: OrderedSet::default(),
            attrs: OrderedSet::default(),
            terrain_dirty: OrderedSet::default(),
            terrain_node: None,
            work: VecDeque::new(),
            queued: HashSet::new(),
            held: OrderedSet::default(),
            releasing: HashSet::new(),
            referenced: HashSet::new(),
            enable_after: Vec::new(),
            awaiting_key: OrderedSet::default(),
            removals: Vec::new(),
            sent_hashes: known_hashes.clone(),
            queue: VecDeque::new(),
            window_start: now,
            debug_at: 0,
            count_keys: std::env::var_os("LIVE_STATS").is_some(),
            key_counts: HashMap::new(),
            stats_at: 0,
            stats_last: (0, 0, 0, 0),
            window_records: 0,
            queued_records: 0,
            timer: None,
            caught_up_wanted: false,
            went_idle: false,
            pumping: None,
            attached_at: attached_at_ms,
            burst: 0,
            stats: Stats::default(),
            rate: env_num("LIVE_RECORDS_PER_SECOND", 100000.0) as usize,
            batch: env_num("LIVE_BATCH", 256.0) as usize,
        };
        live.reconcile(model, world, own_ids, now);
        live
    }

    /// A phone's connection with Low detail on: map parts come within `radius` studs instead of NEAR_RADIUS.
    pub fn set_near_radius(&mut self, radius: f64) {
        if let Some(near) = self.near.as_mut() {
            if radius > 0.0 && radius < near.radius {
                near.radius = radius;
            }
        }
    }

    /// Whether this is a phone's connection (`attach_as` with `lite`).
    pub fn is_lite(&self) -> bool {
        self.lite
    }

    /// Stops following the model (`close`).
    pub fn close(&mut self, model: &mut DataModel) {
        if let Some(h) = self.holder.take() {
            model.destroy(h);
        }
        if let Some(s) = self.sub.take() {
            model.unsubscribe(s);
        }
        self.queue.clear();
        self.work.clear();
        self.queued.clear();
        self.timer = None;
        self.pumping = None;
    }

    /// Instances the client knows.
    pub fn known_count(&self) -> usize {
        self.client_parent.len()
    }

    /// Records waiting to be sent (`pending`).
    pub fn pending(&self) -> usize {
        self.queued_records + self.work.len() + self.held.len()
    }

    /// Whether everything changed so far has been sent, and no flush is due.
    pub fn idle(&self) -> bool {
        self.walk.is_none() && self.timer.is_none() && self.queue.is_empty() && self.work.is_empty() && self.held.is_empty() && self.awaiting_key.is_empty() && self.dirty.is_empty() && self.terrain_dirty.is_empty()
    }

    /// `caughtUp()` starts waiting: from now on [`Live::caught_up`] is true
    /// once a pump leaves nothing to send (or at once if nothing waits).
    pub fn want_caught_up(&mut self) {
        self.caught_up_wanted = true;
    }

    /// Whether the client has caught up since [`Live::want_caught_up`], as
    /// Node.js resolves `caughtUp()`: everything idle now, or a pump since
    /// then that left the queue, the work, the held and awaited instances
    /// and the dirty sets empty, even with a flush already scheduled by a
    /// newer change (a script that changes something every frame never lets
    /// the timer be clear: OHIO's join completed seconds late without this).
    pub fn caught_up(&self) -> bool {
        self.caught_up_wanted && (self.went_idle || self.idle())
    }

    /// When the caller should call [`Live::tick`] next (None: on the next change).
    pub fn next_due(&self) -> Option<u64> {
        match (self.timer, self.pumping) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }

    fn schedule(&mut self, now: u64) {
        if self.timer.is_none() {
            self.timer = Some(now + FLUSH_MS);
        }
    }

    // ---- the tree's view from this client ----------------------------------------

    fn service_of(model: &DataModel, n: NodeId) -> Option<Sym> {
        model.top_service(n).map(|s| model.class_name(s))
    }

    fn others_only(model: &DataModel, n: NodeId, own: &Own) -> bool {
        let mut p = Some(n);
        while let Some(x) = p {
            let parent = model.parent(x);
            let Some(parent) = parent else { break };
            if x == NodeId::ROOT {
                break;
            }
            if PRIVATE_CONTAINERS.contains(&model.class_name(x).as_str()) && model.is_class(parent, "Player") {
                return Some(parent) != own.player;
            }
            p = Some(parent);
        }
        false
    }

    fn is_visible(model: &DataModel, n: NodeId, own: &Own) -> bool {
        Self::service_of(model, n).is_some_and(|s| visible_service(&s)) && !Self::others_only(model, n, own)
    }

    fn is_mine(model: &DataModel, n: NodeId, own: &Own) -> bool {
        let Some(mine) = own.character else { return false };
        let mut p = Some(n);
        while let Some(x) = p {
            if x == mine {
                return true;
            }
            p = model.parent(x);
        }
        false
    }

    /// A part of some character (an ancestor below the DataModel has a Humanoid).
    fn in_character(model: &DataModel, n: NodeId) -> bool {
        let mut p = model.parent(n);
        while let Some(x) = p {
            if x == NodeId::ROOT {
                break;
            }
            if model.children(x).any(|c| model.is_class(c, "Humanoid")) {
                return true;
            }
            p = model.parent(x);
        }
        false
    }

    /// The nodes this node's properties refer to (Part0, Part1, ...) that
    /// clients see: a record must not go out before them, or the reference
    /// reaches the client empty (it is written as the referent's wire id).
    fn visible_refs(model: &DataModel, n: NodeId, own: &Own) -> Vec<NodeId> {
        model
            .props(n)
            .into_iter()
            .filter_map(|(_, v)| match v {
                Value::Ref(t) if t != n && model.exists(t) && model.parent(t).is_some() && Self::is_visible(model, t, own) => Some(t),
                _ => None,
            })
            .collect()
    }

    /// Whether every visible node this node refers to has a wire id (its record can be cached).
    fn refs_ready(ctx: &Ctx, n: NodeId) -> bool {
        Self::visible_refs(ctx.model, n, &Own::default()).into_iter().all(|t| ctx.world.wire_id(ctx.ids, t).is_some())
    }

    /// `wireValue`: references stay nodes; Color3uint8 as 0..255.
    fn wire(key: Sym, value: Value) -> Value {
        if key == "Color3uint8" {
            if let Some(n) = value.numbers() {
                if n.iter().all(|&c| c <= 1.0) {
                    let v: Vec<f64> = n.iter().map(|c| rbx_net::js::round(c * 255.0)).collect();
                    return match value {
                        Value::Color3(_) | Value::Vector3(_) if v.len() == 3 => Value::Vector3([v[0], v[1], v[2]]),
                        Value::Vector2(_) | Value::UDim(_) => Value::Vector2([v[0], v[1]]),
                        _ => value,
                    };
                }
            }
        }
        value
    }

    /// The node's values as sent (`encodeAndCache`'s copy, or `refresh` with the NetworkOwner rule).
    fn wire_props(model: &DataModel, n: NodeId, own: Option<&Own>) -> Vec<(Sym, Value)> {
        let mut out: Vec<(Sym, Value)> = model
            .props(n)
            .into_iter()
            .map(|(k, v)| {
                if let Some(own) = own {
                    if k == "NetworkOwnerV3" && v.to_js_number() == crate::world::client_peer() && !Self::is_mine(model, n, own) && !(own.owns_loose && !Self::in_character(model, n)) {
                        return (k, Value::Number(1.0));
                    }
                }
                let w = Self::wire(k, v);
                (k, w)
            })
            .collect();
        // AttributesReplicate from the node's attributes (setAttributes), or none.
        let ar = sym("AttributesReplicate");
        out.retain(|(k, _)| *k != ar);
        if model.has_attributes(n) {
            if let Some(blob) = crate::attributes::encode_all(&model.raw_attributes(n)) {
                out.push((ar, Value::Bytes(blob.into())));
            }
        }
        out
    }

    fn record(ctx: &mut Ctx, n: NodeId, props: &[(Sym, Value)], parent: u32, light: bool) -> Option<Record> {
        ctx.world.instance_record(ctx.model, ctx.ids, n, props, parent, light)
    }

    /// `cacheable`: not client-owned, and in Workspace not an unanchored part.
    fn cacheable(model: &DataModel, n: NodeId, service: &str) -> bool {
        model.get(n, sym("NetworkOwnerV3")).map_or(f64::NAN, |v| v.to_js_number()) != crate::world::client_peer()
            && (service != "Workspace" || !model.has(n, sym("CFrame")) || model.get(n, sym("Anchored")) == Some(Value::Bool(true)) || model.is_class(n, "Attachment"))
    }

    fn encode_and_cache(ctx: &mut Ctx, n: NodeId, parent: u32, light: bool) -> Option<Record> {
        let props = Self::wire_props(ctx.model, n, None);
        let record = Self::record(ctx, n, &props, parent, light)?;
        // A record with a reference written empty is not kept for later joins.
        if Self::refs_ready(ctx, n) {
            ctx.cache.entries.insert(n, (ctx.model.rev(n), parent, light, intern(record.clone())));
        }
        Some(record)
    }

    fn runs_on_client(model: &DataModel, n: NodeId) -> bool {
        model.is_class(n, "LocalScript") || (model.is_class(n, "Script") && model.get(n, sym("RunContext")).is_some_and(|v| v.to_js_number() == 2.0))
    }

    /// A client script whose content key is not ready (`needsKey`).
    fn needs_key(model: &DataModel, n: NodeId) -> bool {
        let class = model.class_name(n);
        if !matches!(class.as_str(), "LocalScript" | "ModuleScript" | "Script") || !crate::scripts::is_client_script(&class, model.get(n, sym("RunContext")).as_ref()) || !crate::scripts::compiled_mode() {
            return false;
        }
        let source = crate::scripts::source_bytes(model.get(n, sym("Source")).as_ref());
        match crate::scripts::payload_for_source(&source, "") {
            None => false,
            Some(p) => !crate::encode::is_prepared(&crate::hash::shared_key(&p)),
        }
    }

    fn prepare_key(model: &DataModel, n: NodeId) {
        let source = crate::scripts::source_bytes(model.get(n, sym("Source")).as_ref());
        if let Some(p) = crate::scripts::payload_for_source(&source, "") {
            prepare_payload(&p);
        }
    }

    fn queue_work(&mut self, n: NodeId) {
        if self.queued.insert(n) {
            self.work.push_back(n);
        }
    }

    /// `sync(node, records, inline)`: one node (and, when it newly appears,
    /// its subtree) in line with the model. `records` is the flush's list, or
    /// the group of a new client script (inline: its subtree goes with it).
    fn sync(&mut self, ctx: &mut Ctx, own: &Own, n: NodeId, records: &mut Vec<Entry>, inline: bool) {
        let model = ctx.model;
        if n == NodeId::ROOT || model.parent(n) == Some(NodeId::ROOT) {
            return;
        }
        if model.is_server_only(n) {
            return;
        }
        // A phone's connection does not get the template folders' contents (the node and its subtree stay unknown to it).
        if self.lite && crate::world::lite_skipped(model, n) {
            return;
        }
        // (Rooms used to go only to the phones of their members; every connection gets every room now.)
        let mut unparked = false;
        // Nor a map's parts far from its character: a cluster goes when it comes near, and one the client has is
        // parked in the holder when it is out of range (`Near`).
        let mut far = None;
        if let Some(near) = self.near.as_mut() {
            if let Some(root) = crate::world::map_root_of(model, n) {
                if let Some(cluster) = near.cluster_of(model, root, n) {
                    if !near.wanted.contains(&cluster) {
                        far = Some(cluster);
                    } else if n == cluster && self.parked.remove(&cluster) {
                        unparked = true;
                    }
                }
            }
        }
        if let Some(cluster) = far {
            self.park(ctx, own, cluster, records);
            return;
        }
        let id = ctx.world.wire_id(ctx.ids, n);
        if Self::is_visible(model, n, own) {
            let parent = model.parent(n).unwrap();
            let root_id = if model.parent(parent) == Some(NodeId::ROOT) { ctx.world.root_id(model.class_name(parent).as_str()) } else { None };
            let parent_id = match root_id {
                Some(p) => Some(p),
                None => {
                    self.sync(ctx, own, parent, records, false);
                    ctx.world.wire_id(ctx.ids, parent)
                }
            };
            let Some(parent_id) = parent_id.filter(|&p| p != 0) else { return };
            let known = id.is_some_and(|i| self.client_parent.contains_key(&i));
            if known && self.client_parent.get(&id.unwrap()) == Some(&parent_id) {
                return;
            }
            // A client script made after startup goes once its content key is ready.
            if !known && Self::needs_key(model, n) {
                self.awaiting_key.add(n);
                return;
            }
            let runs = Self::runs_on_client(model, n);
            if !known && !inline && runs && !self.releasing.contains(&n) && (!self.work.is_empty() || !self.awaiting_key.is_empty() || self.walk.is_some()) {
                self.held.add(n);
                return;
            }
            self.releasing.remove(&n);
            // What it refers to goes first (a morph's welds refer to parts next to them).
            if !known {
                for t in Self::visible_refs(model, n, own) {
                    let sent = ctx.world.wire_id(ctx.ids, t).is_some_and(|i| self.client_parent.contains_key(&i));
                    if !sent && self.referenced.insert(t) {
                        self.sync(ctx, own, t, records, false);
                        self.referenced.remove(&t);
                    }
                }
            }
            let whole = !known && !inline && runs;
            let service = Self::service_of(model, n).map(|s| s.as_str()).unwrap_or("");
            let light = service != "Workspace";
            let record = if whole && model.child_count(n) > 0 && !model.get(n, sym("Disabled")).is_some_and(|v| v.truthy()) {
                // The client runs a LocalScript the moment its record arrives: it
                // goes disabled, and is enabled once its subtree is there.
                let mut props = Self::wire_props(model, n, Some(own));
                let disabled = sym("Disabled");
                match props.iter_mut().find(|(k, _)| *k == disabled) {
                    Some(p) => p.1 = Value::Bool(true),
                    None => props.push((disabled, Value::Bool(true))),
                }
                let r = Self::record(ctx, n, &props, parent_id, light);
                if r.is_some() {
                    self.enable_after.push(n);
                }
                r
            } else if Self::cacheable(model, n, service) {
                match ctx.cache.get(model, n, parent_id, light) {
                    Some(r) => Some(r),
                    None => Self::encode_and_cache(ctx, n, parent_id, light),
                }
            } else {
                let props = Self::wire_props(model, n, Some(own));
                Self::record(ctx, n, &props, parent_id, light)
            };
            let Some(record) = record else { return };
            let id = ctx.world.wire_id(ctx.ids, n).unwrap();
            let mut group: Option<Vec<Entry>> = whole.then(|| vec![Entry::One(record.clone())]);
            if group.is_none() {
                records.push(Entry::One(record));
            }
            self.client_parent.insert(id, parent_id);
            if known {
                self.stats.moved += 1;
                // Back from the holder: what changed under it meanwhile (added, moved) goes now.
                if unparked {
                    for d in model.descendants(n) {
                        if d != n {
                            self.queue_work(d);
                        }
                    }
                }
            } else {
                self.stats.created += 1;
                let kids = model.child_list(n);
                if let Some(g) = group.as_mut() {
                    for c in kids {
                        self.sync(ctx, own, c, g, true);
                    }
                } else if inline {
                    for c in kids {
                        self.sync(ctx, own, c, records, true);
                    }
                } else {
                    for c in kids {
                        self.queue_work(c);
                    }
                }
            }
            if let Some(g) = group {
                records.push(Entry::Group(g));
            }
        } else if model.released(n) != 0.0 && model.released(n) < self.attached_at {
            // A leaving player's Player and character, released before this
            // session joined: the ids belong to whoever adopts them next.
        } else if let Some(id) = id.filter(|i| self.client_parent.contains_key(i)) {
            self.removals.push(id);
            self.forget(ctx, n);
            self.stats.removed += 1;
        }
    }

    /// Moves `n` (which the client has) into the holder (see `holder`), the holder first if it is not there yet.
    fn park(&mut self, ctx: &mut Ctx, own: &Own, n: NodeId, records: &mut Vec<Entry>) {
        let model = ctx.model;
        let Some(holder) = self.holder else { return };
        let Some(id) = ctx.world.wire_id(ctx.ids, n).filter(|i| self.client_parent.contains_key(i)) else { return };
        if self.parked.contains(&n) {
            return;
        }
        if !self.holder_sent {
            let props = Self::wire_props(model, holder, Some(own));
            let Some(r) = Self::record(ctx, holder, &props, 0, true) else { return };
            records.push(Entry::One(r));
            self.holder_sent = true;
        }
        let Some(hid) = ctx.world.wire_id(ctx.ids, holder) else { return };
        let props = Self::wire_props(model, n, Some(own));
        if let Some(r) = Self::record(ctx, n, &props, hid, false) {
            records.push(Entry::One(r));
            self.client_parent.insert(id, hid);
            self.parked.insert(n);
            self.stats.moved += 1;
        }
    }

    fn forget(&mut self, ctx: &Ctx, n: NodeId) {
        if let Some(id) = ctx.world.wire_id(ctx.ids, n) {
            self.client_parent.remove(&id);
        }
        for c in ctx.model.child_list(n) {
            self.forget(ctx, c);
        }
    }

    // ---- changes -------------------------------------------------------------------

    /// The model's changes since the last call (Node.js hears them as they happen: `onChange`).
    pub fn take_changes(&mut self, model: &mut DataModel, now: u64) {
        let Some(sub) = self.sub else { return };
        for change in model.take_changes(sub) {
            match change {
                Change::Parent { node, .. } => {
                    // Something added to or taken from a map itself: its clusters are worked out again.
                    if let Some(near) = self.near.as_mut() {
                        if let Some(root) = crate::world::map_root_of(model, node) {
                            if root == node || model.parent(node) == Some(root) {
                                near.stale.insert(root);
                            }
                        }
                    }
                    self.dirty.add(node)
                }
                Change::Attr { node, name } => self.attrs.add((node, name)),
                Change::Terrain { node, keys } => {
                    // Only Workspace's own Terrain is on clients.
                    let parent = model.parent(node);
                    if !parent.is_some_and(|p| model.is_class(p, "Workspace") && model.parent(p) == Some(NodeId::ROOT)) {
                        continue;
                    }
                    self.terrain_node = Some(node);
                    for k in keys {
                        self.terrain_dirty.add(k);
                    }
                }
                Change::Prop { node, key } => {
                    self.props.add((node, key));
                    // Tags travel as shared strings: their key is prepared first.
                    if key == "Tags" {
                        if let Some(Value::Str(t)) = model.get(node, key) {
                            prepare_payload(&t.js_utf8());
                        }
                    }
                }
                Change::New(_) => continue,
            }
            self.schedule(now);
        }
    }

    /// `reconcile`: catch up with everything changed before this client joined.
    /// The catch-up (`reconcile`): what the client lacks or has under another parent goes dirty. It walks every
    /// instance the client could see (a GOATED server: 120 000, 50 to 100 ms in one go, which held up everyone's
    /// movement at each join), so it is done in slices at the start of each flush (`walk_some`).
    fn reconcile(&mut self, model: &mut DataModel, _world: &World, _ids: &WireIds, now: u64) {
        let mut services: Vec<NodeId> = model.children(NodeId::ROOT).filter(|&s| visible_service(&model.class_name(s))).collect();
        services.reverse();
        let visible = HashSet::with_capacity(self.client_parent.len() + 1024);
        self.walk = Some(Box::new(Walk { services, service: None, service_id: None, stack: Vec::new(), visible, known: None, known_at: 0 }));
        self.schedule(now);
    }

    /// Goes on with the catch-up walk until it is over or `budget` is spent (None: to the end).
    fn walk_some(&mut self, model: &DataModel, world: &World, ids: &WireIds, budget: Option<std::time::Duration>) {
        let Some(mut w) = self.walk.take() else { return };
        let started = std::time::Instant::now();
        let mut steps = 0usize;
        let over = |steps: &mut usize| {
            *steps += 1;
            *steps % 256 == 0 && budget.is_some_and(|b| started.elapsed() >= b)
        };
        // Every node the client sees (`is_visible` with no player of its own: under a visible service, not in a
        // Player's PlayerGui or PlayerScripts), worked out on the way down instead of a walk up from each node.
        while w.known.is_none() {
            let Some((n, private_above)) = w.stack.pop() else {
                match w.services.pop() {
                    Some(s) => {
                        if model.exists(s) {
                            w.service = Some(s);
                            w.service_id = world.root_id(model.class_name(s).as_str());
                            let at = w.stack.len();
                            w.stack.extend(model.children(s).map(|c| (c, false)));
                            w.stack[at..].reverse();
                        }
                        continue;
                    }
                    None => {
                        // Nodes the client has that are no longer visible (Node.js walks
                        // clientParent in insertion order: the initial data's, id order).
                        let mut known: Vec<u32> = self.client_parent.keys().copied().collect();
                        known.sort_unstable();
                        w.known = Some(known);
                        break;
                    }
                }
            };
            if !model.exists(n) {
                continue; // (destroyed since it was put on the stack)
            }
            let parent = model.parent(n);
            let private = private_above || (PRIVATE_CONTAINERS.contains(&model.class_name(n).as_str()) && parent.is_some_and(|p| model.is_class(p, "Player")));
            if !private {
                w.visible.insert(n);
            }
            let id = world.wire_id(ids, n);
            let client_has = id.and_then(|i| self.client_parent.get(&i).copied());
            // A node the client has under the same parent needs no sync (`sync` returns at once for it): only its
            // changed properties go. A phone's connection syncs everything (clusters far away get parked).
            let in_place = !private
                && !self.lite
                && client_has.is_some_and(|cp| {
                    let parent_id = if parent.is_some() && parent == w.service { w.service_id } else { parent.and_then(|p| world.wire_id(ids, p)) };
                    parent_id == Some(cp)
                });
            if !in_place {
                self.dirty.add(n);
            }
            let changed = !model.changed_keys(n).is_empty() || !model.changed_attrs(n).is_empty();
            if changed && client_has.is_some() {
                for &k in model.changed_keys(n) {
                    self.props.add((n, k));
                }
                for a in model.changed_attrs(n) {
                    self.attrs.add((n, a.clone()));
                }
            }
            let at = w.stack.len();
            w.stack.extend(model.children(n).map(|c| (c, private)));
            w.stack[at..].reverse();
            if over(&mut steps) {
                self.walk = Some(w);
                return;
            }
        }
        let known = w.known.take().unwrap_or_default();
        while w.known_at < known.len() {
            let id = known[w.known_at];
            w.known_at += 1;
            if let Some(n) = world.node_of(ids, id) {
                // (A player's character not in the game yet is not in Node.js's DataModel either.)
                if model.exists(n) && !model.is_unadopted(n) && !w.visible.contains(&n) && !Self::is_visible(model, n, &Own::default()) {
                    self.dirty.add(n);
                }
            }
            if over(&mut steps) && w.known_at < known.len() {
                w.known = Some(known);
                self.walk = Some(w);
                return;
            }
        }
    }

    // ---- sending ---------------------------------------------------------------------

    /// Everything queued, unpaced (an RPC trace replay compares it with Node.js's).
    pub fn take_queued(&mut self) -> Vec<Vec<u8>> {
        self.queued_records = 0;
        self.queue.drain(..).map(|(p, _)| p).collect()
    }

    fn enqueue(&mut self, packet: Vec<u8>, records: usize) {
        self.queue.push_back((packet, records));
        self.queued_records += records;
    }

    /// Sends what the pace allows (`pump`): `send(packet)`; `backlog`: bytes waiting in the socket.
    pub fn pump(&mut self, now: u64, backlog: &dyn Fn() -> usize, send: &mut dyn FnMut(&[u8])) {
        self.pumping = None;
        while let Some((_, records)) = self.queue.front() {
            let records = *records;
            if now.saturating_sub(self.window_start) >= 1000 {
                self.window_start = now;
                self.window_records = 0;
            }
            if records > 0 && self.window_records + records > self.rate {
                break;
            }
            if backlog() > MAX_BACKLOG {
                break;
            }
            let (packet, _) = self.queue.pop_front().unwrap();
            self.queued_records -= records;
            self.window_records += records;
            send(&packet);
        }
        if !self.queue.is_empty() {
            if self.pumping.is_none() {
                self.pumping = Some(now + 25);
            }
        } else if self.caught_up_wanted && self.walk.is_none() && self.work.is_empty() && self.held.is_empty() && self.awaiting_key.is_empty() && self.dirty.is_empty() && self.terrain_dirty.is_empty() {
            self.went_idle = true;
        }
    }

    /// Runs what is due: changes taken in, a flush if its time has come, the
    /// pump. Call it after the model changed and at [`Live::next_due`].
    pub fn tick(&mut self, ctx: &mut Ctx, own: &Own, now: u64, backlog: &dyn Fn() -> usize, send: &mut dyn FnMut(&[u8])) {
        // LIVE_STATS=1: what this client was sent in the last 10 s (instances, property and attribute changes, the most changed).
        if self.count_keys && now >= self.stats_at {
            if self.stats_at > 0 {
                let s = &self.stats;
                let mut top: Vec<(&String, &u64)> = self.key_counts.iter().collect();
                top.sort_by(|a, b| b.1.cmp(a.1));
                let top: Vec<String> = top.iter().take(8).map(|(k, v)| format!("{k} {v}")).collect();
                eprintln!("[live-stats] 10 s: created {} moved {} removed {} properties {} | {}",
                    s.created - self.stats_last.0, s.moved - self.stats_last.1, s.removed - self.stats_last.2, s.properties - self.stats_last.3, top.join(", "));
            }
            self.stats_last = (self.stats.created, self.stats.moved, self.stats.removed, self.stats.properties);
            self.key_counts.clear();
            self.stats_at = now + 10000;
        }
        // LIVE_DEBUG=1: what is waiting for this client, every 5 s while anything is.
        if std::env::var_os("LIVE_DEBUG").is_some() && now >= self.debug_at {
            self.debug_at = now + 5000;
            if !self.work.is_empty() || !self.queue.is_empty() || !self.held.is_empty() {
                eprintln!("[live] work {} held {} awaiting key {} dirty {} queue {} packets / {} records, socket backlog {} B",
                    self.work.len(), self.held.len(), self.awaiting_key.len(), self.dirty.len(), self.queue.len(), self.queued_records, backlog());
            }
        }
        if self.near.as_ref().is_some_and(|n| now >= n.next_look) {
            self.look_near(ctx.model, own, now);
        }
        if self.timer.is_some_and(|t| t <= now) {
            self.flush(ctx, own, now);
            self.pump(now, backlog, send);
        } else if self.pumping.is_some_and(|t| t <= now) {
            self.pump(now, backlog, send);
        }
    }

    /// Where the character is now: clusters that came near or went away are synced again (sent or taken away).
    fn look_near(&mut self, model: &DataModel, own: &Own, now: u64) {
        let Some(near) = self.near.as_mut() else { return };
        near.next_look = now + NEAR_LOOK_MS;
        near.now = now;
        if own.character != near.character {
            near.character = own.character;
            near.character_since = now;
        }
        // Maps changed directly: their clusters again.
        for root in near.stale.drain().collect::<Vec<_>>() {
            if model.exists(root) && crate::world::map_root_of(model, root) == Some(root) {
                near.build(model, root);
            } else {
                near.maps.remove(&root);
            }
        }
        let settled = now >= near.character_since + NEAR_SETTLE_MS;
        let at = if settled { Near::character_at(model, own) } else { None }.or(near.at).or(near.fallback);
        let moved = at.filter(|at| !near.at.is_some_and(|a| dist(&a, at) < NEAR_STEP));
        if let Some(at) = moved {
            near.at = Some(at);
        }
        if moved.is_some() || !near.leaving.is_empty() {
            let roots: Vec<NodeId> = near.maps.keys().copied().collect();
            for root in roots {
                if !model.exists(root) || crate::world::map_root_of(model, root) != Some(root) {
                    near.maps.remove(&root);
                    continue;
                }
                let changed = near.look(root);
                near.changed.extend(changed);
            }
        }
        self.take_near_changes(model, now);
    }

    /// Clusters that came near or went away: synced again in the next flush.
    fn take_near_changes(&mut self, model: &DataModel, now: u64) {
        let Some(near) = self.near.as_mut() else { return };
        if near.changed.is_empty() {
            return;
        }
        let changed = std::mem::take(&mut near.changed);
        if std::env::var("NEAR_DEBUG").is_ok_and(|v| v == "1") {
            let total: usize = near.maps.values().map(|m| m.len()).sum();
            let at = near.at.unwrap_or([f64::NAN; 3]);
            eprintln!("[near] {} ms at ({:.0}, {:.0}, {:.0}): {} clusters changed, {}/{} wanted", now, at[0], at[1], at[2], changed.len(), near.wanted.len(), total);
        }
        for c in changed {
            if model.exists(c) {
                self.dirty.add(c);
            }
        }
        if self.timer.is_none() {
            self.timer = Some(now);
        }
    }

    /// `flush()`: turns the work at hand into packets (see the module docs).
    pub fn flush(&mut self, ctx: &mut Ctx, own: &Own, now: u64) {
        self.timer = None;
        self.removals.clear();
        let mut records: Vec<Entry> = Vec::new();
        if self.walk.is_some() {
            // (Half the flush's budget: the syncs of what it finds get the rest.)
            self.walk_some(ctx.model, ctx.world, ctx.ids, work_budget().map(|b| b / 2));
        }
        for n in self.dirty.take() {
            self.queue_work(n);
        }
        let model = ctx.model;
        // A respawn: its Humanoid goes out after the Character change.
        let mut respawned: HashSet<NodeId> = HashSet::new();
        for (n, key) in self.props.iter() {
            if *key != "Character" || !model.is_class(*n, "Player") {
                continue;
            }
            if let Some(Value::Ref(c)) = model.get(*n, *key) {
                respawned.insert(c);
            }
        }
        let mut later = Vec::new();
        let mut done = 0;
        let started = std::time::Instant::now();
        let budget = work_budget();
        let byte_budget = flush_bytes();
        let mut bytes = 0usize;
        while done < WORK_PER_TICK {
            if let Some(b) = budget {
                if done > 0 && done % 16 == 0 && started.elapsed() >= b {
                    break; // (the rest of the work follows in the next tick)
                }
            }
            if done > 0 && byte_budget.is_some_and(|b| bytes >= b) {
                break; // (likewise: compressing what the syncs made takes as long again)
            }
            if self.work.is_empty() {
                if self.held.is_empty() || !self.awaiting_key.is_empty() || self.walk.is_some() {
                    break;
                }
                self.releasing.clear();
                for n in self.held.take() {
                    self.releasing.insert(n);
                    self.queue_work(n);
                }
            }
            let n = self.work.pop_front().unwrap();
            self.queued.remove(&n);
            if !respawned.is_empty() && model.is_class(n, "Humanoid") && model.parent(n).is_some_and(|p| respawned.contains(&p)) {
                later.push(n);
                continue;
            }
            // A respawn's new PlayerGui copies go in the flush after the one that carries the Character change: the client
            // throws away the ResetOnSpawn GUIs it has when its character changes, so copies that arrived first were thrown
            // away with the old ones (the Settings buttons, Fader and the rest were gone after a reset).
            if !respawned.is_empty()
                && model.parent(n).is_some_and(|p| model.is_class(p, "PlayerGui"))
                && Self::is_visible(model, n, own)
                && !ctx.world.wire_id(ctx.ids, n).is_some_and(|i| self.client_parent.contains_key(&i))
            {
                later.push(n);
                continue;
            }
            let before = records.len();
            self.sync(ctx, own, n, &mut records, false);
            if byte_budget.is_some() {
                bytes += records[before..].iter().map(entry_bytes).sum::<usize>();
            }
            done += 1;
        }
        // Maps whose clusters were worked out during the syncs: clusters whose state changed, in the next flush.
        if self.near.as_ref().is_some_and(|n| !n.changed.is_empty()) {
            self.take_near_changes(model, now);
        }
        // Batches of 256 records; a group is not split.
        let mut batch: Vec<Record> = Vec::new();
        let mut out: Vec<(Vec<u8>, usize)> = Vec::new();
        let limit = self.batch;
        let send_batch = |batch: &mut Vec<Record>, sent: &mut HashSet<[u8; 16]>, out: &mut Vec<(Vec<u8>, usize)>, burst: &mut usize| {
            if !batch.is_empty() {
                let refs: Vec<&Record> = batch.iter().collect();
                out.push((instance_batch(&refs, sent), batch.len()));
                *burst += batch.len();
                batch.clear();
            }
        };
        for entry in records {
            let group: Vec<Record> = flatten(entry);
            if batch.len() + group.len() > limit {
                send_batch(&mut batch, &mut self.sent_hashes, &mut out, &mut self.burst);
            }
            batch.extend(group);
            if batch.len() >= limit {
                send_batch(&mut batch, &mut self.sent_hashes, &mut out, &mut self.burst);
            }
        }
        send_batch(&mut batch, &mut self.sent_hashes, &mut out, &mut self.burst);
        for (p, r) in out {
            self.enqueue(p, r);
        }
        if self.walk.is_some() || !self.work.is_empty() || (!self.held.is_empty() && self.awaiting_key.is_empty()) {
            self.timer = Some(now);
        } else if self.burst > 0 {
            self.burst = 0;
        }
        let mut items: Vec<Vec<u8>> = self
            .removals
            .iter()
            .map(|&id| {
                let mut item = vec![0x75];
                item.extend_from_slice(&1u32.to_le_bytes());
                item.push(1);
                item.extend_from_slice(&id.to_le_bytes());
                item
            })
            .collect();
        // Client scripts that went disabled: their subtrees are above, so now they start.
        for n in std::mem::take(&mut self.enable_after) {
            if model.get(n, sym("Disabled")).is_some_and(|v| v.truthy()) {
                continue;
            }
            if let Some(item) = ctx.world.property_update(model, ctx.ids, n, "Disabled", &Value::Bool(false)) {
                items.push(item.bytes);
            }
        }
        let mut shared: Vec<Record> = Vec::new();
        for (n, key) in self.props.take() {
            // A phone keeps its own Lighting technology and shadows (`crate::world::phone_lighting`).
            if self.lite && model.parent(n) == Some(NodeId::ROOT) && model.is_class(n, "Lighting") && crate::world::phone_lighting(key.as_str()).is_some() {
                continue;
            }
            let Some(id) = ctx.world.wire_id(ctx.ids, n) else { continue };
            // A service's own properties (Workspace.CollisionGroupData when a script registers a collision group,
            // Lighting's) go as plain updates: a service has no record and no parent on the client.
            let service = model.parent(n) == Some(NodeId::ROOT);
            let parent = match self.client_parent.get(&id) {
                Some(&p) => p,
                None if service => 0,
                None => continue,
            };
            let classic = key != "Tags" && ctx.world.is_classic_content(model, n, key.as_str(), &model.get(n, key).unwrap_or(Value::Nil));
            // (not its references either, as at the join: Workspace.CurrentCamera is the client's own camera)
            if service && (key == "Tags" || classic || key == "Name" || key == "Parent" || key.lower() == "streamingenabled" || matches!(model.get(n, key), Some(Value::Ref(_)) | None)) {
                continue;
            }
            if key == "Tags" || classic {
                // The record again (an update for a known id), which carries the Tags key (or the Content one).
                let props = Self::wire_props(model, n, Some(own));
                if let Some(r) = Self::record(ctx, n, &props, parent, false) {
                    shared.push(r);
                }
                continue;
            }
            let value = Self::wire(key, model.get(n, key).unwrap_or(Value::Nil));
            if let Some(item) = ctx.world.property_update(model, ctx.ids, n, key.as_str(), &value) {
                items.push(item.bytes);
                if self.count_keys {
                    *self.key_counts.entry(format!("{}.{}", model.class_name(n), key.as_str())).or_insert(0) += 1;
                }
            }
        }
        for (n, name) in self.attrs.take() {
            let Some(id) = ctx.world.wire_id(ctx.ids, n) else { continue };
            if !self.client_parent.contains_key(&id) {
                continue;
            }
            if self.count_keys {
                *self.key_counts.entry(format!("{}@{}", model.class_name(n), name)).or_insert(0) += 1;
            }
            let value = model.attribute(n, &name);
            items.push(crate::attributes::item(id, &name, value.as_ref()));
        }
        if !shared.is_empty() {
            let refs: Vec<&Record> = shared.iter().collect();
            let packet = instance_batch(&refs, &mut self.sent_hashes);
            let n = shared.len();
            self.enqueue(packet, n);
        }
        if !self.terrain_dirty.is_empty() {
            if let Some(t) = self.terrain_node {
                let keys = self.terrain_dirty.take();
                let grid = terrain_grid(model, t);
                let n = keys.len();
                for packet in ctx.world.terrain_packets(ctx.ids, Some(&grid), Some(&keys)) {
                    self.enqueue(packet, 16 * n.min(64));
                }
                self.stats.terrain_chunks += n as u64;
            }
        }
        for chunk in items.chunks(64) {
            self.enqueue(live_items(chunk.iter().map(|i| i.as_slice())), 0);
        }
        self.stats.properties += items.len() as u64;
        if !later.is_empty() {
            for n in later {
                self.dirty.add(n);
            }
            if self.timer.is_none() {
                self.timer = Some(now);
            }
        }
        // Client scripts whose key was being prepared: ready now (Node.js: the
        // promise resolves before the next timer), each dirty again.
        if !self.awaiting_key.is_empty() {
            for n in self.awaiting_key.take() {
                Self::prepare_key(model, n);
                self.dirty.add(n);
                self.schedule(now);
            }
        }
    }
}

/// `warmRecords` (live-replication.mjs): the records of what clients see
/// outside Workspace (templates in ReplicatedStorage, StarterGui, ...),
/// encoded into the [`RecordCache`] ahead of the joins, so a join only
/// sends them; their wire ids are allocated here, in this order (as in
/// Node.js, where the server is ready for players once this is done). Then,
/// with [`WarmFollow`], the same for what scripts put there later.
pub struct Warm {
    stack: Vec<NodeId>,
    /// Records encoded.
    pub count: usize,
}

impl Warm {
    /// Everything clients see: each service's children, the first child first.
    pub fn all(model: &DataModel) -> Warm {
        let mut stack = Vec::new();
        for s in model.child_list(NodeId::ROOT) {
            if visible_service(&model.class_name(s)) {
                stack.extend(model.child_list(s).into_iter().rev());
            }
        }
        Warm::start(model, stack)
    }

    /// These nodes (the last one first, as Node.js pops them).
    pub fn roots(model: &DataModel, roots: Vec<NodeId>) -> Warm {
        Warm::start(model, roots)
    }

    fn start(model: &DataModel, stack: Vec<NodeId>) -> Warm {
        // Client scripts' content keys first: a record encoded without one
        // would carry no Source (`prepareKeysUnder`).
        let mut todo = stack.clone();
        while let Some(n) = todo.pop() {
            if model.exists(n) {
                if Live::needs_key(model, n) {
                    Live::prepare_key(model, n);
                }
                todo.extend(model.child_list(n));
            }
        }
        Warm { stack, count: 0 }
    }

    /// Whether every node has been through.
    pub fn is_done(&self) -> bool {
        self.stack.is_empty()
    }

    /// Up to `pops` nodes off the stack (Node.js takes as many as 40 ms
    /// allow, in steps); returns how many were taken.
    pub fn step(&mut self, ctx: &mut Ctx, pops: usize) -> usize {
        let mut taken = 0;
        while taken < pops {
            let Some(n) = self.stack.pop() else { break };
            taken += 1;
            let model = ctx.model;
            // Removed meanwhile.
            if !model.exists(n) || model.parent(n).is_none() {
                continue;
            }
            let Some(service) = Live::service_of(model, n) else { continue };
            if !visible_service(&service) {
                continue;
            }
            let push_children = |stack: &mut Vec<NodeId>| stack.extend(model.child_list(n).into_iter().rev());
            // An uncacheable node (a character part) still has cacheable children.
            if !Live::cacheable(model, n, service.as_str()) {
                push_children(&mut self.stack);
                continue;
            }
            let parent = model.parent(n).unwrap();
            let parent_id = if model.parent(parent) == Some(NodeId::ROOT) { ctx.world.root_id(model.class_name(parent).as_str()) } else { ctx.world.wire_id(ctx.ids, parent) };
            let Some(parent_id) = parent_id.filter(|&p| p != 0) else { continue };
            // Place instances the client got in the initial data need no record.
            if ctx.world.wire_id(ctx.ids, n).is_some_and(|id| ctx.world.initial_parents.contains_key(&id)) {
                push_children(&mut self.stack);
                continue;
            }
            let light = service != "Workspace";
            // A script changed since (no key yet): sync() sends it, its subtree after it.
            if Live::needs_key(model, n) {
                continue;
            }
            // It refers to something not sent anywhere yet: sync() encodes it when that has an id.
            if !Live::refs_ready(ctx, n) {
                push_children(&mut self.stack);
                continue;
            }
            if ctx.cache.get(model, n, parent_id, light).is_none() && Live::encode_and_cache(ctx, n, parent_id, light).is_none() {
                continue;
            }
            self.count += 1;
            push_children(&mut self.stack);
        }
        taken
    }
}

/// `warmRecords`' follow mode: nodes the scripts put where clients see
/// them; 500 ms after the last one ([`WarmFollow::due`]), they are warmed.
pub struct WarmFollow {
    sub: Subscriber,
    pending: Vec<NodeId>,
    last: Option<u64>,
}

impl WarmFollow {
    pub fn new(model: &mut DataModel) -> WarmFollow {
        WarmFollow { sub: model.subscribe(), pending: Vec::new(), last: None }
    }

    /// The model's changes since the last call (`now`: the caller's clock in ms).
    pub fn take_changes(&mut self, model: &mut DataModel, now: u64) {
        for change in model.take_changes(self.sub) {
            if let Change::Parent { node, to: Some(_), .. } = change {
                if Live::service_of(model, node).is_some_and(|s| visible_service(&s)) {
                    self.pending.push(node);
                    self.last = Some(now);
                }
            }
        }
    }

    /// The nodes to warm once things have been quiet for 500 ms.
    pub fn due(&mut self, now: u64) -> Option<Vec<NodeId>> {
        if self.last.is_some_and(|t| now >= t + 500) {
            self.last = None;
            return Some(std::mem::take(&mut self.pending));
        }
        None
    }

    /// Everything collected so far (a replay: Node.js's timer fired).
    pub fn take_pending(&mut self) -> Vec<NodeId> {
        self.last = None;
        std::mem::take(&mut self.pending)
    }

    pub fn close(self, model: &mut DataModel) {
        model.unsubscribe(self.sub);
    }
}

/// A flush list entry's records, in order.
/// About how many bytes an entry adds to a batch before compression (its records and their shared strings).
fn entry_bytes(entry: &Entry) -> usize {
    match entry {
        Entry::One(r) => r.bytes.len() + r.shared.iter().map(|s| s.payload.len()).sum::<usize>(),
        Entry::Group(g) => g.iter().map(entry_bytes).sum(),
    }
}

fn flatten(entry: Entry) -> Vec<Record> {
    match entry {
        Entry::One(r) => vec![r],
        Entry::Group(g) => g.into_iter().flat_map(flatten).collect(),
    }
}

/// A Terrain's voxel grid as it is now (its SmoothGrid; L.6 keeps grids in the DataModel).
fn terrain_grid(model: &DataModel, terrain: NodeId) -> crate::terrain::TerrainGrid {
    let data = match model.get(terrain, sym("SmoothGrid")) {
        Some(Value::Str(t)) => Some(t.latin1_bytes().into_owned()),
        Some(Value::Bytes(b)) => Some(b.bytes().into_owned()),
        _ => None,
    };
    crate::terrain::TerrainGrid::from_smooth_grid(data.as_deref()).unwrap_or_default()
}
