//! The host side of the prelude's calls: `gameserver/server-runtime.mjs`'s
//! `LuauRuntime` over an rbx-model [`DataModel`].
//!
//! The prelude sends lines (`C` requests, `P` prints, `E` errors); the host
//! answers requests (`R`) and sends its own lines (`S` run a script, `K`
//! stop one, `F` fire a connection, `B` barrier, `X` shutdown, `I` invoke a
//! callback, `V` an InvokeClient result) to [`Runtime::out`], which the VM
//! hands to the prelude's `__dispatch`. The answers are the Node.js
//! runtime's, text for text (tools/rust/rpc-trace.mjs compares them).
//!
//! The DataModel's changes and events reach the runtime in the order they
//! happened ([`DataModel::take_journal`]); [`Runtime::pump`] handles them as
//! the Node.js listeners do (scripts start and stop as they enter and leave
//! Workspace / ServerScriptService, connections fire).

use crate::api::{Api, PropInfo};
use crate::json::{self, Js, Obj};
use crate::values::*;
use rbx_model::{sym, DataModel, Entry, NodeId, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::rc::Rc;

pub(crate) type R<T> = Result<T, String>;

/// Whether node is in the game tree (not removed, not destroyed).
pub(crate) fn in_tree(m: &DataModel, n: NodeId) -> bool {
    let mut p = Some(n);
    while let Some(x) = p {
        if x == NodeId::ROOT {
            return !m.is_destroyed(n);
        }
        p = m.parent(x);
    }
    false
}

/// Per-node state the Node.js runtime keeps on its Node objects.
#[derive(Default, Clone, Debug)]
pub struct NodeState {
    pub ran: bool,
    pub callbacks: Vec<String>,
    /// `node.attributes` (plain values) and `node.attrRaw` (as Luau sent them); None: still the place's.
    pub attributes: Option<Vec<(String, Js)>>,
    pub attr_raw: Option<Vec<(String, Js)>>,
    pub asset_id: Option<f64>,
    pub seat_part: Option<NodeId>,
    pub seat_weld: Option<NodeId>,
    pub sat_at: Option<f64>,
    pub left_seat_at: Option<f64>,
    pub state: Option<f64>,
    pub disabled_states: Option<Vec<f64>>,
    pub description: Option<NodeId>,
    pub move_token: f64,
    pub scale: Option<f64>,
    pub removed_at: Option<f64>,
    pub spawned_at: Option<f64>,
    pub starter_copies: bool,
    /// The owner a script gave the part with SetNetworkOwner (Js::Null: the server); None: automatic
    /// (SetNetworkOwnershipAuto, or never set). OHIO's movement anti-cheat takes ownership away and checks it stays away.
    pub net_owner: Option<Js>,
}

/// A connection a script made (`connections`).
#[derive(Clone, Debug)]
pub struct Conn {
    pub id: u64,
    pub node: NodeId,
    pub event: String,
}

/// What the runtime does later (Node.js `setTimeout`s).
#[derive(Clone, Debug, PartialEq)]
pub enum Timer {
    Respawn { player: NodeId, character: NodeId },
    CharacterAdded { player: NodeId, character: NodeId },
    /// A new character's HumanoidRootPart, held anchored since it joined, is let go (`hold_spawn`).
    SpawnRelease { root: NodeId },
    DestroyPlayer { player: NodeId },
    /// What is left of a player being destroyed in pieces (`destroy_chunked`): (node, its children are gone and it can go).
    DestroyChunks { stack: Vec<(NodeId, bool)> },
    MoveToFinish { humanoid: NodeId, token: f64, reached: bool },
    MoveToTick { humanoid: NodeId, token: f64, target: [f64; 3], character: NodeId, root: NodeId, begin: f64, speed: f64 },
    /// A legacy-physics velocity carrier leaves its part.
    Carrier { node: NodeId },
    ShutdownTimeout { token: u64 },
    /// Seat:Sit on a seat that hadn't reached the players' clients yet.
    Sit { seat: NodeId, humanoid: NodeId },
}

/// How long a seat a script places takes to be sat on (ms): on Roblox the
/// client sits once the seat has reached it (Seat.Occupant changes then, not
/// at Seat:Sit), and it touches a seat only once it has it. GOATED(ECH)'s
/// sync seats are made under both players and seated at once; their own
/// script listens for Occupant only a second after they appear (it makes
/// them invisible while occupied).
pub const NEW_SEAT_MS: f64 = 1250.0;

/// What the runtime asks of the game around it (players' sessions).
#[derive(Clone, Debug)]
pub enum Outbound {
    /// FireClient / FireAllClients: OnClientEvent on the client of `player`.
    Fire { player: NodeId, node: NodeId, values: Vec<Js> },
    /// InvokeClient: RemoteOnInvokeClient; the answer goes to [`Runtime::invoke_client_done`].
    Invoke { player: NodeId, node: NodeId, values: Vec<Js>, token: u64 },
    /// Another event to a client (chat, friend notices).
    Event { player: NodeId, node: NodeId, event: String, values: Vec<Js> },
    /// An invokeCallback finished (OnServerInvoke): its results or error.
    Invoked { token: u64, result: Result<Vec<Js>, String> },
    /// A barrier (settled / shutdown) was reached.
    Barrier { token: u64 },
}

/// Something a server gets from Roblox through the main process
/// (gameserver/roblox-fetch.mjs): a catalog item, a Roblox user.
#[derive(Clone, Debug)]
pub enum Fetch {
    Pending,
    Done(Js),
    Failed(String),
}

#[derive(Default, Debug, Clone)]
pub struct Stats {
    pub scripts: u64,
    pub requests: u64,
    pub errors: u64,
    pub prints: u64,
    pub missing: Vec<(String, u64)>,
}

pub const ALIAS_NAMES: [(&str, &str); 12] = [
    ("Size", "size"),
    ("Color", "Color3uint8"),
    ("Shape", "shape"),
    ("FormFactor", "formFactorRaw"),
    ("className", "ClassName"),
    ("Health", "Health_XML"),
    ("Text", "Text"),
    ("Velocity", "Velocity"),
    ("AssemblyLinearVelocity", "Velocity"),
    ("AssemblyAngularVelocity", "RotVelocity"),
    ("CoordinateFrame", "CFrame"),
    ("WorldPivot", "WorldPivotData"),
];

fn alias_class(name: &str) -> Option<&'static str> {
    Some(match name {
        "Size" | "Color" | "Shape" | "FormFactor" | "Velocity" | "AssemblyLinearVelocity" | "AssemblyAngularVelocity" => "BasePart",
        "Health" => "Humanoid",
        "CoordinateFrame" => "Camera",
        "WorldPivot" => "Model",
        _ => return None,
    })
}

pub fn alias_of(name: &str) -> Option<&'static str> {
    ALIAS_NAMES.iter().find(|(k, _)| *k == name).map(|(_, v)| *v)
}

/// `canonical(name)`: the first letter upper case.
pub fn canonical(name: &str) -> String {
    let mut c = name.chars();
    match c.next() {
        Some(f) => f.to_uppercase().chain(c).collect(),
        None => String::new(),
    }
}

const GENERIC_EVENTS: [&str; 8] = ["Changed", "ChildAdded", "ChildRemoved", "DescendantAdded", "DescendantRemoving", "AncestryChanged", "Destroying", "AttributeChanged"];

const METHOD_NAMES: [&str; 64] = [
    "FindFirstChild", "FindFirstChildOfClass", "FindFirstChildWhichIsA", "GetChildren", "Children", "GetDescendants", "Clone", "Destroy", "Remove",
    "ClearAllChildren", "IsA", "IsDescendantOf", "GetFullName", "GetService", "Service", "FindService", "MakeJoints", "BreakJoints", "Play", "Stop",
    "Pause", "GetMinutesAfterMidnight", "SetMinutesAfterMidnight", "GetPlayers", "GetPlayerFromCharacter", "PlayerFromCharacter", "TakeDamage",
    "SetNetworkOwner", "SetNetworkOwnershipAuto", "GetNetworkOwner", "CanSetNetworkOwnership", "GetAttribute", "GetAttributes", "SetAttribute", "AddTag",
    "RemoveTag", "HasTag", "GetTags", "Raycast", "GetPartsInPart", "GetPartBoundsInRadius", "Fire", "FireServer", "FireClient", "FireAllClients",
    "InvokeServer", "InvokeClient", "LoadCharacter", "IsInGroup", "IsFriendsWith", "IsBestFriendsWith", "GetRankInGroup", "GetRoleInGroup",
    "HasAppearanceLoaded", "Kick", "GetMass", "SetPrimaryPartCFrame", "PivotTo", "TranslateBy", "MoveTo", "SetPrimaryPartCFrameAsync",
    "GetPrimaryPartCFrame", "GetPivot", "GetModelCFrame",
];

pub const JOINT_CLASSES: [&str; 11] = ["Snap", "Weld", "Glue", "ManualWeld", "ManualGlue", "Motor", "Motor6D", "Rotate", "RotateP", "RotateV", "WeldConstraint"];
const RAW_ARG_METHODS: [&str; 4] = ["Fire", "FireClient", "FireAllClients", "InvokeClient"];

/// `{ $enum: "Enum.Item", v }`.
pub fn enum_out(api: &Api, enum_name: &str, v: f64) -> Js {
    let name = api.enum_item_name(enum_name, v).unwrap_or_else(|| crate::json::number_to_string(v));
    json::obj([("$enum", Js::from(format!("{enum_name}.{name}"))), ("v", Js::Num(v))])
}

pub fn ref_of(n: NodeId) -> Js {
    json::obj([("$i", Js::Num(n.0 as f64))])
}

fn prop(v: Js) -> Js {
    json::obj([("kind", Js::str("prop")), ("v", v)])
}

/// The runtime (see the module docs).
pub struct Runtime {
    pub api: Rc<Api>,
    pub place_id: Option<f64>,
    /// `model.startedAt` (ms).
    pub started_at: f64,
    pub conns: Vec<Conn>,
    /// The AncestryChanged (kind 0) and DescendantRemoving (kind 1) connections: (id, node, kind),
    /// checked on every parent change, so kept apart from `conns`.
    tree_conns: Vec<(u64, NodeId, u8)>,
    next_connection: u64,
    pub stats: Stats,
    /// Players with a client attached (remotes.mjs `runtime.clients`), in the order they attached.
    pub clients: Vec<NodeId>,
    invokes: HashSet<u64>,
    pub(crate) next_token: u64,
    barriers: HashSet<u64>,
    /// BindableEvent fires that found no connection: fired again once the scripts queued before them had their first
    /// run (barrier token, node, args, count). OHIO enables a cloned Script and fires its BindableEvent at once; on
    /// Roblox the script connects first.
    deferred_fires: Vec<(u64, NodeId, Vec<Js>, usize)>,
    pub(crate) nodes: HashMap<NodeId, NodeState>,
    /// Player -> a detached copy of their first character.
    pub(crate) templates: Vec<(NodeId, NodeId)>,
    /// HumanoidRootParts held anchored since their character joined (`hold_spawn`), until CharacterAdded's scripts had their chance
    /// to move it; one a script sets Anchored on is the script's from then on.
    pub(crate) spawn_held: HashSet<NodeId>,
    /// UserId -> the avatar they wear (avatar.mjs applyAvatar).
    pub(crate) outfits: Option<Vec<(f64, Js)>>,
    pending_stops: Option<Vec<NodeId>>,
    /// Lines for the prelude's `__dispatch`, in order.
    pub out: VecDeque<String>,
    /// What the game around has to do (sessions), in order.
    pub outbound: VecDeque<Outbound>,
    /// (due ms, timer), in the order they were set.
    pub timers: Vec<(f64, Timer)>,
    /// The clock (ms since 1970): the server's, or the trace's in a replay.
    pub clock: f64,
    pub(crate) asset_templates: HashMap<String, Option<Vec<NodeId>>>,
    pub(crate) asset_index: Option<Js>,
    pub(crate) temp_animations: Vec<(String, NodeId)>,
    /// Seats a script placed in the game, and when (`seatsAdded`): see NEW_SEAT_MS.
    pub seats_added: HashMap<NodeId, f64>,
    job_id: Option<String>,
    random: u32,
    pub(crate) datastores: Option<crate::datastore::DataStoreFile>,
    pub data_file: Option<std::path::PathBuf>,
    /// The VM is running (Node.js: `this.child`).
    pub started: bool,
    pub closing: Option<u64>,
    /// Players:GetNameFromUserIdAsync / GetUserIdFromNameAsync for people not in this game.
    pub lookup_user: Option<Box<dyn Fn(&Js) -> Js>>,
    /// Asks the main process for (kind, key) (`this.fetchRoblox`): its answer
    /// comes back through [`Runtime::fetch_result`].
    pub fetch_roblox: Option<Box<dyn Fn(&str, &str)>>,
    /// "kind:key" -> what came back, and when (ms) (`this.fetched`).
    pub(crate) fetched: HashMap<String, (Fetch, f64)>,
    /// Roblox user ids this server looked up (`this.robloxUsers`): id -> name.
    pub(crate) roblox_users: Vec<(f64, String)>,
    /// Whose id the latest GetUserIdFromNameAsync of it gave (`this.lookedUp`): true for a Roblox user's.
    pub(crate) looked_up: Vec<(f64, bool, f64)>,
    /// Legacy physics (game-host.mjs `legacyPhysics`): velocity carriers.
    pub legacy_physics: bool,
    /// Humanoids sitting in a seat (`sit_now` .. `unsit`): when the seat or its SeatWeld
    /// leaves the game, they stand up at once, as on Roblox.
    pub(crate) seated: Vec<NodeId>,
    pub log: Box<dyn FnMut(&str)>,
    pumping: bool,
    /// A request is being answered (stops ride on the reply).
    pub(crate) in_request: bool,
    pub(crate) deterministic: bool,
    /// The trace (RPC_TRACE) of this runtime, if on.
    pub trace: Option<crate::trace::TraceWriter>,
    pub(crate) inside: bool,
    /// Terrain and TerrainRegion voxel grids (`node.terrain`) and the SmoothGrid value each was read from.
    pub(crate) grids: HashMap<NodeId, (rbx_replication::terrain::TerrainGrid, Option<Value>)>,
}

impl Runtime {
    /// Instances the runtime keeps state for (MEMORY_REPORT).
    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }
}

impl Runtime {
    pub fn new(api: Rc<Api>, place_id: Option<f64>, data_file: Option<std::path::PathBuf>, clock: f64) -> Runtime {
        Runtime {
            api,
            place_id,
            started_at: clock,
            conns: Vec::new(),
            tree_conns: Vec::new(),
            next_connection: 1,
            stats: Stats::default(),
            clients: Vec::new(),
            invokes: HashSet::new(),
            next_token: 1,
            barriers: HashSet::new(),
            deferred_fires: Vec::new(),
            nodes: HashMap::new(),
            templates: Vec::new(),
            spawn_held: HashSet::new(),
            outfits: None,
            pending_stops: None,
            out: VecDeque::new(),
            outbound: VecDeque::new(),
            timers: Vec::new(),
            clock,
            asset_templates: HashMap::new(),
            asset_index: None,
            temp_animations: Vec::new(),
            seats_added: HashMap::new(),
            job_id: None,
            random: 1,
            datastores: None,
            data_file,
            started: false,
            closing: None,
            lookup_user: None,
            fetch_roblox: None,
            fetched: HashMap::new(),
            roblox_users: Vec::new(),
            looked_up: Vec::new(),
            legacy_physics: false,
            seated: Vec::new(),
            log: Box::new(|line| eprintln!("{line}")),
            pumping: false,
            in_request: false,
            deterministic: std::env::var("RPC_DETERMINISTIC").is_ok_and(|v| v == "1"),
            trace: None,
            inside: false,
            grids: HashMap::new(),
        }
    }

    /// `#need(kind, key)`: what this server has of something it gets from
    /// Roblox; the first time, it is asked for. A failure is asked again
    /// after a minute; nothing back in 2 minutes is a failure.
    pub(crate) fn need(&mut self, kind: &str, key: &str) -> Fetch {
        let id = format!("{kind}:{}", key.to_lowercase());
        let now = self.clock;
        if let Some((state, at)) = self.fetched.get(&id).cloned() {
            let age = now - at;
            match state {
                Fetch::Pending if age > 120_000.0 => {
                    self.fetched.insert(id, (Fetch::Failed("no answer".into()), now));
                    return Fetch::Failed("no answer".into());
                }
                Fetch::Failed(_) if age > 60_000.0 => {}
                Fetch::Done(_) if age > 600_000.0 => {}
                state => return state,
            }
        }
        let Some(ask) = self.fetch_roblox.as_ref() else {
            return Fetch::Failed("this server can't reach Roblox".into());
        };
        ask(kind, key);
        self.fetched.insert(id, (Fetch::Pending, now));
        Fetch::Pending
    }

    /// The main process's answer to a fetch ("fetched").
    pub fn fetch_result(&mut self, kind: &str, key: &str, result: Result<Js, String>) {
        let id = format!("{kind}:{}", key.to_lowercase());
        if kind == "asset" {
            // A downloaded item is read from the asset store the next time it is asked for.
            if matches!(self.asset_templates.get(key), Some(None)) {
                self.asset_templates.remove(key);
            }
            self.asset_index = None;
        }
        if !self.fetched.contains_key(&id) {
            return;
        }
        let state = match result {
            Ok(v) => Fetch::Done(v),
            Err(e) => Fetch::Failed(e),
        };
        self.fetched.insert(id, (state, self.clock));
    }

    /// The catalog item a worn accessory or clothing came from (Node.js `node.assetId`).
    pub fn set_asset_id(&mut self, n: NodeId, id: f64) {
        self.state(n).asset_id = Some(id);
    }

    pub(crate) fn add_barrier(&mut self, token: u64) {
        self.barriers.insert(token);
    }

    pub(crate) fn take_barrier(&mut self, token: u64) -> bool {
        self.barriers.remove(&token)
    }

    pub(crate) fn add_invoke(&mut self, token: u64) {
        self.invokes.insert(token);
    }

    /// The node's attribute values as scripts see them, for tests and the replay.
    pub fn attribute_names(&self, n: NodeId) -> Vec<String> {
        self.st(n).and_then(|s| s.attributes.as_ref()).map(|a| a.iter().map(|(k, _)| k.clone()).collect()).unwrap_or_default()
    }

    pub(crate) fn state(&mut self, n: NodeId) -> &mut NodeState {
        self.nodes.entry(n).or_default()
    }

    pub(crate) fn st(&self, n: NodeId) -> Option<&NodeState> {
        self.nodes.get(&n)
    }

    pub(crate) fn log(&mut self, line: &str) {
        (self.log)(line);
    }

    // ---- lines -------------------------------------------------------------------------

    /// Sends a line to the prelude.
    pub(crate) fn send(&mut self, kind: char, message: Js) {
        let line = format!("{kind}{}", message.to_json());
        if let Some(t) = &mut self.trace {
            t.line("out", &line, self.clock);
        }
        self.out.push_back(line);
    }

    /// A line from the prelude; the reply line for a request.
    pub fn on_line(&mut self, m: &mut DataModel, line: &str) -> Option<String> {
        if let Some(t) = &mut self.trace {
            t.line("in", line, self.clock);
        }
        let mut chars = line.chars();
        let kind = chars.next()?;
        let body = chars.as_str();
        match kind {
            'E' => {
                self.stats.errors += 1;
                self.log(&format!("[luau] host error: {body}"));
                None
            }
            'P' => {
                let v = json::parse(body).unwrap_or(Js::Null);
                let level = v.get("level").to_js_string();
                if level == "error" {
                    self.stats.errors += 1;
                } else {
                    self.stats.prints += 1;
                }
                let text = v.get("text").to_js_string();
                self.log(&format!("[luau {level}] {text}"));
                None
            }
            'C' => {
                let was = std::mem::replace(&mut self.inside, true);
                let reply = self.request(m, body);
                self.inside = was;
                Some(reply)
            }
            _ => None,
        }
    }

    fn request(&mut self, m: &mut DataModel, body: &str) -> String {
        self.stats.requests += 1;
        self.pending_stops = Some(Vec::new());
        self.in_request = true;
        let result = json::parse(body).map_err(|e| e.to_string()).and_then(|req| self.handle(m, &req));
        self.pump(m);
        self.in_request = false;
        let mut reply = match result {
            Ok(v) => json::obj([("ok", Js::Bool(true)), ("v", v)]),
            Err(e) => json::obj([("ok", Js::Bool(false)), ("e", Js::from(e))]),
        };
        let stops = self.pending_stops.take().unwrap_or_default();
        if !stops.is_empty() {
            if let Js::Obj(o) = &mut reply {
                Rc::make_mut(o).set("k", Js::arr(stops.iter().map(|n| Js::Num(n.0 as f64)).collect()));
            }
        }
        let text = format!("R{}", reply.to_json());
        if let Some(t) = &mut self.trace {
            t.line("out", &text, self.clock);
        }
        text
    }

    // ---- marshalling ---------------------------------------------------------------------

    /// `#out(value, key)`.
    pub fn out(&self, v: &Js, key: &str) -> Js {
        match v {
            Js::Node(n) => ref_of(*n),
            Js::Undef => Js::Null,
            Js::Obj(o) => {
                if o.first_key().is_some_and(|k| k.starts_with('$')) {
                    v.clone()
                } else {
                    Js::Null
                }
            }
            Js::Num(_) if key == "BrickColor" => json::obj([("$bc", v.clone())]),
            Js::Arr(a) if a.iter().all(|x| matches!(x, Js::Num(_))) => match a.len() {
                12 => json::obj([("$cf", v.clone())]),
                3 => {
                    let lower = key.to_lowercase();
                    if lower.contains("color") || lower.contains("colour") || key == "Color3uint8" {
                        json::obj([("$c3", v.clone())])
                    } else {
                        json::obj([("$v3", v.clone())])
                    }
                }
                _ => v.clone(),
            },
            _ => v.clone(),
        }
    }

    /// `#out` of a stored value.
    pub fn out_value(&self, v: &Value, key: &str) -> Js {
        self.out(&js_of(v), key)
    }

    /// A property's type for Luau (`typeOf(node, key, requested)`).
    pub fn type_of(&self, m: &DataModel, n: NodeId, key: &str, requested: &str) -> Option<String> {
        let class = m.class_name(n);
        let info = self.api.property(&class, requested).or_else(|| if key != requested { self.api.property(&class, key) } else { None });
        if let Some(info) = info {
            return match info.category {
                'E' => Some(format!("Enum:{}", info.ty)),
                'D' => Some(info.ty),
                _ => None,
            };
        }
        crate::filetypes::file_type(m, &class, key).map(str::to_string)
    }

    /// `#outProp(node, key, requested)`.
    pub fn out_prop(&self, m: &DataModel, n: NodeId, key: &str, requested: &str) -> Js {
        // An int64 from the place file (IntValue.Value, IntConstrainedValue.Value/MinValue/MaxValue) is a number in
        // Luau, not the string js_of keeps it as (OHIO's player data check: typeof(pd.Bank.Value) == "number").
        if key != "Source" {
            if let Some(Value::Int64(x)) = m.get(n, sym(key)) {
                return Js::Num(x as f64);
            }
        }
        let v = m.get(n, sym(key)).map(|v| js_of(&v)).unwrap_or(Js::Undef);
        let ty = self.type_of(m, n, key, requested);
        self.typed(&v, ty.as_deref(), key)
    }

    /// `#typed(value, type, key)`.
    pub fn typed(&self, v: &Js, ty: Option<&str>, key: &str) -> Js {
        if v.is_nullish() {
            return Js::Null;
        }
        let Some(ty) = ty else { return self.out(v, key) };
        if matches!(v, Js::Node(_)) {
            return self.out(v, key);
        }
        if let Some(enum_name) = ty.strip_prefix("Enum:") {
            match v {
                Js::Num(n) => return enum_out(&self.api, enum_name, *n),
                Js::Str(s) => {
                    if let Some(x) = self.api.enum_item_value(enum_name, s) {
                        return json::obj([("$enum", Js::from(format!("{enum_name}.{s}"))), ("v", Js::Num(x))]);
                    }
                    return self.out(v, key);
                }
                _ => return self.out(v, key),
            }
        }
        let tag = |k: &str, x: Js| json::obj([(k, x)]);
        match ty {
            "Vector2" => if v.is_nums(2) { tag("$v2", v.clone()) } else { self.out(v, key) },
            "Vector2int16" => if v.is_nums(2) { tag("$v2i", v.clone()) } else { Js::Null },
            "Vector3int16" => if v.is_nums(3) { tag("$v3i", v.clone()) } else { Js::Null },
            "UDim" => if v.is_nums(2) { tag("$ud", v.clone()) } else { Js::Null },
            "UDim2" => {
                if let Js::Arr(a) = v {
                    if a.len() == 2 && matches!(a[0], Js::Arr(_)) {
                        return tag("$ud2", Js::arr(vec![a[0].at(0).clone(), a[0].at(1).clone(), a[1].at(0).clone(), a[1].at(1).clone()]));
                    }
                }
                if v.is_nums(4) { tag("$ud2", v.clone()) } else { Js::Null }
            }
            "Rect" => if v.is_nums(4) { tag("$rect", v.clone()) } else { Js::Null },
            "NumberRange" => match v {
                Js::Num(n) => tag("$nr", Js::nums(&[*n, *n])),
                x if x.is_object() => {
                    let min = if x.get("Min").is_nullish() { Js::Num(0.0) } else { x.get("Min").clone() };
                    let max = if !x.get("Max").is_nullish() { x.get("Max").clone() } else if !x.get("Min").is_nullish() { x.get("Min").clone() } else { Js::Num(0.0) };
                    tag("$nr", Js::nums(&[min.to_number(), max.to_number()]))
                }
                _ => Js::Null,
            },
            "NumberSequence" => match v {
                Js::Num(n) => tag("$ns", Js::arr(vec![Js::nums(&[0.0, *n, 0.0]), Js::nums(&[1.0, *n, 0.0])])),
                Js::Arr(a) => {
                    let or0 = |x: &Js| if x.is_nullish() { Js::Num(0.0) } else { x.clone() };
                    tag("$ns", Js::arr(a.iter().map(|k| Js::arr(vec![or0(k.get("Time")), or0(k.get("Value")), or0(k.get("Envelope"))])).collect()))
                }
                _ => Js::Null,
            },
            "ColorSequence" => match v {
                Js::Arr(a) => {
                    let pts = a
                        .iter()
                        .map(|k| {
                            let mut out = vec![if k.get("Time").is_nullish() { Js::Num(0.0) } else { k.get("Time").clone() }];
                            match k.get("Color") {
                                Js::Arr(c) => out.extend(c.iter().cloned()),
                                c if c.is_nullish() => out.extend([Js::Num(1.0), Js::Num(1.0), Js::Num(1.0)]),
                                _ => {}
                            }
                            Js::arr(out)
                        })
                        .collect();
                    tag("$cs", Js::arr(pts))
                }
                _ => Js::Null,
            },
            "Font" => {
                let mut value = v.clone();
                if let Js::Str(s) = v {
                    if s.starts_with('{') {
                        match json::parse(s) {
                            Ok(x) => value = x,
                            Err(_) => return Js::Null,
                        }
                    }
                }
                if !value.is_object() {
                    return Js::Null;
                }
                let first = |a: &Js, b: &Js, d: Js| if !a.is_nullish() { a.clone() } else if !b.is_nullish() { b.clone() } else { d };
                let family = first(value.get("family"), value.get("Family"), Js::str("rbxasset://fonts/families/SourceSansPro.json"));
                let weight = first(value.get("weight"), value.get("Weight"), Js::Num(400.0)).to_number();
                let italic = value.get("italic").truthy() || value.get("Style").as_str() == Some("Italic");
                tag("$font", Js::arr(vec![family, Js::Num(weight), Js::str(if italic { "Italic" } else { "Normal" })]))
            }
            "PhysicalProperties" => {
                if v.is_object() && v.get("CustomPhysics").truthy() {
                    let or1 = |x: &Js| if x.is_nullish() { Js::Num(1.0) } else { x.clone() };
                    tag("$pp", Js::arr(vec![v.get("Density").clone(), v.get("Friction").clone(), v.get("Elasticity").clone(), or1(v.get("FrictionWeight")), or1(v.get("ElasticityWeight"))]))
                } else {
                    Js::Null
                }
            }
            "Faces" => if v.is_object() { tag("$faces", v.clone()) } else { Js::Null },
            "Axes" => if v.is_object() { tag("$axes", v.clone()) } else { Js::Null },
            "Ray" => if matches!(v, Js::Arr(a) if a.len() == 2) { tag("$ray", v.clone()) } else { Js::Null },
            "Color3" | "Color3uint8" => {
                if v.is_nums(3) {
                    let n = v.numbers().unwrap();
                    if n.iter().all(|&c| c <= 1.0) {
                        tag("$c3", v.clone())
                    } else {
                        tag("$c3", Js::nums(&n.iter().map(|c| c / 255.0).collect::<Vec<_>>()))
                    }
                } else {
                    Js::Null
                }
            }
            "Vector3" => if v.is_nums(3) { tag("$v3", v.clone()) } else { self.out(v, key) },
            "CFrame" | "OptionalCoordinateFrame" => if v.is_nums(12) { tag("$cf", v.clone()) } else { Js::Null },
            "BrickColor" => if matches!(v, Js::Num(_)) { tag("$bc", v.clone()) } else { Js::Null },
            "DateTime" => if matches!(v, Js::Num(_)) { tag("$dt", v.clone()) } else { Js::Null },
            _ => self.out(v, key),
        }
    }

    /// `#in(value)`.
    pub fn input(&self, m: &DataModel, v: &Js) -> R<Js> {
        let (Js::Obj(_) | Js::Arr(_)) = v else { return Ok(v.clone()) };
        if let Js::Arr(a) = v {
            return Ok(Js::arr(a.iter().map(|x| self.input(m, x)).collect::<R<Vec<_>>>()?));
        }
        if v.has("$i") {
            return Ok(Js::Node(self.node(m, v.get("$i"))?));
        }
        for k in ["$v3", "$cf", "$c3"] {
            if v.get(k).truthy() {
                return Ok(v.get(k).clone());
            }
        }
        if v.has("$bc") {
            return Ok(v.get("$bc").clone());
        }
        if v.has("$enum") {
            return Ok(v.get("v").clone());
        }
        if v.get("$ud2").truthy() {
            let u = v.get("$ud2");
            return Ok(Js::arr(vec![Js::arr(vec![u.at(0).clone(), u.at(1).clone()]), Js::arr(vec![u.at(2).clone(), u.at(3).clone()])]));
        }
        for k in ["$ud", "$v2", "$v2i", "$v3i"] {
            if v.get(k).truthy() {
                return Ok(v.get(k).clone());
            }
        }
        if v.get("$nr").truthy() {
            return Ok(json::obj([("Min", v.get("$nr").at(0).clone()), ("Max", v.get("$nr").at(1).clone())]));
        }
        if v.get("$ns").truthy() {
            let pts = v.get("$ns").as_arr().unwrap_or(&[]).iter().map(|p| json::obj([("Time", p.at(0).clone()), ("Value", p.at(1).clone()), ("Envelope", p.at(2).clone())])).collect();
            return Ok(Js::arr(pts));
        }
        if v.get("$cs").truthy() {
            let pts = v
                .get("$cs")
                .as_arr()
                .unwrap_or(&[])
                .iter()
                .map(|p| json::obj([("Time", p.at(0).clone()), ("Color", Js::arr(vec![p.at(1).clone(), p.at(2).clone(), p.at(3).clone()])), ("EnvelopeMaybe", Js::Num(0.0))]))
                .collect();
            return Ok(Js::arr(pts));
        }
        for k in ["$rect", "$ray"] {
            if v.get(k).truthy() {
                return Ok(v.get(k).clone());
            }
        }
        if v.get("$font").truthy() {
            let f = v.get("$font");
            return Ok(json::obj([("family", f.at(0).clone()), ("weight", f.at(1).clone()), ("italic", Js::Bool(f.at(2).as_str() == Some("Italic")))]));
        }
        if v.get("$pp").truthy() {
            let p = v.get("$pp");
            return Ok(json::obj([
                ("CustomPhysics", Js::Bool(true)),
                ("Density", p.at(0).clone()),
                ("Friction", p.at(1).clone()),
                ("Elasticity", p.at(2).clone()),
                ("FrictionWeight", p.at(3).clone()),
                ("ElasticityWeight", p.at(4).clone()),
            ]));
        }
        for k in ["$faces", "$axes"] {
            if v.get(k).truthy() {
                return Ok(v.get(k).clone());
            }
        }
        if v.has("$dt") {
            return Ok(v.get("$dt").clone());
        }
        for k in ["$r3", "$r3i"] {
            if v.get(k).truthy() {
                return Ok(v.get(k).clone());
            }
        }
        Ok(v.clone())
    }

    /// `#node(id)`.
    pub fn node(&self, m: &DataModel, id: &Js) -> R<NodeId> {
        if let Js::Num(n) = id {
            if *n >= 0.0 && n.fract() == 0.0 && *n < u32::MAX as f64 && m.exists(NodeId(*n as u32)) {
                return Ok(NodeId(*n as u32));
            }
        }
        Err(format!("Unknown instance {}", id.to_js_string()))
    }

    // ---- requests ---------------------------------------------------------------------------

    fn handle(&mut self, m: &mut DataModel, req: &Js) -> R<Js> {
        let op = req.get("op").to_js_string();
        match op.as_str() {
            "index" => {
                let n = self.node(m, req.get("id"))?;
                self.index(m, n, &req.get("k").to_js_string())
            }
            "set" => {
                let n = self.node(m, req.get("id"))?;
                let v = self.input(m, req.get("v"))?;
                self.set_request(m, n, &req.get("k").to_js_string(), v)?;
                Ok(Js::Null)
            }
            "call" => {
                let n = self.node(m, req.get("id"))?;
                let method = req.get("method").to_js_string();
                let raw_args: Vec<Js> = req.get("args").as_arr().map(|a| a.to_vec()).unwrap_or_default();
                let name = canonical(&method);
                if RAW_ARG_METHODS.contains(&name.as_str()) {
                    let count = match req.get("n") {
                        Js::Num(x) => *x as usize,
                        _ => raw_args.len(),
                    };
                    return self.call_raw(m, n, &name, &raw_args, count);
                }
                if name == "SetAttribute" {
                    let key = raw_args.first().map(Js::to_js_string).unwrap_or_else(|| "undefined".into());
                    let value = raw_args.get(1).filter(|v| !v.is_nullish()).cloned().unwrap_or(Js::Null);
                    self.ensure_attributes(m, n);
                    let raw = self.state(n).attr_raw.get_or_insert_with(Vec::new);
                    match raw.iter_mut().find(|(k, _)| *k == key) {
                        Some(e) => e.1 = value,
                        None => raw.push((key, value)),
                    }
                }
                let args = raw_args.iter().map(|a| self.input(m, a)).collect::<R<Vec<_>>>()?;
                self.call(m, n, &method, args)
            }
            "setcb" => {
                let n = self.node(m, req.get("id"))?;
                let k = req.get("k").to_js_string();
                let cbs = &mut self.state(n).callbacks;
                if !cbs.contains(&k) {
                    cbs.push(k);
                }
                Ok(Js::Null)
            }
            "tagged" => {
                if matches!(req.get("tag"), Js::Undef) {
                    return Ok(Js::arr(self.all_tags(m).into_iter().map(Js::from).collect()));
                }
                let tag = req.get("tag").to_js_string();
                Ok(Js::arr(m.tagged(&tag).into_iter().map(ref_of).collect()))
            }
            "datastore" => self.data_store(req),
            "barrier" => {
                if let Some(t) = req.get("token").as_num() {
                    let t = t as u64;
                    if let Some(i) = self.deferred_fires.iter().position(|(token, ..)| *token == t) {
                        // (a deferred fire: its connections now, if any; never deferred twice)
                        self.barriers.remove(&t);
                        let (_, n, args, count) = self.deferred_fires.remove(i);
                        let ids: Vec<u64> = self.conns.iter().filter(|c| c.node == n && canonical(&c.event) == "Event").map(|c| c.id).collect();
                        for id in ids {
                            self.send('F', json::obj([("c", Js::Num(id as f64)), ("args", Js::arr(args.clone())), ("n", Js::Num(count as f64))]));
                        }
                        return Ok(Js::Null);
                    }
                    if self.barriers.remove(&t) {
                        self.outbound.push_back(Outbound::Barrier { token: t });
                        self.timers.retain(|(_, x)| *x != Timer::ShutdownTimeout { token: t });
                    }
                }
                Ok(Js::Null)
            }
            "invokeResult" => {
                if let Some(t) = req.get("token").as_num() {
                    let t = t as u64;
                    if self.invokes.remove(&t) {
                        let result = if req.get("ok").truthy() {
                            Ok(req.get("values").as_arr().map(|a| a.to_vec()).unwrap_or_default())
                        } else {
                            Err(req.get("error").to_js_string())
                        };
                        self.outbound.push_back(Outbound::Invoked { token: t, result });
                    }
                }
                Ok(Js::Null)
            }
            "new" => {
                let class = req.get("className").to_js_string();
                let n = self.new_instance(m, &class);
                Ok(ref_of(n))
            }
            "connect" => {
                let id = self.next_connection;
                self.next_connection += 1;
                let node = self.node(m, req.get("id"))?;
                let event = req.get("event").to_js_string();
                match canonical(&event).as_str() {
                    "AncestryChanged" => self.tree_conns.push((id, node, 0)),
                    "DescendantRemoving" => self.tree_conns.push((id, node, 1)),
                    _ => {}
                }
                self.conns.push(Conn { id, node, event });
                Ok(Js::Num(id as f64))
            }
            "disconnect" => {
                let c = req.get("c").to_number();
                self.conns.retain(|x| x.id as f64 != c);
                self.tree_conns.retain(|x| x.0 as f64 != c);
                Ok(Js::Null)
            }
            "brickcolor" => Ok(self.brick_color(req)),
            "enums" => Ok(self.api.enums().clone()),
            "alive" => {
                let alive = match req.get("id") {
                    Js::Num(x) if *x >= 0.0 && x.fract() == 0.0 && m.exists(NodeId(*x as u32)) => {
                        let n = NodeId(*x as u32);
                        self.st(n).is_some_and(|s| s.ran) && !m.is_destroyed(n) && self.is_runnable(m, n)
                    }
                    _ => false,
                };
                Ok(Js::Bool(alive))
            }
            "module" => {
                let n = self.node(m, req.get("id"))?;
                if m.class_name(n) != "ModuleScript" {
                    return Err("Attempted to call require with invalid argument(s).".into());
                }
                let full = m.full_name(n);
                let name = if full.is_empty() { m.name(n).to_string_lossy().into_owned() } else { full };
                let source = match m.get(n, sym("Source")) {
                    None | Some(Value::Nil) => String::new(),
                    Some(v) => js_of(&v).to_js_string(),
                };
                Ok(json::obj([("name", Js::from(name)), ("source", Js::from(source))]))
            }
            "moduleAsset" => {
                let id = req.get("assetId").to_number();
                let n = self.module_asset(m, id)?;
                Ok(ref_of(n))
            }
            "assetInfo" => {
                let key = req.get("id").to_js_string();
                let entry = self.asset_entry(&key);
                Ok(match entry {
                    Some(e) => json::obj([("assetType", e.get("assetTypeId").clone()), ("name", Js::Null)]),
                    None => Js::Null,
                })
            }
            "compress" | "decompress" => self.compress(req, op == "compress"),
            _ => Err(format!("Unknown request {}", req.get("op").to_js_string())),
        }
    }

    /// Every tag of every node (`tagged` with no tag).
    fn all_tags(&self, m: &DataModel) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        let mut add = |t: String| {
            if !out.contains(&t) {
                out.push(t);
            }
        };
        let mut stack = vec![NodeId::ROOT];
        while let Some(n) = stack.pop() {
            for t in m.tags(n) {
                add(t);
            }
            let kids: Vec<NodeId> = m.children(n).collect();
            stack.extend(kids.into_iter().rev());
        }
        out
    }

    fn compress(&self, req: &Js, compress: bool) -> R<Js> {
        let data = crate::base64::decode(&req.get("data").to_js_string());
        let algorithm = if req.get("algorithm").is_nullish() { "Zstd".to_string() } else { req.get("algorithm").to_js_string() };
        let lower = algorithm.to_lowercase();
        let zstd = !(lower.contains("deflate") || lower.contains("zlib") || lower.contains("gzip"));
        let out = if zstd {
            if compress {
                rbx_replication::zstd::compress(&data)
            } else {
                rbx_replication::zstd::decompress(&data).ok_or_else(|| "Unknown frame descriptor".to_string())?
            }
        } else {
            return Err("deflate is not available on this server".into());
        };
        Ok(Js::from(crate::base64::encode(&out)))
    }

    // ---- index -------------------------------------------------------------------------------

    /// The legacy storage name for k on this node's class (`#alias`).
    pub fn alias(&self, m: &DataModel, n: NodeId, k: &str) -> Option<&'static str> {
        let name = if alias_of(k).is_some() { k.to_string() } else { canonical(k) };
        let alias = alias_of(&name)?;
        match alias_class(&name) {
            Some(owner) if !self.api.is_a(&m.class_name(n), owner) => None,
            _ => Some(alias),
        }
    }

    /// `#propertyKey(node, k)`.
    pub fn property_key(&self, m: &DataModel, n: NodeId, k: &str) -> Option<String> {
        if m.has(n, sym(k)) {
            return Some(k.to_string());
        }
        if let Some(a) = self.alias(m, n, k) {
            if m.has(n, sym(a)) {
                return Some(a.to_string());
            }
        }
        if let Some(stored) = self.api.property(&m.class_name(n), k).and_then(|i| i.stored) {
            if m.has(n, sym(&stored)) {
                return Some(stored);
            }
        }
        let lower = k.to_lowercase();
        m.props(n).into_iter().find(|(key, _)| key.to_lowercase() == lower).map(|(key, _)| key.to_string())
    }

    fn get_js(&self, m: &DataModel, n: NodeId, key: &str) -> Js {
        m.get(n, sym(key)).map(|v| js_of(&v)).unwrap_or(Js::Undef)
    }

    /// `#index(node, k)`.
    pub fn index(&mut self, m: &mut DataModel, n: NodeId, k: &str) -> R<Js> {
        let class = m.class_name(n);
        if k == "Parent" {
            return Ok(prop(m.parent(n).map(ref_of).unwrap_or(Js::Null)));
        }
        if class == "Workspace" && k == "DistributedGameTime" {
            return Ok(prop(Js::Num((self.clock - self.started_at) / 1000.0)));
        }
        if class == "Players" && (k == "NumPlayers" || k == "numPlayers") {
            return Ok(prop(Js::Num(m.children(n).filter(|&c| m.class_name(c) == "Player").count() as f64)));
        }
        if n == NodeId::ROOT {
            match k {
                "PlaceId" => {
                    let id = self.place_id.unwrap_or_else(|| std::env::var("PLACE_ID").ok().map(|v| Js::str(&v).to_number()).unwrap_or(1818.0));
                    return Ok(prop(Js::Num(id)));
                }
                "GameId" | "CreatorId" | "PlaceVersion" => return Ok(prop(Js::Num(0.0))),
                "JobId" => {
                    let id = self.job_id.get_or_insert_with(|| {
                        if std::env::var("RPC_DETERMINISTIC").is_ok_and(|v| v == "1") {
                            "00000000-0000-4000-8000-000000000001".to_string()
                        } else {
                            random_uuid()
                        }
                    });
                    return Ok(prop(Js::str(id)));
                }
                "CreatorType" => return Ok(prop(json::obj([("$enum", Js::str("CreatorType.User")), ("v", Js::Num(0.0))]))),
                _ => {}
            }
        }
        if k == "Name" || k == "name" {
            return Ok(prop(self.name_js(m, n)));
        }
        if k == "ClassName" || k == "className" {
            return Ok(prop(Js::str(&class)));
        }
        if let Some(v) = self.computed(m, n, k)? {
            return Ok(prop(v));
        }
        if self.is_method(m, n, k) {
            return Ok(json::obj([("kind", Js::str("method"))]));
        }
        if (k == "Position" || k == "position") && m.has(n, sym("CFrame")) && !m.has(n, sym(k)) {
            let cf = self.get_js(m, n, "CFrame");
            let pos = match &cf {
                Js::Arr(a) => Js::arr(a.iter().take(3).cloned().collect()),
                _ => Js::Undef,
            };
            return Ok(prop(self.out(&pos, "Position")));
        }
        // A hidden data property (API category D: Tags, AttributesSerialize, CollisionGroupData, ...) is not seen by scripts on
        // Roblox, so a child of that name wins: OHIO's player data folders have a child "Tags" (`vf.Tags:FindFirstChild(...)`).
        // (Instance.Attributes too: the API dump lists it, but Roblox gives scripts no such property; OHIO's
        // `PlantsStorage.Media.Attributes` is a ModuleScript.)
        if k == "Attributes" || self.api.property(&class, k).is_some_and(|i| i.category == 'D') {
            if let Some(c) = m.find_first_child(n, k, false) {
                return Ok(prop(ref_of(c)));
            }
        }
        if let Some(key) = self.property_key(m, n, k) {
            return Ok(prop(self.out_prop(m, n, &key, k)));
        }
        if k == "BrickColor" {
            if let Some(c) = m.get(n, sym("Color3uint8")).as_ref().and_then(array_numbers) {
                let rgb: Vec<f64> = if c.iter().all(|&v| v <= 1.0) { c } else { c.iter().map(|v| v / 255.0).collect() };
                let bc = self.brick_color_of_rgb(&rgb);
                return Ok(prop(json::obj([("$bc", Js::Num(bc))])));
            }
        }
        if let Some(v) = read_default(&class, alias_of(k).unwrap_or(k)) {
            let name = alias_of(k).unwrap_or(k);
            let ty = self.type_of(m, n, name, k);
            return Ok(prop(self.typed(&v, ty.as_deref(), name)));
        }
        if (k == "Color" || k == "color") && m.has(n, sym("BrickColor")) {
            let bc = self.get_js(m, n, "BrickColor");
            let rgb = brick_rgb_js(&bc).unwrap_or(0xa3a2a5);
            return Ok(prop(json::obj([("$c3", Js::nums(&rgb_unit(rgb)))])));
        }
        let descriptor = rbx_replication::schema::schema().class_named(&class);
        let canon = canonical(k);
        if GENERIC_EVENTS.contains(&canon.as_str()) || descriptor.is_some_and(|d| d.events.iter().any(|e| e.name == k || e.name == canon)) {
            return Ok(json::obj([("kind", Js::str("event"))]));
        }
        if self.api.has_event(&class, k).is_some() && (self.api.has_exact_member(&class, k) || m.find_first_child(n, k, false).is_none()) {
            return Ok(json::obj([("kind", Js::str("event"))]));
        }
        if let Some(info) = self.api.property(&class, k) {
            if info.name == k || m.find_first_child(n, k, false).is_none() {
                if info.category == 'C' {
                    let holder = n == NodeId::ROOT || class == "Workspace";
                    let found = if holder { m.children(n).find(|&c| m.name(c).is(&info.name) || m.class_name(c) == info.ty.as_str()) } else { None };
                    return Ok(prop(found.map(ref_of).unwrap_or(Js::Null)));
                }
                let d = self.api.default_value(&info);
                let ty = self.type_of(m, n, &info.name, &info.name);
                return Ok(prop(self.typed(&d, ty.as_deref(), &info.name)));
            }
        }
        if let Some(c) = m.find_first_child(n, k, false) {
            return Ok(prop(ref_of(c)));
        }
        if descriptor.is_some_and(|d| d.property(k).is_some()) {
            return Ok(prop(Js::Null));
        }
        Err(format!("{k} is not a valid member of {class} \"{}\"", m.full_name(n)))
    }

    /// `node.name` (the Name property, or the class name).
    pub fn name_js(&self, m: &DataModel, n: NodeId) -> Js {
        match m.get(n, sym("Name")) {
            Some(Value::Nil) | None => Js::str(&m.class_name(n)),
            Some(v) => js_of(&v),
        }
    }

    pub fn name_of(&self, m: &DataModel, n: NodeId) -> String {
        self.name_js(m, n).to_js_string()
    }

    /// `#isMethod(node, k)`.
    fn is_method(&self, m: &DataModel, n: NodeId, k: &str) -> bool {
        if m.has(n, sym(k)) {
            return false;
        }
        let class = m.class_name(n);
        if METHOD_NAMES.contains(&canonical(k).as_str()) {
            // A child of that name on a class without the method is the child (OHIO: a Folder's BindableFunction
            // "LoadCharacter", Events3.LoadCharacter.OnInvoke = ...).
            return self.api.has_function(&class, k).is_some() || m.find_first_child(n, k, false).is_none();
        }
        if self.api.has_function(&class, k).is_none() {
            return false;
        }
        self.api.has_exact_member(&class, k) || m.find_first_child(n, k, false).is_none()
    }

    /// Properties Roblox works out rather than stores (`#computed`); None when k is not one.
    fn computed(&mut self, m: &mut DataModel, n: NodeId, k: &str) -> R<Option<Js>> {
        let class = m.class_name(n);
        let class = class.as_str();
        if class == "Terrain" || class == "TerrainRegion" {
            if let Some(v) = crate::terrain_api::terrain_property(self, m, n, k) {
                return Ok(Some(v));
            }
        }
        let named = |m: &DataModel, p: NodeId, names: &[&str]| -> Option<NodeId> {
            for name in names {
                if let Some(c) = m.children(p).find(|&c| m.name(c).is(name)) {
                    return Some(c);
                }
            }
            None
        };
        if class == "Humanoid" {
            let parent = m.parent(n);
            return Ok(match k {
                "Torso" | "torso" | "RootPart" => Some(parent.and_then(|p| named(m, p, &["HumanoidRootPart", "Torso", "UpperTorso"])).map(ref_of).unwrap_or(Js::Null)),
                "LeftLeg" => Some(parent.and_then(|p| named(m, p, &["Left Leg", "LeftLowerLeg"])).map(ref_of).unwrap_or(Js::Null)),
                "RightLeg" => Some(parent.and_then(|p| named(m, p, &["Right Leg", "RightLowerLeg"])).map(ref_of).unwrap_or(Js::Null)),
                "SeatPart" => {
                    let seat = self.st(n).and_then(|s| s.seat_part);
                    Some(seat.filter(|&s| m.parent(s).is_some()).map(ref_of).unwrap_or(Js::Null))
                }
                "FloorMaterial" => {
                    let root = parent.and_then(|p| named(m, p, &["HumanoidRootPart", "Torso"]));
                    let cf = root.and_then(|r| cframe_of(m, r));
                    let terrain = cf.and_then(|_| m.service("Workspace")).and_then(|w| m.children(w).find(|&c| m.class_name(c) == "Terrain"));
                    let hip = self.get_js(m, n, "HipHeight");
                    let reach = 5.0 + rbx_net::js::max(0.0, if hip.is_nullish() { 0.0 } else { hip.to_number() });
                    let hit = match (terrain, cf) {
                        (Some(t), Some(cf)) => crate::terrain_api::raycast_terrain(self, m, t, [cf[0], cf[1], cf[2]], [0.0, -reach, 0.0], false),
                        _ => None,
                    };
                    Some(match hit {
                        Some(h) => h.material,
                        None => enum_out(&self.api, "Material", 256.0),
                    })
                }
                "MoveDirection" => {
                    if m.has(n, sym(k)) {
                        None
                    } else {
                        Some(json::obj([("$v3", Js::nums(&[0., 0., 0.]))]))
                    }
                }
                _ => None,
            });
        }
        if is_part_class(class) || self.api.is_a(class, "BasePart") {
            return Ok(match k {
                "Mass" | "mass" => Some(Js::Num(self.mass_of(m, n))),
                "AssemblyMass" => {
                    let mut sum = 0.0;
                    for p in self.assembly(m, n, true) {
                        sum += if self.get_js(m, p, "Massless").truthy() && p != n { 0.0 } else { self.mass_of(m, p) };
                    }
                    Some(Js::Num(sum))
                }
                "Orientation" | "Rotation" | "rotation" => cframe_of(m, n).map(|cf| json::obj([("$v3", Js::nums(&euler_of(&cf, if k == "Orientation" { "YXZ" } else { "XYZ" })))])),
                "AssemblyRootPart" => Some(ref_of(n)),
                "AssemblyCenterOfMass" | "CenterOfMass" => cframe_of(m, n).map(|cf| json::obj([("$v3", Js::nums(&cf[..3]))])),
                _ => None,
            });
        }
        if class == "Attachment" && (k == "WorldPosition" || k == "WorldCFrame" || k == "WorldOrientation") {
            let parent_frame = m.parent(n).and_then(|p| cframe_of(m, p));
            let local = cframe_of(m, n).unwrap_or(IDENTITY);
            let world = match parent_frame {
                Some(p) => cf_multiply(&p, &local),
                None => local,
            };
            return Ok(Some(match k {
                "WorldPosition" => json::obj([("$v3", Js::nums(&world[..3]))]),
                "WorldOrientation" => json::obj([("$v3", Js::nums(&euler_of(&world, "YXZ")))]),
                _ => json::obj([("$cf", Js::nums(&world))]),
            }));
        }
        if class == "Attachment" && k == "Orientation" {
            let cf = cframe_of(m, n).unwrap_or(IDENTITY);
            return Ok(Some(json::obj([("$v3", Js::nums(&euler_of(&cf, "YXZ")))])));
        }
        if class == "Players" && k == "LocalPlayer" {
            return Ok(Some(Js::Null));
        }
        if class == "Player" && k == "DisplayName" {
            let d = self.get_js(m, n, "DisplayName");
            return Ok(Some(Js::from(if d.truthy() { d.to_js_string() } else { self.name_of(m, n) })));
        }
        if (class == "Script" || class == "LocalScript") && k == "Enabled" && !m.has(n, sym("Enabled")) {
            return Ok(Some(Js::Bool(!self.get_js(m, n, "Disabled").truthy())));
        }
        if class == "Lighting" && k == "ClockTime" {
            return Ok(Some(Js::Num(self.minutes_of(m, n) / 60.0)));
        }
        if class == "Model" && k == "WorldPivot" && !m.has(n, sym(k)) {
            let stored = m.get(n, sym("WorldPivotData")).as_ref().and_then(array_numbers).filter(|v| v.len() == 12);
            let pivot = match stored {
                Some(v) => Some(cf_of(&v).unwrap()),
                None => self.pivot_of(m, n),
            };
            return Ok(Some(json::obj([("$cf", Js::nums(&pivot.unwrap_or(IDENTITY)))])));
        }
        if class == "Workspace" && k == "CurrentCamera" {
            let camera = match m.children(n).find(|&c| m.class_name(c) == "Camera") {
                Some(c) => c,
                None => {
                    let c = self.new_instance(m, "Camera");
                    m.put(c, sym("Name"), Value::str("Camera"));
                    self.set_parent(m, c, Some(n))?;
                    c
                }
            };
            return Ok(Some(ref_of(camera)));
        }
        Ok(None)
    }

    pub(crate) fn minutes_of(&self, m: &DataModel, n: NodeId) -> f64 {
        let t = self.get_js(m, n, "TimeOfDay");
        let text = if t.is_nullish() { "14:00:00".to_string() } else { t.to_js_string() };
        let parts: Vec<f64> = text.split(':').map(|p| Js::str(p).to_number()).collect();
        let h = parts.first().copied().unwrap_or(f64::NAN);
        let mm = parts.get(1).copied().unwrap_or(f64::NAN);
        let s = parts.get(2).copied().unwrap_or(f64::NAN);
        let s = if s.is_nan() || s == 0.0 { 0.0 } else { s };
        h * 60.0 + mm + s / 60.0
    }

    pub(crate) fn set_minutes(&mut self, m: &mut DataModel, n: NodeId, minutes: f64) {
        let minutes = ((minutes % 1440.0) + 1440.0) % 1440.0;
        let h = (minutes / 60.0).floor();
        let mm = (minutes % 60.0).floor();
        let s = ((minutes * 60.0) % 60.0).floor();
        let pad = |v: f64| {
            let t = crate::json::number_to_string(v);
            if t.chars().count() < 2 {
                format!("0{t}")
            } else {
                t
            }
        };
        let text = format!("{}:{}:{}", pad(h), pad(mm), pad(s));
        self.set(m, n, "TimeOfDay", Value::str(&text));
    }

    // ---- set -----------------------------------------------------------------------------------

    /// `#set(node, k, value)` (value after #in).
    fn set_request(&mut self, m: &mut DataModel, n: NodeId, k: &str, value: Js) -> R<()> {
        let class = m.class_name(n);
        if k == "Parent" {
            let parent = match &value {
                Js::Node(p) => Some(*p),
                v if v.is_nullish() => None,
                _ => return Err("Cannot read properties of undefined (reading 'push')".into()),
            };
            self.set_parent(m, n, parent)?;
            if parent.is_some() {
                self.note_seats(m, n);
            }
            // An accessory put in a character is worn: Roblox's Humanoid welds
            // it on, as Humanoid:AddAccessory does (GOATED(ECH)'s catalog
            // parents the Accessory InsertService:LoadAsset gave it to the character).
            if let Some(p) = parent {
                if self.api.is_a(&class, "Accoutrement") && m.children(p).any(|c| m.class_name(c) == "Humanoid") {
                    if let Some(handle) = m.children(n).find(|&c| m.name(c).is("Handle")) {
                        if !m.children(handle).any(|c| m.class_name(c) == "Weld" && m.name(c).is("AccessoryWeld")) {
                            self.add_accessory(m, Some(p), &Js::Node(n))?;
                        }
                    }
                }
            }
            return Ok(());
        }
        if (k == "Position" || k == "position") && m.has(n, sym("CFrame")) {
            let cf = self.get_js(m, n, "CFrame");
            let mut list: Vec<Js> = cf.as_arr().map(|a| a.to_vec()).ok_or_else(|| "cframe is not iterable".to_string())?;
            let new: Vec<Js> = value.as_arr().map(|a| a.to_vec()).ok_or_else(|| "Spread syntax requires ...iterable[Symbol.iterator] to be a function".to_string())?;
            let end = list.len().min(3);
            list.splice(0..end, new);
            self.set(m, n, "CFrame", value_of(&Js::arr(list)));
            return Ok(());
        }
        if (k == "Orientation" || k == "Rotation") && matches!(self.get_js(m, n, "CFrame"), Js::Arr(_)) && matches!(value, Js::Arr(_)) {
            let cf = self.get_js(m, n, "CFrame").numbers().unwrap_or_default();
            let deg = [value.at(0).to_number(), value.at(1).to_number(), value.at(2).to_number()];
            let r = rotation_from(deg, if k == "Orientation" { "YXZ" } else { "XYZ" });
            let mut out: Vec<f64> = cf.iter().take(3).copied().collect();
            out.extend_from_slice(&r);
            self.set(m, n, "CFrame", value_of(&Js::nums(&out)));
            return Ok(());
        }
        if k == "Anchored" {
            self.spawn_held.remove(&n); // (a script anchors or lets go of it: its call from now on)
        }
        if k == "Enabled" && (class == "Script" || class == "LocalScript") && !m.has(n, sym("Enabled")) {
            self.set(m, n, "Disabled", Value::Bool(!value.truthy()));
            return Ok(());
        }
        if k == "ClockTime" && class == "Lighting" {
            self.set_minutes(m, n, value.to_number() * 60.0);
            return Ok(());
        }
        if class == "Humanoid" && self.st(n).and_then(|s| s.seat_part).is_some() && ((k == "Sit" && value == Js::Bool(false)) || (k == "Jump" && value == Js::Bool(true))) {
            self.unsit(m, n);
        }
        let info = self.api.property(&class, k);
        if let Some(i) = &info {
            if i.read_only {
                return Err(format!("Unable to assign property {}. Property is read only", i.name));
            }
        }
        let mut value = value;
        if let Some(i) = &info {
            if i.category == 'E' && !value.is_nullish() {
                value = self.api.enum_value(&i.ty, &value)?;
            }
        }
        if k == "BrickColor" {
            if let Some(rgb) = brick_rgb_js(&value) {
                self.set(m, n, "Color3uint8", Value::Color3(rgb_unit(rgb)));
            }
        }
        let key = self
            .property_key(m, n, k)
            .or_else(|| self.alias(m, n, k).map(str::to_string))
            .or_else(|| info.as_ref().and_then(|i| i.stored.clone()))
            .or_else(|| info.as_ref().map(|i| i.name.clone()))
            .unwrap_or_else(|| k.to_string());
        let value = value_of(&value);
        // As on Roblox, a script setting a property to the value it has changes nothing: no Changed. OHIO's stats
        // handlers set values from their Changed handlers, and each round fired twice as many as the last (the
        // server's step went from 1 s to minutes).
        if m.get(n, sym(&key)).as_ref() == Some(&value) {
            return Ok(());
        }
        self.set(m, n, &key, value);
        Ok(())
    }

    // ---- model operations, with the listeners -------------------------------------------

    /// `model.set(node, key, value)`.
    /// Notes the seats in n (n included) as just placed (NEW_SEAT_MS).
    fn note_seats(&mut self, m: &DataModel, n: NodeId) {
        let clock = self.clock;
        self.seats_added.retain(|_, at| clock - *at < 10_000.0);
        fn walk(m: &DataModel, n: NodeId, out: &mut Vec<NodeId>) {
            let k = m.class_name(n);
            if k == "Seat" || k == "VehicleSeat" {
                out.push(n);
            }
            for c in m.children(n) {
                walk(m, c, out);
            }
        }
        let mut seats = Vec::new();
        walk(m, n, &mut seats);
        for seat in seats {
            self.seats_added.insert(seat, clock);
        }
    }

    /// When a seat can be sat on (NEW_SEAT_MS after a script placed it), if later than now.
    pub fn seat_ready_at(&self, seat: NodeId) -> Option<f64> {
        self.seats_added.get(&seat).map(|at| at + NEW_SEAT_MS).filter(|&due| due > self.clock)
    }

    pub fn set(&mut self, m: &mut DataModel, n: NodeId, key: &str, value: Value) {
        m.set(n, sym(key), value);
        self.pump(m);
    }

    /// `model.setParent(node, parent)`.
    pub fn set_parent(&mut self, m: &mut DataModel, n: NodeId, parent: Option<NodeId>) -> R<()> {
        let r = m.set_parent(n, parent);
        self.pump(m);
        r
    }

    /// `model.newInstance(className)`.
    pub fn new_instance(&mut self, m: &mut DataModel, class: &str) -> NodeId {
        let n = m.new_instance(class);
        self.pump(m);
        n
    }

    /// `model.destroy(node)`.
    pub fn destroy(&mut self, m: &mut DataModel, n: NodeId) {
        m.destroy(n);
        self.pump(m);
    }

    /// `model.clone(node)`: the copy, with what the runtime keeps per node copied (attributes, asset ids).
    pub fn clone_node(&mut self, m: &mut DataModel, n: NodeId) -> NodeId {
        let copy = m.clone_node(n);
        let mut pairs = vec![(n, copy)];
        let mut i = 0;
        while i < pairs.len() {
            let (a, b) = pairs[i];
            let ka: Vec<NodeId> = m.children(a).collect();
            let kb: Vec<NodeId> = m.children(b).collect();
            pairs.extend(ka.into_iter().zip(kb));
            i += 1;
        }
        for (a, b) in pairs {
            if let Some(s) = self.nodes.get(&a) {
                let (attributes, attr_raw, asset_id) = (s.attributes.clone(), s.attr_raw.clone(), s.asset_id);
                if attributes.is_some() || attr_raw.is_some() || asset_id.is_some() {
                    let t = self.state(b);
                    t.attributes = attributes;
                    t.attr_raw = attr_raw;
                    t.asset_id = asset_id;
                }
            }
        }
        self.pump(m);
        copy
    }

    /// `model.emit(node, event, args)` with JavaScript arguments.
    pub fn emit(&mut self, m: &mut DataModel, n: NodeId, event: &str, args: Vec<Js>) {
        self.pump(m);
        self.fire(n, event, &args);
    }

    /// The DataModel's changes and events since the last call, handled in
    /// order as the Node.js listeners handle them (see the module docs).
    pub fn pump(&mut self, m: &mut DataModel) {
        if self.pumping {
            return;
        }
        self.pumping = true;
        let mut pending: VecDeque<Entry> = m.take_journal().into();
        while let Some(e) = pending.pop_front() {
            self.journal_entry(m, e);
            let new = m.take_journal();
            for x in new.into_iter().rev() {
                pending.push_front(x);
            }
        }
        self.pumping = false;
    }

    fn journal_entry(&mut self, m: &mut DataModel, e: Entry) {
        match e {
            Entry::Event(ev) => {
                let args: Vec<Js> = ev.args.iter().map(js_of).collect();
                self.fire(ev.node, ev.name, &args);
                if ev.name == "Died" {
                    self.on_died(m, ev.node);
                }
            }
            Entry::Change(change) => {
                if matches!(change, rbx_model::Change::Parent { .. }) && !self.seated.is_empty() {
                    self.seat_listener(m);
                }
                if self.started {
                    if let rbx_model::Change::Parent { node, from, to } = &change {
                        if !self.tree_conns.is_empty() {
                            self.ancestry_listener(m, *node, *from, *to);
                        }
                    }
                    self.script_listener(m, &change);
                }
                if self.legacy_physics {
                    self.legacy_listener(m, &change);
                }
            }
        }
    }

    /// A seat, or its SeatWeld, left the game (a script destroyed the seat): whoever sat in it
    /// stands up now. Roblox does it at once (Sit false, SeatPart nil, Seated); GOATED(ECH)
    /// destroys its sync seats and right after checks Humanoid.Sit to decide whether to
    /// make new ones, so a Sit still true until the client's next update left the players
    /// without seats after every animation switch.
    fn seat_listener(&mut self, m: &mut DataModel) {
        let gone: Vec<NodeId> = self
            .seated
            .iter()
            .copied()
            .filter(|&h| {
                let st = self.st(h);
                let seat_gone = st.and_then(|s| s.seat_part).is_none_or(|seat| !in_tree(m, seat));
                let weld_gone = st.and_then(|s| s.seat_weld).is_some_and(|w| !in_tree(m, w));
                // The sitter left the game (died and respawned, left, a bot removed): its seat is free again. Before,
                // the seat kept its SeatWeld and Occupant for good and every later Seat:Sit on it failed.
                seat_gone || weld_gone || !in_tree(m, h)
            })
            .collect();
        for h in gone {
            self.unsit(m, h);
        }
    }

    /// AncestryChanged(child, parent) on the moved node and its descendants, and DescendantRemoving(node)
    /// on the ancestors it left. Roblox fires both; OHIO's character handlers (PlantsStorage) only clean
    /// up on AncestryChanged, so without it every respawn left a handler running each Heartbeat on the
    /// old character's destroyed stats folder.
    fn ancestry_listener(&mut self, m: &DataModel, node: NodeId, from: Option<NodeId>, to: Option<NodeId>) {
        let mut fires: Vec<(u64, u8)> = Vec::new();
        for &(id, at, kind) in &self.tree_conns {
            let hit = match kind {
                0 => m.is_within(at, node),
                _ => from.is_some_and(|o| m.is_within(o, at)) && !to.is_some_and(|t| m.is_within(t, at)),
            };
            if hit {
                fires.push((id, kind));
            }
        }
        if fires.is_empty() {
            return;
        }
        let ancestry = Js::arr(vec![self.out(&Js::Node(node), ""), to.map_or(Js::Null, |t| self.out(&Js::Node(t), ""))]);
        let removing = Js::arr(vec![self.out(&Js::Node(node), "")]);
        for (id, kind) in fires {
            let (args, n) = if kind == 0 { (ancestry.clone(), 2.0) } else { (removing.clone(), 1.0) };
            self.send('F', json::obj([("c", Js::Num(id as f64)), ("args", args), ("n", Js::Num(n))]));
        }
    }

    /// The runtime's change listener: scripts start and stop.
    fn script_listener(&mut self, m: &mut DataModel, change: &rbx_model::Change) {
        use rbx_model::Change;
        let (node, is_parent, to_some, disabled_key) = match change {
            Change::Parent { node, to, .. } => (*node, true, to.is_some(), false),
            Change::Prop { node, key } => (*node, false, false, *key == "Disabled"),
            _ => return,
        };
        let disabled_value = if disabled_key { m.get(node, sym("Disabled")) } else { None };
        let enabled = disabled_key && disabled_value == Some(Value::Bool(false));
        let disabled = disabled_key && disabled_value == Some(Value::Bool(true));
        if is_parent || disabled {
            self.stop(m, node, disabled);
        }
        if (is_parent && to_some) || enabled {
            if self.is_runnable(m, node) {
                self.run_scripts_in_inner(m, Some(node));
            }
        }
    }

    fn stop(&mut self, m: &DataModel, n: NodeId, disabled: bool) {
        let mut stack = vec![n];
        // Depth first, a node before its children (`stop` recursing in order).
        while let Some(x) = stack.pop() {
            if self.st(x).is_some_and(|s| s.ran) && (disabled || !self.is_runnable(m, x)) {
                self.state(x).ran = false;
                match &mut self.pending_stops {
                    Some(list) => list.push(x),
                    None => self.send('K', json::obj([("id", Js::Num(x.0 as f64))])),
                }
            }
            if !disabled {
                let kids: Vec<NodeId> = m.children(x).collect();
                stack.extend(kids.into_iter().rev());
            }
        }
    }

    /// game-host.mjs legacy physics: a velocity set on a client-owned part
    /// leaves a short-lived carrier the client applies.
    fn legacy_listener(&mut self, m: &mut DataModel, change: &rbx_model::Change) {
        let rbx_model::Change::Prop { node, key } = change else { return };
        let name = match key.as_str() {
            "Velocity" | "AssemblyLinearVelocity" => "__ServerVelocity",
            "RotVelocity" | "AssemblyAngularVelocity" => "__ServerRotVelocity",
            _ => return,
        };
        if !(self.get_js(m, *node, "NetworkOwnerV3").to_number() > 1.0) {
            return;
        }
        let Some(value) = m.get(*node, *key).as_ref().and_then(array_numbers) else { return };
        let carrier = self.new_instance(m, "Vector3Value");
        m.put(carrier, sym("Name"), Value::str(name));
        m.put(carrier, sym("Value"), value_of(&Js::nums(&value)));
        let _ = self.set_parent(m, carrier, Some(*node));
        self.timers.push((self.clock + 1000.0, Timer::Carrier { node: carrier }));
    }

    /// `#fire(node, event, args)`: every connection to it.
    pub fn fire(&mut self, n: NodeId, event: &str, args: &[Js]) {
        if !self.started {
            return;
        }
        let ids: Vec<u64> = self.conns.iter().filter(|c| c.node == n && canonical(&c.event) == event).map(|c| c.id).collect();
        if ids.is_empty() {
            return;
        }
        let marshalled = Js::arr(args.iter().map(|a| self.out(a, "")).collect());
        for id in ids {
            self.send('F', json::obj([("c", Js::Num(id as f64)), ("args", marshalled.clone()), ("n", Js::Num(args.len() as f64))]));
        }
    }

    /// `#fireRaw(node, event, args, n)`: already-marshalled arguments.
    pub fn fire_raw(&mut self, n: NodeId, event: &str, args: &[Js], count: usize) {
        if !self.started {
            return;
        }
        let ids: Vec<u64> = self.conns.iter().filter(|c| c.node == n && canonical(&c.event) == event).map(|c| c.id).collect();
        if ids.is_empty() && event == "Event" && self.deferred_fires.len() < 1000 {
            let token = self.next_token;
            self.next_token += 1;
            self.add_barrier(token);
            self.send('B', json::obj([("token", Js::Num(token as f64))]));
            self.deferred_fires.push((token, n, args.to_vec(), count));
            return;
        }
        for id in ids {
            self.send('F', json::obj([("c", Js::Num(id as f64)), ("args", Js::arr(args.to_vec())), ("n", Js::Num(count as f64))]));
        }
    }

    // ---- scripts -------------------------------------------------------------------------------

    /// `isRunnable(node)`: Workspace, ServerScriptService, a player's Backpack or PlayerGui.
    pub fn is_runnable(&self, m: &DataModel, n: NodeId) -> bool {
        let mut p = Some(n);
        while let Some(x) = p {
            let parent = m.parent(x);
            if parent == Some(NodeId::ROOT) {
                let c = m.class_name(x);
                return c == "Workspace" || c == "ServerScriptService";
            }
            let c = m.class_name(x);
            if (c == "Backpack" || c == "PlayerGui") && parent.is_some_and(|q| m.class_name(q) == "Player") {
                return true;
            }
            if x == NodeId::ROOT {
                break;
            }
            p = parent;
        }
        false
    }

    fn runnable_script(&self, m: &DataModel, n: NodeId) -> bool {
        if m.class_name(n) != "Script" || self.get_js(m, n, "Disabled").truthy() {
            return false;
        }
        let rc = self.get_js(m, n, "RunContext");
        if (if rc.is_nullish() { 0.0 } else { rc.to_number() }) == 2.0 {
            return false;
        }
        match m.get(n, sym("Source")) {
            Some(Value::Str(t)) => !t.js_trim().is_empty(),
            Some(Value::Int64(_)) => true,
            _ => false,
        }
    }

    /// `runScriptsIn(node)`: the enabled server Scripts under node that haven't run.
    pub(crate) fn run_scripts_in_inner(&mut self, m: &DataModel, n: Option<NodeId>) -> usize {
        let Some(n) = n else { return 0 };
        let mut count = 0;
        let mut stack = vec![n];
        while let Some(x) = stack.pop() {
            if !self.st(x).is_some_and(|s| s.ran) && self.runnable_script(m, x) {
                self.run_script_inner(m, x);
                count += 1;
            }
            let kids: Vec<NodeId> = m.children(x).collect();
            stack.extend(kids.into_iter().rev());
        }
        count
    }

    /// `runServerScripts()`.
    pub(crate) fn run_server_scripts_inner(&mut self, m: &DataModel) -> usize {
        let mut scripts = Vec::new();
        for name in ["Workspace", "ServerScriptService"] {
            let Some(s) = m.service(name) else { continue };
            let mut stack = vec![s];
            while let Some(x) = stack.pop() {
                // (Not one already started: SERVER_FIRST_SCRIPT's, play.rs.)
                if self.runnable_script(m, x) && !self.st(x).is_some_and(|s| s.ran) {
                    scripts.push(x);
                }
                let kids: Vec<NodeId> = m.children(x).collect();
                stack.extend(kids.into_iter().rev());
            }
        }
        for &s in &scripts {
            self.run_script_inner(m, s);
        }
        scripts.len()
    }

    pub(crate) fn run_script_inner(&mut self, m: &DataModel, n: NodeId) {
        self.state(n).ran = true;
        self.stats.scripts += 1;
        let source = match m.get(n, sym("Source")) {
            Some(v) => js_of(&v),
            None => Js::Undef,
        };
        let name = m.full_name(n);
        self.send('S', json::obj([("id", Js::Num(n.0 as f64)), ("name", Js::from(name)), ("source", source)]));
    }

    // ---- events of the DataModel ------------------------------------------------------------

    /// `model.onDied`: respawn RespawnTime seconds after a player's character dies.
    fn on_died(&mut self, m: &DataModel, humanoid: NodeId) {
        let Some(character) = m.parent(humanoid) else { return };
        let Some(players) = m.service("Players") else { return };
        let player = m.children(players).find(|&p| m.class_name(p) == "Player" && m.get(p, sym("Character")) == Some(Value::Ref(character)));
        let Some(player) = player else { return };
        if m.get(players, sym("CharacterAutoLoads")) == Some(Value::Bool(false)) {
            return;
        }
        let rt = self.get_js(m, players, "RespawnTime");
        let delay = if rt.is_nullish() { 5.0 } else { rt.to_number() };
        self.timers.push((self.clock + delay * 1000.0, Timer::Respawn { player, character }));
    }

    // ---- BrickColors --------------------------------------------------------------------------

    /// `#brickColor({ n, name, rgb, random })`.
    pub fn brick_color(&mut self, req: &Js) -> Js {
        let mut n = req.get("n").clone();
        if req.get("random").truthy() {
            let all = rbx_replication::colors::all();
            let r = if self.deterministic { self.next_random() } else { random_unit() };
            n = Js::Num(all[(r * all.len() as f64).floor() as usize].0 as f64);
        }
        if !matches!(req.get("name"), Js::Undef) {
            let name = req.get("name").to_js_string().to_lowercase();
            n = Js::Num(BRICK_NAMES.iter().find(|(_, v)| v.to_lowercase() == name).map(|(k, _)| *k as f64).unwrap_or(194.0));
        }
        if req.get("rgb").truthy() {
            let rgb: Vec<f64> = (0..3).map(|i| req.get("rgb").at(i).to_number()).collect();
            n = Js::Num(self.brick_color_of_rgb(&rgb));
        }
        let c = brick_rgb_js(&n).unwrap_or(0xa3a2a5);
        let num = n.to_number();
        let name = BRICK_NAMES.iter().find(|(k, _)| *k as f64 == num).map(|(_, v)| v.to_string()).unwrap_or_else(|| format!("BrickColor {}", n.to_js_string()));
        let [r, g, b] = rgb_unit(c);
        json::obj([("n", n), ("name", Js::from(name)), ("r", Js::Num(r)), ("g", Js::Num(g)), ("b", Js::Num(b))])
    }

    /// The nearest BrickColor to an RGB (0..1).
    pub fn brick_color_of_rgb(&self, rgb: &[f64]) -> f64 {
        let mut best = 194.0;
        let mut distance = f64::INFINITY;
        for &(number, c) in rbx_replication::colors::all() {
            let [r, g, b] = rgb_unit(c);
            let d = (r - rgb[0]).powi(2) + (g - rgb[1]).powi(2) + (b - rgb[2]).powi(2);
            if d < distance {
                distance = d;
                best = number as f64;
            }
        }
        best
    }

    fn next_random(&mut self) -> f64 {
        self.random = self.random.wrapping_mul(1664525).wrapping_add(1013904223);
        self.random as f64 / 4294967296.0
    }

    // ---- mass, assemblies -----------------------------------------------------------------

    /// `massOf(node)`.
    pub fn mass_of(&self, m: &DataModel, n: NodeId) -> f64 {
        let Some(size) = size_of(m, n) else { return 0.0 };
        let custom = self.get_js(m, n, "CustomPhysicalProperties");
        let density = if custom.get("CustomPhysics").truthy() {
            custom.get("Density").to_number()
        } else {
            let mat = self.get_js(m, n, "Material");
            let mat = if mat.is_nullish() { 256.0 } else { mat.to_number() };
            self.api.enum_item_name("Material", mat).and_then(|name| density_of(&name)).unwrap_or(0.7)
        };
        let s = |i: usize| size.get(i).copied().unwrap_or(f64::NAN);
        let mut volume = s(0) * s(1) * s(2);
        let shape = {
            let v = self.get_js(m, n, "shape");
            let v = if v.is_nullish() { self.get_js(m, n, "Shape") } else { v };
            if v.is_nullish() { 1.0 } else { v.to_number() }
        };
        let class = m.class_name(n);
        let min_all = size.iter().copied().fold(f64::INFINITY, rbx_net::js::min);
        if class == "Part" && shape == 0.0 {
            volume = 4.0 / 3.0 * std::f64::consts::PI * libm::pow(min_all / 2.0, 3.0);
        } else if class == "Part" && shape == 2.0 {
            volume = std::f64::consts::PI * libm::pow(rbx_net::js::min(s(1), s(2)) / 2.0, 2.0) * s(0);
        } else if class == "WedgePart" {
            volume /= 2.0;
        } else if class == "CornerWedgePart" {
            volume /= 3.0;
        }
        density * volume
    }

    /// `#assembly(part, recursive)`: the parts joined to part by rigid joints, part included.
    pub fn assembly(&self, m: &DataModel, part: NodeId, recursive: bool) -> Vec<NodeId> {
        let mut top = part;
        while let Some(p) = m.parent(top) {
            if p == NodeId::ROOT || m.class_name(p) == "Workspace" {
                break;
            }
            top = p;
        }
        let mut links: Vec<(NodeId, Vec<NodeId>)> = Vec::new();
        let mut link = |a: NodeId, b: NodeId| match links.iter_mut().find(|(k, _)| *k == a) {
            Some(e) => e.1.push(b),
            None => links.push((a, vec![b])),
        };
        let mut stack = vec![top];
        let mut order = Vec::new();
        // walk(top): each child, then (if it has children) its subtree, in order.
        fn walk(m: &DataModel, n: NodeId, out: &mut Vec<NodeId>) {
            for c in m.children(n) {
                out.push(c);
                if m.child_count(c) > 0 {
                    walk(m, c, out);
                }
            }
        }
        stack.clear();
        walk(m, top, &mut order);
        for c in order {
            let class = m.class_name(c);
            if JOINT_CLASSES.contains(&class.as_str()) || class == "RigidConstraint" {
                let get = |a: &str, b: &str| match m.get(c, sym(a)) {
                    Some(Value::Nil) | None => m.get(c, sym(b)),
                    v => v,
                };
                if let (Some(Value::Ref(a)), Some(Value::Ref(b))) = (get("Part0", "Part0Internal"), get("Part1", "Part1Internal")) {
                    link(a, b);
                    link(b, a);
                }
            }
        }
        let mut out = vec![part];
        let mut queue = VecDeque::from([part]);
        while let Some(x) = queue.pop_front() {
            if let Some((_, next)) = links.iter().find(|(k, _)| *k == x) {
                for &nx in next {
                    if out.contains(&nx) {
                        continue;
                    }
                    out.push(nx);
                    if recursive {
                        queue.push_back(nx);
                    }
                }
            }
        }
        out
    }

    // ---- assets -------------------------------------------------------------------------------

    /// assets/index.json (read once).
    pub(crate) fn asset_entry(&mut self, id: &str) -> Option<Js> {
        if self.asset_index.is_none() {
            let path = rbx_replication::assets::root().join("assets/index.json");
            self.asset_index = Some(std::fs::read_to_string(path).ok().and_then(|t| json::parse(&t).ok()).unwrap_or_else(|| json::obj([("ids", Js::object(Obj::new()))])));
        }
        let e = self.asset_index.as_ref().unwrap().get("ids").get(id).clone();
        if matches!(e, Js::Undef) {
            None
        } else {
            Some(e)
        }
    }

    pub fn property_info(&self, m: &DataModel, n: NodeId, k: &str) -> Option<PropInfo> {
        self.api.property(&m.class_name(n), k)
    }
}

/// `READ_DEFAULTS`: values a property has when the place file doesn't store it.
fn read_default(class: &str, name: &str) -> Option<Js> {
    let v = match (class, name) {
        ("Humanoid", "Health_XML") | ("Humanoid", "MaxHealth") => Js::Num(100.0),
        ("Humanoid", "WalkSpeed") => Js::Num(16.0),
        // (no account here is new: OHIO kicks accounts under 100 days old, as anti-alt games do)
        ("Player", "AccountAge") => Js::Num(365.0),
        ("Humanoid", "JumpPower") => Js::Num(50.0),
        ("Humanoid", "JumpHeight") => Js::Num(7.2f32 as f64),
        ("Humanoid", "UseJumpPower") | ("Humanoid", "AutoRotate") => Js::Bool(true),
        ("Humanoid", "HipHeight") | ("Humanoid", "RigType") => Js::Num(0.0),
        ("Humanoid", "TargetPoint") => Js::nums(&[0.0, 0.0, 0.0]),
        ("Players", "CharacterAutoLoads") => Js::Bool(true),
        ("Players", "RespawnTime") => Js::Num(5.0),
        ("Players", "MaxPlayers") => Js::Num(12.0),
        ("Workspace", "Gravity") => Js::Num(196.2),
        _ => return None,
    };
    Some(v)
}

pub const BRICK_NAMES: [(u32, &str); 16] = [
    (1, "White"), (5, "Brick yellow"), (21, "Bright red"), (23, "Bright blue"), (24, "Bright yellow"), (26, "Black"), (28, "Dark green"),
    (37, "Bright green"), (194, "Medium stone grey"), (199, "Dark stone grey"), (1001, "Institutional white"), (1003, "Really black"),
    (1004, "Really red"), (1010, "Really blue"), (1009, "New Yeller"), (1020, "Lime green"),
];

/// `brickColors[value]` for a JavaScript value used as a key.
pub fn brick_rgb_js(v: &Js) -> Option<u32> {
    let key = match v {
        Js::Num(n) => *n,
        Js::Str(s) => {
            let n: f64 = s.parse().ok()?;
            if crate::json::number_to_string(n) != **s {
                return None;
            }
            n
        }
        _ => return None,
    };
    if key < 0.0 || key.fract() != 0.0 || key > u32::MAX as f64 {
        return None;
    }
    rbx_replication::colors::brick_color(key as u32)
}

pub fn rgb_unit(c: u32) -> [f64; 3] {
    [((c >> 16) & 255) as f64 / 255.0, ((c >> 8) & 255) as f64 / 255.0, (c & 255) as f64 / 255.0]
}

/// Densities of Roblox's materials (mass = density x volume).
fn density_of(material: &str) -> Option<f64> {
    Some(match material {
        "Plastic" | "SmoothPlastic" | "Neon" | "Fabric" | "Cardboard" => 0.7,
        "Wood" | "WoodPlanks" => 0.35,
        "Marble" => 2.56,
        "Slate" | "Granite" | "Cobblestone" | "Rock" | "Sandstone" | "Basalt" | "Limestone" | "Pavement" | "CrackedLava" => 2.69,
        "Concrete" | "Pebble" | "Glass" | "ForceField" | "CeramicTiles" => 2.4,
        "Brick" => 1.92,
        "CorrodedMetal" | "DiamondPlate" | "Metal" => 7.85,
        "Foil" => 2.7,
        "Grass" | "LeafyGrass" | "Snow" | "Ground" | "Mud" => 0.9,
        "Sand" => 1.6,
        "Ice" | "Glacier" => 0.919,
        "Asphalt" | "RoofShingles" => 2.36,
        "Salt" => 2.16,
        "Carpet" => 1.1,
        "ClayRoofTiles" => 2.0,
        "Leather" => 0.86,
        "Plaster" => 0.75,
        "Rubber" => 1.3,
        _ => return None,
    })
}

fn random_unit() -> f64 {
    use std::hash::{BuildHasher, Hasher};
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u64(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0));
    (h.finish() >> 11) as f64 / (1u64 << 53) as f64
}

fn random_uuid() -> String {
    let a = (random_unit() * 4294967296.0) as u64;
    let b = (random_unit() * 4294967296.0) as u64;
    let c = (random_unit() * 4294967296.0) as u64;
    let d = (random_unit() * 4294967296.0) as u64;
    format!("{:08x}-{:04x}-4{:03x}-{:04x}-{:04x}{:08x}", a, b >> 16, b & 0xfff, (c & 0x3fff) | 0x8000, c >> 16, d)
}
