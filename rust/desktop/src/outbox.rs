//! Drafts and sending. One row per message: draft → queued → sending → sent | failed | unknown.
//! "sent" is written only with the provider's id. "failed": the provider refused it, nothing went out. "unknown": the
//! request may have reached the provider, so it is never shown as failed and never resent by itself.
use crate::db::Db;
use crate::mail::Mail;
use crate::sanitize::html_to_text;
use crate::store;
use harbor_core::api::{AccountSummary, DraftInput, OutboxItem, OutboxState, ReplyMode, SendOutcome, SendRefusal};
use harbor_core::compose::{OutgoingMessage, SendError, display_address, mailbox, parse_addresses};
use harbor_core::http::Http;
use rusqlite::{Row, named_params, params};
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex};
use tokio::sync::Mutex as AsyncMutex;

const SENT_KEPT_DAYS: i64 = 30;
const QUOTE_LIMIT: usize = 200_000;
/// What a draft may hold when it is saved (the commands check the same): a reply must start within it.
const SUBJECT_LIMIT: usize = 998;
const RECIPIENTS_LIMIT: usize = 10_000;
/// Kept in `error` while a message that may already have gone out is queued or sent again.
const MAYBE_SENT: &str = "maybe_sent";
const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/// What the outbox needs from the mail service.
pub trait Deliver: Send + Sync {
    fn accounts(&self) -> Vec<AccountSummary>;
    fn deliver(&self, account: &str, message: &OutgoingMessage) -> impl Future<Output = Result<String, SendError>> + Send;
    /// Makes sure the message's body is cached, so a reply can quote it.
    fn ensure_body(&self, account: &str, message: &str) -> impl Future<Output = ()> + Send;
}

impl<H: Http> Deliver for Mail<H> {
    fn accounts(&self) -> Vec<AccountSummary> {
        self.accounts.list().unwrap_or_default()
    }
    async fn deliver(&self, account: &str, message: &OutgoingMessage) -> Result<String, SendError> {
        self.send(account, message).await
    }
    async fn ensure_body(&self, account: &str, message: &str) {
        let _ = self.open_message(account, message).await;
    }
}

fn state_name(s: OutboxState) -> &'static str {
    match s {
        OutboxState::Draft => "draft",
        OutboxState::Queued => "queued",
        OutboxState::Sending => "sending",
        OutboxState::Sent => "sent",
        OutboxState::Failed => "failed",
        OutboxState::Unknown => "unknown",
    }
}

fn state_of(s: &str) -> OutboxState {
    match s {
        "draft" => OutboxState::Draft,
        "queued" => OutboxState::Queued,
        "sending" => OutboxState::Sending,
        "sent" => OutboxState::Sent,
        "failed" => OutboxState::Failed,
        _ => OutboxState::Unknown,
    }
}

const COLUMNS: &str =
    "id, account_id, state, to_text, cc_text, bcc_text, subject, body, reply_to, error, CAST(unixepoch(updated_at, 'subsec') * 1000 AS INTEGER) AS updated_ms";

fn item(r: &Row) -> rusqlite::Result<OutboxItem> {
    Ok(OutboxItem {
        id: r.get("id")?,
        account_id: r.get("account_id")?,
        state: state_of(&r.get::<_, String>("state")?),
        to: r.get("to_text")?,
        cc: r.get("cc_text")?,
        bcc: r.get("bcc_text")?,
        subject: r.get("subject")?,
        body: r.get("body")?,
        reply_to: r.get("reply_to")?,
        error: r.get("error")?,
        updated_at: r.get("updated_ms")?,
    })
}

fn fit(mut text: String, max: usize) -> String {
    if text.len() > max {
        let mut at = max;
        while !text.is_char_boundary(at) {
            at -= 1;
        }
        text.truncate(at);
    }
    text
}

/// "16 Nov 2026, 14:05" in this Mac's time zone: reads the same everywhere (the recipient's locale is unknown).
fn quote_date(db: &Db, ms: i64) -> String {
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let parts: String = db
        .lock()
        .query_row("SELECT strftime('%d|%m|%Y|%H:%M', ? / 1000, 'unixepoch', 'localtime')", [ms], |r| r.get(0))
        .unwrap_or_default();
    match parts.split('|').collect::<Vec<_>>()[..] {
        [day, month, year, time] => format!(
            "{} {} {year}, {time}",
            day.trim_start_matches('0'),
            MONTHS.get(month.parse::<usize>().unwrap_or(1).saturating_sub(1)).unwrap_or(&"")
        ),
        _ => String::new(),
    }
}

pub struct Outbox<D> {
    db: Db,
    pub mail: Arc<D>,
    /// An account sends one message at a time, in the order Send was pressed.
    turns: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
}

impl<D: Deliver> Outbox<D> {
    pub fn new(db: Db, mail: Arc<D>) -> Self {
        Outbox {
            db,
            mail,
            turns: Mutex::default(),
        }
    }

    /// Run once at startup. A message that was mid-send when the app quit may have gone out: "unknown". One that was
    /// only waiting its turn was never handed to the provider: "failed" (safe to send again).
    pub fn recover(&self) -> rusqlite::Result<()> {
        let db = self.db.lock();
        db.execute(
            &format!("UPDATE outbox SET state = 'unknown', error = 'interrupted', updated_at = {NOW} WHERE state = 'sending'"),
            [],
        )?;
        // One that waited for a second try may have gone out the first time.
        db.execute(
            &format!(
                "UPDATE outbox SET state = CASE WHEN error = '{MAYBE_SENT}' THEN 'unknown' ELSE 'failed' END, error = 'interrupted',
                 updated_at = {NOW} WHERE state = 'queued'"
            ),
            [],
        )?;
        db.execute(
            "DELETE FROM outbox WHERE state = 'sent' AND updated_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)",
            [format!("-{SENT_KEPT_DAYS} days")],
        )?;
        Ok(())
    }

    pub fn get(&self, id: &str) -> Option<OutboxItem> {
        self.db.lock().query_row(&format!("SELECT {COLUMNS} FROM outbox WHERE id = ?"), [id], item).ok()
    }

    /// Everything not yet confirmed sent, newest first.
    pub fn list(&self) -> rusqlite::Result<Vec<OutboxItem>> {
        let db = self.db.lock();
        let mut query = db.prepare(&format!("SELECT {COLUMNS} FROM outbox WHERE state <> 'sent' ORDER BY updated_at DESC, id"))?;
        query.query_map([], item)?.collect()
    }

    /// Creates or updates a draft. A message that is queued, sending or sent can no longer be edited (`None`).
    pub fn save(&self, input: &DraftInput) -> Option<OutboxItem> {
        let account = input.account_id.as_deref().filter(|id| self.mail.accounts().iter().any(|a| a.id == *id));
        let id = input.id.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let sql = if input.id.is_none() {
            format!(
                "INSERT INTO outbox (id, account_id, state, to_text, cc_text, bcc_text, subject, body, reply_to, created_at, updated_at)
             VALUES (:id, :account, 'draft', :to, :cc, :bcc, :subject, :body, :reply, {NOW}, {NOW})"
            )
        } else {
            format!(
                "UPDATE outbox SET account_id = :account, to_text = :to, cc_text = :cc, bcc_text = :bcc, subject = :subject, body = :body,
             reply_to = :reply, updated_at = {NOW} WHERE id = :id AND state IN ('draft', 'failed', 'unknown')"
            )
        };
        let values = named_params! {":id": id, ":account": account, ":to": input.to, ":cc": input.cc, ":bcc": input.bcc, ":subject": input.subject, ":body": input.body, ":reply": input.reply_to};
        let changed = self.db.lock().execute(&sql, values).ok()?;
        (changed > 0).then(|| self.get(&id)).flatten()
    }

    /// Deletes a draft or a failed/unknown message. Refused (`false`) while it is queued or being sent.
    pub fn delete(&self, id: &str) -> bool {
        self.db
            .lock()
            .execute("DELETE FROM outbox WHERE id = ? AND state NOT IN ('queued', 'sending')", [id])
            .is_ok_and(|n| n > 0)
    }

    fn set(&self, id: &str, state: OutboxState, error: Option<&str>, provider_id: Option<&str>) -> bool {
        let sql = format!("UPDATE outbox SET state = ?, error = ?, provider_message_id = coalesce(?, provider_message_id), updated_at = {NOW} WHERE id = ?");
        self.db.lock().execute(&sql, params![state_name(state), error, provider_id, id]).is_ok()
    }

    /// Sends a saved message. Resolves when the provider answered (or could not be reached): the item's state is
    /// `Sent` only if the provider gave an id for it. Bad input is refused before anything is queued.
    pub async fn send(&self, id: &str) -> SendOutcome {
        let draft = self.get(id).ok_or(SendRefusal::NotFound)?;
        if !draft.state.editable() {
            return Err(SendRefusal::Busy);
        }
        let account = self
            .mail
            .accounts()
            .into_iter()
            .find(|a| Some(&a.id) == draft.account_id.as_ref())
            .ok_or(SendRefusal::NoAccount)?;
        let parse = |s: &str| parse_addresses(s).ok_or(SendRefusal::BadRecipients);
        let (to, cc, bcc) = (parse(&draft.to)?, parse(&draft.cc)?, parse(&draft.bcc)?);
        if to.is_empty() && cc.is_empty() && bcc.is_empty() {
            return Err(SendRefusal::NoRecipients);
        }
        let message = OutgoingMessage {
            to,
            cc,
            bcc,
            subject: draft.subject,
            text: draft.body,
            reply_to: draft.reply_to,
        };

        // An earlier try may have been delivered: no later failure can take that back.
        let uncertain = draft.state == OutboxState::Unknown;
        // Claim it in one statement: a second Send on the same message (a double click) changes no row.
        let claimed = self
            .db
            .lock()
            .execute(
                &format!(
                    "UPDATE outbox SET state = 'queued', error = CASE WHEN state = 'unknown' THEN '{MAYBE_SENT}' END, updated_at = {NOW}
                     WHERE id = ? AND state IN ('draft', 'failed', 'unknown')"
                ),
                [id],
            )
            .map_err(|_| SendRefusal::NotFound)?;
        if claimed == 0 {
            return Err(SendRefusal::Busy);
        }
        let turn = self
            .turns
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .entry(account.id.clone())
            .or_default()
            .clone();
        let _turn = turn.lock().await;
        // On disk before the request leaves: a crash from here on reads as "unknown". If it cannot be written, the
        // message is not sent.
        if !self.set(id, OutboxState::Sending, uncertain.then_some(MAYBE_SENT), None) {
            return Err(SendRefusal::NotFound);
        }
        match self.mail.deliver(&account.id, &message).await {
            Ok(provider_id) if !provider_id.is_empty() => self.set(id, OutboxState::Sent, None, Some(&provider_id)),
            Ok(_) => self.set(id, OutboxState::Unknown, Some("bad_response"), None),
            Err(e) => self.set(
                id,
                if e.maybe_sent || uncertain {
                    OutboxState::Unknown
                } else {
                    OutboxState::Failed
                },
                Some(&e.code),
                None,
            ),
        };
        // Confirmed: the provider holds the message now, so its words do not stay on this Mac.
        let _ = self.db.lock().execute(
            "UPDATE outbox SET to_text = '', cc_text = '', bcc_text = '', subject = '', body = '' WHERE id = ? AND state = 'sent'",
            [id],
        );
        self.get(id).ok_or(SendRefusal::NotFound)
    }

    /// A new draft answering or forwarding a cached message (not saved until the person types or sends).
    pub async fn reply(&self, account_id: &str, message_id: &str, mode: ReplyMode) -> Option<DraftInput> {
        let account = self.mail.accounts().into_iter().find(|a| a.id == account_id)?;
        self.mail.ensure_body(account_id, message_id).await;
        let m = store::get_message(&self.db.lock(), account_id, message_id).ok().flatten()?;
        let s = &m.summary;
        let original: String = match (&m.body_text, &m.body_html) {
            (Some(text), _) if !text.is_empty() => text.clone(),
            (_, Some(html)) => html_to_text(html),
            _ => String::new(),
        }
        .chars()
        .take(QUOTE_LIMIT)
        .collect();
        let date = quote_date(&self.db, s.date);
        let prefix = |p: &str, already: &[&str]| {
            let lower = s.subject.trim_start().to_lowercase();
            if already.iter().any(|a| lower.starts_with(a)) {
                s.subject.clone()
            } else {
                format!("{p}: {}", s.subject)
            }
        };
        let mut draft = DraftInput {
            account_id: Some(account_id.into()),
            ..DraftInput::default()
        };
        if mode == ReplyMode::Forward {
            draft.subject = fit(prefix("Fwd", &["fwd:", "fw:"]), SUBJECT_LIMIT);
            draft.body = format!(
                "\n\n---------- Forwarded message ----------\nFrom: {}\nDate: {date}\nSubject: {}\nTo: {}\n\n{original}",
                s.from, s.subject, s.to
            );
            return Some(draft);
        }
        // The sender's name is the sender's text: only the real address decides where the answer goes.
        let (name, address) = mailbox(&s.from);
        // Answering your own sent message goes to the people you wrote to.
        draft.to = if address.eq_ignore_ascii_case(&account.email) {
            s.to.clone()
        } else {
            display_address(&name, &address)
        };
        if mode == ReplyMode::ReplyAll {
            let others = parse_addresses(&format!("{}, {}", s.to, s.cc)).unwrap_or_default();
            draft.cc = others
                .iter()
                .filter(|a| !a.address.eq_ignore_ascii_case(&account.email) && !a.address.eq_ignore_ascii_case(&mailbox(&draft.to).1))
                .map(|a| display_address(&a.name, &a.address))
                .collect::<Vec<_>>()
                .join(", ");
        }
        let quoted: Vec<String> = original.split('\n').map(|l| format!("> {l}")).collect();
        draft.subject = fit(prefix("Re", &["re:"]), SUBJECT_LIMIT);
        draft.to = fit(draft.to, RECIPIENTS_LIMIT);
        draft.cc = fit(draft.cc, RECIPIENTS_LIMIT);
        draft.body = format!("\n\nOn {date}, {} wrote:\n{}", s.from, quoted.join("\n"));
        draft.reply_to = Some(message_id.into());
        Some(draft)
    }
}
