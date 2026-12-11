//! One-shot OAuth redirect receiver on the loopback interface (RFC 8252 §7.3).
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use url::Url;

const CALLBACK: &str = "/oauth2/callback";
/// A static page: never reflects query parameters back to the browser.
const DONE: &str = "<!doctype html><meta charset=\"utf-8\"><title>Harbor Mail</title>\n<p style=\"font:16px system-ui;margin:3em\">You can close this tab and return to Harbor Mail.</p>";

pub struct Loopback {
    listener: TcpListener,
    pub redirect_uri: String,
}

/// 127.0.0.1 only, on a free port.
pub async fn start() -> Result<Loopback, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|_| "loopback_failed")?;
    let port = listener.local_addr().map_err(|_| "loopback_failed")?.port();
    Ok(Loopback {
        listener,
        redirect_uri: format!("http://127.0.0.1:{port}{CALLBACK}"),
    })
}

/// `Some(result)` for the callback request; `None` for anything else (favicon, other paths, other methods).
fn outcome(request_line: &str, expected_state: &str) -> Option<Result<String, String>> {
    let mut parts = request_line.split(' ');
    let (method, target) = (parts.next()?, parts.next()?);
    let url = Url::parse("http://127.0.0.1").ok()?.join(target).ok()?;
    if method != "GET" || url.path() != CALLBACK {
        return None;
    }
    let q = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    // A request without this sign-in's state is not its answer: the receiver keeps waiting.
    if q("state").as_deref() != Some(expected_state) {
        return None;
    }
    Some(if let Some(error) = q("error") {
        let safe = error.len() <= 64 && error.bytes().all(|b| b.is_ascii_lowercase() || b == b'_');
        Err(if safe { error } else { "provider_error".into() })
    } else {
        q("code").filter(|c| !c.is_empty()).ok_or_else(|| "no_code".into())
    })
}

impl Loopback {
    /// Resolves with the authorization code, or a short error code.
    pub async fn code(self, expected_state: &str, timeout: Duration) -> Result<String, String> {
        let (done, mut result) = mpsc::channel(1);
        let accept = async {
            loop {
                let Ok((mut socket, _)) = self.listener.accept().await else { continue };
                let (done, state) = (done.clone(), expected_state.to_string());
                // One task per connection: a browser's idle preconnect must not block the real request.
                tokio::spawn(async move {
                    let mut buffer = [0u8; 8192];
                    let mut length = 0;
                    while length < buffer.len() && !buffer[..length].windows(2).any(|w| w == b"\r\n") {
                        match tokio::time::timeout(Duration::from_secs(10), socket.read(&mut buffer[length..])).await {
                            Ok(Ok(n)) if n > 0 => length += n,
                            _ => return,
                        }
                    }
                    let text = String::from_utf8_lossy(&buffer[..length]);
                    let found = outcome(text.lines().next().unwrap_or(""), &state);
                    let reply = match &found {
                        Some(_) => format!(
                            "HTTP/1.1 200 OK\r\ncontent-type: text/html; charset=utf-8\r\ncache-control: no-store\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{DONE}",
                            DONE.len()
                        ),
                        None => "HTTP/1.1 404 Not Found\r\nconnection: close\r\ncontent-length: 0\r\n\r\n".into(),
                    };
                    let _ = socket.write_all(reply.as_bytes()).await;
                    let _ = socket.shutdown().await;
                    if let Some(found) = found {
                        let _ = done.send(found).await;
                    }
                });
            }
        };
        tokio::select! {
            () = accept => Err("loopback_failed".into()),
            Some(found) = result.recv() => found,
            () = tokio::time::sleep(timeout) => Err("timeout".into()),
        }
    }
}
