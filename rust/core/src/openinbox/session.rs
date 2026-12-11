//! Rows are threads (OpenInbox is thread-based). Shapes follow `tests/fixtures/openinbox` (recorded) and, for parts not
//! seen live, the OpenInbox source; all are checked, so a mismatch fails as `BadResponse` instead of showing wrong mail.
use super::client::OpenInboxClient;
use crate::compose::{OutgoingMessage, SendError, display_address, one_line};
use crate::http::{Http, encode};
use crate::provider::{
    Action, AttachmentData, AttachmentInfo, Body, Changes, Folder, Found, MailSession, MessageRecord, ProviderError, SyncKind, SyncResult, SyncStore,
    ThreadMessage,
};
use serde::{Deserialize, Deserializer};
use serde_json::json;
use std::collections::{BTreeMap, HashSet};

/// A key that must be present but may be null (serde would otherwise accept a missing `Option` field).
fn nullable<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    Option::deserialize(d)
}

#[derive(Deserialize)]
struct Person {
    name: Option<String>,
    address: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mailbox {
    id: u64,
    address: String,
    can_send: bool,
    #[serde(default)]
    labels: Vec<Label>,
}

#[derive(Deserialize)]
struct Label {
    id: u64,
    name: String,
}

#[derive(Deserialize)]
struct SyncStates {
    states: std::collections::HashMap<String, i64>,
}

/// An unknown folder value fails the sync instead of silently dropping the thread from Inbox.
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum FolderName {
    Inbox,
    Archive,
    Sent,
    Drafts,
    Spam,
    Trash,
    Snoozed,
    Scheduled,
}

impl FolderName {
    /// The folder ids the app already uses. Snoozed and scheduled threads are in no folder the app shows.
    fn label(self) -> Option<&'static str> {
        match self {
            FolderName::Inbox => Some("INBOX"),
            FolderName::Archive => Some("ARCHIVE"),
            FolderName::Sent => Some("SENT"),
            FolderName::Drafts => Some("DRAFT"),
            FolderName::Spam => Some("SPAM"),
            FolderName::Trash => Some("TRASH"),
            FolderName::Snoozed | FolderName::Scheduled => None,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Thread {
    id: u64,
    mailbox_id: u64,
    folder: FolderName,
    #[serde(deserialize_with = "nullable")]
    subject: Option<String>,
    #[serde(deserialize_with = "nullable")]
    snippet: Option<String>,
    #[serde(default)]
    participants: Vec<Person>,
    unread_count: u64,
    starred: bool,
    last_message_at: i64,
    #[serde(deserialize_with = "nullable")]
    last_sent_at: Option<i64>,
    #[serde(default)]
    labels: Vec<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadPage {
    threads: Vec<Thread>,
    #[serde(deserialize_with = "nullable")]
    next_cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileRef {
    id: u64,
    #[serde(deserialize_with = "nullable")]
    filename: Option<String>,
    #[serde(deserialize_with = "nullable")]
    content_type: Option<String>,
    size: u64,
    #[serde(default = "yes")]
    stored: bool,
}
fn yes() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    id: u64,
    #[serde(deserialize_with = "nullable")]
    from: Option<Person>,
    #[serde(deserialize_with = "nullable")]
    sent_at: Option<i64>,
    #[serde(deserialize_with = "nullable")]
    text: Option<String>,
    #[serde(deserialize_with = "nullable")]
    html: Option<String>,
    #[serde(default)]
    html_deferred: bool,
    #[serde(default)]
    truncated: bool,
    direction: Option<String>,
    status: Option<String>,
    #[serde(default)]
    attachments: Vec<FileRef>,
}

#[derive(Deserialize)]
struct ThreadDetail {
    thread: Thread,
    messages: Vec<Message>,
}

#[derive(Deserialize)]
struct FullBody {
    #[serde(deserialize_with = "nullable")]
    text: Option<String>,
    #[serde(deserialize_with = "nullable")]
    html: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftResult {
    id: u64,
    thread_id: u64,
}

#[derive(Deserialize)]
struct SendResult {
    status: String,
}

const SYSTEM: [&str; 7] = ["INBOX", "STARRED", "SENT", "ARCHIVE", "DRAFT", "SPAM", "TRASH"];
/// Lists fetched per mailbox when its change counter moves. allmail + spam + trash covers every folder.
const VIEWS: [&str; 3] = ["allmail", "spam", "trash"];
pub const OPENINBOX_LIMIT: usize = 300;

fn format_person(p: &Person) -> String {
    display_address(p.name.as_deref().unwrap_or(""), &p.address)
}

fn escape(s: &str) -> String {
    s.chars()
        .map(|c| if "&<>\"'".contains(c) { format!("&#{};", c as u32) } else { c.to_string() })
        .collect()
}

fn labels_of(t: &Thread) -> Vec<String> {
    let mut out: Vec<String> = t.folder.label().into_iter().map(String::from).collect();
    let flags = [(t.unread_count > 0, "UNREAD"), (t.starred, "STARRED"), (t.last_sent_at.is_some(), "SENT")];
    for (on, label) in flags {
        if on && !out.iter().any(|l| l == label) {
            out.push(label.into());
        }
    }
    out.extend(t.labels.iter().map(|l| format!("label:{l}")));
    out
}

fn to_record(t: &Thread, mailbox_address: &str) -> MessageRecord {
    let other = t
        .participants
        .iter()
        .find(|p| !p.address.eq_ignore_ascii_case(mailbox_address))
        .or_else(|| t.participants.first());
    MessageRecord {
        id: t.id.to_string(),
        thread_id: t.id.to_string(),
        label_ids: labels_of(t),
        from: other.map(format_person).unwrap_or_default(),
        to: mailbox_address.into(), // which of your mailboxes it is in
        cc: String::new(),
        subject: t.subject.clone().unwrap_or_default(),
        snippet: t.snippet.clone().unwrap_or_default(),
        date: t.last_message_at,
        unread: t.unread_count > 0,
        starred: t.starred,
    }
}

/// Reads /sync first: if no synced mailbox's counter moved since the stored cursor, nothing else is fetched (the free
/// Cloudflare D1 tier has daily read limits). Otherwise refetches each mailbox's lists and replaces the cached window
/// in one transaction. The cursor is the per-mailbox counters, so it also records which mailboxes this login owns.
/// `exclude`: mailbox ids another login on the same server already syncs (one owner per mailbox: no duplicates).
pub async fn sync_openinbox<H: Http>(
    client: &OpenInboxClient<H>,
    store: &mut dyn SyncStore,
    exclude: &HashSet<String>,
    limit: usize,
) -> Result<SyncResult, ProviderError> {
    let mailboxes: Vec<Mailbox> = client
        .get::<Vec<Mailbox>>("/mailboxes")
        .await?
        .into_iter()
        .filter(|m| !exclude.contains(&m.id.to_string()))
        .collect();
    let states = client.get::<SyncStates>("/sync").await?.states;
    // Every owned mailbox needs its counter: a missing one would be stored as unchanged and its new mail never fetched.
    let counters = mailboxes
        .iter()
        .map(|m| states.get(&m.id.to_string()).map(|n| (m.id.to_string(), *n)))
        .collect::<Option<BTreeMap<_, _>>>()
        .ok_or(ProviderError::BadResponse)?;
    let cursor = serde_json::to_string(&counters).expect("a map of numbers");
    let previous = store.cursor();
    if previous.as_deref() == Some(&cursor) {
        return Ok(SyncResult {
            kind: SyncKind::Incremental,
            upserted: 0,
            deleted: 0,
        });
    }
    let mut records = Vec::new();
    let mut seen_ids = HashSet::new();
    for m in &mailboxes {
        for view in VIEWS {
            let mut next: Option<String> = None;
            let (mut seen, mut empty) = (0, 0);
            loop {
                let after = next.as_deref().map(|c| format!("&cursor={}", encode(c))).unwrap_or_default();
                let page: ThreadPage = client.get(&format!("/threads?mailbox={}&view={view}{after}", m.id)).await?;
                // Empty pages that keep naming a next one would never end. A part of a list is not stored: it would drop mail.
                empty = if page.threads.is_empty() { empty + 1 } else { 0 };
                if empty >= 3 && page.next_cursor.is_some() {
                    return Err(ProviderError::BadResponse);
                }
                seen += page.threads.len();
                records.extend(page.threads.iter().filter(|t| seen_ids.insert(t.id)).map(|t| to_record(t, &m.address)));
                next = page.next_cursor;
                if next.is_none() || seen >= limit {
                    break;
                }
            }
        }
    }
    let mut labels: Vec<Folder> = SYSTEM
        .iter()
        .map(|id| Folder {
            id: id.to_string(),
            name: id.to_string(),
            system: true,
        })
        .collect();
    for l in mailboxes.iter().flat_map(|m| &m.labels) {
        let id = format!("label:{}", l.id);
        if !labels.iter().any(|f| f.id == id) {
            labels.push(Folder {
                id,
                name: l.name.clone(),
                system: false,
            });
        }
    }
    let upserted = records.len();
    let keep_only = Some(records.iter().map(|r| r.id.clone()).collect());
    store.apply(Changes {
        labels,
        upserts: records,
        cursor,
        keep_only,
        ..Changes::default()
    })?;
    let kind = if previous.is_none() { SyncKind::Initial } else { SyncKind::Incremental };
    Ok(SyncResult { kind, upserted, deleted: 0 })
}

#[derive(Deserialize)]
struct SearchAnswer {
    threads: Vec<Thread>,
}

/// The server searches every mailbox the login can see; only the ones this login syncs are returned.
async fn search_openinbox<H: Http>(
    client: &OpenInboxClient<H>,
    query: &str,
    exclude: &HashSet<String>,
    limit: usize,
) -> Result<Vec<MessageRecord>, ProviderError> {
    let mailboxes: Vec<Mailbox> = client.get("/mailboxes").await?;
    let found: SearchAnswer = client.get(&format!("/search?q={}", encode(query))).await?;
    Ok(found
        .threads
        .iter()
        .filter_map(|t| {
            let mailbox = mailboxes.iter().find(|m| m.id == t.mailbox_id && !exclude.contains(&m.id.to_string()))?;
            Some(to_record(t, &mailbox.address))
        })
        .take(limit)
        .collect())
}

fn attachment_info(a: &FileRef) -> AttachmentInfo {
    AttachmentInfo {
        id: a.id.to_string(),
        filename: a.filename.clone().filter(|f| !f.is_empty()).unwrap_or_else(|| "attachment".into()),
        mime_type: a
            .content_type
            .clone()
            .filter(|c| !c.is_empty())
            .unwrap_or_else(|| "application/octet-stream".into()),
        size: a.size,
    }
}

/// `YYYY-MM-DD HH:MM UTC` (days-to-date after Howard Hinnant's algorithm).
fn utc_minute(ms: i64) -> String {
    let (days, seconds) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000) / 1000);
    let z = days + 719_468;
    let (era, doe) = (z.div_euclid(146_097), z.rem_euclid(146_097));
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (day, month) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02} {:02}:{:02} UTC", seconds / 3600, seconds / 60 % 60)
}

fn head(m: &Message) -> String {
    format!(
        "{} · {}",
        m.from.as_ref().map(format_person).unwrap_or_default(),
        m.sent_at.map(utc_minute).unwrap_or_default()
    )
}

/// A thread's messages, each (unsanitized) body apart under its own header line.
async fn thread_body<H: Http>(client: &OpenInboxClient<H>, id: &str) -> Result<Body, ProviderError> {
    let ThreadDetail { mut messages, .. } = client.get(&format!("/threads/{}", encode(id))).await?;
    for m in &mut messages {
        if m.html_deferred || m.truncated {
            let full: FullBody = client.get(&format!("/messages/{}/body", m.id)).await?;
            (m.html, m.text) = (full.html, full.text);
        }
    }
    let attachments = messages.iter().flat_map(|m| m.attachments.iter().map(attachment_info)).collect();
    // The newest message that someone else wrote: its writer is who the thread is from, and who an answer goes to.
    let sender = messages
        .iter()
        .rev()
        .filter(|m| m.status.as_deref() != Some("draft") && m.direction.as_deref() != Some("out"))
        .find_map(|m| m.from.as_ref())
        .map(format_person);
    if let [only] = messages.as_mut_slice() {
        return Ok(Body {
            html: only.html.take(),
            text: only.text.take(),
            attachments,
            sender,
            ..Body::default()
        });
    }
    let thread = messages
        .into_iter()
        .map(|m| ThreadMessage {
            head: head(&m),
            html: m.html,
            text: m.text,
        })
        .collect();
    Ok(Body {
        attachments,
        thread,
        sender,
        ..Body::default()
    })
}

/// Plain text as the simple HTML OpenInbox stores next to it.
fn text_as_html(text: &str) -> String {
    text.split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .map(|line| {
            if line.is_empty() {
                "<div><br></div>".into()
            } else {
                format!("<div>{}</div>", escape(line))
            }
        })
        .collect()
}

pub struct OpenInboxSession<H> {
    pub client: OpenInboxClient<H>,
    /// The login's own address: new messages are sent from the mailbox with this address when there is one.
    pub email: String,
    pub exclude: HashSet<String>,
}

impl<H: Http> OpenInboxSession<H> {
    /// Saves the draft. Nothing can have gone out until the later send request, so every failure here is a refusal.
    async fn draft(&self, m: &OutgoingMessage) -> Result<DraftResult, SendError> {
        let client = &self.client;
        let mailboxes: Vec<Mailbox> = client.get("/mailboxes").await.map_err(SendError::refused)?;
        let mut mailbox = mailboxes
            .iter()
            .find(|b| b.address.eq_ignore_ascii_case(&self.email))
            .or_else(|| mailboxes.iter().find(|b| b.can_send));
        let mut reply_to_message = None;
        if let Some(thread_id) = &m.reply_to {
            let ThreadDetail { thread, messages } = client.get(&format!("/threads/{}", encode(thread_id))).await.map_err(SendError::refused)?;
            mailbox = mailboxes.iter().find(|b| b.id == thread.mailbox_id);
            let sent: Vec<&Message> = messages.iter().filter(|x| x.status.as_deref() != Some("draft")).collect();
            let parent = sent.iter().rev().find(|x| x.direction.as_deref() != Some("out")).or(sent.last());
            reply_to_message = Some(parent.ok_or_else(|| SendError::refused(ProviderError::NotFound))?.id);
        }
        let mailbox = mailbox.filter(|b| b.can_send).ok_or_else(|| SendError::refused("cannot_send"))?;
        let body = json!({
            "mailboxId": mailbox.id,
            "from": mailbox.address,
            "to": m.to,
            "cc": m.cc,
            "bcc": m.bcc,
            "subject": one_line(&m.subject),
            "html": text_as_html(&m.text),
            "text": m.text,
            "replyToMessageId": reply_to_message,
        });
        client.post("/drafts", body).await.map_err(SendError::refused)
    }
}

impl<H: Http> MailSession for OpenInboxSession<H> {
    async fn sync(&self, store: &mut dyn SyncStore) -> Result<SyncResult, ProviderError> {
        sync_openinbox(&self.client, store, &self.exclude, OPENINBOX_LIMIT).await
    }

    async fn body(&self, id: &str) -> Result<Body, ProviderError> {
        thread_body(&self.client, id).await
    }

    /// The server answers with its newest matches only (at most 50) and has no next page.
    async fn search(&self, query: &str, page: Option<&str>, limit: usize) -> Result<Found, ProviderError> {
        if page.is_some() {
            return Ok(Found::default());
        }
        Ok(Found {
            records: search_openinbox(&self.client, query, &self.exclude, limit).await?,
            next: None,
        })
    }

    async fn act(&self, id: &str, action: Action) -> Result<Vec<String>, ProviderError> {
        let thread_id: u64 = id.parse().map_err(|_| ProviderError::NotFound)?;
        let name = match action {
            Action::Read => "read",
            Action::Unread => "unread",
            Action::Star => "star",
            Action::Unstar => "unstar",
            Action::Archive => "archive",
            Action::Trash => "trash",
            Action::Untrash => "inbox",
        };
        self.client
            .post_only("/threads/actions", json!({ "threadIds": [thread_id], "action": name }))
            .await?;
        // The action's answer is not documented: read the thread back so the app shows the confirmed state.
        let detail: ThreadDetail = self.client.get(&format!("/threads/{thread_id}")).await?;
        Ok(labels_of(&detail.thread))
    }

    async fn attachment(&self, id: &str, attachment_id: &str) -> Result<AttachmentData, ProviderError> {
        let detail: ThreadDetail = self.client.get(&format!("/threads/{}", encode(id))).await?;
        // Looked up through the thread, so only attachments of this item can be asked for. Not `stored`: the server
        // runs without attachment storage.
        let file = detail
            .messages
            .iter()
            .flat_map(|m| &m.attachments)
            .find(|a| a.id.to_string() == attachment_id && a.stored);
        let info = attachment_info(file.ok_or(ProviderError::NotFound)?);
        let data = self.client.bytes(&format!("/attachments/{}", encode(&info.id))).await?;
        Ok(AttachmentData {
            filename: info.filename,
            mime_type: info.mime_type,
            data,
        })
    }

    /// Two steps, as the web app does: save a draft, then send it.
    async fn send(&self, m: &OutgoingMessage) -> Result<String, SendError> {
        let draft = self.draft(m).await?;
        let status = match self.client.post::<SendResult>(&format!("/drafts/{}/send", draft.id), json!({})).await {
            Ok(r) => r.status,
            Err(e) => {
                // Refused: the draft is still a draft at the server; remove it so a retry leaves no copies behind.
                if e.refused() {
                    let _ = self.client.delete(&format!("/drafts/{}", draft.id)).await;
                }
                return Err(SendError::after_request(e));
            }
        };
        match status.as_str() {
            "sent" => Ok(draft.thread_id.to_string()),
            // No mail provider took it; OpenInbox keeps the message as failed in the thread.
            "failed" => Err(SendError::refused("delivery_failed")),
            // 'sending', 'scheduled', … is neither a confirmed send nor a confirmed refusal.
            _ => Err(SendError::unconfirmed(ProviderError::BadResponse)),
        }
    }
}
