//! A scenario through the Rust session, reported as tools/rust/js-session.mjs
//! reports the Node.js one (shared by tests/vectors.rs and examples/captures.rs).
#![allow(dead_code)]
use rbx_net::game::{Game, Join};
use rbx_net::protocol;
use rbx_net::session::{Config, Session};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

/// A game that accepts the scenario's tickets (or any, with acceptAny) and records what it hears.
pub struct TestGame {
    book: RefCell<BTreeMap<String, (Option<String>, f64, f64)>>,
    accept_any: Option<Option<String>>,
    pub tickets: RefCell<Vec<String>>,
    pub packets: RefCell<Vec<String>>,
    pub game: RefCell<Vec<String>>,
}

impl Game for TestGame {
    fn accept_ticket(&self, ticket: &str, origin: Option<&str>) -> Option<Join> {
        let entry = self.book.borrow().get(ticket).cloned().or_else(|| self.accept_any.clone().map(|o| (o, 1.0, 1.0)));
        let ok = entry.as_ref().is_some_and(|(o, _, _)| o.as_deref() == origin);
        let ticket_hex = hex(&ticket.chars().map(|c| c as u8).collect::<Vec<_>>());
        self.tickets.borrow_mut().push(format!("{ticket_hex} {} {ok}", origin.unwrap_or("-")));
        if !ok {
            return None;
        }
        self.book.borrow_mut().remove(ticket);
        let (_, place, user) = entry.unwrap();
        Some(Join { ticket: ticket.into(), user_id: Some(user), place_id: Some(place), data: Rc::new(()) })
    }
    fn joined(&self, _: &Session, _: &Rc<Join>) {}
    fn packet(&self, _: &Session, packet: &[u8]) {
        let head = &packet[..packet.len().min(96)];
        self.packets.borrow_mut().push(format!("{} {} {}", protocol::packet_name(packet[0]), packet.len(), hex(head)));
    }
    fn physics(&self, _: &Session, d: &[u8]) {
        self.game.borrow_mut().push(format!("phys {}", hex(d)));
    }
    fn datagram(&self, _: &Session, d: &[u8]) {
        self.game.borrow_mut().push(format!("dgram {}", hex(d)));
    }
}

/// Runs a scenario (js-session.mjs's format) through the Rust session.
pub fn run_session(scenario: &Value, control: bool, ping: bool) -> Value {
    let origin = scenario["origin"].as_str().map(String::from);
    let config = Config { control, datagram_ping: ping, quiet: true, ..Config::default() };
    let session = Session::new(origin.clone(), config);
    session.set_time(0);
    let game = TestGame {
        book: RefCell::new(BTreeMap::new()),
        accept_any: scenario["acceptAny"].as_bool().unwrap_or(false).then(|| origin.clone()),
        tickets: RefCell::default(),
        packets: RefCell::default(),
        game: RefCell::default(),
    };
    for t in scenario["tickets"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
        game.book.borrow_mut().insert(t["ticket"].as_str().unwrap().into(), (t["origin"].as_str().map(String::from), t["placeId"].as_f64().unwrap(), t["userId"].as_f64().unwrap()));
    }
    let mut frames = Vec::new();
    let drain = |s: &Session, frames: &mut Vec<String>| {
        let (out, close) = s.take_outbox();
        frames.extend(out.iter().map(|b| hex(b)));
        if let Some((code, reason)) = close {
            frames.push(format!("close {code} {reason}"));
        }
    };
    for step in scenario["steps"].as_array().unwrap() {
        session.set_time(step["t"].as_u64().unwrap());
        if session.is_closed() {
            break;
        }
        if let Some(fr) = step.get("f") {
            session.on_message(&unhex(fr.as_str().unwrap()), &game);
        } else if step.get("ping").is_some() {
            session.ping();
        } else if step.get("idle").is_some() {
            session.check_idle();
        }
        drain(&session, &mut frames);
    }
    let packets = game.packets.borrow().clone();
    let tickets = game.tickets.borrow().clone();
    let heard = game.game.borrow().clone();
    json!({ "frames": frames, "packets": packets, "tickets": tickets, "game": heard })
}
