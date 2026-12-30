//! The loopback port players' WebSockets arrive on. The main process checks
//! a player's token, then pipes the connection here (server-pool.mjs
//! proxy) with the request's headers plus `X-Game-Internal: <secret>`, so a
//! connection that skipped the main process is refused.
use std::net::SocketAddr;
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;

/// Equal strings, compared in time that doesn't depend on where they differ.
pub fn same_secret(given: &[u8], secret: &[u8]) -> bool {
    if secret.is_empty() || given.len() != secret.len() {
        return false;
    }
    given.iter().zip(secret).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

fn refuse(status: StatusCode) -> ErrorResponse {
    let mut response = ErrorResponse::new(None);
    *response.status_mut() = status;
    response
}

/// A player's connection once its WebSocket handshake is done.
pub type PlayerSocket = tokio_tungstenite::WebSocketStream<TcpStream>;

/// Binds 127.0.0.1 on a free port.
pub async fn bind() -> std::io::Result<(TcpListener, u16)> {
    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await?;
    let port = listener.local_addr()?.port();
    Ok((listener, port))
}

/// Accepts connections and hands each player's WebSocket to `on_player`,
/// with the request's Origin header (the join ticket was issued to that origin).
pub async fn serve<F>(listener: TcpListener, secret: String, on_player: F)
where
    F: Fn(PlayerSocket, Option<String>, bool, String) + Clone + 'static,
{
    loop {
        let Ok((stream, _)) = listener.accept().await else { continue };
        let _ = stream.set_nodelay(true);
        let secret = secret.clone();
        let on_player = on_player.clone();
        tokio::task::spawn_local(async move {
            let mut origin: Option<String> = None;
            // ?lite=1 on the address: a phone's browser (client/web/wt-polyfill.js).
            let mut lite = false;
            // ?perfopts=lowdetail,plain,nolights: the Performance mode switches of the site's Settings (client/web/wt-polyfill.js), only
            // lower-case letters and commas, at most 64 characters (anything else is dropped).
            let mut perf_opts = String::new();
            let check = |request: &Request, response: Response| -> Result<Response, ErrorResponse> {
                origin = request.headers().get("origin").map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned());
                lite = request.uri().query().is_some_and(|q| q.split('&').any(|pair| pair == "lite=1"));
                if let Some(v) = request.uri().query().and_then(|q| q.split('&').find_map(|pair| pair.strip_prefix("perfopts="))) {
                    let v = v.replace("%2C", ",").replace("%2c", ",");
                    if v.len() <= 64 && v.chars().all(|c| c.is_ascii_lowercase() || c == ',') {
                        perf_opts = v;
                    }
                }
                if request.uri().path() != "/rna" {
                    return Err(refuse(StatusCode::NOT_FOUND));
                }
                let given = request.headers().get("x-game-internal").map(|v| v.as_bytes()).unwrap_or(b"");
                if !same_secret(given, secret.as_bytes()) {
                    return Err(refuse(StatusCode::FORBIDDEN));
                }
                Ok(response)
            };
            // Plain HTTP (no upgrade) or a refused one: the handshake answers and closes.
            let accepted = tokio_tungstenite::accept_hdr_async_with_config(stream, check, Some(rbx_net::socket::websocket_config())).await;
            if let Ok(socket) = accepted {
                on_player(socket, origin, lite, perf_opts);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::same_secret;

    #[test]
    fn secrets() {
        assert!(same_secret(b"abc", b"abc"));
        assert!(!same_secret(b"abd", b"abc"));
        assert!(!same_secret(b"ab", b"abc"));
        assert!(!same_secret(b"", b""));
    }
}
