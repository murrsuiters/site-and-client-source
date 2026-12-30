//! One player's RNA session (gameserver/rna.mjs RnaSession with
//! rna-control.mjs, datagrams.mjs and rna-game.mjs attached, in that
//! order of listeners): the bridge frames in, the replies out.
//!
//! The session itself does no I/O: `on_message` takes a WebSocket binary
//! message, frames to send go to an outbox that the socket's writer
//! (socket.rs) drains. A `Session` is a cheap handle (Rc) the game keeps to
//! send to the player at any time; one thread, as the Node.js server.

use crate::bridge::{self, Frame};
use crate::control::{self, ControlStreams, Lanes};
use crate::datagrams::Datagrams;
use crate::game::{Game, Join};
use crate::protocol;
use crate::records::{encode_record, GameChannel, CONTROL_CHANNEL, CONTROL_STREAM, GAME_CHANNEL, REPLY_STREAM};
use std::cell::{Cell, RefCell};
use std::collections::{HashSet, VecDeque};
use std::rc::Rc;
use std::time::Instant;
use tokio::sync::Notify;

/// Settings read from the environment, as the Node.js server reads them.
#[derive(Debug, Clone)]
pub struct Config {
    /// RNA_CONTROL (default on): answer the control streams.
    pub control: bool,
    /// DATAGRAM_PING (default on): ping, pong, time sync and physics reassembly.
    pub datagram_ping: bool,
    /// The server's datagram ping, every this many ms.
    pub ping_interval_ms: u64,
    /// SESSION_TIMEOUT (seconds, default 30): a session silent this long is dropped.
    pub timeout_ms: u64,
    /// LOG_RNA=1: a line per game packet, datagram lane and stream (rna.mjs logs these always).
    pub verbose: bool,
    /// No log lines at all (tests).
    pub quiet: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self { control: true, datagram_ping: true, ping_interval_ms: 1000, timeout_ms: 30_000, verbose: false, quiet: false }
    }
}

impl Config {
    pub fn from_env() -> Self {
        let var = |name: &str| std::env::var(name).ok();
        let timeout = var("SESSION_TIMEOUT").and_then(|v| v.trim().parse::<f64>().ok()).filter(|v| *v > 0.0).unwrap_or(30.0);
        Self {
            control: var("RNA_CONTROL").as_deref() != Some("0"),
            datagram_ping: var("DATAGRAM_PING").as_deref() != Some("0"),
            ping_interval_ms: 1000,
            timeout_ms: (timeout * 1000.0) as u64,
            verbose: var("LOG_RNA").as_deref() == Some("1"),
            quiet: false,
        }
    }
}

/// What the game hears about, in order, once the frame that caused it is done.
enum Event {
    Packet(Vec<u8>),
    Joined(Rc<Join>),
    Physics(Vec<u8>),
    Datagram(Vec<u8>),
    LocalInput([u8; 3]),
}

/// Counters for logs and stats.
#[derive(Debug, Default, Clone, Copy)]
pub struct Stats {
    pub bytes_in: u64,
    pub datagrams_in: u64,
    pub frames_out: u64,
    pub bytes_out: u64,
    pub packets_in: u64,
}

struct Core {
    id: String,
    origin: Option<String>,
    config: Config,
    open: HashSet<u32>,
    game: GameChannel,
    control: ControlStreams,
    lanes: Lanes,
    datagrams: Datagrams,
    protocol_sync: bool,
    place_verification: bool,
    join: Option<Rc<Join>>,
    joined_dispatched: bool,
    outbox: VecDeque<Vec<u8>>,
    outbox_bytes: usize,
    /// The WebSocket close to send once the outbox is out.
    ws_close: Option<(u16, String)>,
    closed: bool,
    /// Why the session ended, for the "closed" log line (who closed it, with the WebSocket code).
    cause: Option<String>,
    last_seen: u64,
    events: VecDeque<Event>,
    stats: Stats,
    unknown_logged: u32,
}

struct Inner {
    core: RefCell<Core>,
    started: Instant,
    /// Tests: a fixed clock (ms since start) instead of the real one.
    manual_time: Cell<Option<u64>>,
    /// The writer has frames to send.
    wake: Notify,
    /// The session was closed from outside (kick, timeout): the reader stops.
    closing: Notify,
    /// The join dump (D1): every record on the reply stream, length-prefixed, and how many bytes may still go in.
    dump: RefCell<Option<(std::fs::File, usize)>>,
}

/// A handle to one session.
#[derive(Clone)]
pub struct Session(Rc<Inner>);

impl PartialEq for Session {
    fn eq(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}
impl Eq for Session {}

fn session_id() -> String {
    // 8 base-36 characters, as rna.mjs's Math.random().toString(36).slice(2, 10).
    thread_local!(static STATE: Cell<u64> = const { Cell::new(0) });
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(1);
    let mut x = STATE.with(|s| {
        let v = s.get().wrapping_add(0x9e37_79b9_7f4a_7c15) ^ nanos;
        s.set(v);
        v
    });
    let mut out = String::with_capacity(8);
    for _ in 0..8 {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        out.push(char::from_digit((x % 36) as u32, 36).unwrap());
    }
    out
}

impl Session {
    pub fn new(origin: Option<String>, config: Config) -> Session {
        let core = Core {
            id: session_id(),
            origin,
            config,
            open: HashSet::new(),
            game: GameChannel::default(),
            control: ControlStreams::default(),
            lanes: Lanes::default(),
            datagrams: Datagrams::new(),
            protocol_sync: false,
            place_verification: false,
            join: None,
            joined_dispatched: false,
            outbox: VecDeque::new(),
            outbox_bytes: 0,
            ws_close: None,
            closed: false,
            cause: None,
            last_seen: 0,
            events: VecDeque::new(),
            stats: Stats::default(),
            unknown_logged: 0,
        };
        Session(Rc::new(Inner { core: RefCell::new(core), started: Instant::now(), manual_time: Cell::new(None), wake: Notify::new(), closing: Notify::new(), dump: RefCell::new(None) }))
    }

    pub fn id(&self) -> String {
        self.0.core.borrow().id.clone()
    }
    pub fn origin(&self) -> Option<String> {
        self.0.core.borrow().origin.clone()
    }
    pub fn is_closed(&self) -> bool {
        self.0.core.borrow().closed
    }
    /// The accepted join, if any.
    pub fn join(&self) -> Option<Rc<Join>> {
        self.0.core.borrow().join.clone()
    }
    /// The datagram lanes negotiated so far.
    pub fn lanes(&self) -> Lanes {
        self.0.core.borrow().lanes.clone()
    }
    pub fn stats(&self) -> Stats {
        self.0.core.borrow().stats
    }
    /// The game stream's id, once the client opened it.
    pub fn game_stream(&self) -> Option<u32> {
        self.0.core.borrow().game.stream()
    }
    /// Bytes queued to the player and not written yet (pacing, as `backlog()`).
    pub fn backlog(&self) -> usize {
        self.0.core.borrow().outbox_bytes
    }
    /// Bytes held for the player's incomplete records and packets.
    pub fn buffered(&self) -> usize {
        let core = self.0.core.borrow();
        core.game.buffered() + core.datagrams.buffered()
    }
    /// Milliseconds since the session started.
    pub fn now_ms(&self) -> u64 {
        self.0.manual_time.get().unwrap_or_else(|| self.0.started.elapsed().as_millis() as u64)
    }
    /// Tests: run the session's clock by hand.
    pub fn set_time(&self, ms: u64) {
        self.0.manual_time.set(Some(ms));
    }

    pub fn log(&self, line: &str) {
        self.0.core.borrow().log(line);
    }

    // -- server -> client ---------------------------------------------------

    /// A whole bridge frame to the player (dropped once the session is closed).
    pub fn send_frame(&self, frame: Vec<u8>) {
        if self.0.core.borrow_mut().push(frame) {
            self.0.wake.notify_one();
        }
    }
    pub fn send_open(&self, id: u32) {
        self.send_frame(bridge::open(id));
    }
    pub fn send_data(&self, id: u32, payload: &[u8]) {
        self.send_frame(bridge::data(id, payload));
    }
    pub fn send_fin(&self, id: u32) {
        self.send_frame(bridge::fin(id));
    }
    pub fn send_datagram(&self, payload: &[u8]) {
        self.send_frame(bridge::datagram(payload));
    }
    /// A game packet as a record on a stream (`sendData(stream, encodeRecord(packet))`).
    pub fn send_record(&self, stream: u32, packet: &[u8]) {
        if stream == REPLY_STREAM {
            if let Some((file, left)) = self.0.dump.borrow_mut().as_mut() {
                if *left >= packet.len() + 4 {
                    use std::io::Write;
                    *left -= packet.len() + 4;
                    let _ = file.write_all(&(packet.len() as u32).to_le_bytes());
                    let _ = file.write_all(packet);
                }
            }
        }
        self.send_data(stream, &encode_record(packet));
    }

    /// Writes every record sent on the reply stream to `path` from now on
    /// (u32le length + bytes, as tools/rust/join-capture.mjs keeps them), at most `limit` bytes.
    pub fn dump_records(&self, path: &std::path::Path, limit: usize) {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(file) = std::fs::File::create(path) {
            *self.0.dump.borrow_mut() = Some((file, limit));
        }
    }

    /// Ends the session with a reason the player sees: RNA's own CLOSE
    /// (`sendClose(code, reason)`), then the WebSocket's close, as
    /// game-host.mjs kickPlayer does.
    pub fn close(&self, code: u16, reason: &str) {
        let closed = {
            let mut core = self.0.core.borrow_mut();
            if core.closed {
                return;
            }
            core.push(bridge::close(code, reason));
            if core.cause.is_none() {
                core.cause = Some(format!("closed by the server (code {code}{})", if reason.is_empty() { String::new() } else { format!(", \"{reason}\"") }));
            }
            core.close_ws(1000, "");
            true
        };
        if closed {
            self.0.wake.notify_one();
            self.0.closing.notify_one();
        }
    }

    /// Closes the WebSocket only (`ws.close(code, reason)`): a timeout, the client's own close.
    pub fn close_socket(&self, code: u16, reason: &str) {
        let changed = {
            let mut core = self.0.core.borrow_mut();
            let was = core.closed;
            core.close_ws(code, reason);
            !was
        };
        if changed {
            self.0.wake.notify_one();
            self.0.closing.notify_one();
        }
    }

    /// Records why the session is ending; the first reason given is the one logged.
    pub fn set_cause(&self, why: impl Into<String>) {
        let mut core = self.0.core.borrow_mut();
        if !core.closed && core.cause.is_none() {
            core.cause = Some(why.into());
        }
    }

    /// The connection went away without a close: nothing more is sent.
    pub fn mark_gone(&self) {
        {
            let mut core = self.0.core.borrow_mut();
            if core.closed {
                return;
            }
            core.closed = true;
            core.finish();
        }
        self.0.wake.notify_one();
    }

    /// The server's datagram ping interval.
    pub fn ping_interval_ms(&self) -> u64 {
        self.0.core.borrow().config.ping_interval_ms
    }

    // -- client -> server ---------------------------------------------------

    /// A binary WebSocket message from the player: handled, then what it
    /// gave is passed to the game.
    pub fn on_message(&self, message: &[u8], game: &dyn Game) {
        let now = self.now_ms();
        {
            let mut core = self.0.core.borrow_mut();
            if core.closed {
                return;
            }
            core.last_seen = now;
            core.on_frame(message, now, game);
        }
        self.notify_if_output();
        self.dispatch(game);
    }

    /// A text message (ignored, as rna.mjs does; it still counts as the player being there).
    pub fn on_text(&self, text: &str) {
        let now = self.now_ms();
        let mut core = self.0.core.borrow_mut();
        core.last_seen = now;
        let shown: String = text.chars().take(80).collect();
        core.log(&format!("text frame ignored ({shown})"));
    }

    /// The server's datagram ping (every second).
    pub fn ping(&self) {
        let now = self.now_ms();
        {
            let mut core = self.0.core.borrow_mut();
            if core.closed || !core.config.datagram_ping {
                return;
            }
            let Core { datagrams, lanes, .. } = &mut *core;
            let payload = datagrams.ping(lanes, now);
            core.push(bridge::datagram(&payload));
        }
        self.0.wake.notify_one();
    }

    /// Drops the session if the player has been silent too long (checked every 5 s).
    pub fn check_idle(&self) -> bool {
        let now = self.now_ms();
        let (idle, seconds) = {
            let core = self.0.core.borrow();
            let silent = now.saturating_sub(core.last_seen);
            (!core.closed && silent > core.config.timeout_ms, (silent as f64 / 1000.0).round())
        };
        if idle {
            self.log(&format!("timed out after {seconds} s without data"));
            self.set_cause(format!("no data from the player for {seconds} s (timed out)"));
            self.close_socket(1001, "timeout");
        }
        idle
    }

    /// Wakes the writer when the frame gave something to send (or closed the session: its close to send).
    fn notify_if_output(&self) {
        let (output, closed) = {
            let core = self.0.core.borrow();
            (!core.outbox.is_empty() || core.ws_close.is_some(), core.closed)
        };
        if output || closed {
            self.0.wake.notify_one();
        }
        if closed {
            self.0.closing.notify_one();
        }
    }

    fn dispatch(&self, game: &dyn Game) {
        loop {
            let event = self.0.core.borrow_mut().events.pop_front();
            let Some(event) = event else { break };
            match event {
                Event::Packet(packet) => game.packet(self, &packet),
                Event::Joined(join) => {
                    self.0.core.borrow_mut().joined_dispatched = true;
                    game.joined(self, &join);
                }
                Event::Physics(datagram) => game.physics(self, &datagram),
                Event::Datagram(payload) => game.datagram(self, &payload),
                Event::LocalInput(input) => game.local_input(self, input),
            }
        }
    }

    // -- for the socket's writer ----------------------------------------------

    /// Frames to write, and the WebSocket close once they're out.
    pub fn take_outbox(&self) -> (Vec<Vec<u8>>, Option<(u16, String)>) {
        let mut core = self.0.core.borrow_mut();
        let frames: Vec<Vec<u8>> = core.outbox.drain(..).collect();
        core.outbox_bytes = 0;
        let close = if core.closed { core.ws_close.take() } else { None };
        (frames, close)
    }

    /// Waits until there is something to write.
    pub async fn wait_output(&self) {
        self.0.wake.notified().await
    }

    /// Waits until the session is closed from outside.
    pub async fn wait_closing(&self) {
        self.0.closing.notified().await
    }

    /// Frames waiting in the outbox (tests).
    pub fn drain_frames(&self) -> Vec<Vec<u8>> {
        self.take_outbox().0
    }
}

impl Core {
    fn log(&self, line: &str) {
        if !self.config.quiet {
            eprintln!("[game] rna: session {} {line}", self.id);
        }
    }

    /// Queues a frame; false once closed (rna.mjs writes nothing then).
    fn push(&mut self, frame: Vec<u8>) -> bool {
        if self.closed {
            return false;
        }
        self.stats.frames_out += 1;
        self.stats.bytes_out += frame.len() as u64;
        self.outbox_bytes += frame.len();
        self.outbox.push_back(frame);
        true
    }

    fn close_ws(&mut self, code: u16, reason: &str) {
        if self.closed {
            return;
        }
        self.ws_close = Some((code, reason.to_string()));
        self.closed = true;
        self.finish();
    }

    /// The "close" handlers: streams forgotten.
    fn finish(&mut self) {
        let cause = self.cause.as_deref().unwrap_or("reason unknown");
        self.log(&format!("closed (in={}B streams={}): {cause}", self.stats.bytes_in, self.open.len()));
        self.open.clear();
        self.game.clear();
        self.events.clear();
    }

    fn on_frame(&mut self, buf: &[u8], now: u64, game: &dyn Game) {
        let Some(frame) = bridge::parse(buf) else { return };
        match frame {
            Frame::Short(kind) => self.log(&format!("short bridge frame type=0x{kind:x}")),
            Frame::Open(id) => {
                if self.open.insert(id) && self.config.verbose {
                    self.log(&format!("stream open id={id}"));
                }
            }
            Frame::Data(id, payload) => {
                if !self.open.contains(&id) {
                    if self.unknown_logged < 20 {
                        self.unknown_logged += 1;
                        self.log(&format!("data for unknown stream {id} ({}B)", payload.len()));
                    }
                    return;
                }
                self.stats.bytes_in += payload.len() as u64;
                self.stream_data(id, payload, game);
            }
            Frame::Fin(id) => {
                if self.open.remove(&id) {
                    self.game.end(id);
                    self.control.end(id);
                }
            }
            Frame::Reset(id) => {
                self.open.remove(&id);
                self.game.end(id);
                self.control.end(id);
            }
            Frame::LocalInput(input) => {
                if self.joined_dispatched {
                    self.events.push_back(Event::LocalInput(input));
                }
            }
            Frame::Datagram(payload) => {
                self.stats.datagrams_in += 1;
                self.on_datagram(payload, now);
            }
            Frame::Close(code, reason) => {
                self.log(&format!("client close code={code} reason={reason}"));
                if self.cause.is_none() {
                    self.cause = Some(format!("the game client said goodbye (code {code}{})", if reason.is_empty() { String::new() } else { format!(", \"{reason}\"") }));
                }
                self.close_ws(1000, "");
            }
            Frame::Unknown(kind) => {
                if self.unknown_logged < 20 {
                    self.unknown_logged += 1;
                    self.log(&format!("unknown frame type 0x{kind:x} ({}B)", buf.len()));
                }
            }
        }
    }

    /// "streamData" listeners in rna.mjs's order: the game channel (rna-game.mjs), then control (rna-control.mjs).
    fn stream_data(&mut self, id: u32, payload: &[u8], game: &dyn Game) {
        let chunk = self.game.on_data(id, payload);
        for packet in chunk.packets {
            self.on_packet(packet, game);
        }
        if chunk.bad_header {
            self.log("unsupported game record header");
        }
        if self.config.control {
            let mut out = Vec::new();
            if !self.control.on_data(id, payload, &mut self.lanes, &mut out) {
                self.log("control: lane id out of range");
            }
            for o in out {
                let frame = match o {
                    control::Out::Open(id) => bridge::open(id),
                    control::Out::Data(id, data) => bridge::data(id, &data),
                };
                self.push(frame);
            }
        }
    }

    /// One game packet (rna-game.mjs onPacket): protocol sync, place
    /// verification, then the ticket.
    fn on_packet(&mut self, packet: Vec<u8>, game: &dyn Game) {
        let id = packet[0];
        self.stats.packets_in += 1;
        if self.config.verbose {
            self.log(&format!("game {} ({}B)", protocol::packet_name(id), packet.len()));
        }
        let ticket = if id == 0x8a && self.join.is_none() && self.protocol_sync && self.place_verification {
            protocol::parse_submit_ticket(&packet)
        } else {
            None
        };
        self.events.push_back(Event::Packet(packet));
        match id {
            0x90 => self.protocol_sync = true,
            0x92 => self.place_verification = true,
            _ => {}
        }
        let Some((ticket_user_id, ticket)) = ticket else { return };
        let Some(join) = game.accept_ticket(&ticket, self.origin.as_deref()) else {
            self.log("rejected join ticket");
            return;
        };
        if let Some(user_id) = join.user_id {
            if user_id != ticket_user_id {
                self.log(&format!("ticket UserId {} != join {}", crate::js::number_to_string(ticket_user_id), crate::js::number_to_string(user_id)));
            }
        }
        // With RNA_CONTROL the control streams are already open (control.rs).
        if !self.config.control {
            self.push(bridge::open(CONTROL_STREAM));
            self.push(bridge::data(CONTROL_STREAM, &CONTROL_CHANNEL));
            self.push(bridge::data(CONTROL_STREAM, &encode_record(&[0, 0])));
        }
        self.push(bridge::open(REPLY_STREAM));
        self.push(bridge::data(REPLY_STREAM, &GAME_CHANNEL));
        let join = Rc::new(join);
        self.join = Some(join.clone());
        self.events.push_back(Event::Joined(join));
    }

    /// "datagram" listeners: datagrams.mjs (physics, time sync, ping), then the game's (after the join).
    fn on_datagram(&mut self, payload: &[u8], now: u64) {
        if self.config.datagram_ping {
            let Core { datagrams, lanes, .. } = self;
            let handled = datagrams.on_datagram(lanes, payload, now);
            if let Some(physics) = handled.physics {
                if self.joined_dispatched {
                    self.events.push_back(Event::Physics(physics));
                }
            }
            for reply in handled.replies {
                self.push(bridge::datagram(&reply));
            }
        }
        if self.config.verbose && self.stats.datagrams_in <= 5 {
            self.log(&format!("datagram #{} {}B lane 0x{:02x}", self.stats.datagrams_in, payload.len(), payload.first().copied().unwrap_or(0)));
        }
        if self.joined_dispatched {
            self.events.push_back(Event::Datagram(payload.to_vec()));
        }
    }
}
