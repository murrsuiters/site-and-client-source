//! The game side of players' sessions (stages L.2, L.3, L.5): each server
//! of this process has its place's DataModel, its server scripts
//! (rbx-scripts: Luau in this process, play.rs) and its players' joins
//! (`rbx_replication::server::Server`); a place is read and prepared once
//! and shared by its servers (K.9: `World`). A session that presents a
//! valid ticket gets the join as `rna-game.mjs` sends it: the world's
//! packets, terrain, its character, loose-part ownership, then live
//! replication (what the scripts built and change), the completion tags
//! once the scripts have started and the catch-up is sent, the services'
//! properties. The player joins the game (`addPlayer`) once the scripts
//! have had their first run.
//!
//! SERVER_SCRIPTS=0: no scripts and no live replication, as the Node.js
//! server (RUST_LIVE=1 runs live replication anyway).
use crate::ipc;
use crate::joins::{js_number, js_string, now_ms, user_key, Joins};
use crate::play::{self, Scripts};
use rbx_model::NodeId;
use rbx_net::relay::{EntryId, MovementRelay, RelayConfig};
use rbx_net::sender::PhysicsSender;
use rbx_net::{Game, Join, Session, REPLY_STREAM};
use rbx_replication::character::Identity;
use rbx_replication::live::{Ctx, Live, Own};
use rbx_replication::server::{Server, SessionKey};
use rbx_replication::World;
use rbx_scripts::remotes::Remotes;
use rbx_scripts::touch::{CharacterTracker, PartTracker};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::time::Instant;

/// A place read once for its servers.
enum Place {
    Loading(Rc<tokio::sync::Notify>),
    /// None: there is no file for the place (joins get empty join data).
    Ready(Option<Rc<World>>),
    Failed(String),
}

/// The character and Player made for a player, and what they wear.
pub struct Made {
    pub name: String,
    pub user_id: f64,
    pub model: NodeId,
    pub player: NodeId,
    pub root: NodeId,
    pub asset_ids: Vec<(NodeId, f64)>,
    pub outfit: Option<Value>,
}

/// A player in a server.
pub struct Player {
    pub session: Session,
    /// Live replication to them (with scripts, or RUST_LIVE=1).
    pub live: Option<Live>,
    pub made: Option<Made>,
    /// The root's wire id at the join.
    pub root_id: Option<u32>,
    /// Their Player once it is in the game (addPlayer).
    pub player_node: Option<NodeId>,
    pub remotes: Option<Remotes>,
    pub tracker: Option<CharacterTracker>,
    pub part_touches: Option<PartTracker>,
    pub sender: PhysicsSender,
    pub mover: Option<EntryId>,
    pub joints_of: Option<(NodeId, Vec<NodeId>)>,
    pub joints_epoch: u64,
    /// The completion tags went.
    pub completed: bool,
    pub joined: Instant,
    /// Its client's physics have been decoded (PHYS_SEND_TEST waits for it).
    pub physics_seen: bool,
}

/// A server of this process.
pub struct ServerSlot {
    pub key: String,
    /// None: the place has no file.
    pub server: Option<Server>,
    /// Its players by key.
    pub sessions: HashMap<SessionKey, Player>,
    /// The live replication tick runs.
    pub ticking: bool,
    /// Its server scripts (None: SERVER_SCRIPTS=0, or no place).
    pub scripts: Option<Scripts>,
    /// Characters' movement to the other players (movement-relay.mjs).
    pub relay: MovementRelay<SessionKey, NodeId>,
    pub relay_ticking: bool,
    /// The latest character position decoded from client physics (`source.lastPhysics`, /api/game).
    pub last_physics: Option<Value>,
    pub touch: Option<rbx_scripts::touch::TouchStats>,
    /// Live replication's clock (ms since this), and what wakes its tick.
    pub live_clock: Instant,
    pub live_wake: Rc<tokio::sync::Notify>,
    /// warmRecords: done (the server is ready for players then), and its follow mode.
    pub warmed: bool,
    pub warmed_notify: Rc<tokio::sync::Notify>,
    pub follow: Option<rbx_replication::live::WarmFollow>,
    /// The Luau heap after the latest script step (MEMORY_REPORT).
    pub vm_bytes: usize,
}

impl ServerSlot {
    /// Now on live replication's clock.
    pub fn live_now(&self) -> u64 {
        self.live_clock.elapsed().as_millis() as u64
    }

    /// The model's changes to each session's live replication as they are
    /// made (Node.js hears each change as it happens: its flush timer
    /// starts then, not at the next tick).
    pub fn take_live_changes(&mut self) {
        let now = self.live_now();
        let Some(server) = self.server.as_mut() else { return };
        if let Some(f) = self.follow.as_mut() {
            f.take_changes(&mut server.model, now);
        }
        let mut due = false;
        for player in self.sessions.values_mut() {
            if let Some(live) = player.live.as_mut() {
                live.take_changes(&mut server.model, now);
                due |= live.next_due().is_some();
            }
        }
        if due {
            self.live_wake.notify_one();
        }
    }
}

/// Whether live replication runs: with scripts, as the Node.js server (RUST_LIVE=1 without them).
fn live_enabled() -> bool {
    std::env::var("LIVE_REPLICATION").as_deref() != Ok("0") && (play::scripts_enabled() || std::env::var("RUST_LIVE").is_ok_and(|v| v == "1"))
}

pub fn wall_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

/// The live replication tick of a server: every 10 ms, each player's
/// changes taken in, flushes and pacing as due, the completion tags once
/// the scripts have started and the catch-up is sent.
async fn tick_live(slot: Rc<RefCell<ServerSlot>>) {
    let catch_up_ms: u64 = std::env::var("JOIN_CATCHUP_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(120000);
    let wait_scripts_ms: u64 = std::env::var("JOIN_WAIT_SCRIPTS_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(60000);
    let wake = slot.borrow().live_wake.clone();
    loop {
        // Until the next flush or pump is due (Node.js: its timers), at most
        // 10 ms (changes made outside the scripts' steps, completions), or
        // until a change starts a flush timer.
        let wait = {
            let s = slot.borrow();
            let now = s.live_now();
            let due = s.sessions.values().filter_map(|p| p.live.as_ref().and_then(|l| l.next_due())).min();
            due.map_or(10, |d| d.saturating_sub(now).min(10))
        };
        if wait > 0 {
            tokio::select! {
                _ = wake.notified() => {}
                _ = tokio::time::sleep(std::time::Duration::from_millis(wait)) => {}
            }
        } else {
            tokio::task::yield_now().await;
        }
        let mut slot_ref = slot.borrow_mut();
        let now = slot_ref.live_now();
        let key_name = slot_ref.key.clone();
        let ServerSlot { server, sessions, ticking, scripts, .. } = &mut *slot_ref;
        let Some(server) = server.as_mut() else { break };
        if sessions.is_empty() {
            *ticking = false;
            break;
        }
        let scripts_started = scripts.as_ref().is_none_or(|s| s.started);
        let keys: Vec<SessionKey> = sessions.keys().copied().collect();
        for key in keys {
            let owns_loose = server.is_loose_owner(key);
            let player = sessions.get_mut(&key).unwrap();
            let Some(live) = player.live.as_mut() else { continue };
            // The player's own character (Player.Character, which changes on respawn) and Player.
            let own_player = player.player_node.or(player.made.as_ref().map(|m| m.player)).filter(|&p| server.model.released(p) == 0.0);
            let character = own_player.and_then(|p| server.model.get(p, rbx_model::sym("Character"))).and_then(|v| v.as_ref()).or(player.made.as_ref().map(|m| m.model));
            let own = Own { character, player: own_player, owns_loose };
            let phase = std::time::Instant::now();
            live.take_changes(&mut server.model, now);
            play::slow(&key_name, "live replication: taking in a player's changes", "", phase);
            let session = player.session.clone();
            {
                let phase = std::time::Instant::now();
                let Server { world, model, ids, cache, .. } = &mut *server;
                let mut ctx = Ctx { world, model, ids, cache };
                live.tick(&mut ctx, &own, now, &|| session.backlog(), &mut |p| session.send_record(REPLY_STREAM, p));
                play::slow(&key_name, "live replication: encoding and sending to a player", "", phase);
            }
            let waited = player.joined.elapsed().as_millis() as u64;
            let scripts_ready = scripts_started || waited > wait_scripts_ms;
            if !player.completed && scripts_ready {
                // rna-game.mjs: caughtUp() once the scripts started (or the wait is over).
                live.want_caught_up();
            }
            if !player.completed && scripts_ready && (live.caught_up() || waited > catch_up_ms) {
                player.completed = true;
                if live.stats.created > 0 {
                    session.log(&format!("join catch-up: {} instances in {:.1} s", live.stats.created, player.joined.elapsed().as_secs_f64()));
                }
                for p in server.completion_packets_for(live.is_lite()) {
                    session.send_record(REPLY_STREAM, &p);
                }
                if let Some(sc) = scripts.as_mut() {
                    play::loaded(sc, player);
                }
            }
        }
    }
}

#[derive(Default)]
struct Inner {
    places: RefCell<HashMap<String, Place>>,
    /// How many servers each place has had (the first gets the prebuilt character).
    place_servers: RefCell<HashMap<String, usize>>,
    servers: RefCell<HashMap<String, Rc<RefCell<ServerSlot>>>>,
    loading: RefCell<HashMap<String, Rc<tokio::sync::Notify>>>,
    /// Session id -> (server key, its key there).
    sessions: RefCell<HashMap<String, (String, SessionKey)>>,
    next_session: Cell<SessionKey>,
    /// Sessions whose connection said it is a phone's (`?lite=1`, listener.rs): they get the lite initial data.
    lite: RefCell<std::collections::HashSet<String>>,
    /// A lite session's Performance mode switches (`?perfopts=`), given to its Player as the attribute ReggiePerf.
    perf_opts: RefCell<HashMap<String, String>>,
}

/// The game of this process (see the module docs).
#[derive(Clone)]
pub struct Games {
    pub joins: Rc<RefCell<Joins>>,
    inner: Rc<Inner>,
}

/// `placeOfServer(key)`: `"<placeId>"` or `"<placeId>:<n>"`.
fn place_of_server(key: &str) -> String {
    key.split(':').next().unwrap_or("").to_string()
}

impl Games {
    pub fn new(joins: Rc<RefCell<Joins>>) -> Games {
        Games { joins, inner: Rc::new(Inner::default()) }
    }

    /// A phone's connection (called before its first packet).
    pub fn mark_lite(&self, session_id: String, perf_opts: String) {
        self.inner.perf_opts.borrow_mut().insert(session_id.clone(), perf_opts);
        self.inner.lite.borrow_mut().insert(session_id);
    }

    /// The place's world, read and prepared on first use (once for all its servers).
    async fn world_of(&self, place: &str) -> Result<Option<Rc<World>>, String> {
        loop {
            let waiting = match self.inner.places.borrow().get(place) {
                Some(Place::Ready(w)) => return Ok(w.clone()),
                Some(Place::Failed(e)) => return Err(e.clone()),
                Some(Place::Loading(n)) => Some(n.clone()),
                None => None,
            };
            if let Some(n) = waiting {
                n.notified().await;
                continue;
            }
            let notify = Rc::new(tokio::sync::Notify::new());
            self.inner.places.borrow_mut().insert(place.to_string(), Place::Loading(notify.clone()));
            let id: f64 = Value::String(place.to_string()).as_str().and_then(|s| s.trim().parse().ok()).unwrap_or(f64::NAN);
            let started = Instant::now();
            let result = match rbx_replication::prepare::place_file_for(id) {
                None => Ok(None),
                Some(file) => tokio::task::spawn_blocking(move || -> Result<World, String> {
                    let prepared = rbx_replication::prepare(&file, id)?;
                    eprintln!("[place] {place_id}: {} read and prepared in {:.1} s", file.display(), started.elapsed().as_secs_f64(), place_id = rbx_net::js::number_to_string(id));
                    let world = World::build(prepared)?;
                    rbx_place::trim_heap();
                    Ok(world)
                })
                .await
                .map_err(|e| e.to_string())
                .and_then(|r| r)
                .map(|w| Some(Rc::new(w))),
            };
            if let Ok(Some(w)) = &result {
                eprintln!(
                    "[place] {place}: replication data at {:.1} s ({} client-visible instances in {} initial packets)",
                    started.elapsed().as_secs_f64(),
                    w.instance_count,
                    w.packets.len().saturating_sub(2)
                );
            }
            let state = match &result {
                Ok(w) => Place::Ready(w.clone()),
                Err(e) => Place::Failed(e.clone()),
            };
            self.inner.places.borrow_mut().insert(place.to_string(), state);
            notify.notify_waiters();
            return result;
        }
    }

    /// Loads server `key` (its place read once for all its servers, its
    /// scripts started); ready for players once its scripts had their first
    /// run and the records for joining players are encoded (`warmed`).
    pub async fn start(&self, key: &str) -> Result<(), String> {
        let slot = self.server(key).await?;
        play::scripts_started(&slot, None).await;
        play::warmed(&slot).await;
        if std::env::var_os("MEMORY_REPORT").is_some() {
            rbx_place::trim_heap();
            let s = slot.borrow();
            let scripts = s.scripts.as_ref().map_or(String::new(), |sc| format!(", runtime {} node states, {} connections, {} timers", sc.runtime.node_count(), sc.runtime.conns.len(), sc.runtime.timers.len()));
            let parts = s.server.as_ref().map_or(String::new(), |sv| sv.memory_report());
            eprintln!("[memory] server {key}: process {} MB; luau heap {:.1} MB{scripts}; {parts}", crate::memory_mb(), s.vm_bytes as f64 / 1048576.0);
        }
        Ok(())
    }

    /// Server `key` (loaded on first use; `preparePlace`).
    async fn server(&self, key: &str) -> Result<Rc<RefCell<ServerSlot>>, String> {
        loop {
            if let Some(s) = self.inner.servers.borrow().get(key) {
                return Ok(s.clone());
            }
            let waiting = self.inner.loading.borrow().get(key).cloned();
            if let Some(n) = waiting {
                n.notified().await;
                continue;
            }
            let notify = Rc::new(tokio::sync::Notify::new());
            self.inner.loading.borrow_mut().insert(key.to_string(), notify.clone());
            let place = place_of_server(key);
            let result = self.world_of(&place).await;
            self.inner.loading.borrow_mut().remove(key);
            let slot = match result {
                Ok(world) => {
                    let first = {
                        let mut counts = self.inner.place_servers.borrow_mut();
                        let n = counts.entry(place.clone()).or_insert(0);
                        *n += 1;
                        *n == 1
                    };
                    if !first {
                        eprintln!("[place] {place}: server {key} shares the place already read in this process");
                    }
                    let mut server = world.map(|w| Server::new(w, first));
                    let scripts = match server.as_mut() {
                        Some(s) if play::scripts_enabled() => {
                            let place_id: f64 = place.parse().unwrap_or(f64::NAN);
                            let file = s.world.file.clone();
                            Some(Scripts::new(play::make_runtime(&place, place_id, &mut s.model, &file)))
                        }
                        _ => None,
                    };
                    let has_scripts = scripts.is_some();
                    let slot = Rc::new(RefCell::new(ServerSlot { key: place.clone(), server, sessions: HashMap::new(), ticking: false, scripts, relay: MovementRelay::new(RelayConfig::from_env()), relay_ticking: false, last_physics: None, touch: None, live_clock: Instant::now(), live_wake: Rc::new(tokio::sync::Notify::new()), warmed: !has_scripts, warmed_notify: Rc::new(tokio::sync::Notify::new()), follow: None, vm_bytes: 0 }));
                    self.inner.servers.borrow_mut().insert(key.to_string(), slot.clone());
                    if has_scripts {
                        tokio::task::spawn_local(play::run_scripts(slot.clone()));
                        tokio::task::spawn_local(play::warm_records(slot.clone()));
                    }
                    Ok(slot)
                }
                Err(e) => Err(e),
            };
            notify.notify_waiters();
            return slot;
        }
    }

    /// Stops a server (its players should have left): its scripts' BindToClose, DataStores saved.
    pub async fn stop_server(&self, key: &str) {
        let slot = self.inner.servers.borrow_mut().remove(key);
        if let Some(slot) = slot {
            play::shutdown(slot).await;
        }
    }

    /// Every server: players leave, BindToClose handlers, DataStores saved.
    pub async fn shutdown(&self) {
        let slots: Vec<Rc<RefCell<ServerSlot>>> = self.inner.servers.borrow().values().cloned().collect();
        let all = slots.into_iter().map(play::shutdown);
        futures_util::future::join_all(all).await;
    }

    /// A friendship changed (4.6): the clients in these games are told.
    pub fn friend_notify(&self, change: &Value) {
        let slots: Vec<Rc<RefCell<ServerSlot>>> = self.inner.servers.borrow().values().cloned().collect();
        for slot in slots {
            {
                let mut s = slot.borrow_mut();
                let ServerSlot { server, scripts, .. } = &mut *s;
                let (Some(server), Some(sc)) = (server.as_ref(), scripts.as_mut()) else { continue };
                let n = |k: &str| change.get(k).and_then(Value::as_f64).unwrap_or(f64::NAN);
                let t = |k: &str| change.get(k).map(js_string).unwrap_or_default();
                let quiet = change.get("quiet").and_then(Value::as_bool).unwrap_or(false);
                sc.runtime.friend_notify_opts(&server.model, n("a"), n("b"), &t("statusForA"), &t("statusForB"), quiet);
            }
            play::deliver(&slot);
        }
    }

    /// The main process's answer to a fetch (`fetched`: a catalog item, a Roblox user) for every server here.
    pub fn fetched(&self, message: &Value) {
        let kind = message.get("kind").and_then(Value::as_str).unwrap_or("").to_string();
        let key = message.get("key").map(js_string).unwrap_or_default();
        let result = match message.get("value") {
            Some(v) => Ok(rbx_scripts::json::parse(&v.to_string()).unwrap_or(rbx_scripts::json::Js::Null)),
            None => Err(message.get("error").map(js_string).unwrap_or_else(|| "no answer".into())),
        };
        let slots: Vec<Rc<RefCell<ServerSlot>>> = self.inner.servers.borrow().values().cloned().collect();
        for slot in slots {
            if let Some(sc) = slot.borrow_mut().scripts.as_mut() {
                sc.runtime.fetch_result(&kind, &key, result.clone());
            }
        }
    }

    /// What the DataModels of this process hold (for stats).
    pub fn nodes(&self) -> usize {
        self.inner.servers.borrow().values().filter_map(|s| s.borrow().server.as_ref().map(|s| s.model.nodes_with_state())).sum()
    }

    /// What /api/game shows of the games here (the latest physics, the scripts' counts, touches).
    pub fn report(&self) -> Value {
        let mut out = json!({});
        let mut best = -1.0;
        for s in self.inner.servers.borrow().values() {
            let s = s.borrow();
            let at = s.last_physics.as_ref().and_then(|p| p.get("at")).and_then(Value::as_f64).unwrap_or(0.0);
            if at <= best && !out.as_object().unwrap().is_empty() {
                continue;
            }
            best = at;
            let scripts = s.scripts.as_ref().map(|sc| {
                let st = &sc.runtime.stats;
                json!({ "scripts": st.scripts, "requests": st.requests, "errors": st.errors, "prints": st.prints })
            });
            let file = s.server.as_ref().map(|sv| sv.world.file.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default());
            out = json!({
                "serverScripts": scripts,
                "physics": s.last_physics.clone(),
                "touch": s.touch.as_ref().map(|t| json!({ "updates": t.updates, "touches": t.touches, "touchEnds": t.touch_ends })),
                "place": file.map(|f| json!({ "placeId": s.key.parse::<f64>().ok(), "file": f })),
            });
        }
        out
    }

    /// The scripts run and their errors, in every server here.
    pub fn script_stats(&self) -> (u64, u64) {
        let mut out = (0, 0);
        for s in self.inner.servers.borrow().values() {
            if let Some(sc) = s.borrow().scripts.as_ref() {
                out.0 += sc.runtime.stats.scripts;
                out.1 += sc.runtime.stats.errors;
            }
        }
        out
    }

    fn slot_of(&self, session: &Session) -> Option<(Rc<RefCell<ServerSlot>>, SessionKey)> {
        let (key, sk) = self.inner.sessions.borrow().get(&session.id()).cloned()?;
        let slot = self.inner.servers.borrow().get(&key).cloned()?;
        Some((slot, sk))
    }

    /// The join, once the server is ready (`attachRnaGame` after preparePlace).
    async fn send_join(&self, session: Session, entry: Rc<Value>) {
        let key = entry.get("server").map(js_string).unwrap_or_default();
        let slot_rc = match self.server(&key).await {
            Ok(s) => s,
            Err(e) => {
                session.log(&format!("could not send the local place: {e}"));
                session.close(crate::joins::SHUT_DOWN_CLOSE_CODE, &crate::joins::shut_down_reason(&format!("The place could not be loaded: {e}")));
                return;
            }
        };
        if session.is_closed() {
            return;
        }
        // The join dump (D1): the records this session is sent, to logs/joins/join-<session>.bin (JOIN_DUMP=0: none).
        if std::env::var("JOIN_DUMP").as_deref() != Ok("0") {
            let limit = std::env::var("JOIN_DUMP_BYTES").ok().and_then(|v| v.parse().ok()).unwrap_or(64 << 20);
            session.dump_records(&rbx_replication::assets::root().join("logs/joins").join(format!("join-{}.bin", session.id())), limit);
        }
        let mut slot = slot_rc.borrow_mut();
        let Some(server) = slot.server.as_mut() else {
            // No place: the empty join data.
            let packet = [&[0x83u8][..], &rbx_net::protocol::build_data(&[(0x0b, &rbx_net::protocol::build_join_data_empty())])].concat();
            session.send_record(REPLY_STREAM, &packet);
            return;
        };
        let user_id = entry.get("userId").and_then(Value::as_f64).unwrap_or(1.0);
        let name = match entry.get("userName") {
            Some(v) if !v.is_null() => js_string(v),
            _ => format!("Player{}", rbx_net::js::number_to_string(user_id)),
        };
        let who = Identity {
            name: name.clone(),
            display_name: entry.get("displayName").filter(|v| !v.is_null()).map(js_string),
            user_id,
            avatar: entry.get("avatar").filter(|v| !v.is_null()).cloned(),
            verified: entry.get("verified").is_some_and(|v| match v {
                Value::Bool(b) => *b,
                Value::Null => false,
                Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
                Value::String(s) => !s.is_empty(),
                _ => true,
            }),
            tag_age: entry.get("tag").and_then(|t| t.get("age")).and_then(Value::as_f64),
            tag_gender: entry.get("tag").and_then(|t| t.get("gender")).and_then(Value::as_str).map(str::to_string),
            tag_preference: entry.get("tag").and_then(|t| t.get("preference")).and_then(Value::as_str).map(str::to_string),
            tag_minutes: entry.get("tag").and_then(|t| t.get("minutes")).and_then(Value::as_f64),
            tag_free_use: entry.get("tag").and_then(|t| t.get("freeUse")).and_then(Value::as_bool).unwrap_or(false),
        };
        let session_key = self.inner.next_session.get() + 1;
        self.inner.next_session.set(session_key);
        let lite = self.inner.lite.borrow().contains(&session.id());
        let join_started = std::time::Instant::now();
        let joining = match server.join_as(session_key, &who, lite) {
            Ok(j) => j,
            Err(e) => {
                session.log(&format!("could not send the local place: {e}"));
                return;
            }
        };
        play::slow(&key, "building a joining player's character", "", join_started);
        if !joining.prebuilt {
            session.log(&format!("player {} (UserId {}), root {}", who.name, rbx_net::js::number_to_string(user_id), joining.character.root_id));
        }
        self.inner.sessions.borrow_mut().insert(session.id(), (key.clone(), session_key));
        let loose = joining.loose.len();
        let packets_started = std::time::Instant::now();
        for packet in server.join_packets(&joining) {
            session.send_record(REPLY_STREAM, packet);
        }
        play::slow(&key, "sending a joining player the world's packets", "", packets_started);
        if loose > 0 {
            session.log(&format!("loose parts: server-owned ({})", server.loose_count()));
        }
        let made = &joining.character.made;
        let made = Made { name: joining.character.name.clone(), user_id: joining.character.user_id, model: made.model, player: made.player, root: made.root, asset_ids: made.asset_ids.clone(), outfit: made.outfit.clone() };
        let mut player = Player {
            session: session.clone(),
            live: None,
            made: Some(made),
            root_id: Some(joining.character.root_id),
            player_node: None,
            remotes: None,
            tracker: None,
            part_touches: None,
            sender: PhysicsSender::new(session.now_ms()),
            mover: None,
            joints_of: None,
            joints_epoch: 0,
            completed: false,
            joined: Instant::now(),
            physics_seen: false,
        };
        if live_enabled() {
            if slot.scripts.is_none() {
                // RUST_LIVE=1 without scripts: the player in the game as addPlayer would put it.
                let server = slot.server.as_mut().unwrap();
                let (model, p) = (joining.character.made.model, joining.character.made.player);
                let workspace = server.model.service("Workspace");
                let players = server.model.service("Players");
                let _ = server.model.set_parent(model, workspace);
                let _ = server.model.set_parent(p, players);
            }
            let now = slot.live_now();
            let server = slot.server.as_mut().unwrap();
            let attach_started = std::time::Instant::now();
            let mut live = Live::attach_as(&mut server.model, &server.world, &server.ids, &joining.character.known, &joining.character.hashes, now, wall_ms(), lite);
            // Low detail (the site's Settings): the map's parts come nearer (NEAR_RADIUS_LOW_DETAIL studs, default 100; NEAR_RADIUS 130).
            if lite && self.inner.perf_opts.borrow().get(&session.id()).is_some_and(|o| o.split(',').any(|x| x == "lowdetail")) {
                let radius = std::env::var("NEAR_RADIUS_LOW_DETAIL").ok().and_then(|v| v.trim().parse::<f64>().ok()).unwrap_or(100.0);
                live.set_near_radius(radius);
            }
            play::slow(&key, "starting a joining player's live replication", "", attach_started);
            session.log(&format!("live replication attached ({} instances known to the client)", live.known_count()));
            player.live = Some(live);
            // A lite connection's Player says so, with its Performance mode switches ("lite,lowdetail,plain,nolights"), for the client
            // scripts tools/client-scripts/perf-detail and light-budget (set after the attach, so it goes to the client as a change).
            if lite {
                let opts = self.inner.perf_opts.borrow().get(&session.id()).cloned().unwrap_or_default();
                let value = if opts.is_empty() { "lite".to_string() } else { format!("lite,{opts}") };
                let p = joining.character.made.player;
                server.model.set_attribute(p, "ReggiePerf", Some(rbx_place::attributes::Attribute::String(value)));
            }
        } else {
            for packet in slot.server.as_ref().unwrap().completion_packets_for(lite) {
                session.send_record(REPLY_STREAM, &packet);
            }
            player.completed = true;
        }
        let server = slot.server.as_ref().unwrap();
        if lite {
            session.log(&format!("sent {} instances in {} initial packets (a phone: {} template instances left out)", server.world.lite_count, server.world.lite_packets.len() - 2, server.world.instance_count - server.world.lite_count));
        } else {
            session.log(&format!("sent {} Workspace descendants in {} initial packets", server.world.instance_count, server.world.packets.len() - 2));
        }
        player.mover = Some(slot.relay.add(session_key));
        let start_tick = player.live.is_some() && !slot.ticking;
        slot.sessions.insert(session_key, player);
        let has_scripts = slot.scripts.is_some();
        if start_tick {
            slot.ticking = true;
            tokio::task::spawn_local(tick_live(slot_rc.clone()));
        }
        drop(slot);
        if has_scripts {
            tokio::task::spawn_local(play::add_player(slot_rc.clone(), session_key));
        }
        if std::env::var("PHYS_SEND_TEST").is_ok_and(|v| !v.is_empty()) {
            tokio::task::spawn_local(play::phys_send_test(slot_rc.clone(), session_key));
        }
    }
}

impl Game for Games {
    fn accept_ticket(&self, ticket: &str, origin: Option<&str>) -> Option<Join> {
        let mut joins = self.joins.borrow_mut();
        let entry = joins.tickets.get(ticket)?;
        // entry.origin !== origin (a missing header is undefined, a null origin isn't).
        let same_origin = match (entry.get("origin"), origin) {
            (None, None) => true,
            (Some(Value::String(a)), Some(b)) => a == b,
            _ => false,
        };
        if !same_origin {
            return None;
        }
        let mut entry = joins.tickets.remove(ticket)?;
        if entry.get("expiresAt").and_then(Value::as_f64).is_some_and(|at| at <= now_ms()) {
            return None;
        }
        if entry.get("server").is_none_or(Value::is_null) {
            let server = js_string(entry.get("placeId").unwrap_or(&Value::Null));
            entry["server"] = json!(server);
        }
        ipc::send(json!({
            "type": "joined", "ticket": ticket, "userId": entry.get("userId").cloned().unwrap_or(Value::Null),
            "placeId": js_number(entry.get("placeId")), "server": entry["server"].clone(),
            "userName": entry.get("userName").cloned().unwrap_or(Value::Null),
        }));
        let user_id = entry.get("userId").and_then(Value::as_f64);
        let place_id = entry.get("placeId").and_then(Value::as_f64);
        Some(Join { ticket: ticket.to_string(), user_id, place_id, data: Rc::new(entry) })
    }

    fn joined(&self, session: &Session, join: &Rc<Join>) {
        let entry = join.data.clone().downcast::<Value>().unwrap_or_else(|_| Rc::new(Value::Null));
        if let Some(key) = user_key(entry.get("userId")) {
            self.joins.borrow_mut().active.insert(key, (session.clone(), entry.clone()));
        }
        let games = self.clone();
        let session = session.clone();
        tokio::task::spawn_local(async move { games.send_join(session, entry).await });
    }

    fn packet(&self, session: &Session, packet: &[u8]) {
        if let Some((slot, key)) = self.slot_of(session) {
            play::packet(&slot, key, packet);
        }
    }

    fn physics(&self, session: &Session, datagram: &[u8]) {
        if let Some((slot, key)) = self.slot_of(session) {
            play::physics(&slot, key, datagram);
        }
    }

    fn datagram(&self, session: &Session, payload: &[u8]) {
        if let Some((slot, key)) = self.slot_of(session) {
            play::datagram(&slot, key, payload);
        }
    }

    fn closed(&self, session: &Session, join: Option<&Rc<Join>>) {
        let Some(join) = join else { return };
        let Ok(entry) = join.data.clone().downcast::<Value>() else { return };
        self.inner.lite.borrow_mut().remove(&session.id());
        self.inner.perf_opts.borrow_mut().remove(&session.id());
        if let Some((key, session_key)) = self.inner.sessions.borrow_mut().remove(&session.id()) {
            let slot_rc = self.inner.servers.borrow().get(&key).cloned();
            if let Some(slot_rc) = slot_rc {
                let mut slot = slot_rc.borrow_mut();
                let left = slot.sessions.remove(&session_key);
                if let Some(player) = &left {
                    if let Some(m) = player.mover {
                        slot.relay.remove(m);
                    }
                }
                let ServerSlot { server, scripts, .. } = &mut *slot;
                if let (Some(mut player), Some(server)) = (left, server.as_mut()) {
                    let had_live = player.live.is_some();
                    if let Some(mut live) = player.live.take() {
                        live.close(&mut server.model);
                    }
                    match scripts.as_mut() {
                        Some(sc) => {
                            if !player.completed {
                                play::loaded(sc, &player);
                            }
                            play::leave(sc, &mut server.model, &mut player);
                        }
                        None if had_live => {
                            // The player leaves the game (RUST_LIVE=1 without scripts).
                            if let Some(made) = &player.made {
                                let at = wall_ms();
                                for n in [made.model, made.player] {
                                    let _ = server.model.set_parent(n, None);
                                    server.model.release(n, at);
                                }
                            }
                        }
                        None => {}
                    }
                }
                let handover = slot.server.as_mut().and_then(|s| s.leave(session_key));
                if let Some((next, packets)) = handover {
                    if let Some(to) = slot.sessions.get(&next).map(|p| &p.session) {
                        for p in &packets {
                            to.send_record(REPLY_STREAM, p);
                        }
                        let n = slot.server.as_ref().map_or(0, |s| s.loose_count());
                        to.log(&format!("loose parts: owner ({n})"));
                    }
                }
                drop(slot);
                play::deliver(&slot_rc);
            }
        }
        if let Some(key) = user_key(entry.get("userId")) {
            let mut joins = self.joins.borrow_mut();
            if joins.active.get(&key).is_some_and(|(s, _)| s == session) {
                joins.active.remove(&key);
            }
        }
        // The ticket says which join left: the same account may have joined again since (server.mjs).
        ipc::send(json!({ "type": "left", "userId": entry.get("userId").cloned().unwrap_or(Value::Null), "ticket": join.ticket }));
    }
}
