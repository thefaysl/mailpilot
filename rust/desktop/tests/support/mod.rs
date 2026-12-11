#![allow(dead_code)] // each test binary uses a different part
#![allow(clippy::too_many_arguments, clippy::type_complexity)]
#[path = "../../../core/tests/common/mod.rs"]
pub mod common;

use common::gmail::FakeGmail;
use common::openinbox::FakeOpenInbox;
use harbor_core::http::{Http, NetworkError, Request, Response};
use harbor_desktop::accounts::{Accounts, Google};
use harbor_desktop::db::{self, Db};
use harbor_desktop::mail::Mail;
use harbor_desktop::vault::{Vault, VaultError};
use serde_json::json;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use url::Url;

#[derive(Default)]
pub struct MemoryVault {
    pub items: Mutex<HashMap<String, String>>,
    pub broken: AtomicBool,
}

impl Vault for MemoryVault {
    fn available(&self) -> bool {
        !self.broken.load(Ordering::SeqCst)
    }
    fn get(&self, key: &str) -> Result<Option<String>, VaultError> {
        Ok(self.items.lock().unwrap().get(key).cloned())
    }
    fn put(&self, key: &str, value: &str) -> Result<(), VaultError> {
        if !self.available() {
            return Err(VaultError(1));
        }
        self.items.lock().unwrap().insert(key.into(), value.into());
        Ok(())
    }
    fn delete(&self, key: &str) -> Result<(), VaultError> {
        self.items.lock().unwrap().remove(key);
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Browser {
    Approve,
    WrongState,
    Deny,
    /// Never comes back.
    Away,
    /// A forged request reaches the app first, then the real answer.
    ForgedThenApprove,
}

/// Google's token endpoint, Gmail and an OpenInbox server behind one `Http`, routed by host.
pub struct World {
    pub gmail: FakeGmail,
    pub openinbox: FakeOpenInbox,
    pub browser: Mutex<Browser>,
    pub challenge: Mutex<String>,
    pub grant_revoked: AtomicBool,
    pub google_offline: AtomicBool,
    /// A token refresh waits for `release` while this is set.
    pub hold_refresh: AtomicBool,
    pub release: tokio::sync::Notify,
    /// OpenInbox never answers.
    pub openinbox_hangs: AtomicBool,
    pub token_calls: Mutex<Vec<String>>,
}

impl World {
    fn google(&self, request: &Request) -> Result<Response, NetworkError> {
        if self.google_offline.load(Ordering::SeqCst) {
            return Err(NetworkError);
        }
        let body = String::from_utf8(request.body.clone().unwrap_or_default()).unwrap();
        self.token_calls.lock().unwrap().push(format!("{} {body}", request.url));
        let form: HashMap<String, String> = url::form_urlencoded::parse(body.as_bytes()).into_owned().collect();
        let reply = |status: u16, v: serde_json::Value| {
            Ok(Response {
                status,
                set_cookies: vec![],
                body: v.to_string().into_bytes(),
            })
        };
        if form.get("client_secret").map(String::as_str) != Some("secret") {
            return reply(400, json!({ "error": "invalid_request" }));
        }
        match form["grant_type"].as_str() {
            "authorization_code" => {
                if harbor_core::oauth::pkce_challenge(&form["code_verifier"]) != *self.challenge.lock().unwrap() || form["code"] != "code-1" {
                    return reply(400, json!({ "error": "invalid_grant" }));
                }
                let claims = json!({ "iss": "accounts.google.com", "aud": "client-1", "exp": 9_999_999_999i64, "sub": "sub-1", "email": "owner@example.com" });
                let id_token = format!(
                    "h.{}.s",
                    base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, claims.to_string())
                );
                reply(
                    200,
                    json!({ "access_token": "access-1", "expires_in": 3600, "refresh_token": "refresh-secret-1", "id_token": id_token }),
                )
            }
            _ if self.grant_revoked.load(Ordering::SeqCst) => reply(400, json!({ "error": "invalid_grant" })),
            _ => reply(200, json!({ "access_token": self.gmail.state().token, "expires_in": 3600 })),
        }
    }

    /// What the system browser does with the authorization URL.
    fn visit(&self, auth_url: &str) {
        let url = Url::parse(auth_url).unwrap();
        let q: HashMap<String, String> = url.query_pairs().into_owned().collect();
        *self.challenge.lock().unwrap() = q["code_challenge"].clone();
        let query = match *self.browser.lock().unwrap() {
            Browser::Approve | Browser::ForgedThenApprove => format!("code=code-1&state={}", q["state"]),
            Browser::WrongState => "code=code-1&state=forged".into(),
            Browser::Deny => format!("error=access_denied&state={}", q["state"]),
            Browser::Away => return,
        };
        let redirect = Url::parse(&q["redirect_uri"]).unwrap();
        let forged = (*self.browser.lock().unwrap() == Browser::ForgedThenApprove).then(|| "code=other&state=forged".to_string());
        std::thread::spawn(move || {
            for query in forged.into_iter().chain([query]) {
                let mut socket = std::net::TcpStream::connect(("127.0.0.1", redirect.port().unwrap())).unwrap();
                write!(socket, "GET {}?{query} HTTP/1.1\r\nhost: x\r\n\r\n", redirect.path()).unwrap();
                let _ = socket.read_to_string(&mut String::new());
            }
        });
    }
}

impl Http for World {
    async fn send(&self, request: Request) -> Result<Response, NetworkError> {
        let refresh = request.body.as_deref().is_some_and(|b| b.starts_with(b"grant_type=refresh_token"));
        if refresh && self.hold_refresh.load(Ordering::SeqCst) {
            self.release.notified().await;
        }
        match Url::parse(&request.url).unwrap().host_str().unwrap() {
            "oauth2.googleapis.com" => self.google(&request),
            "gmail.googleapis.com" => self.gmail.send(request).await,
            _ if self.openinbox_hangs.load(Ordering::SeqCst) => std::future::pending().await,
            _ => self.openinbox.send(request).await,
        }
    }
}

pub struct Rig {
    pub world: Arc<World>,
    pub vault: Arc<MemoryVault>,
    pub db: Db,
    pub accounts: Arc<Accounts<Arc<World>>>,
    pub mail: Arc<Mail<Arc<World>>>,
}

pub fn memory_db() -> Db {
    let dir = std::env::temp_dir().join(format!("harbor-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    Db::new(db::open(&dir.join("mailpilot.db")).unwrap())
}

pub fn rig() -> Rig {
    let world = Arc::new(World {
        gmail: FakeGmail::new(),
        openinbox: FakeOpenInbox::new(),
        browser: Mutex::new(Browser::Approve),
        challenge: Mutex::new(String::new()),
        grant_revoked: false.into(),
        google_offline: false.into(),
        hold_refresh: false.into(),
        release: Default::default(),
        openinbox_hangs: false.into(),
        token_calls: Mutex::default(),
    });
    let vault = Arc::new(MemoryVault::default());
    let db = memory_db();
    let google = Google {
        client_id: Some("client-1".into()),
        client_secret: Some("secret".into()),
    };
    let browser = world.clone();
    let accounts = Arc::new(Accounts::new(db.clone(), vault.clone(), world.clone(), google, move |url| {
        browser.visit(url);
        Ok(())
    }));
    let mail = Arc::new(Mail::new(db.clone(), accounts.clone(), world.clone()));
    Rig {
        world,
        vault,
        db,
        accounts,
        mail,
    }
}

pub fn openinbox_settings(password: &str, code: &str) -> harbor_core::api::OpenInboxSettings {
    harbor_core::api::OpenInboxSettings {
        server: common::openinbox::ORIGIN.into(),
        email: common::openinbox::EMAIL.into(),
        password: password.into(),
        code: code.into(),
    }
}
