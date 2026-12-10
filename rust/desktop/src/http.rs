//! The real HTTP client behind `harbor_core::http::Http`. **Never follows a redirect**: a cross-origin 307/308 would
//! resend a password, a token or session cookies to another site. 15 s timeout.
use harbor_core::http::{Http, Method, NetworkError, Request, Response};
use std::time::Duration;

#[derive(Clone)]
pub struct Client(reqwest::Client);

impl Client {
    pub fn new() -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build();
        client.map(Client).map_err(|e| e.to_string())
    }
}

impl Http for Client {
    async fn send(&self, request: Request) -> Result<Response, NetworkError> {
        let method = match request.method {
            Method::Get => reqwest::Method::GET,
            Method::Post => reqwest::Method::POST,
            Method::Delete => reqwest::Method::DELETE,
        };
        let mut builder = self.0.request(method, &request.url);
        for (name, value) in request.headers {
            builder = builder.header(name, value);
        }
        match request.body {
            Some(body) => builder = builder.body(body),
            // Google refuses a POST without a length, and an empty body alone sends none.
            None if request.method == Method::Post => builder = builder.header(reqwest::header::CONTENT_LENGTH, 0),
            None => {}
        }
        let response = builder.send().await.map_err(|_| NetworkError)?;
        let status = response.status().as_u16();
        let set_cookies = response
            .headers()
            .get_all(reqwest::header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok().map(String::from))
            .collect();
        let body = response.bytes().await.map_err(|_| NetworkError)?.to_vec();
        Ok(Response { status, set_cookies, body })
    }
}
