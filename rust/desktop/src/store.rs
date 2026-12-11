//! SQLite side of the mail cache. Every query is scoped by account_id: provider ids are not globally unique.
use crate::db::Db;
use harbor_core::api::{AttachmentInfo, LabelSummary, MessageQuery, MessageSummary, UnreadCount};
use harbor_core::provider::{Changes, MessageRecord, StoreError, SyncStore};
use rusqlite::{Connection, OptionalExtension, Row, named_params, params};

/// The cache behind every provider's sync, scoped to one account.
pub struct SqliteStore {
    pub db: Db,
    pub account_id: String,
}

impl SyncStore for SqliteStore {
    fn cursor(&self) -> Option<String> {
        cursor(&self.db.lock(), &self.account_id)
    }

    fn apply(&mut self, c: Changes) -> Result<(), StoreError> {
        apply(&mut self.db.lock(), &self.account_id, c).map_err(|e| StoreError(e.to_string()))
    }
}

pub fn cursor(db: &Connection, account: &str) -> Option<String> {
    db.query_row("SELECT cursor FROM sync_states WHERE account_id = ?", [account], |r| {
        r.get::<_, Option<String>>(0)
    })
    .ok()
    .flatten()
}

/// All changes and the cursor in one transaction. Upserts are idempotent by id.
fn apply(db: &mut Connection, account: &str, c: Changes) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    if c.replace {
        tx.execute("DELETE FROM email_messages WHERE account_id = ?", [account])?;
    }
    tx.execute("DELETE FROM email_folders WHERE account_id = ?", [account])?;
    for l in &c.labels {
        tx.execute(
            "INSERT OR IGNORE INTO email_folders VALUES (?, ?, ?, ?)",
            params![account, l.id, l.name, l.system],
        )?;
    }
    for m in &c.upserts {
        upsert(&tx, account, m, false)?;
    }
    for id in &c.deletes {
        delete_message(&tx, account, id)?;
    }
    if let Some(keep) = &c.keep_only {
        let keep = serde_json::to_string(keep).expect("a list of strings");
        tx.execute(
            "DELETE FROM email_messages WHERE account_id = ? AND search_only = 0 AND provider_message_id NOT IN (SELECT value FROM json_each(?))",
            params![account, keep],
        )?;
    }
    tx.execute(
        "INSERT INTO sync_states (account_id, cursor, last_sync_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT (account_id) DO UPDATE SET cursor = excluded.cursor, last_sync_at = excluded.last_sync_at",
        params![account, c.cursor],
    )?;
    tx.commit()
}

fn upsert(db: &Connection, account: &str, m: &MessageRecord, found: bool) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO email_messages (account_id, provider_message_id, provider_thread_id, from_header, to_header, cc_header,
           subject, snippet, received_at, unread, starred, search_only)
         VALUES (:a, :id, :thread, :from, :to, :cc, :subject, :snippet, :date, :unread, :starred, :found)
         ON CONFLICT (account_id, provider_message_id) DO UPDATE SET
           provider_thread_id = excluded.provider_thread_id, to_header = excluded.to_header,
           -- Once the body was read, its latest writer stays (see set_sender) until something newer arrives.
           from_header = CASE WHEN excluded.received_at <= email_messages.received_at
             AND coalesce(email_messages.body_html, email_messages.body_text) IS NOT NULL
             THEN email_messages.from_header ELSE excluded.from_header END,
           cc_header = excluded.cc_header, subject = excluded.subject, snippet = excluded.snippet,
           received_at = excluded.received_at, unread = excluded.unread, starred = excluded.starred,
           -- Once a sync lists it, a search match is an ordinary message; a later search does not change that back.
           search_only = min(email_messages.search_only, excluded.search_only),
           -- A thread that got a newer message (OpenInbox) has a stale cached body: drop it so it is read again.
           body_html = CASE WHEN excluded.received_at > email_messages.received_at THEN NULL ELSE email_messages.body_html END,
           body_text = CASE WHEN excluded.received_at > email_messages.received_at THEN NULL ELSE email_messages.body_text END,
           attachment_count = CASE WHEN excluded.received_at > email_messages.received_at THEN NULL ELSE email_messages.attachment_count END",
        named_params! {":a": account, ":id": m.id, ":thread": m.thread_id, ":from": m.from, ":to": m.to, ":cc": m.cc,
        ":subject": m.subject, ":snippet": m.snippet, ":date": m.date, ":unread": m.unread, ":starred": m.starred, ":found": found},
    )?;
    set_labels(db, account, &m.id, &m.label_ids)
}

/// The provider's search matches: stored so they can be opened and acted on, without joining any list.
pub fn add_found(db: &mut Connection, account: &str, found: &[MessageRecord]) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    for m in found {
        upsert(&tx, account, m, true)?;
    }
    tx.commit()
}

fn set_labels(db: &Connection, account: &str, id: &str, labels: &[String]) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM message_folder_memberships WHERE account_id = ? AND provider_message_id = ?",
        params![account, id],
    )?;
    for l in labels {
        db.execute(
            "INSERT OR IGNORE INTO message_folder_memberships (account_id, provider_message_id, provider_folder_id) VALUES (?, ?, ?)",
            params![account, id, l],
        )?;
    }
    Ok(())
}

/// Sidebar labels: the useful system ones first, then the user's own.
const SYSTEM_ORDER: [&str; 8] = ["INBOX", "STARRED", "IMPORTANT", "SENT", "ARCHIVE", "DRAFT", "SPAM", "TRASH"];

pub fn list_labels(db: &Connection, account: &str) -> rusqlite::Result<Vec<LabelSummary>> {
    let rows: Vec<(String, String, bool)> = db
        .prepare("SELECT provider_folder_id, name, is_system FROM email_folders WHERE account_id = ?")?
        .query_map([account], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<Result<_, _>>()?;
    let system = SYSTEM_ORDER.iter().flat_map(|id| rows.iter().filter(move |r| r.0 == *id));
    let mut user: Vec<_> = rows.iter().filter(|r| !r.2).collect();
    user.sort_by_key(|r| r.1.to_lowercase());
    Ok(system
        .chain(user)
        .map(|(id, name, is_system)| {
            let mut chars = name.chars();
            let name = match chars.next() {
                Some(first) if *is_system => first.to_uppercase().chain(chars.flat_map(char::to_lowercase)).collect(),
                _ => name.clone(),
            };
            LabelSummary { id: id.clone(), name }
        })
        .collect())
}

fn summary(r: &Row) -> rusqlite::Result<MessageSummary> {
    Ok(MessageSummary {
        account_id: r.get("account_id")?,
        id: r.get("provider_message_id")?,
        from: r.get("from_header")?,
        to: r.get("to_header")?,
        cc: r.get("cc_header")?,
        subject: r.get("subject")?,
        snippet: r.get("snippet")?,
        date: r.get("received_at")?,
        unread: r.get("unread")?,
        starred: r.get("starred")?,
    })
}

pub const LIST_LIMIT: i64 = 300;

/// One account or, with `account_id: None`, all accounts merged. Ties are broken by account and id so the order never
/// shuffles between reloads.
pub fn query_messages(db: &Connection, q: &MessageQuery) -> rusqlite::Result<Vec<MessageSummary>> {
    db.prepare(
        "SELECT m.* FROM email_messages m
         JOIN message_folder_memberships f ON f.account_id = m.account_id AND f.provider_message_id = m.provider_message_id
         WHERE (:account IS NULL OR m.account_id = :account) AND f.provider_folder_id = :label
           AND (:unread = 0 OR m.unread = 1) AND (:starred = 0 OR m.starred = 1) AND m.search_only = 0
           -- Same rule as visible_in(): Trash and Spam hide a message from every other label.
           AND (f.provider_folder_id IN ('TRASH', 'SPAM') OR NOT EXISTS (
             SELECT 1 FROM message_folder_memberships h
             WHERE h.account_id = m.account_id AND h.provider_message_id = m.provider_message_id AND h.provider_folder_id IN ('TRASH', 'SPAM')))
         ORDER BY m.received_at DESC, m.account_id, m.provider_message_id LIMIT :limit",
    )?
    .query_map(
        named_params! {":account": q.account_id, ":label": q.label_id, ":unread": q.unread_only, ":starred": q.starred_only, ":limit": LIST_LIMIT},
        summary,
    )?
    .collect()
}

pub struct Cached {
    pub summary: MessageSummary,
    pub labels: Vec<String>,
    /// Sanitized.
    pub body_html: Option<String>,
    pub body_text: Option<String>,
    pub attachment_count: Option<i64>,
    pub attachments: Vec<AttachmentInfo>,
}

pub fn get_message(db: &Connection, account: &str, id: &str) -> rusqlite::Result<Option<Cached>> {
    let found = db
        .query_row(
            "SELECT * FROM email_messages WHERE account_id = ? AND provider_message_id = ?",
            params![account, id],
            |r| {
                Ok((
                    summary(r)?,
                    r.get::<_, Option<String>>("body_html")?,
                    r.get::<_, Option<String>>("body_text")?,
                    r.get::<_, Option<i64>>("attachment_count")?,
                ))
            },
        )
        .optional()?;
    let Some((summary, body_html, body_text, attachment_count)) = found else {
        return Ok(None);
    };
    let labels = db
        .prepare("SELECT provider_folder_id FROM message_folder_memberships WHERE account_id = ? AND provider_message_id = ? ORDER BY 1")?
        .query_map(params![account, id], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    let attachments = db
        .prepare("SELECT attachment_id, filename, mime_type, size FROM message_attachments WHERE account_id = ? AND provider_message_id = ? ORDER BY rowid")?
        .query_map(params![account, id], |r| {
            Ok(AttachmentInfo {
                id: r.get(0)?,
                filename: r.get(1)?,
                mime_type: r.get(2)?,
                size: r.get::<_, i64>(3)?.max(0) as u64,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(Some(Cached {
        summary,
        labels,
        body_html,
        body_text,
        attachment_count,
        attachments,
    }))
}

pub const SEARCH_LIMIT: usize = 200;

/// Saved mail holding every word of `query` in its people, subject, preview or text, newest first, Trash and Spam left
/// out. Filtered in Rust, so letter case also folds outside ASCII.
/// ponytail: reads every saved row per search; an FTS5 index if the cache ever grows large enough to feel it.
pub fn search_saved(db: &Connection, query: &str) -> rusqlite::Result<Vec<MessageSummary>> {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let mut statement = db.prepare(
        "SELECT m.* FROM email_messages m
         WHERE NOT EXISTS (
           SELECT 1 FROM message_folder_memberships h
           WHERE h.account_id = m.account_id AND h.provider_message_id = m.provider_message_id AND h.provider_folder_id IN ('TRASH', 'SPAM'))
         ORDER BY m.received_at DESC, m.account_id, m.provider_message_id",
    )?;
    let mut rows = statement.query([])?;
    let mut hits = Vec::new();
    while hits.len() < SEARCH_LIMIT
        && let Some(r) = rows.next()?
    {
        let m = summary(r)?;
        let text: Option<String> = r.get("body_text")?;
        let all = [&m.from, &m.to, &m.cc, &m.subject, &m.snippet, text.as_ref().unwrap_or(&String::new())]
            .map(String::as_str)
            .join("\n")
            .to_lowercase();
        if words.iter().all(|w| all.contains(w)) {
            hits.push(m);
        }
    }
    Ok(hits)
}

/// Forgets every saved message and sync position. Accounts, drafts, outbox and preferences are not touched.
pub fn clear_cache(db: &mut Connection) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    tx.execute_batch("DELETE FROM email_messages; DELETE FROM email_folders; DELETE FROM sync_states;")?;
    tx.commit()
}

/// Unread messages in each account's Inbox (same Trash/Spam rule as the lists).
pub fn unread_counts(db: &Connection) -> rusqlite::Result<Vec<UnreadCount>> {
    db.prepare(
        "SELECT m.account_id, count(*) FROM email_messages m
         JOIN message_folder_memberships f
           ON f.account_id = m.account_id AND f.provider_message_id = m.provider_message_id AND f.provider_folder_id = 'INBOX'
         WHERE m.unread = 1 AND m.search_only = 0 AND NOT EXISTS (
           SELECT 1 FROM message_folder_memberships h
           WHERE h.account_id = m.account_id AND h.provider_message_id = m.provider_message_id AND h.provider_folder_id IN ('TRASH', 'SPAM'))
         GROUP BY m.account_id",
    )?
    .query_map([], |r| {
        Ok(UnreadCount {
            account_id: r.get(0)?,
            unread: r.get(1)?,
        })
    })?
    .collect()
}

/// The labels the provider reported after a change: flags and memberships in one transaction. `false` (and nothing
/// written) when the cached message is gone, e.g. a sync removed it while the request was in flight.
pub fn apply_labels(db: &mut Connection, account: &str, id: &str, labels: &[String]) -> rusqlite::Result<bool> {
    let tx = db.transaction()?;
    let has = |l: &str| labels.iter().any(|x| x == l);
    let changed = tx.execute(
        "UPDATE email_messages SET unread = ?, starred = ? WHERE account_id = ? AND provider_message_id = ?",
        params![has("UNREAD"), has("STARRED"), account, id],
    )?;
    if changed == 0 {
        return Ok(false);
    }
    set_labels(&tx, account, id, labels)?;
    tx.commit()?;
    Ok(true)
}

pub fn delete_message(db: &Connection, account: &str, id: &str) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM email_messages WHERE account_id = ? AND provider_message_id = ?",
        params![account, id],
    )
    .map(drop)
}

/// Who a thread is from, once its body told.
pub fn set_sender(db: &Connection, account: &str, id: &str, from: &str) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE email_messages SET from_header = ? WHERE account_id = ? AND provider_message_id = ?",
        params![from, account, id],
    )
    .map(drop)
}

/// `html` must already be sanitized. File names are the sender's (untrusted): only ever shown as text.
pub fn save_body(db: &mut Connection, account: &str, id: &str, html: Option<&str>, text: Option<&str>, attachments: &[AttachmentInfo]) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    let changed = tx.execute(
        "UPDATE email_messages SET body_html = ?, body_text = ?, attachment_count = ? WHERE account_id = ? AND provider_message_id = ?",
        params![html, text, attachments.len() as i64, account, id],
    )?;
    if changed == 0 {
        return Ok(()); // the message was removed meanwhile
    }
    tx.execute(
        "DELETE FROM message_attachments WHERE account_id = ? AND provider_message_id = ?",
        params![account, id],
    )?;
    let short = |s: &str, max: usize| s.chars().take(max).collect::<String>();
    for a in attachments {
        tx.execute(
            "INSERT OR IGNORE INTO message_attachments VALUES (?, ?, ?, ?, ?, ?)",
            params![account, id, a.id, short(&a.filename, 500), short(&a.mime_type, 200), a.size as i64],
        )?;
    }
    tx.commit()
}
