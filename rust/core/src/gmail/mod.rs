//! Gmail as a `MailSession`.
mod client;
mod parse;
mod sync;

pub use client::{GMAIL_API, GmailClient, Message, Part, TokenSource};
pub use parse::{extract_body, find_attachment, to_record};
pub use sync::{INITIAL_LIMIT, search_gmail, sync_gmail};

use crate::compose::{Address, Mime, OutgoingMessage, SendError, base64_url, build_mime};
use crate::http::Http;
use crate::provider::{Action, AttachmentData, Body, Found, MailSession, ProviderError, SyncResult, SyncStore};

pub struct GmailSession<H, T> {
    pub client: GmailClient<H, T>,
    /// The account's own address: the From of what it sends.
    pub email: String,
}

impl<H: Http, T: TokenSource> MailSession for GmailSession<H, T> {
    async fn sync(&self, store: &mut dyn SyncStore) -> Result<SyncResult, ProviderError> {
        sync_gmail(&self.client, store, INITIAL_LIMIT).await
    }

    async fn body(&self, id: &str) -> Result<Body, ProviderError> {
        Ok(extract_body(&self.client.full(id).await?))
    }

    async fn search(&self, query: &str, page: Option<&str>, limit: usize) -> Result<Found, ProviderError> {
        search_gmail(&self.client, query, page, limit).await
    }

    /// Gmail answers with the labels after the change: callers update their cache from that answer only.
    async fn act(&self, id: &str, action: Action) -> Result<Vec<String>, ProviderError> {
        let changed = match action {
            Action::Trash => self.client.trash(id).await?,
            Action::Untrash => self.client.untrash(id).await?,
            Action::Read => self.client.modify(id, &[], &["UNREAD"]).await?,
            Action::Unread => self.client.modify(id, &["UNREAD"], &[]).await?,
            Action::Star => self.client.modify(id, &["STARRED"], &[]).await?,
            Action::Unstar => self.client.modify(id, &[], &["STARRED"]).await?,
            Action::Archive => self.client.modify(id, &[], &["INBOX"]).await?,
        };
        Ok(changed.label_ids)
    }

    async fn attachment(&self, id: &str, attachment_id: &str) -> Result<AttachmentData, ProviderError> {
        let message = self.client.full(id).await?;
        let part = find_attachment(&message, attachment_id).ok_or(ProviderError::NotFound)?;
        let body = part.body.as_ref().ok_or(ProviderError::NotFound)?;
        // Small attachments come inline; larger ones behind a token that is only valid right after this fetch.
        let data = match (&body.data, &body.attachment_id) {
            (Some(data), _) => data.clone(),
            (None, Some(token)) => self.client.attachment(id, token).await?,
            (None, None) => return Err(ProviderError::NotFound),
        };
        Ok(AttachmentData {
            filename: part.filename.clone().filter(|f| !f.is_empty()).unwrap_or_else(|| "attachment".into()),
            mime_type: part.mime_type.clone(),
            data: parse::bytes_of(&data).ok_or(ProviderError::BadResponse)?,
        })
    }

    async fn send(&self, m: &OutgoingMessage) -> Result<String, SendError> {
        // Nothing has been sent yet: any failure here is a plain refusal. Getting the token first means an expired
        // sign-in fails here, not inside the send request where it could not be told apart from a dropped answer.
        self.client.ready().await.map_err(SendError::refused)?;
        let (mut thread_id, mut in_reply_to, mut references) = (None, String::new(), String::new());
        if let Some(parent) = &m.reply_to {
            let parent = self.client.threading(parent).await.map_err(SendError::refused)?;
            thread_id = Some(parent.thread_id.clone());
            in_reply_to = parse::header(&parent.payload, "Message-ID").to_string();
            references = parse::header(&parent.payload, "References").to_string();
        }
        let from = Address {
            name: String::new(),
            address: self.email.clone(),
        };
        let raw = base64_url(&build_mime(&Mime {
            from: &from,
            message: m,
            in_reply_to: &in_reply_to,
            references: &references,
        })?);
        let sent = self.client.send(&raw, thread_id.as_deref()).await.map_err(SendError::after_request)?;
        Ok(sent.id)
    }
}
