//! The HTTP the providers need. The app implements it with a client that **never follows redirects**: a cross-origin
//! 307/308 would resend a password, a token or session cookies to another site.
use serde::de::DeserializeOwned;
use std::future::Future;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Method {
    Get,
    Post,
    Delete,
}

#[derive(Debug)]
pub struct Request {
    pub method: Method,
    pub url: String,
    /// Header names in lower case.
    pub headers: Vec<(&'static str, String)>,
    pub body: Option<Vec<u8>>,
}

#[derive(Debug, Default)]
pub struct Response {
    pub status: u16,
    pub set_cookies: Vec<String>,
    pub body: Vec<u8>,
}

impl Response {
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn json<T: DeserializeOwned>(&self) -> Option<T> {
        serde_json::from_slice(&self.body).ok()
    }
}

/// The request may or may not have reached the server.
#[derive(Clone, Copy, Debug)]
pub struct NetworkError;

pub trait Http: Send + Sync {
    fn send(&self, request: Request) -> impl Future<Output = Result<Response, NetworkError>> + Send;
}

impl<T: Http> Http for &T {
    fn send(&self, request: Request) -> impl Future<Output = Result<Response, NetworkError>> + Send {
        (**self).send(request)
    }
}

impl<T: Http> Http for std::sync::Arc<T> {
    fn send(&self, request: Request) -> impl Future<Output = Result<Response, NetworkError>> + Send {
        (**self).send(request)
    }
}

/// One path segment or query value, percent-encoded (as `encodeURIComponent`, and `'()*!` too).
pub fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}
