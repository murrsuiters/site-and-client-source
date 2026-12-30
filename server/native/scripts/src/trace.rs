//! RPC traces: the Node.js runtime's (gameserver/rpc-trace.mjs,
//! RPC_TRACE) replayed into this runtime, and its answers compared.
//!
//! A trace has every line luau-host sent (`in`) and every line the host sent
//! back (`out`), every call into the runtime from outside (`call`, `ret`:
//! scripts starting, players joining and leaving, remote events, touches,
//! client physics) and every timer that fired (`timer`), each with the
//! time it happened (`ms`). [`replay`] reads the place, makes the server
//! as reggie-game does (rbx-replication), feeds the same inputs to the
//! runtime in the same order with its clock at the trace's times, and
//! compares what it answers with what Node.js answered.
//!
//! Instance ids differ between the engines (Node.js numbers instances as
//! it makes them; rbx-model numbers the place's first, as the file has
//! them), so ids are matched as they appear: where both answers have an
//! instance in the same place, the two ids are the same instance from then
//! on (a contradiction is a difference); requests are translated with what
//! is known.
//!
//! Live replication: a trace also has, for each session, Node.js's live
//! replication attaching (`live` `attach`, with the join's identity), each
//! flush and each packet it queued. The replay attaches rbx-replication's
//! [`Live`] at the same point (the character made as reggie-game makes
//! it), flushes it where Node.js flushed, and compares the packets byte for byte.

use crate::json::{self, Js, Obj};
use crate::runtime::{Outbound, Runtime, Timer};
use crate::touch::{CharacterTracker, PartTracker};
use crate::remotes::Remotes;
use rbx_model::{DataModel, NodeId};
use rbx_replication::live::{Ctx, Live, Own, Warm, WarmFollow};
use rbx_replication::server::Joining;
use std::collections::HashMap;
use std::io::Write;
use std::rc::Rc;

/// This runtime's own trace (RPC_TRACE in reggie-game), in the same format.
pub struct TraceWriter {
    file: std::fs::File,
}

impl TraceWriter {
    pub fn open(path: &std::path::Path) -> std::io::Result<TraceWriter> {
        if let Some(d) = path.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        Ok(TraceWriter { file: std::fs::File::create(path)? })
    }

    pub fn entry(&mut self, e: Js) {
        let _ = writeln!(self.file, "{}", e.to_json());
    }

    pub fn line(&mut self, t: &str, line: &str, ms: f64) {
        self.entry(json::obj([("t", Js::str(t)), ("l", Js::str(line)), ("ms", Js::Num(ms))]));
    }
}

/// Node.js ids <-> this runtime's.
#[derive(Default)]
pub struct IdMap {
    n2r: HashMap<u32, u32>,
    r2n: HashMap<u32, u32>,
}

impl IdMap {
    pub fn bind(&mut self, node: u32, rust: u32) -> bool {
        match (self.n2r.get(&node), self.r2n.get(&rust)) {
            (Some(&r), _) if r != rust => false,
            (_, Some(&n)) if n != node => false,
            _ => {
                self.n2r.insert(node, rust);
                self.r2n.insert(rust, node);
                true
            }
        }
    }

    pub fn rust(&self, node: u32) -> Option<u32> {
        self.n2r.get(&node).copied()
    }
}

fn id_num(v: &Js) -> Option<u32> {
    v.as_num().filter(|n| *n >= 0.0 && n.fract() == 0.0 && *n < u32::MAX as f64).map(|n| n as u32)
}

/// A Node.js value with its instance ids made this runtime's (unknown ones are kept, marked).
pub fn to_rust(ids: &IdMap, v: &Js, missing: &mut Vec<u32>) -> Js {
    match v {
        Js::Arr(a) => Js::arr(a.iter().map(|x| to_rust(ids, x, missing)).collect()),
        Js::Obj(o) => {
            let mut out = Obj::new();
            for (k, x) in o.iter() {
                if k == "$i" {
                    if let Some(n) = id_num(x) {
                        match ids.rust(n) {
                            Some(r) => {
                                out.set(k, Js::Num(r as f64));
                                continue;
                            }
                            None => missing.push(n),
                        }
                    }
                }
                out.set(k, to_rust(ids, x, missing));
            }
            Js::object(out)
        }
        _ => v.clone(),
    }
}

/// Compares a Node.js value with this runtime's, binding instance ids where
/// both have one in the same place; the first difference as a path.
fn compare(ids: &mut IdMap, node: &Js, rust: &Js, path: &str, id_keys: &[&str]) -> Result<(), String> {
    match (node, rust) {
        (Js::Obj(a), Js::Obj(b)) => {
            let ka: Vec<&str> = a.iter().map(|(k, _)| k).collect();
            let kb: Vec<&str> = b.iter().map(|(k, _)| k).collect();
            if ka != kb {
                return Err(format!("{path}: keys {ka:?} / {kb:?}"));
            }
            for (k, x) in a.iter() {
                let y = b.get(k).unwrap();
                if k == "$i" || id_keys.contains(&k) {
                    if let (Some(n), Some(r)) = (id_num(x), id_num(y)) {
                        if !ids.bind(n, r) {
                            return Err(format!("{path}.{k}: instance {n} / {r} (already matched otherwise)"));
                        }
                        continue;
                    }
                }
                compare(ids, x, y, &format!("{path}.{k}"), &[])?;
            }
            Ok(())
        }
        (Js::Arr(a), Js::Arr(b)) => {
            if a.len() != b.len() {
                return Err(format!("{path}: {} / {} items", a.len(), b.len()));
            }
            for (i, (x, y)) in a.iter().zip(b.iter()).enumerate() {
                compare(ids, x, y, &format!("{path}[{i}]"), &[])?;
            }
            Ok(())
        }
        (Js::Num(a), Js::Num(b)) if a.to_bits() == b.to_bits() || (a == b) => Ok(()),
        (a, b) if a == b => Ok(()),
        (a, b) => Err(format!("{path}: {} / {}", short(&a.to_json()), short(&b.to_json()))),
    }
}

fn short(s: &str) -> String {
    if s.len() > 300 {
        format!("{}... ({} chars)", &s[..s.char_indices().nth(300).map(|(i, _)| i).unwrap_or(s.len())], s.len())
    } else {
        s.to_string()
    }
}

/// Compares two lines (kind letter + JSON).
fn compare_lines(ids: &mut IdMap, node: &str, rust: &str) -> Result<(), String> {
    let (kn, kr) = (node.chars().next().unwrap_or(' '), rust.chars().next().unwrap_or(' '));
    if kn != kr {
        return Err(format!("line kind {kn} / {kr}: {} / {}", short(node), short(rust)));
    }
    let (a, b) = (json::parse(&node[1..]), json::parse(&rust[1..]));
    let (Ok(a), Ok(b)) = (a, b) else { return if node == rust { Ok(()) } else { Err("unparsable".into()) } };
    // Instance ids outside "$i": S/K/I's id, and R's stops (k).
    let keys: &[&str] = match kn {
        'S' | 'K' | 'I' => &["id"],
        _ => &[],
    };
    if kn == 'R' {
        if let (Js::Arr(x), Js::Arr(y)) = (a.get("k"), b.get("k")) {
            if x.len() == y.len() {
                for (p, q) in x.iter().zip(y.iter()) {
                    if let (Some(n), Some(r)) = (id_num(p), id_num(q)) {
                        if !ids.bind(n, r) {
                            return Err(format!("stop {n} / {r}"));
                        }
                    }
                }
                let strip = |v: &Js| {
                    let mut o = v.as_obj().cloned().unwrap_or_default();
                    o.remove("k");
                    Js::object(o)
                };
                return compare(ids, &strip(&a), &strip(&b), &kn.to_string(), keys);
            }
        }
    }
    compare(ids, &a, &b, &kn.to_string(), keys)
}

/// What a replay found.
#[derive(Default, Debug)]
pub struct Report {
    pub entries: usize,
    pub requests: usize,
    pub lines_compared: usize,
    pub differences: usize,
    pub first: Vec<String>,
    pub unmapped: usize,
    /// Live replication packets compared (and their bytes).
    pub live_packets: usize,
    pub live_bytes: usize,
    /// Calls about an instance that was out of the game on the Node.js side
    /// and never seen by the scripts (a client's late update for a part
    /// already removed): they change nothing there, and are not replayed.
    pub detached: usize,
    pub calls: HashMap<String, usize>,
}

impl Report {
    fn diff(&mut self, what: String) {
        self.differences += 1;
        if self.first.len() < 40 {
            // (The trace file's line: the start line, then one per entry.)
            self.first.push(format!("line {}: {what}", self.entries + 1));
        }
    }
}

/// A session's live replication in a replay, and the packets of its last flush.
struct LiveSession {
    user: u64,
    session: u64,
    player: NodeId,
    character: NodeId,
    live: Option<Live>,
    node: Vec<Vec<u8>>,
    rust: Vec<Vec<u8>>,
    flushes: usize,
}

/// The join's identity as the trace has it.
fn identity(a: &Js, user_id: f64) -> rbx_replication::character::Identity {
    let name = match a.get("userName") {
        Js::Str(s) => s.to_string(),
        _ => format!("Player{}", crate::json::number_to_string(user_id)),
    };
    rbx_replication::character::Identity {
        name,
        display_name: a.get("displayName").as_str().map(str::to_string),
        user_id,
        avatar: if a.get("avatar").is_nullish() { None } else { serde_json::from_str(&a.get("avatar").to_json()).ok() },
        verified: a.get("verified").truthy(),
        tag_age: Some(a.get("tag").get("age")).filter(|v| matches!(v, Js::Num(_))).map(|v| v.to_number()),
        tag_gender: a.get("tag").get("gender").as_str().map(str::to_string),
        tag_preference: a.get("tag").get("preference").as_str().map(str::to_string),
        tag_minutes: Some(a.get("tag").get("minutes")).filter(|v| matches!(v, Js::Num(_))).map(|v| v.to_number()),
        tag_free_use: a.get("tag").get("freeUse").truthy(),
    }
}

/// The server a replay runs on (rbx-replication's, as reggie-game makes it).
pub struct Replay {
    pub server: rbx_replication::server::Server,
    pub runtime: Runtime,
    pub ids: IdMap,
    trackers: HashMap<u32, CharacterTracker>,
    parts: HashMap<u32, PartTracker>,
    remotes: HashMap<u32, Remotes>,
    sessions: u64,
    expected: Vec<String>,
    produced: Vec<String>,
    last_input: String,
    last_player_ids: Vec<NodeId>,
    /// Node.js ids of instances the trace showed out of the game (see [`Report::detached`]).
    detached: std::collections::HashSet<u32>,
    /// Live replication per session (by UserId), and joins made for it before their addPlayer.
    lives: Vec<LiveSession>,
    joinings: HashMap<u64, (u64, Joining)>,
    /// warmRecords: the warms under way (by the trace's number) and the follow mode's nodes.
    warms: HashMap<u64, Warm>,
    follow: Option<WarmFollow>,
    ids_differ: bool,
    pub report: Report,
}

/// The node and everything under it, depth first (the trace's order).
fn depth_first(m: &DataModel, n: NodeId, out: &mut Vec<NodeId>) {
    out.push(n);
    for c in m.children(n) {
        depth_first(m, c, out);
    }
}

fn num_arg(v: &Js) -> Option<[f64; 3]> {
    let n = v.numbers()?;
    Some([*n.first()?, *n.get(1)?, *n.get(2)?])
}

impl Replay {
    pub fn new(server: rbx_replication::server::Server, runtime: Runtime) -> Replay {
        let mut ids = IdMap::default();
        ids.bind(0, 0);
        Replay { server, runtime, ids, trackers: HashMap::new(), parts: HashMap::new(), remotes: HashMap::new(), sessions: 0, expected: Vec::new(), produced: Vec::new(), last_input: String::new(), last_player_ids: Vec::new(), detached: Default::default(), lives: Vec::new(), joinings: HashMap::new(), warms: HashMap::new(), follow: None, ids_differ: false, report: Report::default() }
    }

    /// The runtime takes on the server's DataModel, as reggie-game sets it up.
    pub fn prepare(&mut self) {
        let Replay { server, runtime, .. } = self;
        runtime.started = true;
        runtime.setup(&mut server.model);
    }

    fn model(&mut self) -> &mut DataModel {
        &mut self.server.model
    }

    fn node(&mut self, v: &Js) -> Option<NodeId> {
        let n = id_num(v.get("$i")).or_else(|| id_num(v))?;
        match self.ids.rust(n) {
            Some(r) => Some(NodeId(r)),
            None => {
                self.report.unmapped += 1;
                self.report.diff(format!("{}: instance {n} is not known yet", self.last_input));
                None
            }
        }
    }

    /// An instance the scripts never saw (a part inside a model a script
    /// cloned, which the client simulates): bound by where it is in both models.
    /// True: the instance was out of the game (see [`Report::detached`]).
    fn bind_at(&mut self, node: &Js, at: &Js) -> bool {
        let Some(n) = id_num(node.get("$i")) else { return false };
        if self.ids.rust(n).is_some() {
            return false;
        }
        // (A later call about it, parts.check, has no `at`.)
        let Some(at) = at.as_arr() else { return self.detached.contains(&n) };
        if at.is_empty() {
            self.detached.insert(n);
            return true;
        }
        let m = &self.server.model;
        let mut r = NodeId::ROOT;
        for i in at {
            let Some(c) = i.as_num().and_then(|i| m.children(r).nth(i as usize)) else { return false };
            r = c;
        }
        self.ids.bind(n, r.0);
        false
    }

    fn value(&mut self, v: &Js) -> Js {
        let mut missing = Vec::new();
        let out = to_rust(&self.ids, v, &mut missing);
        for n in missing {
            self.report.unmapped += 1;
            self.report.diff(format!("{}: instance {n} is not known yet", self.last_input));
        }
        out
    }

    /// Compares what both sides sent since the last input.
    fn settle(&mut self) {
        self.collect();
        let (exp, got) = (std::mem::take(&mut self.expected), std::mem::take(&mut self.produced));
        let n = exp.len().max(got.len());
        for i in 0..n {
            self.report.lines_compared += 1;
            match (exp.get(i), got.get(i)) {
                (Some(a), Some(b)) => {
                    if let Err(e) = compare_lines(&mut self.ids, a, b) {
                        self.report.diff(format!("after {}: line {i}: {e}", short(&self.last_input)));
                    }
                }
                (Some(a), None) => self.report.diff(format!("after {}: Node.js only: {}", short(&self.last_input), short(a))),
                (None, Some(b)) => self.report.diff(format!("after {}: Rust only: {}", short(&self.last_input), short(b))),
                _ => {}
            }
        }
    }

    /// The runtime's lines to the prelude, and its outbound messages handled as the sessions would.
    fn collect(&mut self) {
        while let Some(o) = self.runtime.outbound.pop_front() {
            let keys: Vec<u32> = self.remotes.keys().copied().collect();
            for k in keys {
                let mut rem = self.remotes.remove(&k).unwrap();
                rem.outbound(&mut self.runtime, &o, &|_| true);
                self.remotes.insert(k, rem);
            }
            if let Outbound::Barrier { .. } = o {}
        }
        self.produced.extend(self.runtime.out.drain(..));
    }

    /// One trace entry.
    pub fn entry(&mut self, e: &Js) {
        self.report.entries += 1;
        if let Some(ms) = e.get("ms").as_num() {
            self.runtime.clock = ms;
        }
        let t = e.get("t").to_js_string();
        match t.as_str() {
            "out" => self.expected.push(e.get("l").to_js_string()),
            "in" => {
                self.settle();
                let line = e.get("l").to_js_string();
                self.last_input = line.clone();
                let rust_line = match line.chars().next() {
                    Some('C') => {
                        self.report.requests += 1;
                        match json::parse(&line[1..]) {
                            Ok(mut req) => {
                                let op = req.get("op").to_js_string();
                                if let Js::Obj(o) = &mut req {
                                    if ["index", "set", "call", "setcb", "connect", "alive", "module"].contains(&op.as_str()) {
                                        if let Some(n) = id_num(o.get("id").unwrap_or(&Js::Undef)) {
                                            match self.ids.rust(n) {
                                                Some(r) => Rc::make_mut(o).set("id", Js::Num(r as f64)),
                                                None if op == "alive" => {}
                                                None => {
                                                    self.report.unmapped += 1;
                                                    self.report.diff(format!("{}: instance {n} is not known yet", short(&line)));
                                                }
                                            }
                                        }
                                    }
                                }
                                let req = self.value(&req);
                                format!("C{}", req.to_json_exact())
                            }
                            Err(_) => line.clone(),
                        }
                    }
                    _ => line.clone(),
                };
                let reply = {
                    let Replay { server, runtime, .. } = self;
                    runtime.on_line(&mut server.model, &rust_line)
                };
                self.collect();
                if let Some(r) = reply {
                    self.produced.push(r);
                }
            }
            "call" => {
                self.settle();
                let f = e.get("fn").to_js_string();
                if self.bind_at(e.get("a").get("node"), e.get("at")) {
                    self.report.detached += 1;
                    return;
                }
                *self.report.calls.entry(f.clone()).or_default() += 1;
                self.last_input = format!("call {f}");
                self.call(&f, e.get("a"));
                self.collect();
            }
            "ret" => {
                if e.get("fn").as_str() == Some("addPlayer") {
                    self.collect();
                    let r = e.get("r");
                    let ids: Vec<u32> = r.get("ids").as_arr().unwrap_or(&[]).iter().filter_map(id_num).collect();
                    let mine = self.last_player_ids.clone();
                    if ids.len() != mine.len() {
                        self.report.diff(format!("addPlayer: {} / {} instances in the player and character", ids.len(), mine.len()));
                    }
                    for (a, b) in ids.iter().zip(mine.iter()) {
                        if !self.ids.bind(*a, b.0) {
                            self.report.diff(format!("addPlayer: instance {a} / {} already matched otherwise", b.0));
                        }
                    }
                }
            }
            "live" => self.live(e),
            "timer" => {
                self.settle();
                let k = e.get("k").to_js_string();
                self.last_input = format!("timer {k}");
                self.timer(&k, e);
                self.collect();
            }
            _ => {}
        }
    }

    /// The end of the trace.
    pub fn finish(&mut self) {
        self.settle();
        self.compare_live();
    }

    /// A `live` entry (see the module docs).
    fn live(&mut self, e: &Js) {
        let user = e.get("s").to_number() as u64;
        if let Some(f) = self.follow.as_mut() {
            f.take_changes(&mut self.server.model, 0);
        }
        match e.get("ev").as_str().unwrap_or("") {
            "warm" => {
                self.settle();
                let w = e.get("w").to_number() as u64;
                let model = &mut self.server.model;
                let warm = if e.get("roots").as_str() == Some("follow") {
                    let pending = self.follow.as_mut().map(|f| f.take_pending()).unwrap_or_default();
                    Warm::roots(model, pending)
                } else {
                    let warm = Warm::all(model);
                    if self.follow.is_none() {
                        self.follow = Some(WarmFollow::new(model));
                    }
                    warm
                };
                self.warms.insert(w, warm);
            }
            "alloc" => {
                // An instance Node.js gave a wire id outside live replication (PHYS_SEND_TEST's part).
                let server = &mut self.server;
                let n = server.model.synthesize("Part", Vec::new(), None);
                server.world.allocate(&mut server.ids, n);
            }
            "warm-step" => {
                self.settle();
                let w = e.get("w").to_number() as u64;
                let pops = e.get("pops").to_number() as usize;
                let Some(warm) = self.warms.get_mut(&w) else {
                    self.report.diff(format!("warm {w}: not started"));
                    return;
                };
                let rbx_replication::server::Server { world, model, ids, cache, .. } = &mut self.server;
                let taken = warm.step(&mut Ctx { world, model, ids, cache }, pops);
                if warm.is_done() {
                    self.warms.remove(&w);
                }
                if taken != pops {
                    self.report.diff(format!("warm {w}: {pops} nodes / {taken}"));
                }
                self.check_next_id(e, "after a warm step");
            }
            "packet" => {
                if let Some(l) = self.lives.iter_mut().rev().find(|l| l.user == user && l.live.is_some()) {
                    l.node.push(crate::base64::decode(&e.get("b").to_js_string()));
                }
                return;
            }
            "attach" => {
                self.settle();
                self.compare_live();
                let a = e.get("identity");
                let user_id = if a.get("userId").is_nullish() { 1.0 } else { a.get("userId").to_number() };
                let who = identity(a, user_id);
                self.sessions += 1;
                let joining = match self.server.join(self.sessions, &who) {
                    Ok(j) => j,
                    Err(err) => {
                        self.report.diff(format!("live attach: the character could not be made: {err}"));
                        return;
                    }
                };
                let server = &mut self.server;
                let live = Live::attach(&mut server.model, &server.world, &server.ids, &joining.character.known, &joining.character.hashes, 0, self.runtime.clock);
                let known = e.get("known").to_number() as usize;
                if live.known_count() != known {
                    self.report.diff(format!("live attach (UserId {user}): {} instances known to the client / {}", known, live.known_count()));
                }
                let made = &joining.character.made;
                self.lives.push(LiveSession { user, session: self.sessions, player: made.player, character: made.model, live: Some(live), node: Vec::new(), rust: Vec::new(), flushes: 0 });
                self.joinings.insert(user, (self.sessions, joining));
            }
            "flush" => {
                self.settle();
                self.compare_live();
                self.check_next_id(e, "before a flush");
                let Some(i) = self.lives.iter().rposition(|l| l.user == user && l.live.is_some()) else {
                    self.report.diff(format!("live flush (UserId {user}): no live replication attached"));
                    return;
                };
                let Replay { server, lives, .. } = self;
                let l = &mut lives[i];
                let m = &server.model;
                let player = Some(l.player).filter(|&p| m.released(p) == 0.0);
                let character = player.and_then(|p| m.get(p, rbx_model::sym("Character"))).and_then(|v| v.as_ref()).or(Some(l.character));
                let own = Own { character, player, owns_loose: server.is_loose_owner(l.session) };
                let live = l.live.as_mut().unwrap();
                live.take_changes(&mut server.model, 0);
                let rbx_replication::server::Server { world, model, ids, cache, .. } = server;
                live.flush(&mut Ctx { world, model, ids, cache }, &own, 0);
                l.rust.extend(live.take_queued());
                l.flushes += 1;
            }
            "close" => {
                self.compare_live();
                if let Some(l) = self.lives.iter_mut().rev().find(|l| l.user == user && l.live.is_some()) {
                    let mut live = l.live.take().unwrap();
                    live.close(&mut self.server.model);
                    let session = l.session;
                    let _ = self.server.leave(session);
                }
            }
            _ => {}
        }
    }

    /// The next wire id against Node.js's (the trace's `id`), the first time they differ.
    fn check_next_id(&mut self, e: &Js, at: &str) {
        let Some(want) = e.get("id").as_num() else { return };
        let have = self.server.world.next_wire_id(&self.server.ids) as f64;
        if want != have && !self.ids_differ {
            self.ids_differ = true;
            self.report.diff(format!("next wire id {at}: {want} / {have}"));
        }
    }

    /// The packets of the last flush, Node.js's against this one's.
    fn compare_live(&mut self) {
        let mut diffs = Vec::new();
        for l in &mut self.lives {
            if l.node.is_empty() && l.rust.is_empty() {
                continue;
            }
            let (a, b) = (std::mem::take(&mut l.node), std::mem::take(&mut l.rust));
            for i in 0..a.len().max(b.len()) {
                match (a.get(i), b.get(i)) {
                    (Some(x), Some(y)) if x == y => {
                        self.report.live_packets += 1;
                        self.report.live_bytes += x.len();
                    }
                    (Some(x), Some(y)) => {
                        let at = x.iter().zip(y.iter()).position(|(p, q)| p != q).unwrap_or(x.len().min(y.len()));
                        // REPLAY_LIVE_DUMP=<dir>: the first differing packets, for gameserver/dump.mjs.
                        if let Ok(dir) = std::env::var("REPLAY_LIVE_DUMP") {
                            let n = self.report.differences + diffs.len();
                            if n < 20 {
                                let _ = std::fs::create_dir_all(&dir);
                                let _ = std::fs::write(format!("{dir}/{n}-node.bin"), x);
                                let _ = std::fs::write(format!("{dir}/{n}-rust.bin"), y);
                            }
                        }
                        diffs.push(format!("live (UserId {}) flush {} packet {i}: {} / {} bytes, first difference at byte {at}", l.user, l.flushes, x.len(), y.len()));
                    }
                    (Some(x), None) => diffs.push(format!("live (UserId {}) flush {} packet {i}: Node.js only ({} bytes)", l.user, l.flushes, x.len())),
                    (None, Some(y)) => diffs.push(format!("live (UserId {}) flush {} packet {i}: Rust only ({} bytes)", l.user, l.flushes, y.len())),
                    (None, None) => {}
                }
            }
        }
        for d in diffs {
            self.report.diff(d);
        }
    }

    fn timer(&mut self, k: &str, e: &Js) {
        let node = |r: &mut Replay, key: &str| r.node(e.get(key));
        let wanted = match k {
            "respawn" => match (node(self, "player"), node(self, "character")) {
                (Some(player), Some(character)) => Some(Timer::Respawn { player, character }),
                _ => None,
            },
            "characterAdded" => match (node(self, "player"), node(self, "character")) {
                (Some(player), Some(character)) => Some(Timer::CharacterAdded { player, character }),
                _ => None,
            },
            "destroyPlayer" => node(self, "player").map(|player| Timer::DestroyPlayer { player }),
            "carrier" => node(self, "node").map(|n| Timer::Carrier { node: n }),
            "sit" => match (node(self, "seat"), node(self, "humanoid")) {
                (Some(seat), Some(humanoid)) => Some(Timer::Sit { seat, humanoid }),
                _ => None,
            },
            "moveToFinish" | "moveToTick" => node(self, "humanoid").map(|h| Timer::MoveToFinish { humanoid: h, token: e.get("token").to_number(), reached: false }),
            _ => None,
        };
        let Some(wanted) = wanted else {
            self.report.diff(format!("timer {k}: unknown"));
            return;
        };
        // CharacterAdded follows the client's loading, which a replay has not: it fires when the trace says.
        if let Timer::CharacterAdded { .. } = wanted {
            let Replay { server, runtime, .. } = self;
            runtime.fire_timer(&mut server.model, wanted);
            return;
        }
        // The runtime's own timer of that kind for the same instance.
        let found = self.runtime.timers.iter().position(|(_, t)| match (t, &wanted) {
            (Timer::MoveToFinish { humanoid: a, token: x, .. }, Timer::MoveToFinish { humanoid: b, token: y, .. }) => a == b && x == y && k == "moveToFinish",
            (Timer::MoveToTick { humanoid: a, token: x, .. }, Timer::MoveToFinish { humanoid: b, token: y, .. }) => a == b && x == y && k == "moveToTick",
            (a, b) => a == b,
        });
        match found {
            Some(i) => {
                let (_, t) = self.runtime.timers.remove(i);
                let Replay { server, runtime, .. } = self;
                runtime.fire_timer(&mut server.model, t);
            }
            None => self.report.diff(format!("timer {k}: the Rust runtime has no such timer ({wanted:?})")),
        }
    }

    fn call(&mut self, f: &str, a: &Js) {
        match f {
            "ready" => {}
            "runServerScripts" => {
                let Replay { server, runtime, .. } = self;
                runtime.run_server_scripts(&mut server.model);
            }
            "addServerScript" => {
                // Its parent as game-host.mjs picks it (ServerScriptService, else Workspace): the same instance on both sides.
                let m = &self.server.model;
                let mine = m.service("ServerScriptService").or_else(|| m.service("Workspace"));
                if let (Some(n), Some(r)) = (id_num(a.get("parent").get("$i")), mine) {
                    self.ids.bind(n, r.0);
                }
                let parent = self.node(a.get("parent"));
                let Replay { server, runtime, .. } = self;
                runtime.add_server_script(&mut server.model, &a.get("name").to_js_string(), &a.get("source").to_js_string(), parent);
            }
            "runScript" => {
                if let Some(n) = self.node(a.get("node")) {
                    let Replay { server, runtime, .. } = self;
                    runtime.run_script_inner(&server.model, n);
                }
            }
            "settled" => {
                self.runtime.settled();
            }
            "shutdown" => {
                let Replay { server, runtime, .. } = self;
                runtime.shutdown(&mut server.model, 30000.0);
            }
            "addPlayer" => self.add_player(a),
            "removePlayer" => {
                if let Some(p) = self.node(a.get("player")) {
                    let Replay { server, runtime, .. } = self;
                    runtime.remove_player(&mut server.model, p);
                }
            }
            "loadCharacter" => {
                if let Some(p) = self.node(a.get("player")) {
                    let Replay { server, runtime, .. } = self;
                    let _ = runtime.load_character(&mut server.model, p);
                }
            }
            "fireEvent" => {
                if let Some(n) = self.node(a.get("node")) {
                    let args = self.value(a.get("args"));
                    self.runtime.fire_event(n, &a.get("event").to_js_string(), args.as_arr().unwrap_or(&[]));
                }
            }
            "invokeCallback" => {
                if let Some(n) = self.node(a.get("node")) {
                    let args = self.value(a.get("args"));
                    let _ = self.runtime.invoke_callback(n, &a.get("key").to_js_string(), args.as_arr().map(|x| x.to_vec()).unwrap_or_default());
                }
            }
            "friendNotify" => {
                let Replay { server, runtime, .. } = self;
                runtime.friend_notify(&server.model, a.get("a").to_number(), a.get("b").to_number(), &a.get("statusForA").to_js_string(), &a.get("statusForB").to_js_string());
            }
            "chatMessage" => {
                if let (Some(p), Some(c)) = (self.node(a.get("player")), self.node(a.get("chatService"))) {
                    let (text, id, ch, src) = (self.value(a.get("text")), self.value(a.get("messageId")), self.value(a.get("channel")), self.value(a.get("source")));
                    let Replay { server, runtime, .. } = self;
                    runtime.chat_message(&mut server.model, p, c, &text, &id, &ch, &src);
                }
            }
            "sit" => {
                if let (Some(s), Some(h)) = (self.node(a.get("seat")), self.node(a.get("humanoid"))) {
                    let Replay { server, runtime, .. } = self;
                    runtime.sit(&mut server.model, s, h);
                }
            }
            "unsit" => {
                if let Some(h) = self.node(a.get("humanoid")) {
                    let Replay { server, runtime, .. } = self;
                    runtime.unsit(&mut server.model, h);
                }
            }
            "silent" => {
                // A part the client simulates, named by its wire id (the same in both engines).
                if let (Some(n), Some(w)) = (id_num(a.get("node").get("$i")), id_num(a.get("wire"))) {
                    if self.ids.rust(n).is_none() {
                        if let Some(r) = self.server.node_of(w) {
                            self.ids.bind(n, r.0);
                        }
                    }
                }
                if let Some(n) = self.node(a.get("node")) {
                    let v = self.value(a.get("value"));
                    let key = a.get("key").to_js_string();
                    self.model().put(n, rbx_model::sym(&key), crate::values::value_of(&v));
                }
            }
            "set" => {
                if let Some(n) = self.node(a.get("node")) {
                    let v = self.value(a.get("value"));
                    let key = a.get("key").to_js_string();
                    let Replay { server, runtime, .. } = self;
                    runtime.set(&mut server.model, n, &key, crate::values::value_of(&v));
                }
            }
            "track.new" => {
                if let (Some(c), Some(r)) = (self.node(a.get("character")), self.node(a.get("root"))) {
                    let t = CharacterTracker::new(&self.server.model, c, r);
                    self.trackers.insert(a.get("tracker").to_number() as u32, t);
                }
            }
            "track.update" => {
                let id = a.get("tracker").to_number() as u32;
                let Some(mut t) = self.trackers.remove(&id) else {
                    self.report.diff(format!("track.update: tracker {id} unknown"));
                    return;
                };
                let position = num_arg(a.get("position")).unwrap_or([f64::NAN; 3]);
                let rotation = a.get("rotation").numbers().filter(|v| v.len() >= 9).map(|v| std::array::from_fn(|i| v[i]));
                let velocity = num_arg(a.get("velocity"));
                let angular = num_arg(a.get("angularVelocity"));
                {
                    let Replay { server, runtime, .. } = self;
                    t.update(runtime, &mut server.model, position, rotation, velocity, angular, &mut |_| {});
                }
                self.trackers.insert(id, t);
            }
            "parts.new" => {
                self.parts.insert(a.get("tracker").to_number() as u32, PartTracker::new());
            }
            "parts.check" => {
                let id = a.get("tracker").to_number() as u32;
                // (The tracker is taken only once the node is known: it must not get lost.)
                if let Some(n) = self.node(a.get("node")) {
                    if let Some(mut t) = self.parts.remove(&id) {
                        let Replay { server, runtime, .. } = self;
                        t.check(runtime, &mut server.model, n, &mut |_| {});
                        self.parts.insert(id, t);
                    }
                }
            }
            "remotes.new" => {
                if let Some(p) = self.node(a.get("player")) {
                    let r = Remotes::attach(&mut self.runtime, p);
                    self.remotes.insert(a.get("remotes").to_number() as u32, r);
                }
            }
            "remotes.close" => {
                if let Some(mut r) = self.remotes.remove(&(a.get("remotes").to_number() as u32)) {
                    r.close(&mut self.runtime);
                }
            }
            "remotes.parent" => {
                let id = a.get("remotes").to_number() as u32;
                if let (Some(n), Some(p)) = (self.node(a.get("node")), self.node(a.get("parent"))) {
                    if let Some(mut r) = self.remotes.remove(&id) {
                        let Replay { server, runtime, .. } = self;
                        r.tool_parent(runtime, &mut server.model, n, p);
                        self.remotes.insert(id, r);
                    }
                }
            }
            "remotes.event" => {
                let id = a.get("remotes").to_number() as u32;
                let values = self.value(a.get("values"));
                if let Some(n) = self.node(a.get("node")) {
                    if let Some(mut r) = self.remotes.remove(&id) {
                        let Replay { server, runtime, .. } = self;
                        r.handle(runtime, &mut server.model, n, &a.get("event").to_js_string(), values.as_arr().unwrap_or(&[]));
                        self.remotes.insert(id, r);
                    }
                }
            }
            other => self.report.diff(format!("call {other}: not replayed")),
        }
    }

    fn add_player(&mut self, a: &Js) {
        let identity_js = a.get("identity");
        let user_id = if identity_js.get("userId").is_nullish() { 1.0 } else { identity_js.get("userId").to_number() };
        // The join live replication attached for (its character), or a new one.
        let joining = match self.joinings.remove(&(user_id as u64)) {
            Some((_, j)) => j,
            None => {
                let who = identity(identity_js, user_id);
                self.sessions += 1;
                match self.server.join(self.sessions, &who) {
                    Ok(j) => j,
                    Err(e) => {
                        self.report.diff(format!("addPlayer: the character could not be made: {e}"));
                        return;
                    }
                }
            }
        };
        let made = &joining.character.made;
        let (model, player) = (made.model, made.player);
        let outfit = made.outfit.as_ref().map(|o| json::parse(&o.to_string()).unwrap_or(Js::Null));
        for &(n, id) in &made.asset_ids {
            self.runtime.state(n).asset_id = Some(id);
        }
        let name = a.get("name").to_js_string();
        let p = {
            let Replay { server, runtime, .. } = self;
            runtime.add_player(&mut server.model, &name, a.get("userId").to_number(), Some(model), Some(player), outfit)
        };
        let m = &self.server.model;
        let mut out = Vec::new();
        depth_first(m, p, &mut out);
        if let Some(rbx_model::Value::Ref(c)) = m.get(p, rbx_model::sym("Character")) {
            depth_first(m, c, &mut out);
        }
        self.last_player_ids = out;
    }
}
