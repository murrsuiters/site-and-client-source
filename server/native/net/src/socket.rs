//! A session on a WebSocket (tokio-tungstenite), on the current thread's
//! LocalSet: a reader that feeds the session and runs its timers (datagram
//! ping every second, the silence check every 5 s), and a writer that sends
//! what the session queued, then its close.

use crate::game::Game;
use crate::session::Session;
use futures_util::{SinkExt, StreamExt};
use std::rc::Rc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::time::{interval_at, Instant, MissedTickBehavior};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

/// WebSocket settings for players: small read buffers (they grow to the
/// message), messages up to a record's limit and a bit.
pub fn websocket_config() -> WebSocketConfig {
    WebSocketConfig::default()
        .read_buffer_size(8 * 1024)
        .write_buffer_size(0)
        .max_message_size(Some(16 << 20))
        .max_frame_size(Some(16 << 20))
}

/// How long a closed session waits for the player's side of the close.
const CLOSE_WAIT: Duration = Duration::from_secs(2);

/// Runs `session` on `ws` until it ends; the game hears everything it gave, then `closed`.
pub async fn run<S>(ws: WebSocketStream<S>, session: Session, game: Rc<dyn Game>)
where
    S: AsyncRead + AsyncWrite + Unpin + 'static,
{
    let (mut sink, mut stream) = ws.split();
    let ping_every = Duration::from_millis(session.ping_interval_ms().max(1));
    let writer = {
        let session = session.clone();
        tokio::task::spawn_local(async move {
            loop {
                let (frames, close) = session.take_outbox();
                for frame in frames {
                    if sink.feed(Message::Binary(frame.into())).await.is_err() {
                        return;
                    }
                }
                if let Some((code, reason)) = close {
                    let frame = CloseFrame { code: CloseCode::from(code), reason: reason.into() };
                    let _ = sink.send(Message::Close(Some(frame))).await;
                    let _ = sink.close().await;
                    return;
                }
                if sink.flush().await.is_err() {
                    return;
                }
                if session.is_closed() {
                    // Closed without a close of our own to send (the connection went away).
                    let _ = sink.close().await;
                    return;
                }
                session.wait_output().await;
            }
        })
    };

    let start = Instant::now();
    let mut ping = interval_at(start + ping_every, ping_every);
    ping.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut idle = interval_at(start + Duration::from_secs(5), Duration::from_secs(5));
    idle.set_missed_tick_behavior(MissedTickBehavior::Delay);
    while !session.is_closed() {
        tokio::select! {
            message = stream.next() => match message {
                Some(Ok(Message::Binary(bytes))) => session.on_message(&bytes, &*game),
                Some(Ok(Message::Text(text))) => session.on_text(text.as_str()),
                Some(Ok(Message::Close(frame))) => {
                    // ws.mjs answers with the same code and ends.
                    let code = frame.as_ref().map(|f| u16::from(f.code)).unwrap_or(1005);
                    let text = frame.as_ref().map(|f| f.reason.to_string()).unwrap_or_default();
                    session.set_cause(close_cause(code, &text));
                    session.close_socket(if code == 1005 { 1000 } else { code }, "");
                }
                Some(Ok(_)) => {}
                Some(Err(error)) => {
                    session.set_cause(format!("the connection broke without a goodbye ({error}): the network or the tunnel dropped, or the player's browser froze or was killed"));
                    session.mark_gone();
                }
                None => {
                    session.set_cause("the connection ended without a goodbye: the network or the tunnel dropped, or the player's browser froze or was killed");
                    session.mark_gone();
                }
            },
            _ = ping.tick() => session.ping(),
            _ = idle.tick() => { session.check_idle(); }
            _ = session.wait_closing() => {}
        }
    }
    let join = session.join();
    game.closed(&session, join.as_ref());
    // The writer sends what's left and the close; the player answers the close.
    let _ = tokio::time::timeout(CLOSE_WAIT, async {
        let _ = writer.await;
        while let Some(Ok(_)) = stream.next().await {}
    })
    .await;
}

/// The log's words for a WebSocket close the player's side sent (RFC 6455 codes; 4000+ are the application's own).
fn close_cause(code: u16, reason: &str) -> String {
    let what = match code {
        1000 => "normal close: the player left, closed the tab or the page went to another address",
        1001 => "going away: the player's page was closed or reloaded, or Cloudflare's tunnel was restarting",
        1005 => "closed with no code given",
        1002 | 1003 | 1007 | 1009 => "the player's browser rejected what the server sent",
        1008 => "a policy close (Cloudflare or the browser)",
        1011 => "an error on the other side (Cloudflare's tunnel or the browser)",
        1012 | 1013 => "Cloudflare restarting or overloaded",
        _ => "an unusual close",
    };
    let reason = if reason.is_empty() { String::new() } else { format!(", \"{reason}\"") };
    format!("the player's side closed the connection (code {code}{reason}: {what})")
}
