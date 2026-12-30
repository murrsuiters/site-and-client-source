//! What players do once they are in (rna-game.mjs after the join, game-host.mjs
//! around the runtime): the server's scripts (rbx-scripts: the Luau VM and
//! its host side, on this thread), client physics (the character tracked
//! and Touched, loose parts, the movement and joint relay), remote events
//! both ways, chat, players joining and leaving.

use crate::game::{wall_ms, Player, ServerSlot};
use rbx_model::{sym, DataModel, NodeId, Value};
use rbx_net::relay::{JointValue, RelayHost, Root};
use rbx_net::sender::PhysicsRecord;
use rbx_net::{physics, Session, REPLY_STREAM};
use rbx_replication::live::{Ctx, Warm, WarmFollow};
use rbx_replication::server::{Server, SessionKey};
use rbx_scripts::json::Js;
use rbx_scripts::remotes::{ClientEvent, Remotes};
use rbx_scripts::touch::{CharacterTracker, PartTracker};
use rbx_scripts::vm::{Natives, Vm};
use rbx_scripts::wire::{self, ClientItem};
use rbx_scripts::{Outbound, Runtime};
use std::cell::RefCell;
use std::rc::{Rc, Weak};
use std::time::{Duration, Instant};

/// A server's scripts (game-host.mjs `startServerScripts`).
pub struct Scripts {
    pub runtime: Runtime,
    /// `scriptsStarted`: every script had its first run (players join after).
    pub started: bool,
    pub started_notify: Rc<tokio::sync::Notify>,
    /// Wakes the VM task (lines for the prelude are waiting).
    pub wake: Rc<tokio::sync::Notify>,
    settle_token: Option<u64>,
    /// The shutdown's barrier, and who waits for it.
    closing: Option<(u64, Rc<tokio::sync::Notify>)>,
    pub stopped: bool,
}

impl Scripts {
    pub fn new(runtime: Runtime) -> Scripts {
        Scripts { runtime, started: false, started_notify: Rc::new(tokio::sync::Notify::new()), wake: Rc::new(tokio::sync::Notify::new()), settle_token: None, closing: None, stopped: false }
    }
}

/// Whether server scripts run (SERVER_SCRIPTS=0 turns them off, as in Node.js).
pub fn scripts_enabled() -> bool {
    std::env::var("SERVER_SCRIPTS").as_deref() != Ok("0")
}

fn log_line(place: &str, line: &str) -> String {
    if place == "1818" {
        line.to_string()
    } else if let Some(rest) = line.strip_prefix("[luau") {
        format!("[luau {place}{rest}")
    } else {
        line.to_string()
    }
}

/// The runtime for a server's DataModel (its log lines, DataStores' file).
pub fn make_runtime(place: &str, place_id: f64, model: &mut DataModel, file: &std::path::Path) -> Runtime {
    let api = rbx_scripts::api::Api::load().map(Rc::new).unwrap_or_else(|e| {
        eprintln!("[luau] {e}");
        Rc::new(rbx_scripts::api::Api::from_json("{}").unwrap())
    });
    // DataStores persist per place in data/datastores/ (3.10); DATASTORES=memory keeps them in memory.
    let data_file = if std::env::var("DATASTORES").as_deref() == Ok("memory") {
        None
    } else {
        let name = file_key(&file.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default());
        Some(rbx_replication::assets::root().join("data").join("datastores").join(format!("{place}-{name}.json")))
    };
    let mut runtime = Runtime::new(api, Some(place_id), data_file, wall_ms());
    let place = place.to_string();
    runtime.log = Box::new(move |line| eprintln!("{}", log_line(&place, line)));
    // Catalog items and Roblox users the scripts ask for: the main process
    // gets them (gameserver/roblox-fetch.mjs) and answers with "fetched" (main.rs).
    runtime.fetch_roblox = Some(Box::new(|kind, key| crate::ipc::send(serde_json::json!({ "type": "fetch", "kind": kind, "key": key }))));
    runtime.setup(model);
    runtime
}

/// `name.replace(/[^\w.-]+/g, "_")`.
fn file_key(name: &str) -> String {
    let mut out = String::new();
    let mut run = false;
    for c in name.chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-' {
            out.push(c);
            run = false;
        } else if !run {
            out.push('_');
            run = true;
        }
    }
    out
}

/// The VM task of a server: the prelude, the scripts' first run, then the
/// scheduler about 60 times a second, lines from the host as they come,
/// timers, DataStore saves (luau-host's main loop).
pub async fn run_scripts(slot: Rc<RefCell<ServerSlot>>) {
    let weak = Rc::downgrade(&slot);
    let call_slot = weak.clone();
    let natives = Natives {
        send: Box::new(move |line| {
            if let Some(s) = weak.upgrade() {
                let mut s = s.borrow_mut();
                let ServerSlot { server, scripts, .. } = &mut *s;
                if let (Some(server), Some(sc)) = (server.as_mut(), scripts.as_mut()) {
                    sc.runtime.on_line(&mut server.model, &String::from_utf8_lossy(line));
                }
            }
        }),
        call: Box::new(move |line| {
            let Some(s) = call_slot.upgrade() else { return r#"R{"ok":false,"e":"game server closed the connection"}"#.into() };
            let mut s = s.borrow_mut();
            let ServerSlot { server, scripts, .. } = &mut *s;
            match (server.as_mut(), scripts.as_mut()) {
                (Some(server), Some(sc)) => {
                    sc.runtime.clock = wall_ms();
                    sc.runtime.on_line(&mut server.model, &String::from_utf8_lossy(line)).unwrap_or_default()
                }
                _ => r#"R{"ok":false,"e":"game server closed the connection"}"#.into(),
            }
        }),
    };
    let (place, wake) = {
        let mut s = slot.borrow_mut();
        let key = s.key.clone();
        let Some(sc) = s.scripts.as_mut() else { return };
        sc.runtime.started = true;
        (key, sc.wake.clone())
    };
    let prelude = match rbx_scripts::vm::prelude() {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[luau] not started: {e}");
            mark_started(&slot);
            return;
        }
    };
    let vm = match Vm::new(&prelude, natives) {
        Ok(vm) => vm,
        Err(e) => {
            eprintln!("[luau] not started: {e}");
            mark_started(&slot);
            return;
        }
    };
    // Ready: every enabled server Script, the built-in core script, SERVER_TEST_SCRIPT, then a barrier.
    {
        let mut s = slot.borrow_mut();
        let ServerSlot { server, scripts, .. } = &mut *s;
        let (Some(server), Some(sc)) = (server.as_mut(), scripts.as_mut()) else { return };
        let m = &mut server.model;
        sc.runtime.clock = wall_ms();
        // SERVER_FIRST_SCRIPT=<file>|...: run BEFORE the place's own scripts (a game's fixes that must be in place
        // before its scripts start: tools/server-scripts/ohio, rf-relay; server-pool.mjs). FirstScript, FirstScript2, ...
        if let Ok(files) = std::env::var("SERVER_FIRST_SCRIPT") {
            for (i, file) in files.split('|').filter(|f| !f.is_empty()).enumerate() {
                match std::fs::read_to_string(file) {
                    Ok(source) => {
                        let parent = m.service("ServerScriptService").or_else(|| m.service("Workspace"));
                        let name = if i == 0 { "FirstScript".to_string() } else { format!("FirstScript{}", i + 1) };
                        sc.runtime.add_server_script(m, &name, &source, parent);
                    }
                    Err(e) => eprintln!("[luau] not started: {file}: {e}"),
                }
            }
        }
        let n = sc.runtime.run_server_scripts(m);
        eprintln!("{}", log_line(&place, &format!("[luau] running {n} server scripts")));
        let parent = m.service("ServerScriptService").or_else(|| m.service("Workspace"));
        match std::fs::read_to_string(rbx_replication::assets::root().join("gameserver/core-server.luau")) {
            Ok(source) => {
                sc.runtime.add_server_script(m, "PrivateServerCore", &source, parent);
            }
            Err(e) => eprintln!("[luau] core-server.luau: {e}"),
        }
        if let Ok(files) = std::env::var("SERVER_TEST_SCRIPT") {
            // Several files can be listed, separated by "|" (the rooms script and Cmdr): TestScript, TestScript2, ...
            for (i, file) in files.split('|').filter(|f| !f.is_empty()).enumerate() {
                match std::fs::read_to_string(file) {
                    Ok(source) => {
                        let parent = m.service("ServerScriptService").or_else(|| m.service("Workspace"));
                        let name = if i == 0 { "TestScript".to_string() } else { format!("TestScript{}", i + 1) };
                        sc.runtime.add_server_script(m, &name, &source, parent);
                    }
                    Err(e) => eprintln!("[luau] not started: {file}: {e}"),
                }
            }
        }
        sc.settle_token = sc.runtime.settled();
    }
    let step = Duration::from_micros(16_667);
    let mut next_step = Instant::now();
    loop {
        // Lines for the prelude, in order (luau-host: whatever arrived).
        let phase = Instant::now();
        loop {
            let line = slot.borrow_mut().scripts.as_mut().and_then(|sc| sc.runtime.out.pop_front());
            let Some(line) = line else { break };
            let one = Instant::now();
            if let Err(e) = vm.dispatch(&line) {
                host_error(&slot, &place, &e);
            }
            slow(&place, "a script event", &line, one);
        }
        slow(&place, "script events", "", phase);
        let phase = Instant::now();
        slot.borrow_mut().take_live_changes();
        slow(&place, "taking in changes for the players", "", phase);
        let phase = Instant::now();
        deliver(&slot);
        slow(&place, "delivering to the players", "", phase);
        if slot.borrow().scripts.as_ref().is_none_or(|sc| sc.stopped) {
            break;
        }
        if Instant::now() >= next_step {
            let phase = Instant::now();
            fire_timers(&slot);
            slow(&place, "timers", "", phase);
            let phase = Instant::now();
            if let Err(e) = vm.step() {
                host_error(&slot, &place, &e);
            }
            slow(&place, "the scripts' step", "", phase);
            slot.borrow_mut().vm_bytes = vm.memory();
            let phase = Instant::now();
            slot.borrow_mut().take_live_changes();
            slow(&place, "taking in changes for the players", "", phase);
            next_step = Instant::now() + step;
            continue;
        }
        tokio::select! {
            _ = wake.notified() => {}
            _ = tokio::time::sleep_until(next_step.into()) => {}
        }
    }
    let mut s = slot.borrow_mut();
    if let Some(sc) = s.scripts.as_mut() {
        sc.runtime.save_datastores();
    }
    drop(s);
    drop(vm);
}

/// One piece of the server's main thread that took 250 ms or more (SLOW_MS changes it; 0 = off): which, for the "stalled" lines.
pub fn slow(place: &str, what: &str, detail: &str, since: Instant) {
    thread_local! { static LIMIT: u128 = std::env::var("SLOW_MS").ok().and_then(|v| v.trim().parse().ok()).unwrap_or(250); }
    let limit = LIMIT.with(|l| *l);
    let took = since.elapsed().as_millis();
    if limit > 0 && took >= limit {
        let detail: String = detail.chars().take(120).collect();
        eprintln!("[server {place}] slow: {what} took {took} ms {detail}");
    }
}

fn host_error(slot: &Rc<RefCell<ServerSlot>>, place: &str, e: &str) {
    if let Some(sc) = slot.borrow_mut().scripts.as_mut() {
        sc.runtime.stats.errors += 1;
    }
    eprintln!("{}", log_line(place, &format!("[luau] host error: {e}")));
}

fn mark_started(slot: &Rc<RefCell<ServerSlot>>) {
    let mut s = slot.borrow_mut();
    if let Some(sc) = s.scripts.as_mut() {
        sc.started = true;
        sc.started_notify.notify_waiters();
    }
}

/// Timers due now, and the DataStores' save.
fn fire_timers(slot: &Rc<RefCell<ServerSlot>>) {
    let mut s = slot.borrow_mut();
    let ServerSlot { server, scripts, key, .. } = &mut *s;
    let (Some(server), Some(sc)) = (server.as_mut(), scripts.as_mut()) else { return };
    sc.runtime.clock = wall_ms();
    let place = key.clone();
    for t in sc.runtime.due_timers() {
        let kind = format!("{t:?}");
        let kind = kind.split([' ', '{', '(']).next().unwrap_or("").to_string();
        let one = Instant::now();
        sc.runtime.fire_timer(&mut server.model, t);
        slow(&place, "a timer", &kind, one);
    }
    if sc.runtime.datastores_due() {
        let one = Instant::now();
        sc.runtime.save_datastores();
        slow(&place, "saving the DataStores", "", one);
    }
}

/// The runtime's messages for the game around it: events to clients, barriers.
pub fn deliver(slot: &Rc<RefCell<ServerSlot>>) {
    let mut s = slot.borrow_mut();
    let ServerSlot { server, scripts, sessions, .. } = &mut *s;
    let (Some(server), Some(sc)) = (server.as_mut(), scripts.as_mut()) else { return };
    // InvokeServer calls that waited for their OnServerInvoke: on to the scripts once it is set.
    for player in sessions.values_mut() {
        let Some(remotes) = player.remotes.as_mut() else { continue };
        for ev in remotes.retry_waiting(&mut sc.runtime, &server.model) {
            send_event(&server.model, &server.world, &server.ids, &player.session, &ev);
        }
    }
    while let Some(o) = sc.runtime.outbound.pop_front() {
        if let Outbound::Barrier { token } = o {
            if Some(token) == sc.settle_token {
                sc.settle_token = None;
                // game.Loaded, once every script has run to its first wait (as a client fires it
                // once loaded). GOATED(ECH)'s PlayerCollisionAndSounds starts with
                // game.Loaded:Wait(); without this it waits forever and never removes a
                // leaving player's bot.
                sc.runtime.emit(&mut server.model, NodeId::ROOT, "Loaded", Vec::new());
                // Half a second more, as game-host.mjs, then players may join.
                let notify = sc.started_notify.clone();
                let weak: Weak<RefCell<ServerSlot>> = Rc::downgrade(slot);
                tokio::task::spawn_local(async move {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    if let Some(s) = weak.upgrade() {
                        if let Some(sc) = s.borrow_mut().scripts.as_mut() {
                            sc.started = true;
                        }
                    }
                    notify.notify_waiters();
                });
            }
            if sc.closing.as_ref().is_some_and(|(t, _)| *t == token) {
                if let Some((_, n)) = sc.closing.take() {
                    n.notify_waiters();
                }
            }
            continue;
        }
        for player in sessions.values_mut() {
            let Some(remotes) = player.remotes.as_mut() else { continue };
            let world = server.world.clone();
            let ids = &server.ids;
            let can_send = |n: NodeId| world.wire_id(ids, n).is_some();
            if let Some(ev) = remotes.outbound(&mut sc.runtime, &o, &can_send) {
                send_event(&server.model, &server.world, &server.ids, &player.session, &ev);
            }
        }
    }
    if !sc.runtime.out.is_empty() {
        sc.wake.notify_one();
    }
}

/// `sendEvent(node, eventName, values)`: one 0x19 item to a client.
fn send_event(m: &DataModel, world: &rbx_replication::World, ids: &rbx_replication::WireIds, session: &Session, ev: &ClientEvent) -> bool {
    let class = m.class_name(ev.node);
    let id_of = |n: u32| world.wire_id(ids, NodeId(n));
    match wire::event_item(&class, &ev.event, world.wire_id(ids, ev.node), &ev.values, &id_of) {
        Some(item) => {
            let mut packet = Vec::with_capacity(item.len() + 2);
            packet.push(0xf1);
            packet.extend_from_slice(&item);
            packet.push(0);
            session.send_record(REPLY_STREAM, &packet);
            true
        }
        None => false,
    }
}

/// Waits until the server's scripts had their first run (at most `limit`).
pub async fn scripts_started(slot: &Rc<RefCell<ServerSlot>>, limit: Option<Duration>) {
    let notify = {
        let s = slot.borrow();
        match s.scripts.as_ref() {
            Some(sc) if !sc.started => sc.started_notify.clone(),
            _ => return,
        }
    };
    let wait = async {
        loop {
            let n = notify.notified();
            if slot.borrow().scripts.as_ref().is_none_or(|sc| sc.started) {
                return;
            }
            n.await;
        }
    };
    match limit {
        Some(l) => {
            let _ = tokio::time::timeout(l, wait).await;
        }
        None => wait.await,
    }
}

/// `prepared.warmed` (game-host.mjs): once the scripts started, the records
/// of what clients see outside Workspace are encoded for joining players
/// (rbx-replication's `Warm`, 40 ms at a time), then, in follow mode, what
/// the scripts put there later, 500 ms after the last such change.
pub async fn warm_records(slot: Rc<RefCell<ServerSlot>>) {
    scripts_started(&slot, None).await;
    let off = std::env::var("LIVE_REPLICATION").as_deref() == Ok("0") || std::env::var("WARM_RECORDS").as_deref() == Ok("0");
    let first = {
        let mut s = slot.borrow_mut();
        let ServerSlot { server, follow, .. } = &mut *s;
        match server.as_mut() {
            Some(server) if !off => {
                let warm = Warm::all(&server.model);
                *follow = Some(WarmFollow::new(&mut server.model));
                Some(warm)
            }
            _ => None,
        }
    };
    if let Some(warm) = first {
        let started = Instant::now();
        let count = run_warm(&slot, warm).await;
        if count > 1000 {
            let key = slot.borrow().key.clone();
            eprintln!("{}", log_line(&key, &format!("[place] {key}: encoded {count} records for joining players in {:.1} s", started.elapsed().as_secs_f64())));
        }
    }
    {
        let mut s = slot.borrow_mut();
        s.warmed = true;
        s.warmed_notify.notify_waiters();
    }
    if off {
        return;
    }
    // Follow mode, while the server runs.
    loop {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let due = {
            let mut s = slot.borrow_mut();
            let now = s.live_now();
            if s.server.is_none() || s.scripts.as_ref().is_none_or(|sc| sc.stopped) {
                break;
            }
            s.take_live_changes();
            let ServerSlot { server, follow, .. } = &mut *s;
            match (server.as_ref(), follow.as_mut().and_then(|f| f.due(now))) {
                (Some(server), Some(nodes)) if !nodes.is_empty() => Some(Warm::roots(&server.model, nodes)),
                _ => None,
            }
        };
        if let Some(warm) = due {
            run_warm(&slot, warm).await;
        }
    }
}

/// A warm to the end, 40 ms at a time; returns how many records it encoded.
async fn run_warm(slot: &Rc<RefCell<ServerSlot>>, mut warm: Warm) -> usize {
    loop {
        {
            let mut s = slot.borrow_mut();
            let Some(server) = s.server.as_mut() else { return warm.count };
            let until = Instant::now() + Duration::from_millis(40);
            let Server { world, model, ids, cache, .. } = server;
            let mut ctx = Ctx { world, model, ids, cache };
            while !warm.is_done() && Instant::now() < until {
                warm.step(&mut ctx, 200);
            }
        }
        if warm.is_done() {
            return warm.count;
        }
        tokio::task::yield_now().await;
    }
}

/// Until the records for joining players are encoded.
pub async fn warmed(slot: &Rc<RefCell<ServerSlot>>) {
    loop {
        let notify = slot.borrow().warmed_notify.clone();
        let n = notify.notified();
        if slot.borrow().warmed {
            return;
        }
        n.await;
    }
}

/// The player joins the game (`addPlayer` once the scripts started), then its remotes attach.
pub async fn add_player(slot: Rc<RefCell<ServerSlot>>, key: SessionKey) {
    scripts_started(&slot, None).await;
    let mut s = slot.borrow_mut();
    let ServerSlot { server, scripts, sessions, .. } = &mut *s;
    let (Some(server), Some(sc)) = (server.as_mut(), scripts.as_mut()) else { return };
    let Some(player) = sessions.get_mut(&key) else { return };
    if player.session.is_closed() {
        return;
    }
    let Some(made) = player.made.as_ref() else { return };
    sc.runtime.clock = wall_ms();
    for &(n, id) in &made.asset_ids {
        sc.runtime.set_asset_id(n, id);
    }
    let outfit = made.outfit.as_ref().and_then(|o| rbx_scripts::json::parse(&o.to_string()).ok());
    let started = Instant::now();
    let p = sc.runtime.add_player(&mut server.model, &made.name, made.user_id, Some(made.model), Some(made.player), outfit);
    player.player_node = Some(p);
    player.remotes = Some(Remotes::attach(&mut sc.runtime, p));
    if player.completed {
        sc.runtime.player_loaded(p, made.model);
    }
    slow(&key.to_string(), "adding a joining player to the scripts", "", started);
    sc.wake.notify_one();
}

/// The client has everything (completion tags) or left: CharacterAdded follows.
pub fn loaded(sc: &mut Scripts, player: &Player) {
    if let (Some(p), Some(made)) = (player.player_node, player.made.as_ref()) {
        sc.runtime.clock = wall_ms();
        sc.runtime.player_loaded(p, made.model);
        sc.wake.notify_one();
    }
}

/// A player left (3.9): its remotes close, it leaves the game.
pub fn leave(sc: &mut Scripts, model: &mut DataModel, player: &mut Player) {
    sc.runtime.clock = wall_ms();
    if let Some(mut r) = player.remotes.take() {
        r.close(&mut sc.runtime);
    }
    if let Some(p) = player.player_node {
        sc.runtime.remove_player(model, p);
    }
    sc.wake.notify_one();
}

/// The server is closing: players leave, then game:BindToClose handlers run (up to 30 s), then DataStores are saved.
pub async fn shutdown(slot: Rc<RefCell<ServerSlot>>) {
    let notify = {
        let mut s = slot.borrow_mut();
        let ServerSlot { server, scripts, .. } = &mut *s;
        let (Some(server), Some(sc)) = (server.as_mut(), scripts.as_mut()) else { return };
        if !sc.runtime.started {
            return;
        }
        sc.runtime.clock = wall_ms();
        let Some(token) = sc.runtime.shutdown(&mut server.model, 30000.0) else { return };
        let n = Rc::new(tokio::sync::Notify::new());
        sc.closing = Some((token, n.clone()));
        sc.wake.notify_one();
        n
    };
    let _ = tokio::time::timeout(Duration::from_secs(30), notify.notified()).await;
    let mut s = slot.borrow_mut();
    if let Some(sc) = s.scripts.as_mut() {
        sc.runtime.save_datastores();
        sc.stopped = true;
        sc.wake.notify_one();
    }
}

// ---- client packets ---------------------------------------------------------------------------

/// A reliable game packet from a client (remotes.mjs `packet`).
pub fn packet(slot: &Rc<RefCell<ServerSlot>>, key: SessionKey, packet: &[u8]) {
    if packet.first() != Some(&0xf1) {
        return;
    }
    scan(slot, key, packet, 1);
}

/// A datagram: unreliable remote events (`lane | seq varint | 00 | packet`).
pub fn datagram(slot: &Rc<RefCell<ServerSlot>>, key: SessionKey, payload: &[u8]) {
    if payload.len() < 4 {
        return;
    }
    let at = 1 + if payload[1] & 0xc0 != 0 { 2 } else { 1 };
    if payload.get(at) == Some(&0) && payload.get(at + 1) == Some(&0xf1) {
        scan(slot, key, &payload[at + 1..], 1);
    }
}

fn scan(slot: &Rc<RefCell<ServerSlot>>, key: SessionKey, packet: &[u8], from: usize) {
    let relay = std::env::var("ANIMATION_RELAY").as_deref() != Ok("0");
    let mut s = slot.borrow_mut();
    let ServerSlot { server, scripts, sessions, .. } = &mut *s;
    let (Some(server), Some(sc)) = (server.as_mut(), scripts.as_mut()) else { return };
    let Some(me) = sessions.get(&key) else { return };
    let (Some(player), true) = (me.player_node, me.remotes.is_some()) else { return };
    let items = {
        let m = &server.model;
        let world = &server.world;
        let ids = &server.ids;
        let node_of = |id: u32| world.node_of(ids, id);
        let class_of = |n: NodeId| m.class_name(n).to_string();
        let parent_of = |n: NodeId| m.parent(n);
        let character = m.get(player, sym("Character")).and_then(|v| v.as_ref());
        let is_character = |n: Option<NodeId>| n.is_some() && n == character;
        let is_mine = |n: NodeId| n == player || m.parent(n) == Some(player) || Some(n) == character;
        wire::scan(packet, from, &node_of, &class_of, &parent_of, &is_mine, &is_character, relay)
    };
    if items.is_empty() {
        return;
    }
    sc.runtime.clock = wall_ms();
    let mut replies = Vec::new();
    for item in items {
        match item {
            ClientItem::ToolParent { tool, parent } => {
                let r = sessions.get_mut(&key).unwrap().remotes.as_mut().unwrap();
                r.tool_parent(&mut sc.runtime, &mut server.model, tool, parent);
            }
            ClientItem::Property { node, name, value } => {
                server.model.put(node, sym(&name), rbx_scripts::values::value_of(&value));
            }
            ClientItem::Event { node, key: event, values } => {
                let r = sessions.get_mut(&key).unwrap().remotes.as_mut().unwrap();
                replies.extend(r.handle(&mut sc.runtime, &mut server.model, node, &event, &values));
            }
            ClientItem::Animation(item) => {
                let mut packet = vec![0xf1];
                packet.extend_from_slice(&item);
                packet.push(0);
                for (k, other) in sessions.iter() {
                    if *k != key && !other.session.is_closed() {
                        other.session.send_record(REPLY_STREAM, &packet);
                    }
                }
            }
            ClientItem::Error(e) => sessions[&key].session.log(&format!("remotes: {e}")),
        }
    }
    let me = &sessions[&key];
    for ev in replies {
        send_event(&server.model, &server.world, &server.ids, &me.session, &ev);
    }
    sc.wake.notify_one();
    drop(s);
    deliver(slot);
}

// ---- client physics ----------------------------------------------------------------------------

/// The relay's view of the server (movement-relay.mjs's host).
struct Host<'a> {
    sessions: &'a mut std::collections::HashMap<SessionKey, Player>,
    world: &'a rbx_replication::World,
    model: &'a DataModel,
    ids: &'a rbx_replication::WireIds,
}

impl RelayHost<SessionKey, NodeId> for Host<'_> {
    fn closed(&mut self, peer: &SessionKey) -> bool {
        self.sessions.get(peer).is_none_or(|p| p.session.is_closed())
    }
    fn send_root(&mut self, viewer: &SessionKey, root: &Root) -> Result<(), ()> {
        let Some(p) = self.sessions.get_mut(viewer) else { return Ok(()) };
        let record = PhysicsRecord { id: root.id, class_id: class_id("Part"), assembly: physics::Assembly { position: root.position, rotation: root.rotation, velocity: root.velocity, angular_velocity: root.angular_velocity } };
        let mut sent = Vec::new();
        let r = p.sender.send(&p.session.lanes(), p.session.is_closed(), p.session.now_ms(), &[record], &mut sent);
        for d in sent {
            p.session.send_datagram(&d);
        }
        r.map(|_| ()).map_err(|_| ())
    }
    fn send_items(&mut self, viewer: &SessionKey, items: &[Rc<Vec<u8>>]) {
        if let Some(p) = self.sessions.get(viewer) {
            let packet = rbx_replication::world::live_items(items.iter().map(|i| i.as_slice()));
            p.session.send_record(REPLY_STREAM, &packet);
        }
    }
    fn property_update(&mut self, instance: &NodeId, property: &str, value: JointValue) -> Option<Vec<u8>> {
        let v = match value {
            JointValue::Vector(v) => Value::Vector3(v),
            JointValue::Angle(a) => Value::Number(a),
        };
        self.world.property_update(self.model, self.ids, *instance, property, &v).map(|i| i.bytes)
    }
}

fn class_id(class: &str) -> Option<u16> {
    rbx_replication::schema::schema().class_named(class).map(|c| c.id)
}

/// The relay's tick while two or more players move.
pub async fn relay_tick(slot: Rc<RefCell<ServerSlot>>) {
    let tick = Duration::from_millis(slot.borrow().relay.config().tick_ms.max(1.0) as u64);
    loop {
        tokio::time::sleep(tick).await;
        let mut s = slot.borrow_mut();
        let ServerSlot { server, sessions, relay, relay_ticking, .. } = &mut *s;
        let Some(server) = server.as_ref() else {
            *relay_ticking = false;
            return;
        };
        let mut host = Host { sessions, world: &server.world, model: &server.model, ids: &server.ids };
        if !relay.run(&mut host) {
            *relay_ticking = false;
            return;
        }
    }
}

/// A whole physics packet from a client (rna-game.mjs `physicsDatagram`).
/// PHYSICS_TIMING=1: how long handling a client's physics datagram takes (every 200 of them: average and longest, in microseconds).
pub fn physics(slot: &Rc<RefCell<ServerSlot>>, key: SessionKey, datagram: &[u8]) {
    thread_local! { static TIMING: std::cell::RefCell<(u64, u128, u128)> = const { std::cell::RefCell::new((0, 0, 0)) }; }
    let timing = std::env::var("PHYSICS_TIMING").as_deref() == Ok("1");
    let t0 = std::time::Instant::now();
    physics_inner(slot, key, datagram);
    if timing {
        let us = t0.elapsed().as_micros();
        TIMING.with(|t| {
            let mut t = t.borrow_mut();
            t.0 += 1;
            t.1 += us;
            t.2 = t.2.max(us);
            if t.0 % 200 == 0 {
                eprintln!("[physics-timing] {} datagrams, average {} us, longest {} us", t.0, t.1 / 200, t.2);
                t.1 = 0;
                t.2 = 0;
            }
        });
    }
}

fn physics_inner(slot: &Rc<RefCell<ServerSlot>>, key: SessionKey, datagram: &[u8]) {
    if datagram.get(3) == Some(&0xf1) {
        return;
    }
    let loose_shared = std::env::var("LOOSE_SHARED").as_deref() != Ok("0");
    let relay_mode = std::env::var("MP_RELAY").unwrap_or_else(|_| "a1".into());
    let mut start_relay = false;
    {
        let mut s = slot.borrow_mut();
        let ServerSlot { server, scripts, sessions, relay, relay_ticking, last_physics, touch, .. } = &mut *s;
        let Some(server) = server.as_mut() else { return };
        let owns_loose = server.is_loose_owner(key);
        let has_owner = server.has_loose_owner();
        let Some(me) = sessions.get(&key) else { return };
        let current = current_character(&server.model, &server.world, &server.ids, me);
        let root_id = current.map(|c| c.2).or(me.root_id);
        let parsed = physics::parse_physics_datagram(datagram, root_id);
        // Loose parts the client simulates: the server's copies follow (not recorded), the others see them move.
        if let Some(sc) = scripts.as_mut() {
            sc.runtime.clock = wall_ms();
            for (id, record) in physics::parse_physics_records(datagram) {
                if Some(id) == root_id || !record.joints.is_empty() {
                    continue;
                }
                let Some(node) = server.node_of(id) else { continue };
                // Never a part of a character (a player's, a bot's): another client can send records for a character that touches or is
                // welded to its own (a sync seat, a carry, a collar), at the place where IT sees it. Applied, that froze the player for
                // everyone at that spot while they walked on their own screen, and a reset did not help (2026-12-15).
                if in_character(&server.model, node) {
                    thread_local! { static TOLD: RefCell<std::collections::HashSet<(SessionKey, u32)>> = RefCell::new(std::collections::HashSet::new()); }
                    if TOLD.with(|t| t.borrow_mut().insert((key, id))) {
                        if let Some(me) = sessions.get(&key) {
                            me.session.log(&format!("ignored this client's record for {} (part of a character)", server.model.full_name(node)));
                        }
                    }
                    continue;
                }
                let m = &mut server.model;
                let Some(frame) = m.get(node, sym("CFrame")).as_ref().and_then(rbx_scripts::values::array_numbers).filter(|v| v.len() >= 12) else { continue };
                if m.get(node, sym("Anchored")).is_some_and(|v| v.truthy()) {
                    continue;
                }
                let base = match record.relative_to {
                    Some(r) => match server.world.node_of(&server.ids, r).and_then(|n| rbx_scripts::values::cframe_of(m, n)) {
                        Some(b) => Some(b),
                        None => continue,
                    },
                    None => None,
                };
                if loose_shared && has_owner && !owns_loose {
                    continue;
                }
                let position = match &base {
                    Some(b) => physics::to_world(&record.position, b),
                    None => record.position,
                };
                let rotation: [f64; 9] = match (&record.rotation, &base) {
                    (Some(r), Some(b)) => physics::rotation_to_world(r, b),
                    (Some(r), None) => *r,
                    (None, _) => std::array::from_fn(|i| frame[3 + i]),
                };
                let mut cf = [0.0; 12];
                cf[..3].copy_from_slice(&position);
                cf[3..].copy_from_slice(&rotation);
                m.put(node, sym("CFrame"), Value::cframe(cf));
                if loose_shared {
                    let class = class_id(&m.class_name(node));
                    for (k, peer) in sessions.iter_mut() {
                        if *k == key || peer.session.is_closed() {
                            continue;
                        }
                        let rec = PhysicsRecord { id, class_id: class, assembly: physics::Assembly { position, rotation: Some(rotation), velocity: record.velocity, angular_velocity: record.angular_velocity } };
                        let mut sent = Vec::new();
                        let _ = peer.sender.send(&peer.session.lanes(), peer.session.is_closed(), peer.session.now_ms(), &[rec], &mut sent);
                        for d in sent {
                            peer.session.send_datagram(&d);
                        }
                    }
                }
                let me = sessions.get_mut(&key).unwrap();
                let parts = me.part_touches.get_or_insert_with(PartTracker::new);
                let session = me.session.clone();
                parts.check(&mut sc.runtime, m, node, &mut |line| session.log(&line));
            }
        }
        let Some((pid, parsed)) = parsed else {
            // (Diagnostics: a player who walks on their own screen but stands still for everyone else. The client moves a character whose root
            // isn't the one the server has as their Player.Character, so nothing it sends is used. Logged at most every 20 s a player.)
            if let Some(root) = root_id {
                if datagram.len() >= 28 && datagram[3] == 0x1b && datagram[20] == 0xf8 && datagram[21] == 0x01 {
                    let theirs = u32::from_le_bytes([datagram[22], datagram[23], datagram[24], datagram[25]]);
                    // (only a HumanoidRootPart: a datagram can start with any loose part the client simulates)
                    let is_root = server.node_of(theirs).is_some_and(|n| server.model.name(n).is("HumanoidRootPart"));
                    if theirs != root && is_root {
                        thread_local! { static SAID: RefCell<std::collections::HashMap<SessionKey, u128>> = RefCell::new(std::collections::HashMap::new()); }
                        let now = wall_ms() as u128;
                        let say = SAID.with(|m| {
                            let mut m = m.borrow_mut();
                            let due = m.get(&key).is_none_or(|&t| now >= t + 20_000);
                            if due {
                                m.insert(key, now);
                            }
                            due
                        });
                        if say {
                            let what = server.node_of(theirs).map(|n| server.model.full_name(n)).unwrap_or_else(|| "something the server doesn't know".into());
                            if let Some(me) = sessions.get(&key) {
                                me.session.log(&format!("movement ignored: the client moves {what} (id {theirs}), but its character's root is id {root}"));
                            }
                        }
                    }
                }
            }
            return;
        };
        // The client killed its own character (Reset Character, falling out of the world): the server's humanoid dies too.
        if parsed.flags & 0x1f == 15 {
            if let (Some((character, _, rid)), Some(sc)) = (current, scripts.as_mut()) {
                let m = &mut server.model;
                if let Some(h) = m.children(character).find(|&c| m.class_name(c) == "Humanoid") {
                    if !m.is_dead(h) && rid == pid {
                        sessions[&key].session.log(&format!("{} died on the client", m.name(character).to_string_lossy()));
                        sc.runtime.set(m, h, "Health_XML", Value::Number(0.0));
                    }
                }
            }
        } else if let (Some((character, _, rid)), Some(sc)) = (current, scripts.as_mut()) {
            // Any other state: the server's humanoid follows the client that owns it.
            if rid == pid {
                let m = &mut server.model;
                if let Some(h) = m.children(character).find(|&c| m.class_name(c) == "Humanoid") {
                    if !m.is_dead(h) {
                        sc.runtime.client_humanoid_state(m, h, (parsed.flags & 0x1f) as f64);
                    }
                }
            }
        }
        let frame = match parsed.relative_to {
            Some(r) => match server.world.node_of(&server.ids, r).and_then(|n| rbx_scripts::values::cframe_of(&server.model, n)) {
                Some(f) => Some(f),
                None => return,
            },
            None => None,
        };
        let world_pos = match &frame {
            Some(f) => physics::to_world(&parsed.position, f),
            None => parsed.position,
        };
        let rotation = match (&parsed.rotation, &frame) {
            (Some(r), Some(f)) => Some(physics::rotation_to_world(r, f)),
            (r, _) => *r,
        };
        if let Some(me) = sessions.get_mut(&key) {
            me.physics_seen = true;
        }
        let round2 = |v: f64| rbx_net::js::round(v * 100.0) / 100.0;
        let rel = parsed.relative_to.map(|r| serde_json::json!(r)).unwrap_or(serde_json::Value::Null);
        *last_physics = Some(serde_json::json!({ "instance": pid, "position": [round2(world_pos[0]), round2(world_pos[1]), round2(world_pos[2])], "relativeTo": rel, "at": wall_ms() }));
        // A script holds the character anchored, and may just have moved it: the client's word for where it is came from before
        // that, and would undo the move (a teleport that left the player where they were).
        if current.is_some_and(|(_, root, _)| server.model.get(root, sym("Anchored")).is_some_and(|v| v.truthy())) {
            return;
        }
        // Move the server's character and run Touched (touch.mjs).
        let me = sessions.get_mut(&key).unwrap();
        if let Some(sc) = scripts.as_mut() {
            let tracked = me.tracker.as_ref().map(|t| t.character);
            let character = current.map(|c| c.0).or(me.made.as_ref().map(|m| m.model));
            if tracked.is_some() && tracked != character {
                me.tracker = None;
            }
            if me.tracker.is_none() {
                let root = current.map(|c| c.1).or(me.made.as_ref().map(|m| m.root));
                if let (Some(c), Some(r)) = (character, root) {
                    me.tracker = Some(CharacterTracker::new(&server.model, c, r));
                    me.session.log("touch tracking started");
                }
            }
            if let Some(t) = me.tracker.as_mut() {
                let session = me.session.clone();
                t.update(&mut sc.runtime, &mut server.model, world_pos, rotation, parsed.velocity, parsed.angular_velocity, &mut |line| session.log(&line));
                *touch = Some(t.stats.clone());
            }
            sc.wake.notify_one();
        }
        // The other players see this character move (movement-relay.mjs): the root, then its limbs.
        if relay_mode == "0" {
            return;
        }
        let Some((character, root, rid)) = current else { return };
        if relay_mode == "a1" || relay_mode == "direct" {
            let Some(frame) = rbx_scripts::values::cframe_of(&server.model, root) else { return };
            let r = Root { id: rid, position: [frame[0], frame[1], frame[2]], rotation: Some(std::array::from_fn(|i| frame[3 + i])), velocity: parsed.velocity, angular_velocity: parsed.angular_velocity };
            if let Some(mover) = me.mover {
                if relay.update(mover, r) && !*relay_ticking {
                    *relay_ticking = true;
                    start_relay = true;
                }
            }
        }
        if !parsed.joints.is_empty() {
            if me.joints_of.as_ref().is_none_or(|(c, _)| *c != character) {
                let m = &server.model;
                let mut motors = Vec::new();
                fn walk(m: &DataModel, n: NodeId, out: &mut Vec<NodeId>) {
                    for c in m.children(n) {
                        if m.class_name(c) == "Motor6D" {
                            out.push(c);
                        }
                        walk(m, c, out);
                    }
                }
                walk(m, character, &mut motors);
                motors.sort_by_key(|&n| server.world.wire_id(&server.ids, n).map(|v| v as f64).unwrap_or(f64::INFINITY) as u64);
                me.joints_of = Some((character, motors));
                me.joints_epoch += 1;
            }
            if let (Some(mover), Some((_, motors))) = (me.mover, me.joints_of.as_ref()) {
                relay.joints(mover, motors.iter().map(|&n| Some(n)).collect(), &parsed.joints, me.joints_epoch);
            }
        }
    }
    if start_relay {
        tokio::task::spawn_local(relay_tick(slot.clone()));
    }
}

/// PHYS_SEND_TEST=1 (item 8, rna-game.mjs): a server-owned part moved
/// only by server physics, once the client simulates (its first decoded
/// physics, or 30 s), in a circle at 10 Hz.
pub async fn phys_send_test(slot: Rc<RefCell<ServerSlot>>, key: SessionKey) {
    tokio::time::sleep(Duration::from_secs(4)).await;
    let begin = Instant::now();
    loop {
        let (closed, seen) = match slot.borrow().sessions.get(&key) {
            Some(p) => (p.session.is_closed(), p.physics_seen),
            None => (true, false),
        };
        if closed {
            return;
        }
        if seen || begin.elapsed() > Duration::from_secs(30) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    tokio::time::sleep(Duration::from_secs(1)).await;
    let (session, id) = {
        let mut s = slot.borrow_mut();
        let ServerSlot { server, sessions, .. } = &mut *s;
        let (Some(server), Some(p)) = (server.as_mut(), sessions.get(&key)) else { return };
        if p.session.is_closed() {
            return;
        }
        let props: Vec<(&str, Value)> = vec![
            ("Name", Value::str("PhysTest")),
            ("Anchored", Value::Bool(false)),
            ("CanCollide", Value::Bool(false)),
            ("size", Value::Vector3([4.0, 4.0, 4.0])),
            ("CFrame", Value::cframe([0., 40., 30., 1., 0., 0., 0., 1., 0., 0., 0., 1.])),
            ("Color3uint8", Value::Color3([0.0, 255.0, 0.0])),
            ("NetworkOwnerV3", Value::Number(1.0)),
        ];
        let node = server.model.synthesize("Part", props.clone(), None);
        let list: Vec<(rbx_model::Sym, Value)> = props.into_iter().map(|(k, v)| (sym(k), v)).collect();
        let Some(ws) = server.world.root_id("Workspace") else { return };
        let world = server.world.clone();
        let Some(record) = world.instance_record(&server.model, &mut server.ids, node, &list, ws, false) else { return };
        let batch = rbx_replication::world::instance_batch(&[&record], &mut std::collections::HashSet::new());
        p.session.send_record(REPLY_STREAM, &batch);
        let id = world.wire_id(&server.ids, node).unwrap_or(0);
        p.session.log(&format!("phys send test: part {id}"));
        (p.session.clone(), id)
    };
    let mut sender = rbx_net::sender::PhysicsSender::new(session.now_ms());
    let mut n = 0u32;
    loop {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if session.is_closed() {
            return;
        }
        let t = n as f64 * 0.1;
        n += 1;
        let record = PhysicsRecord { id, class_id: class_id("Part"), assembly: physics::Assembly { position: [10.0 * t.cos(), 40.0, 30.0 + 10.0 * t.sin()], rotation: None, velocity: None, angular_velocity: None } };
        let mut sent = Vec::new();
        let _ = sender.send(&session.lanes(), session.is_closed(), session.now_ms(), &[record], &mut sent);
        for d in sent {
            session.send_datagram(&d);
        }
    }
}

/// The player's current character, its root and the root's wire id (it changes on respawn).
/// Whether a part is in a character: some model above it holds a Humanoid.
fn in_character(m: &DataModel, node: NodeId) -> bool {
    let mut at = m.parent(node);
    while let Some(p) = at {
        if m.children(p).any(|c| m.class_name(c) == "Humanoid") {
            return true;
        }
        at = m.parent(p);
    }
    false
}

fn current_character(m: &DataModel, world: &rbx_replication::World, ids: &rbx_replication::WireIds, me: &Player) -> Option<(NodeId, NodeId, u32)> {
    let player = me.player_node.or(me.made.as_ref().map(|x| x.player))?;
    let character = m.get(player, sym("Character")).and_then(|v| v.as_ref())?;
    let root = m.children(character).find(|&c| m.name(c).is("HumanoidRootPart"))?;
    let id = world.wire_id(ids, root)?;
    Some((character, root, id))
}

#[allow(dead_code)]
fn unused(_: &Js) {}
