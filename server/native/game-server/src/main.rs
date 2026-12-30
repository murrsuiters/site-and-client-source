//! A game server's own process, in Rust (GAME_ENGINE=rust). gameserver/server-pool.mjs starts it in place of
//! gameserver/game-worker.mjs, with the same environment (`GAME_WORKER=<server
//! key>`, `GAME_INTERNAL_SECRET`) and the same messages (ipc.rs):
//!
//!   to the main process:   hello, listening {port}, ready {key, seconds},
//!                          joined {...}, left {userId}, stats {memoryMb, ...}
//!   to the main process:   ... fetch {kind, key} (a catalog item, a Roblox user)
//!   from the main process: ticket {ticket, entry}, kick {userId, reason},
//!                          friend {change}, start {key}, stop-server {key},
//!                          fetched {kind, key, value | error}, gc, shutdown
//!
//! Players connect through rbx-net (L.4: the RNA WebSocket transport,
//! control streams, datagram ping, the game channel); their join ticket is
//! checked against the tickets the main process sent (joins.rs); then the
//! server's place (rbx-model's DataModel, L.2) is sent to them as the
//! Node.js server sends it (rbx-replication, L.3; game.rs). A place is read
//! once for its servers in this process (K.9). `kick` closes a player's
//! session. Each server runs its place's server Scripts in this process
//! (rbx-scripts: Luau and the host side of its calls, L.5; play.rs).
mod game;
mod ipc;
mod joins;
mod listener;
mod play;

use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashSet;
use std::rc::Rc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

/// How long shutting down may take (game:BindToClose handlers, saving), as game-worker.mjs.
const SHUTDOWN_LIMIT: Duration = Duration::from_secs(34);

/// This process: the servers it runs (one place; K.9 shares the place between them) and their players' joins.
struct Worker {
    joins: Rc<RefCell<joins::Joins>>,
    games: game::Games,
    servers: HashSet<String>,
}

pub fn memory_mb() -> u64 {
    memory_stats::memory_stats().map(|m| (m.physical_mem as u64 + 524_288) / 1_048_576).unwrap_or(0)
}

fn stats(worker: &Rc<RefCell<Worker>>, collected: bool) -> Value {
    let sessions = worker.borrow().joins.borrow().sessions();
    let nodes = worker.borrow().games.nodes();
    let (scripts, errors) = worker.borrow().games.script_stats();
    let mut message = json!({ "type": "stats", "engine": "rust", "memoryMb": memory_mb(), "relay": null, "sessions": sessions, "nodes": nodes, "scripts": scripts, "scriptErrors": errors });
    if collected {
        // Nothing to collect in Rust: memory is handed back as it's freed.
        message["collected"] = json!(true);
    }
    // The games' figures (/api/game with a process per server).
    let report = worker.borrow().games.report();
    if let (Some(m), Some(r)) = (message.as_object_mut(), report.as_object()) {
        for (k, v) in r {
            m.insert(k.clone(), v.clone());
        }
    }
    message
}

/// Loads server `key` and tells the main process once it's ready for players.
async fn start_server(worker: &Rc<RefCell<Worker>>, key: String, started: Instant) {
    worker.borrow_mut().servers.insert(key.clone());
    // Read the place (or share the one this process read) and prepare its DataModel and join packets (L.5: start its scripts).
    let games = worker.borrow().games.clone();
    if let Err(e) = games.start(&key).await {
        eprintln!("[server {key}] could not start: {e}");
        std::process::exit(1);
    }
    eprintln!("[memory] server {key}: {} MB after loading", memory_mb());
    ipc::send(json!({ "type": "ready", "key": key, "seconds": format!("{:.1}", started.elapsed().as_secs_f64()) }));
}

/// Players leave, game:BindToClose handlers run and DataStores are saved, then the process ends.
async fn shutdown(worker: &Rc<RefCell<Worker>>) -> ! {
    let servers: Vec<String> = worker.borrow().servers.iter().cloned().collect();
    let games = worker.borrow().games.clone();
    let work = async {
        // Each server: players leave, game:BindToClose handlers, DataStores saved.
        games.shutdown().await;
        for key in servers {
            eprintln!("[server {key}] stopped");
        }
    };
    let _ = tokio::time::timeout(SHUTDOWN_LIMIT, work).await;
    std::process::exit(0)
}

fn handle(worker: &Rc<RefCell<Worker>>, message: &Value) -> Option<Action> {
    let kind = message.get("type").and_then(Value::as_str).unwrap_or("");
    match kind {
        "ticket" => {
            let ticket = message.get("ticket").and_then(Value::as_str)?.to_string();
            let entry = message.get("entry").cloned().unwrap_or(Value::Null);
            worker.borrow().joins.borrow_mut().add_ticket(ticket, entry);
            None
        }
        "kick" => {
            let joins = worker.borrow().joins.clone();
            joins.borrow_mut().kick(message.get("userId"), message.get("reason"));
            None
        }
        "friend" => {
            let games = worker.borrow().games.clone();
            games.friend_notify(message.get("change").unwrap_or(&Value::Null));
            None
        }
        "fetched" => {
            let games = worker.borrow().games.clone();
            games.fetched(message);
            None
        }
        "start" => Some(Action::Start(message.get("key").map(|k| k.as_str().map(String::from).unwrap_or_else(|| k.to_string()))?)),
        "stop-server" => {
            let key = message.get("key").and_then(Value::as_str)?.to_string();
            worker.borrow_mut().servers.remove(&key);
            let games = worker.borrow().games.clone();
            tokio::task::spawn_local(async move {
                games.stop_server(&key).await;
                eprintln!("[server {key}] stopped");
            });
            None
        }
        "gc" => {
            ipc::send(stats(worker, true));
            None
        }
        "report" => {
            ipc::send(stats(worker, false));
            None
        }
        "shutdown" => Some(Action::Shutdown),
        _ => None,
    }
}

enum Action {
    Start(String),
    Shutdown,
}

async fn run() {
    let started = Instant::now();
    let Ok(key) = std::env::var("GAME_WORKER") else {
        eprintln!("reggie-game runs as a game server's process (GAME_WORKER=<server key>), started by gameserver/server-pool.mjs with GAME_ENGINE=rust");
        std::process::exit(2);
    };
    let secret = std::env::var("GAME_INTERNAL_SECRET").unwrap_or_default();
    let joins = Rc::new(RefCell::new(joins::Joins::default()));
    let games = game::Games::new(joins.clone());
    let worker = Rc::new(RefCell::new(Worker { joins, games: games.clone(), servers: HashSet::new() }));
    let game: Rc<dyn rbx_net::Game> = Rc::new(games.clone());
    let net_config = rbx_net::Config::from_env();

    let (to_main_loop, mut incoming) = mpsc::unbounded_channel();
    tokio::task::spawn_local(ipc::read_messages(to_main_loop));
    ipc::send(json!({ "type": "hello" }));

    let (port_listener, port) = match listener::bind().await {
        Ok(bound) => bound,
        Err(error) => {
            eprintln!("[server {key}] could not open a loopback port: {error}");
            std::process::exit(1);
        }
    };
    ipc::send(json!({ "type": "listening", "port": port }));
    // The thread that reads players' physics, runs the scripts and relays movement can be held up (a player joining, a map being
    // loaded, a heavy script): while it is, nobody's movement is relayed and other players' characters drift on, which looks like
    // floating. This watches how late a 10 ms timer runs and logs each stall of 300 ms or more (LOOP_LAG=1: 100 ms or more, and the
    // longest delay every 10 s; LOOP_LAG=0: off).
    let loop_lag = std::env::var("LOOP_LAG").ok();
    if loop_lag.as_deref() != Some("0") {
        let verbose = loop_lag.as_deref() == Some("1");
        let threshold: u128 = if verbose { 100 } else { 300 };
        let key = key.clone();
        tokio::task::spawn_local(async move {
            let mut last = std::time::Instant::now();
            let mut worst = 0u128;
            let mut since = std::time::Instant::now();
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                let late = last.elapsed().as_millis().saturating_sub(10);
                last = std::time::Instant::now();
                worst = worst.max(late);
                if late >= threshold {
                    eprintln!("[server {key}] stalled for {late} ms (players' movement was not relayed meanwhile)");
                }
                if verbose && since.elapsed().as_secs() >= 10 {
                    eprintln!("[server {key}] loop lag, last 10 s: longest {worst} ms");
                    worst = 0;
                    since = std::time::Instant::now();
                }
            }
        });
    }
    let lite_games = games.clone();
    tokio::task::spawn_local(listener::serve(port_listener, secret, move |socket, origin, lite, perf_opts| {
        // An RNA session (rna.mjs with rna-control, datagrams and rna-game's network half).
        // A phone (lite) waits longer before it counts as gone: switching apps or a weak signal pauses it for a while
        // (PHONE_SESSION_TIMEOUT seconds, default 90; never shorter than SESSION_TIMEOUT).
        let mut config = net_config.clone();
        if lite {
            let phone = std::env::var("PHONE_SESSION_TIMEOUT").ok().and_then(|v| v.trim().parse::<f64>().ok()).filter(|v| *v > 0.0).unwrap_or(90.0);
            config.timeout_ms = config.timeout_ms.max((phone * 1000.0) as u64);
        }
        let session = rbx_net::Session::new(origin, config);
        if lite {
            lite_games.mark_lite(session.id(), perf_opts);
        }
        session.log(if lite { "open (a phone: lite)" } else { "open" });
        tokio::task::spawn_local(rbx_net::socket::run(socket, session, game.clone()));
    }));

    // Memory every 10 s, as game-worker.mjs.
    {
        let worker = worker.clone();
        tokio::task::spawn_local(async move {
            ipc::send(stats(&worker, false));
            let mut every = tokio::time::interval(Duration::from_secs(10));
            every.tick().await;
            loop {
                every.tick().await;
                ipc::send(stats(&worker, false));
            }
        });
    }

    {
        let worker = worker.clone();
        tokio::task::spawn_local(async move { start_server(&worker, key, started).await });
    }

    let signal = stop_signal();
    tokio::pin!(signal);
    loop {
        tokio::select! {
            _ = &mut signal => shutdown(&worker).await,
            message = incoming.recv() => match message {
                Some(ipc::Incoming::Message(message)) => match handle(&worker, &message) {
                    Some(Action::Start(key)) => {
                        let worker = worker.clone();
                        tokio::task::spawn_local(async move { start_server(&worker, key, Instant::now()).await });
                    }
                    Some(Action::Shutdown) => shutdown(&worker).await,
                    None => {}
                },
                // The main process went away: this server ends with it.
                Some(ipc::Incoming::Gone) | None => shutdown(&worker).await,
            },
        }
    }
}

/// Ctrl+C, and on Linux/macOS also SIGTERM and SIGHUP.
async fn stop_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let (mut term, mut hup) = (signal(SignalKind::terminate()).ok(), signal(SignalKind::hangup()).ok());
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = async { if let Some(s) = term.as_mut() { s.recv().await; } else { std::future::pending::<()>().await } } => {}
            _ = async { if let Some(s) = hup.as_mut() { s.recv().await; } else { std::future::pending::<()>().await } } => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

/// Windows: timers to the millisecond for this process. By default Windows
/// wakes a sleeping thread on its ~15.6 ms clock tick, so the scripts' 60 Hz
/// step (16.7 ms) ran at about 32 Hz and every 10 ms live-replication tick
/// took 15.6: choppier movement and animations. Since Windows 10 2004 this
/// only affects this process; it is undone when the process ends.
#[cfg(windows)]
fn fine_timers() {
    #[link(name = "winmm")]
    extern "system" {
        fn timeBeginPeriod(period: u32) -> u32;
    }
    // SAFETY: a plain Win32 call with no pointers; asks for a 1 ms timer resolution.
    unsafe {
        timeBeginPeriod(1);
    }
}

fn main() {
    #[cfg(windows)]
    fine_timers();
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("tokio runtime");
    // One thread, as a Node.js game server: the DataModel and its Luau scripts aren't shared between threads.
    tokio::task::LocalSet::new().block_on(&runtime, run());
}
