//! In-process fake of the Gmail endpoints the app uses, built from the recorded fixtures.
use super::body_of;
use harbor_core::gmail::{GmailClient, GmailSession, TokenSource};
use harbor_core::http::{Http, Method, NetworkError, Request, Response};
use harbor_core::provider::ProviderError;
use serde_json::{Value, json};
use std::sync::{Mutex, MutexGuard};
use url::Url;

pub struct State {
    pub messages: Vec<Value>,
    pub history_id: u64,
    pub min_history_id: u64,
    history: Vec<(u64, &'static str, Value)>,
    pub calls: Vec<String>,
    pub network: bool,
    pub token: String,
    pub can_modify: bool,
    /// Accepted sends: the decoded RFC 5322 text and the thread asked for.
    pub sent: Vec<(String, Option<String>)>,
    /// Carry the request out, then drop the connection before the answer arrives.
    pub drop_after: Option<String>,
    /// Fail requests to this path with a status and reason.
    pub fail: Option<(String, u16, &'static str)>,
}

pub struct FakeGmail(Mutex<State>);

pub struct Token(pub Option<String>);
impl TokenSource for Token {
    async fn token(&self) -> Result<String, ProviderError> {
        self.0.clone().ok_or(ProviderError::Unauthorized)
    }
}

pub fn metadata(n: usize) -> Value {
    body_of(&format!("gmail/messages.get.metadata.{n}"))
}

/// A copy of a fixture message under a new id, newer by `internalDate`.
pub fn clone_message(base: &Value, n: u64) -> Value {
    let id = format!("{:x}", 0x18f1_0000_0000_0000u64 + n);
    let mut m = base.clone();
    m["id"] = json!(id);
    m["threadId"] = json!(id);
    m["internalDate"] = json!((1_790_000_000_000u64 + n * 1000).to_string());
    m
}

impl FakeGmail {
    pub fn new() -> Self {
        FakeGmail(Mutex::new(State {
            messages: (1..=5).map(metadata).collect(),
            history_id: 100270,
            min_history_id: 100000,
            history: Vec::new(),
            calls: Vec::new(),
            network: true,
            token: "access-1".into(),
            can_modify: true,
            sent: Vec::new(),
            drop_after: None,
            fail: None,
        }))
    }

    pub fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap()
    }

    pub fn session(&self) -> GmailSession<&FakeGmail, Token> {
        let token = Token(Some(self.state().token.clone()));
        GmailSession {
            client: GmailClient::new(self, token),
            email: "owner@example.com".into(),
        }
    }
}

impl State {
    pub fn get(&self, id: &str) -> Option<&Value> {
        self.messages.iter().find(|m| m["id"] == id)
    }

    fn log(&mut self, kind: &'static str, m: &Value) {
        self.history_id += 10;
        self.history.push((self.history_id, kind, json!({ "id": m["id"], "threadId": m["threadId"] })));
    }

    pub fn add(&mut self, m: Value) {
        self.log("messagesAdded", &m);
        self.messages.push(m);
    }

    pub fn remove(&mut self, id: &str) {
        let at = self.messages.iter().position(|m| m["id"] == id).expect("a known id");
        let m = self.messages.remove(at);
        self.log("messagesDeleted", &m);
    }

    pub fn relabel(&mut self, id: &str, add: &[&str], remove: &[&str]) -> Value {
        let at = self.messages.iter().position(|m| m["id"] == id).expect("a known id");
        let mut labels: Vec<String> = self.messages[at]["labelIds"]
            .as_array()
            .unwrap()
            .iter()
            .map(|l| l.as_str().unwrap().to_string())
            .collect();
        labels.retain(|l| !remove.contains(&l.as_str()) && !add.contains(&l.as_str()));
        labels.extend(add.iter().map(|l| l.to_string()));
        self.messages[at]["labelIds"] = json!(labels);
        let m = self.messages[at].clone();
        if !add.is_empty() {
            self.log("labelsAdded", &m);
        }
        if !remove.is_empty() {
            self.log("labelsRemoved", &m);
        }
        m
    }

    fn write(&mut self, path: &str, body: &Value) -> (u16, Value) {
        let refused = fixture_status("gmail/messages.modify.insufficient_scope");
        let missing = fixture_status("gmail/messages.get.missing");
        if !self.can_modify {
            return refused;
        }
        if path == "/messages/send" {
            let id = format!("{:x}", 0x18f2_0000_0000_0000u64 + self.sent.len() as u64);
            let raw = base64::Engine::decode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, body["raw"].as_str().unwrap()).unwrap();
            let thread = body["threadId"].as_str().map(String::from);
            self.sent.push((String::from_utf8(raw).unwrap(), thread.clone()));
            return (200, json!({ "id": id, "threadId": thread.unwrap_or(id.clone()), "labelIds": ["SENT"] }));
        }
        let parts: Vec<&str> = path.split('/').collect();
        let ["", "messages", id, action] = parts[..] else { return missing };
        if self.get(id).is_none() {
            return missing;
        }
        let list = |k: &str| {
            body[k]
                .as_array()
                .map(|a| a.iter().map(|l| l.as_str().unwrap()).collect::<Vec<_>>())
                .unwrap_or_default()
        };
        let (add, remove) = match action {
            "trash" => (vec!["TRASH"], vec![]),
            "untrash" => (vec![], vec!["TRASH"]),
            _ => (list("addLabelIds"), list("removeLabelIds")),
        };
        let has = |l: &&str| self.get(id).unwrap()["labelIds"].as_array().unwrap().iter().any(|x| x == *l);
        let add: Vec<&str> = add.into_iter().filter(|l| !has(l)).collect();
        let remove: Vec<&str> = remove.into_iter().filter(|l| has(l)).collect();
        let m = self.relabel(id, &add, &remove);
        (200, json!({ "id": m["id"], "threadId": m["threadId"], "labelIds": m["labelIds"] }))
    }

    fn read(&self, path: &str, query: &[(String, String)]) -> (u16, Value) {
        let q = |k: &str| query.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        let missing = fixture_status("gmail/messages.get.missing");
        let parts: Vec<&str> = path.split('/').collect();
        match parts[..] {
            ["", "profile"] => (200, json!({ "emailAddress": "owner@example.com", "historyId": self.history_id.to_string() })),
            ["", "labels"] => (200, body_of("gmail/labels.list")),
            ["", "messages"] => {
                // `q`: every word somewhere in the message, as a stand-in for Gmail's search (bodies included).
                let words: Vec<String> = q("q").unwrap_or("").to_lowercase().split_whitespace().map(String::from).collect();
                let mut all: Vec<&Value> = self
                    .messages
                    .iter()
                    .filter(|m| words.iter().all(|w| m.to_string().to_lowercase().contains(w)))
                    .collect();
                all.sort_by_key(|m| std::cmp::Reverse(m["internalDate"].as_str().unwrap().parse::<u64>().unwrap()));
                let start: usize = q("pageToken").map_or(0, |t| t.parse().unwrap());
                let size: usize = q("maxResults").map_or(100, |t| t.parse().unwrap());
                let page: Vec<Value> = all
                    .iter()
                    .skip(start)
                    .take(size)
                    .map(|m| json!({ "id": m["id"], "threadId": m["threadId"] }))
                    .collect();
                let mut out = json!({ "messages": page });
                if start + size < all.len() {
                    out["nextPageToken"] = json!((start + size).to_string());
                }
                (200, out)
            }
            ["", "messages", id, "attachments", token] => {
                if self.get(id).is_some() && token == "ATT1" {
                    (200, json!({ "size": 11, "data": "cG5nIGJ5dGVzIDE" }))
                } else {
                    missing
                }
            }
            ["", "messages", id] => {
                let Some(m) = self.get(id) else { return missing };
                let mut m = m.clone();
                if query.iter().any(|(_, v)| v == "Message-ID") {
                    // What a reply needs. References carries an injection attempt: only <ids> may survive.
                    m["payload"]["headers"] = json!([
                        { "name": "Message-ID", "value": format!("<{id}@mail.example>") },
                        { "name": "References", "value": "<root@mail.example>\r\nBcc: thief@evil.example" },
                    ]);
                } else if q("format") == Some("full") {
                    let full: Vec<Value> = (1..=4).map(|n| body_of(&format!("gmail/messages.get.full.{n}"))).collect();
                    m["payload"] = full.iter().find(|f| f["id"] == id).unwrap_or(&full[0])["payload"].clone();
                }
                (200, m)
            }
            ["", "history"] => {
                let start: u64 = q("startHistoryId").unwrap().parse().unwrap();
                if start < self.min_history_id {
                    return fixture_status("gmail/history.list.expired");
                }
                let records: Vec<Value> = self
                    .history
                    .iter()
                    .filter(|h| h.0 > start)
                    .map(|(id, kind, message)| {
                        let mut r = json!({ "id": id.to_string(), "messages": [message] });
                        r[*kind] = json!([{ "message": message }]);
                        r
                    })
                    .collect();
                (200, json!({ "history": records, "historyId": self.history_id.to_string() }))
            }
            _ => missing,
        }
    }
}

fn fixture_status(name: &str) -> (u16, Value) {
    let f = super::fixture(name);
    (f["status"].as_u64().unwrap() as u16, f["body"].clone())
}

impl Http for FakeGmail {
    async fn send(&self, request: Request) -> Result<Response, NetworkError> {
        let mut s = self.state();
        if !s.network {
            return Err(NetworkError);
        }
        let url = Url::parse(&request.url).unwrap();
        let path = url.path().trim_start_matches("/gmail/v1/users/me").to_string();
        let query: Vec<(String, String)> = url.query_pairs().into_owned().collect();
        s.calls.push(format!("{path}?{}", url.query().unwrap_or("")));
        let authorized = request
            .headers
            .iter()
            .any(|(k, v)| *k == "authorization" && *v == format!("Bearer {}", s.token));
        let fail = s.fail.clone().filter(|f| f.0 == path);
        let (status, body) = if !authorized {
            (401, json!({ "error": { "code": 401 } }))
        } else if let Some((_, status, reason)) = fail {
            (status, json!({ "error": { "code": status, "errors": [{ "reason": reason }] } }))
        } else if request.method == Method::Post {
            let body = request.body.as_deref().map_or(Value::Null, |b| serde_json::from_slice(b).unwrap());
            s.write(&path, &body)
        } else {
            s.read(&path, &query)
        };
        if s.drop_after.as_deref() == Some(path.as_str()) {
            return Err(NetworkError);
        }
        Ok(Response {
            status,
            set_cookies: Vec::new(),
            body: body.to_string().into_bytes(),
        })
    }
}
