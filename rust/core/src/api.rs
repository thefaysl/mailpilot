//! Types that cross between the app and its UI: one definition for both sides.
use serde::{Deserialize, Serialize};

pub use crate::provider::{Action, AttachmentInfo};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub app_version: String,
    pub schema_version: i64,
    pub fts5: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderType {
    Gmail,
    OpenInbox,
}

impl ProviderType {
    pub fn name(self) -> &'static str {
        match self {
            ProviderType::Gmail => "Gmail",
            ProviderType::OpenInbox => "OpenInbox",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AccountStatus {
    Connected,
    AuthExpired,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AccountSummary {
    pub id: String,
    pub provider: ProviderType,
    pub email: String,
    pub status: AccountStatus,
}

/// OpenInbox sign-in form. The password is used once to sign in and never stored. Not `Debug`: it must not be logged.
#[derive(Clone, Serialize, Deserialize)]
pub struct OpenInboxSettings {
    /// e.g. `mail.faysl.shop` or `https://mail.faysl.shop`; https only.
    pub server: String,
    pub email: String,
    pub password: String,
    /// 6-digit 2FA or recovery code; empty when not needed.
    pub code: String,
}

/// Short codes only; the UI maps them to text. Never carries tokens or provider bodies.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectError {
    NotConfigured,
    SecureStorageUnavailable,
    Cancelled,
    AccessDenied,
    Timeout,
    Network,
    AuthFailed,
    MfaRequired,
    PasswordChangeRequired,
    RateLimited,
    UnsupportedServer,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ConnectFailure {
    pub error: ConnectError,
    /// A sanitized code (`[a-z0-9_]`) for diagnosis.
    pub detail: Option<String>,
}

pub type ConnectResult = Result<AccountSummary, ConnectFailure>;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LabelSummary {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MessageQuery {
    /// `None` = every account (the unified inbox).
    pub account_id: Option<String>,
    pub label_id: String,
    pub unread_only: bool,
    pub starred_only: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageSummary {
    pub account_id: String,
    pub id: String,
    pub from: String,
    pub to: String,
    pub cc: String,
    pub subject: String,
    pub snippet: String,
    /// Epoch ms.
    pub date: i64,
    pub unread: bool,
    pub starred: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncState {
    Ok,
    Offline,
    AuthExpired,
    RateLimited,
    Error,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub account_id: String,
    pub state: SyncState,
}

/// Why an open, an action or a download did not happen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Failure {
    NotFound,
    Offline,
    AuthExpired,
    RateLimited,
    /// A read-only grant: the account must be connected again.
    NeedsPermission,
    SaveFailed,
    Error,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedMessage {
    pub message: MessageSummary,
    pub labels: Vec<String>,
    pub account_email: String,
    pub provider: ProviderType,
    /// A `mailpilot-message:` URL for a sandboxed iframe; `None` when the message has no text.
    pub body_url: Option<String>,
    /// File names are the sender's: show them as text only.
    pub attachments: Vec<AttachmentInfo>,
}

/// The state of a message after the provider confirmed a change.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MessageState {
    pub message: MessageSummary,
    pub labels: Vec<String>,
}

pub type OpenMessageResult = Result<OpenedMessage, Failure>;
pub type ActionResult = Result<MessageState, Failure>;
/// One page of one account's server search.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    pub messages: Vec<MessageSummary>,
    /// Asks for the following, older page.
    pub next: Option<String>,
}

pub type SearchResult = Result<SearchPage, Failure>;
/// The saved file's name.
pub type SaveAttachmentResult = Result<String, Failure>;

/// Whether a message with these labels belongs in a label view. Like Gmail, Trash and Spam hide a message from every
/// other label. The message list applies the same rule in SQL.
pub fn visible_in(labels: &[String], label_id: &str) -> bool {
    let hidden = label_id != "TRASH" && label_id != "SPAM" && labels.iter().any(|l| l == "TRASH" || l == "SPAM");
    !hidden && labels.iter().any(|l| l == label_id)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OutboxState {
    Draft,
    Queued,
    Sending,
    /// Only after the provider returned an id.
    Sent,
    /// The provider refused it: nothing went out.
    Failed,
    /// It may have been delivered (the connection dropped or the app quit mid-send).
    Unknown,
}

impl OutboxState {
    pub fn editable(self) -> bool {
        matches!(self, OutboxState::Draft | OutboxState::Failed | OutboxState::Unknown)
    }
}

/// What the compose window saves. To/Cc/Bcc are the text as typed; they are checked when the message is sent.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DraftInput {
    /// `None` = a new draft.
    pub id: Option<String>,
    pub account_id: Option<String>,
    pub to: String,
    pub cc: String,
    pub bcc: String,
    pub subject: String,
    pub body: String,
    /// The message (same account) this answers.
    pub reply_to: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxItem {
    pub id: String,
    pub account_id: Option<String>,
    pub state: OutboxState,
    pub to: String,
    pub cc: String,
    pub bcc: String,
    pub subject: String,
    pub body: String,
    pub reply_to: Option<String>,
    /// A short code for failed/unknown.
    pub error: Option<String>,
    pub updated_at: i64,
}

/// Nothing was queued: the message has to be fixed first (or is already being sent).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SendRefusal {
    NotFound,
    Busy,
    NoAccount,
    BadRecipients,
    NoRecipients,
}

pub type SendOutcome = Result<OutboxItem, SendRefusal>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReplyMode {
    Reply,
    ReplyAll,
    Forward,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnreadCount {
    pub account_id: String,
    pub unread: i64,
}
