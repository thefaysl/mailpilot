//! In-process fake of the OpenInbox API, following the live server's rules: GET /auth/session sets oi_csrf; every
//! non-GET needs the cookie and a matching x-csrf-token header; errors are {error: {code, message}}.
use super::body_of;
use harbor_core::http::{Http, Method, NetworkError, Request, Response};
use harbor_core::openinbox::{Cookies, OpenInboxClient, OpenInboxSession};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};
use url::Url;

pub const ORIGIN: &str = "https://mail.faysl.example";
pub const EMAIL: &str = "me@faysl.example";
pub const PASSWORD: &str = "correct horse battery";

pub struct Thread {
    pub summary: Value,
    pub messages: Vec<Value>,
}

pub struct Draft {
    pub input: Value,
    pub thread_id: u64,
    pub status: String,
}

pub struct State {
    pub version: String,
    pub totp: Option<String>,
    pub must_change_password: bool,
    pub mailboxes: Vec<Value>,
    counters: HashMap<u64, u64>,
    pub threads: BTreeMap<u64, Thread>,
    pub page_size: usize,
    pub drop_summary_field: Option<&'static str>,
    /// Every list page is empty and names a next one.
    pub endless_pages: bool,
    /// An older server without `/search`.
    pub no_search: bool,
    pub omit_counter: Option<u64>,
    next_id: u64,
    /// session token → pending (waiting for a 2FA code).
    pub sessions: HashMap<String, bool>,
    csrf: HashSet<String>,
    pub network: bool,
    pub requests: Vec<(Method, String, Vec<(&'static str, String)>, Value)>,
    pub drafts: BTreeMap<u64, Draft>,
    pub send_status: String,
    /// Issue a fresh session token on every authenticated request (the old one stops working).
    pub rotate_sessions: bool,
    /// Answer 2FA and thread actions with an empty 200 body.
    pub empty_answers: bool,
    /// Carry the request out, then drop the connection, for paths ending in this.
    pub drop_after: Option<&'static str>,
    files: HashMap<u64, Vec<u8>>,
    n: u64,
}

pub struct FakeOpenInbox(Mutex<State>);

impl FakeOpenInbox {
    pub fn new() -> Self {
        FakeOpenInbox(Mutex::new(State {
            version: "1.0.0".into(),
            totp: None,
            must_change_password: false,
            mailboxes: body_of("openinbox/login2.mailboxes").as_array().unwrap().clone(),
            counters: HashMap::new(),
            threads: BTreeMap::new(),
            page_size: 2,
            drop_summary_field: None,
            no_search: false,
            endless_pages: false,
            omit_counter: None,
            next_id: 200_000,
            sessions: HashMap::new(),
            csrf: HashSet::new(),
            network: true,
            requests: Vec::new(),
            drafts: BTreeMap::new(),
            send_status: "sent".into(),
            rotate_sessions: false,
            empty_answers: false,
            drop_after: None,
            files: HashMap::new(),
            n: 0,
        }))
    }

    pub fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap()
    }

    pub fn client(&self) -> OpenInboxClient<&FakeOpenInbox> {
        OpenInboxClient::new(ORIGIN, self, Cookies::default())
    }

    /// A signed-in session for the login.
    pub fn session(&self, email: &str) -> OpenInboxSession<&FakeOpenInbox> {
        let client = self.client();
        pollster::block_on(client.login(EMAIL, PASSWORD, None)).expect("sign in");
        OpenInboxSession {
            client,
            email: email.into(),
            exclude: HashSet::new(),
        }
    }
}

impl State {
    pub fn mailbox_id(&self, i: usize) -> u64 {
        self.mailboxes[i]["id"].as_u64().unwrap()
    }

    fn bump(&mut self, mailbox: u64) {
        *self.counters.entry(mailbox).or_default() += 1;
    }

    /// A thread in a mailbox built from the recorded one; returns its id.
    pub fn add_thread(&mut self, mailbox: u64, messages: u64) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        let at = 1_790_812_860_000 + id * 1000;
        let mut summary = body_of("openinbox/login2.threads.inbox")["threads"][0].clone();
        for (k, v) in [
            ("id", json!(id)),
            ("mailboxId", json!(mailbox)),
            ("subject", json!(format!("Thread {id}"))),
            ("snippet", json!(format!("Snippet {id}"))),
            ("lastMessageAt", json!(at)),
            ("unreadCount", json!(1)),
            ("messageCount", json!(messages)),
        ] {
            summary[k] = v;
        }
        let template = body_of("openinbox/login2.thread.1")["messages"][0].clone();
        let messages = (0..messages)
            .map(|i| {
                let mut m = template.clone();
                m["id"] = json!(id * 10 + i);
                m["sentAt"] = json!(at - (messages - 1 - i) * 60_000);
                m["html"] = json!(format!("<p>Body {id}.{i}</p>"));
                m["text"] = json!(format!("Body {id}.{i}"));
                m
            })
            .collect();
        self.threads.insert(id, Thread { summary, messages });
        self.bump(mailbox);
        id
    }

    /// Changes a thread on the server side, as another device would.
    pub fn change_thread(&mut self, id: u64, key: &str, value: Value) {
        let t = self.threads.get_mut(&id).unwrap();
        t.summary[key] = value;
        let mailbox = t.summary["mailboxId"].as_u64().unwrap();
        self.bump(mailbox);
    }

    pub fn delete_thread(&mut self, id: u64) {
        let t = self.threads.remove(&id).unwrap();
        self.bump(t.summary["mailboxId"].as_u64().unwrap());
    }

    /// An attachment on a thread's last message. `stored: false` = the server did not keep the file.
    pub fn add_attachment(&mut self, thread: u64, filename: &str, bytes: &[u8], stored: bool) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        let m = self.threads.get_mut(&thread).unwrap().messages.last_mut().unwrap();
        let file = json!({ "id": id, "filename": filename, "contentType": "application/pdf", "size": bytes.len(), "inline": false, "contentId": null, "stored": stored });
        match m["attachments"].as_array_mut() {
            Some(a) => a.push(file),
            None => m["attachments"] = json!([file]),
        }
        self.files.insert(id, bytes.to_vec());
        id
    }

    /// The server forgets every CSRF token (as after a deploy): the next POST gets 403 csrf.
    pub fn rotate_csrf(&mut self) {
        self.csrf.clear();
    }

    pub fn sent_count(&self) -> usize {
        self.drafts.values().filter(|d| d.status == "sent").count()
    }

    fn token(&mut self, prefix: &str) -> String {
        self.n += 1;
        format!("{prefix}{}", self.n)
    }

    fn summary(&self, t: &Thread) -> Value {
        let mut s = t.summary.clone();
        if let Some(field) = self.drop_summary_field {
            s.as_object_mut().unwrap().remove(field);
        }
        s
    }

    fn handle(
        &mut self,
        method: Method,
        path: &str,
        query: &[(String, String)],
        cookies: &HashMap<String, String>,
        csrf: Option<&str>,
        body: &Value,
        set: &mut Vec<String>,
    ) -> (u16, Value) {
        let error = |status: u16, code: &str| (status, json!({ "error": { "code": code, "message": "fake" } }));
        let ok = |v: Value| (200, v);
        let session = cookies.get("oi_session").and_then(|t| self.sessions.get(t)).copied();
        if method != Method::Get {
            let cookie = cookies.get("oi_csrf").map(String::as_str);
            if cookie.is_none() || csrf != cookie || !self.csrf.contains(cookie.unwrap()) {
                return error(403, "csrf");
            }
        }
        let q = |k: &str| query.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        match (method, path) {
            (Method::Get, "/auth/session") => {
                if !cookies.get("oi_csrf").is_some_and(|t| self.csrf.contains(t)) {
                    let t = self.token("csrf");
                    self.csrf.insert(t.clone());
                    set.push(format!("oi_csrf={t}; Max-Age=31536000; Path=/; Secure; SameSite=Strict"));
                }
                let user = if session == Some(false) { json!({ "email": EMAIL }) } else { Value::Null };
                return ok(
                    json!({ "setupComplete": true, "instanceName": "OpenInbox", "version": self.version, "storageMode": "r2", "remoteImages": "block", "user": user }),
                );
            }
            (Method::Post, "/auth/login") => {
                if body["email"] != EMAIL || body["password"] != PASSWORD {
                    return error(401, "invalid_credentials");
                }
                let t = self.token("sess");
                self.sessions.insert(t.clone(), self.totp.is_some());
                set.push(format!("oi_session={t}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Strict"));
                return ok(json!({ "ok": true, "mfaRequired": self.totp.is_some(), "mustChangePassword": self.must_change_password }));
            }
            (Method::Post, "/auth/2fa") => {
                if session.is_none() {
                    return error(401, "unauthorized");
                }
                if body["code"].as_str() != self.totp.as_deref() {
                    return error(400, "invalid_code");
                }
                self.sessions.insert(cookies["oi_session"].clone(), false);
                return ok(json!({ "ok": true }));
            }
            _ => {}
        }
        match session {
            None => return error(401, "unauthorized"),
            Some(true) => return error(401, "mfa_required"),
            Some(false) => {}
        }
        if self.rotate_sessions {
            self.sessions.remove(&cookies["oi_session"]);
            let t = self.token("sess");
            self.sessions.insert(t.clone(), false);
            set.push(format!("oi_session={t}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Strict"));
        }
        let parts: Vec<&str> = path.split('/').skip(1).collect();
        let number = |s: &str| s.parse::<u64>().unwrap_or(0);
        match (method, &parts[..]) {
            (Method::Get, ["mailboxes"]) => ok(json!(self.mailboxes)),
            (Method::Get, ["sync"]) => {
                let states: serde_json::Map<String, Value> = (0..self.mailboxes.len())
                    .map(|i| self.mailbox_id(i))
                    .filter(|id| Some(*id) != self.omit_counter)
                    .map(|id| (id.to_string(), json!(self.counters.get(&id).copied().unwrap_or(0))))
                    .collect();
                ok(json!({ "states": states }))
            }
            (Method::Get, ["threads"]) if self.endless_pages => {
                // The test stops here, not in an endless loop.
                assert!(self.requests.len() < 200, "the client kept asking");
                ok(json!({ "threads": [], "nextCursor": "again" }))
            }
            (Method::Get, ["threads"]) => {
                let view = q("view").unwrap_or("");
                let mailbox = q("mailbox").map(number);
                let mut all: Vec<&Thread> = self
                    .threads
                    .values()
                    .filter(|t| mailbox.is_none_or(|m| t.summary["mailboxId"] == m))
                    .filter(|t| {
                        let f = t.summary["folder"].as_str().unwrap_or("");
                        match view {
                            "allmail" => f != "spam" && f != "trash",
                            other => f == other,
                        }
                    })
                    .collect();
                all.sort_by_key(|t| std::cmp::Reverse(t.summary["lastMessageAt"].as_u64()));
                let start = q("cursor").map_or(0, number) as usize;
                let page: Vec<Value> = all.iter().skip(start).take(self.page_size).map(|t| self.summary(t)).collect();
                let next = if start + self.page_size < all.len() {
                    json!((start + self.page_size).to_string())
                } else {
                    Value::Null
                };
                ok(json!({ "threads": page, "nextCursor": next }))
            }
            (Method::Get, ["search"]) if !self.no_search => {
                let words: Vec<String> = q("q").unwrap_or("").to_lowercase().split_whitespace().map(String::from).collect();
                let mailbox = q("mailbox").map(number);
                let found: Vec<Value> = self
                    .threads
                    .values()
                    .filter(|t| mailbox.is_none_or(|m| t.summary["mailboxId"] == m))
                    .filter(|t| {
                        let all = format!("{} {}", t.summary, json!(t.messages)).to_lowercase();
                        words.iter().all(|w| all.contains(w))
                    })
                    .take(50)
                    .map(|t| self.summary(t))
                    .collect();
                ok(json!({ "threads": found }))
            }
            (Method::Get, ["threads", id]) => {
                let Some(t) = self.threads.get(&number(id)) else {
                    return error(404, "not_found");
                };
                let messages: Vec<Value> = t
                    .messages
                    .iter()
                    .map(|m| {
                        let mut m = m.clone();
                        if m["htmlDeferred"] == true {
                            m["html"] = Value::Null;
                        }
                        m
                    })
                    .collect();
                ok(json!({ "thread": self.summary(t), "messages": messages, "notes": [], "canSend": true }))
            }
            (Method::Get, ["messages", id, "body"]) => match self.threads.values().flat_map(|t| &t.messages).find(|m| m["id"] == number(id)) {
                Some(m) => ok(json!({ "text": m["text"], "html": m["html"], "headers": [] })),
                None => error(404, "not_found"),
            },
            (Method::Post, ["threads", "actions"]) => {
                for id in body["threadIds"].as_array().unwrap().clone() {
                    let id = id.as_u64().unwrap();
                    let (key, value) = match body["action"].as_str().unwrap() {
                        "read" => ("unreadCount", json!(0)),
                        "unread" => ("unreadCount", json!(1)),
                        "star" => ("starred", json!(true)),
                        "unstar" => ("starred", json!(false)),
                        "archive" => ("folder", json!("archive")),
                        "trash" => ("folder", json!("trash")),
                        "inbox" => ("folder", json!("inbox")),
                        _ => return error(400, "bad_action"),
                    };
                    if !self.threads.contains_key(&id) {
                        return error(404, "not_found");
                    }
                    self.change_thread(id, key, value);
                }
                ok(json!({ "ok": true }))
            }
            (Method::Post, ["drafts"]) => {
                let Some(mailbox) = self.mailboxes.iter().find(|m| m["id"] == body["mailboxId"]) else {
                    return error(404, "not_found");
                };
                if mailbox["canSend"] != true {
                    return error(403, "forbidden");
                }
                if body["from"] != mailbox["address"] {
                    return error(400, "bad_from");
                }
                let parent = body["replyToMessageId"]
                    .as_u64()
                    .map(|r| self.threads.values().find(|t| t.messages.iter().any(|m| m["id"] == r)));
                if parent.as_ref().is_some_and(|p| p.is_none()) {
                    return error(404, "not_found");
                }
                let parent_thread = parent.flatten().map(|t| t.summary["id"].as_u64().unwrap());
                let id = self.next_id;
                let thread_id = parent_thread.unwrap_or(id + 1);
                self.next_id += 2;
                self.drafts.insert(
                    id,
                    Draft {
                        input: body.clone(),
                        thread_id,
                        status: "draft".into(),
                    },
                );
                ok(json!({ "id": id, "threadId": thread_id, "attachments": [] }))
            }
            (Method::Delete, ["drafts", id]) => match self.drafts.remove(&number(id)) {
                Some(_) => ok(json!({ "ok": true })),
                None => error(404, "not_found"),
            },
            (Method::Post, ["drafts", id, "send"]) => {
                let status = self.send_status.clone();
                let Some(d) = self.drafts.get_mut(&number(id)).filter(|d| d.status == "draft") else {
                    return error(404, "not_found");
                };
                if ["to", "cc", "bcc"].iter().all(|k| d.input[*k].as_array().is_none_or(Vec::is_empty)) {
                    return error(400, "bad_request");
                }
                d.status = status.clone();
                let mailbox = d.input["mailboxId"].as_u64().unwrap();
                self.bump(mailbox);
                ok(json!({ "status": status }))
            }
            _ => error(404, "not_found"),
        }
    }
}

impl Http for FakeOpenInbox {
    async fn send(&self, request: Request) -> Result<Response, NetworkError> {
        let mut s = self.state();
        if !s.network {
            return Err(NetworkError);
        }
        let url = Url::parse(&request.url).unwrap();
        let path = url.path().trim_start_matches("/api").to_string();
        let query: Vec<(String, String)> = url.query_pairs().into_owned().collect();
        let header = |name: &str| request.headers.iter().find(|h| h.0 == name).map(|h| h.1.as_str());
        let cookies: HashMap<String, String> = header("cookie")
            .unwrap_or("")
            .split(';')
            .filter_map(|c| c.split_once('='))
            .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
            .collect();
        let body = request.body.as_deref().map_or(Value::Null, |b| serde_json::from_slice(b).unwrap());
        s.requests.push((request.method, path.clone(), request.headers.clone(), body.clone()));
        let csrf = header("x-csrf-token").map(String::from);
        let mut set = Vec::new();
        let file = path.strip_prefix("/attachments/").and_then(|id| s.files.get(&id.parse().ok()?).cloned());
        let (status, bytes) = match file {
            Some(bytes) if cookies.get("oi_session").is_some_and(|t| s.sessions.get(t) == Some(&false)) => (200, bytes),
            _ => {
                let (status, value) = s.handle(request.method, &path, &query, &cookies, csrf.as_deref(), &body, &mut set);
                (status, value.to_string().into_bytes())
            }
        };
        let silent = s.empty_answers && status == 200 && (path == "/auth/2fa" || path == "/threads/actions");
        let bytes = if silent { Vec::new() } else { bytes };
        if s.drop_after.is_some_and(|end| path.ends_with(end)) {
            return Err(NetworkError);
        }
        Ok(Response {
            status,
            set_cookies: set,
            body: bytes,
        })
    }
}
