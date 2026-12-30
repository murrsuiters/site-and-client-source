//! Messages with the main process (server.mjs, through
//! gameserver/server-pool.mjs). The same messages as game-worker.mjs's Node
//! IPC, carried as one JSON object per line: the main process writes to this
//! process's stdin, this process answers on its stdout. Logs go to stderr.
//! (Plain pipes work the same on Windows, where Node's own IPC channel
//! would need its named-pipe handshake.)
use serde_json::Value;
use std::io::Write;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::mpsc::UnboundedSender;

/// A message to the main process.
pub fn send(message: Value) {
    let mut line = message.to_string();
    line.push('\n');
    let mut out = std::io::stdout().lock();
    // The main process went away: stdin's end stops this process.
    let _ = out.write_all(line.as_bytes()).and_then(|_| out.flush());
}

/// What the main process tells this one.
#[derive(Debug)]
pub enum Incoming {
    Message(Value),
    /// stdin ended: the main process went away (Node's "disconnect").
    Gone,
}

/// Reads the main process's messages until stdin ends.
pub async fn read_messages(to: UnboundedSender<Incoming>) {
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    loop {
        match lines.next_line().await {
            Ok(Some(line)) => {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                match serde_json::from_str::<Value>(line) {
                    Ok(value) if value.is_object() => {
                        if to.send(Incoming::Message(value)).is_err() {
                            return;
                        }
                    }
                    _ => eprintln!("[rust] ignored a message that isn't a JSON object ({} bytes)", line.len()),
                }
            }
            Ok(None) | Err(_) => {
                let _ = to.send(Incoming::Gone);
                return;
            }
        }
    }
}
