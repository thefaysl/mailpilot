//! The provider contract: every mail account type implements `MailSession`, so sync, reading and actions have no
//! provider-specific code paths. Two real shapes behind it: Gmail (messages with labels, history ids) and OpenInbox
//! (threads in folders, a change counter).
use crate::compose::{OutgoingMessage, SendError};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::future::Future;

/// One row in the message list: a Gmail message or an OpenInbox thread.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageRecord {
    pub id: String,
    pub thread_id: String,
    /// Gmail label ids or the equivalent folder ids (INBOX, SENT, ARCHIVE, SPAM, TRASH, STARRED, UNREAD, …).
    pub label_ids: Vec<String>,
    pub from: String,
    pub to: String,
    pub cc: String,
    pub subject: String,
    pub snippet: String,
    /// Epoch ms the provider received (or last updated) it; never the sender-controlled Date header.
    pub date: i64,
    pub unread: bool,
    pub starred: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Folder {
    pub id: String,
    pub name: String,
    pub system: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Changes {
    pub labels: Vec<Folder>,
    pub upserts: Vec<MessageRecord>,
    pub deletes: Vec<String>,
    pub cursor: String,
    /// Drop this account's cached messages first (expired-history resync), in the same transaction.
    pub replace: bool,
    /// The provider sent a complete window: drop cached items not listed here, in the same transaction.
    pub keep_only: Option<Vec<String>>,
}

#[derive(Debug)]
pub struct StoreError(pub String);

pub trait SyncStore: Send {
    fn cursor(&self) -> Option<String>;
    /// Must apply all changes and the cursor atomically. Upserts are idempotent by id.
    fn apply(&mut self, changes: Changes) -> Result<(), StoreError>;
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SyncKind {
    Initial,
    Incremental,
    Resync,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct SyncResult {
    pub kind: SyncKind,
    pub upserted: usize,
    pub deleted: usize,
}

/// A file attached to a message. `id` is stable for the message: a Gmail part id or an OpenInbox attachment id.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentInfo {
    pub id: String,
    /// As the sender named it: untrusted. The app derives a safe file name before writing anything.
    pub filename: String,
    pub mime_type: String,
    pub size: u64,
}

/// One message of a thread, raw. The app cleans each on its own, so one message cannot reach into the next.
#[derive(Debug, Default)]
pub struct ThreadMessage {
    /// Who wrote it and when, as plain text.
    pub head: String,
    pub html: Option<String>,
    pub text: Option<String>,
}

/// Raw (unsanitized) body. The app sanitizes it before storing or showing it.
#[derive(Debug, Default)]
pub struct Body {
    pub html: Option<String>,
    pub text: Option<String>,
    pub attachments: Vec<AttachmentInfo>,
    /// A thread of several messages: then `html` and `text` are `None`.
    pub thread: Vec<ThreadMessage>,
    /// Who the list item is from, where only the body tells (a thread's latest writer).
    pub sender: Option<String>,
}

#[derive(Debug)]
pub struct AttachmentData {
    pub filename: String,
    pub mime_type: String,
    pub data: Vec<u8>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Read,
    Unread,
    Star,
    Unstar,
    Archive,
    Trash,
    Untrash,
}

/// A short code only: never response bodies, tokens, cookies or passwords.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ProviderError {
    NotFound,
    /// No or expired sign-in.
    Unauthorized,
    RateLimited,
    /// The token lacks a scope (a read-only grant asked to modify): the user must reconnect.
    InsufficientScope,
    Network,
    /// The answer did not match the expected shape (an API changed).
    BadResponse,
    Csrf,
    MfaRequired,
    /// Must sign in once in the OpenInbox web app.
    PasswordChangeRequired,
    UnsupportedServer,
    /// The local cache could not be written.
    Store,
    Http(u16),
}

impl ProviderError {
    /// True when the code proves the request was refused (a 4xx answer), so nothing was done.
    pub fn refused(self) -> bool {
        use ProviderError::*;
        matches!(
            self,
            NotFound | Unauthorized | RateLimited | InsufficientScope | Csrf | MfaRequired | PasswordChangeRequired
        ) || matches!(self, Http(400..=499))
    }
}

impl fmt::Display for ProviderError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        use ProviderError::*;
        let code = match self {
            NotFound => "not_found",
            Unauthorized => "unauthorized",
            RateLimited => "rate_limited",
            InsufficientScope => "insufficient_scope",
            Network => "network",
            BadResponse => "bad_response",
            Csrf => "csrf",
            MfaRequired => "mfa_required",
            PasswordChangeRequired => "password_change_required",
            UnsupportedServer => "unsupported_server",
            Store => "store",
            Http(status) => return write!(f, "http_{status}"),
        };
        f.write_str(code)
    }
}

impl From<StoreError> for ProviderError {
    fn from(_: StoreError) -> Self {
        ProviderError::Store
    }
}

/// One page of a provider's search.
#[derive(Debug, Default)]
pub struct Found {
    pub records: Vec<MessageRecord>,
    /// Asks for the following, older page. `None`: there is no more, or the provider cannot page.
    pub next: Option<String>,
}

pub trait MailSession: Send + Sync {
    fn sync(&self, store: &mut dyn SyncStore) -> impl Future<Output = Result<SyncResult, ProviderError>> + Send;
    fn body(&self, id: &str) -> impl Future<Output = Result<Body, ProviderError>> + Send;
    /// The provider's own search over all its mail (bodies included), newest first, Spam and Trash left out. Reads
    /// only. `NotFound` means this server cannot search.
    fn search(&self, query: &str, page: Option<&str>, limit: usize) -> impl Future<Output = Result<Found, ProviderError>> + Send;
    /// Changes the item at the provider; resolves with its labels as the provider reports them afterwards.
    fn act(&self, id: &str, action: Action) -> impl Future<Output = Result<Vec<String>, ProviderError>> + Send;
    /// Downloads one attachment of an item, on demand.
    fn attachment(&self, id: &str, attachment_id: &str) -> impl Future<Output = Result<AttachmentData, ProviderError>> + Send;
    /// Sends from this account. Resolves with the provider's id only once the provider accepted the message.
    fn send(&self, message: &OutgoingMessage) -> impl Future<Output = Result<String, SendError>> + Send;
}
