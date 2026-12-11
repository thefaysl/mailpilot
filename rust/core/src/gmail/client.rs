//! Gmail REST client. Response shapes are those of the recorded fixtures in `tests/fixtures/gmail`.
use crate::http::{Http, Method, Request, encode};
use crate::provider::{Folder, ProviderError};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::future::Future;

pub const GMAIL_API: &str = "https://gmail.googleapis.com/gmail/v1/users/me";

/// Where the access token comes from. `Err(Unauthorized)` when the sign-in has expired.
pub trait TokenSource: Send + Sync {
    fn token(&self) -> impl Future<Output = Result<String, ProviderError>> + Send;
}

#[derive(Debug, Clone, Deserialize)]
pub struct Header {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartBody {
    pub size: u64,
    pub data: Option<String>,
    pub attachment_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub part_id: Option<String>,
    pub mime_type: String,
    pub filename: Option<String>,
    #[serde(default)]
    pub headers: Vec<Header>,
    pub body: Option<PartBody>,
    #[serde(default)]
    pub parts: Vec<Part>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub thread_id: String,
    #[serde(default)]
    pub label_ids: Vec<String>,
    #[serde(default)]
    pub snippet: String,
    pub payload: Part,
    pub history_id: String,
    pub internal_date: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub history_id: String,
}

#[derive(Deserialize)]
struct Labels {
    labels: Vec<Label>,
}

#[derive(Deserialize)]
struct Label {
    id: String,
    name: String,
    r#type: LabelType,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum LabelType {
    System,
    User,
}

/// What modify/trash/untrash/send return: the message's id and its labels after the change.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    pub id: String,
    pub thread_id: String,
    #[serde(default)]
    pub label_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct Ref {
    pub id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageList {
    #[serde(default)]
    pub messages: Vec<Ref>,
    pub next_page_token: Option<String>,
}

#[derive(Deserialize)]
pub struct Wrapped {
    pub message: Ref,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRecord {
    #[serde(default)]
    pub messages: Vec<Ref>,
    #[serde(default)]
    pub messages_added: Vec<Wrapped>,
    #[serde(default)]
    pub messages_deleted: Vec<Wrapped>,
    #[serde(default)]
    pub labels_added: Vec<Wrapped>,
    #[serde(default)]
    pub labels_removed: Vec<Wrapped>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPage {
    #[serde(default)]
    pub history: Vec<HistoryRecord>,
    pub history_id: String,
    pub next_page_token: Option<String>,
}

#[derive(Deserialize)]
struct AttachmentBody {
    data: String,
}

#[derive(Deserialize)]
struct ErrorBody {
    error: ErrorDetail,
}
#[derive(Deserialize)]
struct ErrorDetail {
    #[serde(default)]
    errors: Vec<ErrorReason>,
}
#[derive(Deserialize)]
struct ErrorReason {
    reason: String,
}

pub struct GmailClient<H, T> {
    http: H,
    token: T,
    base: String,
}

impl<H: Http, T: TokenSource> GmailClient<H, T> {
    pub fn new(http: H, token: T) -> Self {
        GmailClient {
            http,
            token,
            base: GMAIL_API.into(),
        }
    }

    /// Resolves once a token is in hand, without a request: sign-in problems surface here.
    pub async fn ready(&self) -> Result<(), ProviderError> {
        self.token.token().await.map(drop)
    }

    async fn call<R: DeserializeOwned>(&self, method: Method, path: &str, params: &[(&str, &str)], body: Option<Value>) -> Result<R, ProviderError> {
        let mut url = format!("{}{path}", self.base);
        for (i, (k, v)) in params.iter().enumerate() {
            url.push(if i == 0 { '?' } else { '&' });
            url.push_str(&format!("{k}={}", encode(v)));
        }
        let mut headers = vec![("authorization", format!("Bearer {}", self.token.token().await?))];
        if body.is_some() {
            headers.push(("content-type", "application/json".into()));
        }
        let request = Request {
            method,
            url,
            headers,
            body: body.map(|b| b.to_string().into_bytes()),
        };
        let res = self.http.send(request).await.map_err(|_| ProviderError::Network)?;
        if !res.ok() {
            let reason = res
                .json::<ErrorBody>()
                .and_then(|b| b.error.errors.into_iter().next())
                .map(|e| e.reason)
                .unwrap_or_default();
            return Err(match (res.status, reason.as_str()) {
                (404, _) => ProviderError::NotFound,
                (401, _) => ProviderError::Unauthorized,
                (429, _) | (403, "rateLimitExceeded" | "userRateLimitExceeded") => ProviderError::RateLimited,
                (403, "insufficientPermissions") => ProviderError::InsufficientScope,
                (status, _) => ProviderError::Http(status),
            });
        }
        res.json().ok_or(ProviderError::BadResponse)
    }

    pub async fn profile(&self) -> Result<Profile, ProviderError> {
        self.call(Method::Get, "/profile", &[], None).await
    }

    pub async fn labels(&self) -> Result<Vec<Folder>, ProviderError> {
        let labels: Labels = self.call(Method::Get, "/labels", &[], None).await?;
        Ok(labels
            .labels
            .into_iter()
            .map(|l| Folder {
                system: l.r#type == LabelType::System,
                id: l.id,
                name: l.name,
            })
            .collect())
    }

    pub async fn list_messages(&self, page: Option<&str>, max: usize) -> Result<MessageList, ProviderError> {
        let max = max.to_string();
        let mut params = vec![("maxResults", max.as_str())];
        params.extend(page.map(|p| ("pageToken", p)));
        self.call(Method::Get, "/messages", &params, None).await
    }

    /// Gmail's own query syntax; Spam and Trash are left out by default.
    pub async fn search_messages(&self, query: &str, page: Option<&str>, max: usize) -> Result<MessageList, ProviderError> {
        let max = max.to_string();
        let mut params = vec![("q", query), ("maxResults", max.as_str())];
        params.extend(page.map(|p| ("pageToken", p)));
        self.call(Method::Get, "/messages", &params, None).await
    }

    async fn message(&self, id: &str, params: &[(&str, &str)]) -> Result<Message, ProviderError> {
        self.call(Method::Get, &format!("/messages/{}", encode(id)), params, None).await
    }

    pub async fn metadata(&self, id: &str) -> Result<Message, ProviderError> {
        let mut params = vec![("format", "metadata")];
        params.extend(["From", "To", "Cc", "Subject", "Date"].map(|h| ("metadataHeaders", h)));
        self.message(id, &params).await
    }

    pub async fn full(&self, id: &str) -> Result<Message, ProviderError> {
        self.message(id, &[("format", "full")]).await
    }

    /// The headers a reply needs to thread onto this message.
    pub async fn threading(&self, id: &str) -> Result<Message, ProviderError> {
        self.message(
            id,
            &[("format", "metadata"), ("metadataHeaders", "Message-ID"), ("metadataHeaders", "References")],
        )
        .await
    }

    /// `Err(NotFound)` when `start` is too old: the caller must resync.
    pub async fn history(&self, start: &str, page: Option<&str>) -> Result<HistoryPage, ProviderError> {
        let mut params = vec![("startHistoryId", start), ("maxResults", "500")];
        params.extend(page.map(|p| ("pageToken", p)));
        self.call(Method::Get, "/history", &params, None).await
    }

    async fn post(&self, path: String, body: Option<Value>) -> Result<Changed, ProviderError> {
        self.call(Method::Post, &path, &[], body).await
    }

    pub async fn modify(&self, id: &str, add: &[&str], remove: &[&str]) -> Result<Changed, ProviderError> {
        self.post(
            format!("/messages/{}/modify", encode(id)),
            Some(json!({ "addLabelIds": add, "removeLabelIds": remove })),
        )
        .await
    }

    pub async fn trash(&self, id: &str) -> Result<Changed, ProviderError> {
        self.post(format!("/messages/{}/trash", encode(id)), None).await
    }

    pub async fn untrash(&self, id: &str) -> Result<Changed, ProviderError> {
        self.post(format!("/messages/{}/untrash", encode(id)), None).await
    }

    /// Sends an RFC 5322 message (base64url). Answers with the new id only when Gmail accepted it.
    pub async fn send(&self, raw: &str, thread_id: Option<&str>) -> Result<Changed, ProviderError> {
        let mut body = json!({ "raw": raw });
        if let Some(t) = thread_id {
            body["threadId"] = t.into();
        }
        self.post("/messages/send".into(), Some(body)).await
    }

    /// `token` is the short-lived attachment id from a `full` message fetched just before. Answers base64url data.
    pub async fn attachment(&self, message_id: &str, token: &str) -> Result<String, ProviderError> {
        let path = format!("/messages/{}/attachments/{}", encode(message_id), encode(token));
        Ok(self.call::<AttachmentBody>(Method::Get, &path, &[], None).await?.data)
    }
}
