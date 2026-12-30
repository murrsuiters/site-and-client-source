//! Players' joins in this process: the join tickets the main process sent
//! (game-host.mjs acceptRnaJoinTicket) and the sessions they opened (for
//! kicks, kickPlayer). The game side of a session is game.rs.
//!
//! How the web client shows an RNA close (client/engine/webclient/WebClient.js,
//! its `_r` and "connectionClosed"; checked with the real client,
//! tools/rust/net-client.mjs): the reason's text never reaches the screen.
//! A reason shorter than 8 bytes makes the close code a Roblox
//! ConnectionError, shown with its own message (288 "The server has shut
//! down", 274 "Developer has shut down this game server for maintenance",
//! 1 "... has shut down for other reasons"); a longer one is read as a
//! 4-byte big-endian reason class (then text), and plain text there
//! ("This...") shows "Disconnected from game, please reconnect" (256).
//! Class 288 with code 288 shows "The server has shut down", so the
//! explanation rides after that class: the player gets the engine's
//! message, the page's console (wt-polyfill.js) and logs get the text.
use rbx_net::js::{number_to_string, slice_utf16};
use rbx_net::Session;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::rc::Rc;
use std::time::{SystemTime, UNIX_EPOCH};

/// The close code for a server that can't take the player: ConnectionError
/// 288, "The server has shut down".
pub const SHUT_DOWN_CLOSE_CODE: u16 = 288;

/// A close reason the player sees as "The server has shut down": reason
/// class 288 (4 bytes, big endian), then the text (for the logs).
pub fn shut_down_reason(text: &str) -> String {
    let class: String = (SHUT_DOWN_CLOSE_CODE as u32).to_be_bytes().iter().map(|b| *b as char).collect();
    class + text
}

pub fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

/// `String(value)` for a message field.
pub(crate) fn js_string(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Number(n) => number_to_string(n.as_f64().unwrap_or(f64::NAN)),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".into(),
        Value::Array(items) => items.iter().map(|v| if v.is_null() { String::new() } else { js_string(v) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// `Number(value)` as JSON (NaN is null there).
pub(crate) fn js_number(value: Option<&Value>) -> Value {
    let n = match value {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::Bool(b)) => *b as u8 as f64,
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() { 0.0 } else { t.parse::<f64>().unwrap_or(f64::NAN) }
        }
        Some(_) => f64::NAN,
    };
    if !n.is_finite() {
        Value::Null
    } else if n == n.trunc() && n.abs() < 9e15 {
        json!(n as i64)
    } else {
        json!(n)
    }
}

/// A UserId as the maps key it (`Number(userId)`).
pub(crate) fn user_key(value: Option<&Value>) -> Option<i64> {
    match js_number(value) {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        _ => None,
    }
}

/// The tickets and the players' sessions of this process.
#[derive(Default)]
pub struct Joins {
    pub tickets: HashMap<String, Value>,
    /// UserId -> the session of their join (game-host.mjs activeJoins).
    pub(crate) active: HashMap<i64, (Session, Rc<Value>)>,
}

impl Joins {
    /// A `ticket` message: expired tickets go, this one is kept.
    pub fn add_ticket(&mut self, ticket: String, entry: Value) {
        let now = now_ms();
        self.tickets.retain(|_, e| e.get("expiresAt").and_then(Value::as_f64).is_none_or(|at| at > now));
        self.tickets.insert(ticket, entry);
    }

    pub fn sessions(&self) -> usize {
        self.active.len()
    }

    /// A `kick` message: that player's session is closed with the reason
    /// (game-host.mjs kickPlayer). False when they have no open session here.
    pub fn kick(&mut self, user_id: Option<&Value>, reason: Option<&Value>) -> bool {
        let Some(key) = user_key(user_id) else { return false };
        let Some((session, entry)) = self.active.get(&key) else { return false };
        if session.is_closed() {
            return false;
        }
        let reason = reason.filter(|r| !r.is_null());
        let shown = slice_utf16(&reason.map(js_string).unwrap_or_default(), 120);
        let name = entry.get("userName").map(js_string).unwrap_or_else(|| "undefined".into());
        eprintln!("[site] {name} removed from the game: {shown}");
        let told = slice_utf16(&reason.map(js_string).unwrap_or_else(|| "Removed".into()), 120);
        session.clone().close(0, &told);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strings() {
        assert_eq!(js_string(&json!(5)), "5");
        assert_eq!(js_number(Some(&json!("1818"))), json!(1818));
        assert_eq!(js_number(None), Value::Null);
        assert_eq!(user_key(Some(&json!(7))), Some(7));
    }
}
