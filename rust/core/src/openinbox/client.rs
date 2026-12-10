//! OpenInbox HTTPS JSON API client. Cookies are kept in a jar this client owns, sent only to its own server. Every
//! request that is not GET needs the oi_csrf cookie AND an x-csrf-token header with the same value; no Origin header.
use crate::http::{Http, Method, Request, Response};
use crate::provider::ProviderError;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Mutex;
use url::Url;

/// The two cookies this client keeps; anything else the server sets is ignored.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Cookies {
    #[serde(rename = "oi_session", skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(rename = "oi_csrf", skip_serializing_if = "Option::is_none")]
    pub csrf: Option<String>,
}

/// OpenInbox 1.x only: the API is internal and in beta, so another major version is refused, not guessed at.
pub const SUPPORTED_MAJOR: &str = "1";

/// `https://host` (no path) from what a person types; `None` if it is not a plain https origin.
pub fn server_origin(input: &str) -> Option<String> {
    let input = input.trim();
    let lower = input.to_ascii_lowercase();
    let with_scheme = if lower.starts_with("http://") || lower.starts_with("https://") {
        input.to_string()
    } else {
        format!("https://{input}")
    };
    let url = Url::parse(&with_scheme).ok()?;
    let plain = url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none_or(str::is_empty)
        && url.fragment().is_none_or(str::is_empty)
        && matches!(url.path(), "/" | "/api" | "/api/");
    plain.then(|| url.origin().ascii_serialization())
}

#[derive(Deserialize)]
struct ErrorBody {
    error: ErrorCode,
}
#[derive(Deserialize)]
struct ErrorCode {
    code: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    setup_complete: bool,
    version: String,
    user: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginResult {
    ok: bool,
    mfa_required: bool,
    must_change_password: bool,
}

pub struct OpenInboxClient<H> {
    origin: String,
    http: H,
    cookies: Mutex<Cookies>,
}

impl<H: Http> OpenInboxClient<H> {
    pub fn new(origin: impl Into<String>, http: H, cookies: Cookies) -> Self {
        OpenInboxClient {
            origin: origin.into(),
            http,
            cookies: Mutex::new(cookies),
        }
    }

    /// The current jar, for the app to store (encrypted).
    pub fn cookies(&self) -> Cookies {
        self.cookies.lock().expect("cookie jar").clone()
    }

    fn keep(&self, response: &Response) {
        let mut jar = self.cookies.lock().expect("cookie jar");
        for c in &response.set_cookies {
            let (pair, attributes) = c.split_once(';').unwrap_or((c, ""));
            let Some((name, value)) = pair.split_once('=') else { continue };
            let slot = match name.trim() {
                "oi_session" => &mut jar.session,
                "oi_csrf" => &mut jar.csrf,
                _ => continue,
            };
            // An empty value or Max-Age=0 is the server clearing the cookie (e.g. on logout).
            let cleared = value.trim().is_empty() || attributes.split(';').any(|a| a.trim().eq_ignore_ascii_case("max-age=0"));
            *slot = (!cleared).then(|| value.trim().to_string());
        }
    }

    async fn send_once(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Response, ProviderError> {
        let jar = self.cookies();
        let mut headers = vec![("accept", "application/json".to_string())];
        let cookie: Vec<String> = [("oi_session", &jar.session), ("oi_csrf", &jar.csrf)]
            .iter()
            .filter_map(|(k, v)| v.as_ref().map(|v| format!("{k}={v}")))
            .collect();
        if !cookie.is_empty() {
            headers.push(("cookie", cookie.join("; ")));
        }
        if method != Method::Get {
            headers.push(("x-csrf-token", jar.csrf.unwrap_or_default()));
            headers.push(("content-type", "application/json".into()));
        }
        let request = Request {
            method,
            url: format!("{}/api{path}", self.origin),
            headers,
            body: body.map(|b| b.to_string().into_bytes()),
        };
        let response = self.http.send(request).await.map_err(|_| ProviderError::Network)?;
        self.keep(&response);
        Ok(response)
    }

    /// One request; any answer that is not 2xx is an error.
    async fn request(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Response, ProviderError> {
        let mut retried = false;
        loop {
            let res = self.send_once(method, path, body).await?;
            if res.ok() {
                return Ok(res);
            }
            let code = res.json::<ErrorBody>().map(|b| b.error.code).unwrap_or_default();
            // A stale CSRF token: fetch a fresh one once and retry, as the web app does. (A csrf refusal means the
            // request was not carried out, so repeating it cannot do anything twice.)
            if res.status == 403 && code == "csrf" && !retried && method != Method::Get {
                self.send_once(Method::Get, "/auth/session", None).await?;
                retried = true;
                continue;
            }
            return Err(match (res.status, code.as_str()) {
                (401, "mfa_required") => ProviderError::MfaRequired,
                (401, _) => ProviderError::Unauthorized,
                (403, "password_change_required") => ProviderError::PasswordChangeRequired,
                (403, "csrf") => ProviderError::Csrf,
                (429, _) => ProviderError::RateLimited,
                (404, _) => ProviderError::NotFound,
                (status, _) => ProviderError::Http(status),
            });
        }
    }

    pub async fn get<R: DeserializeOwned>(&self, path: &str) -> Result<R, ProviderError> {
        self.request(Method::Get, path, None).await?.json().ok_or(ProviderError::BadResponse)
    }

    pub async fn post<R: DeserializeOwned>(&self, path: &str, body: Value) -> Result<R, ProviderError> {
        self.request(Method::Post, path, Some(&body)).await?.json().ok_or(ProviderError::BadResponse)
    }

    /// For answers whose content does not matter: any 2xx counts, whatever the body.
    pub async fn post_only(&self, path: &str, body: Value) -> Result<(), ProviderError> {
        self.request(Method::Post, path, Some(&body)).await.map(drop)
    }

    pub async fn delete(&self, path: &str) -> Result<(), ProviderError> {
        self.request(Method::Delete, path, None).await.map(drop)
    }

    /// A file download (attachments).
    pub async fn bytes(&self, path: &str) -> Result<Vec<u8>, ProviderError> {
        Ok(self.request(Method::Get, path, None).await?.body)
    }

    /// Also refreshes the oi_csrf cookie. Refuses servers that are not a set-up OpenInbox 1.x.
    pub async fn session(&self) -> Result<Session, ProviderError> {
        let s: Session = self.get("/auth/session").await?;
        if !s.setup_complete || s.version.split('.').next() != Some(SUPPORTED_MAJOR) {
            return Err(ProviderError::UnsupportedServer);
        }
        Ok(s)
    }

    /// With 2FA on, pass the 6-digit (or recovery) code; without it such an account answers `MfaRequired` and the
    /// caller asks for the code and calls again.
    pub async fn login(&self, email: &str, password: &str, code: Option<&str>) -> Result<(), ProviderError> {
        self.session().await?;
        let r: LoginResult = self.post("/auth/login", json!({ "email": email, "password": password })).await?;
        if !r.ok {
            return Err(ProviderError::BadResponse);
        }
        if r.must_change_password {
            return Err(ProviderError::PasswordChangeRequired);
        }
        if r.mfa_required {
            let code = code.filter(|c| !c.is_empty()).ok_or(ProviderError::MfaRequired)?;
            self.post_only("/auth/2fa", json!({ "code": code })).await?;
        }
        if self.session().await?.user.is_none() || self.cookies().session.is_none() {
            return Err(ProviderError::Unauthorized);
        }
        Ok(())
    }
}
