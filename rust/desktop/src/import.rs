//! One-time copy of unsent drafts from the Electron app's database, which is only read. Accounts are not copied (their
//! sign-ins cannot be), so a copied draft has no account and no reply link until the person picks a From account.
use rusqlite::{Connection, OpenFlags, params};
use std::path::Path;

const MARKER: &str = "electron_drafts_copied";

/// `Ok(None)`: nothing to do (already copied, or no old database). `Ok(Some(n))`: copied `n` drafts.
pub fn copy_drafts(db: &mut Connection, old: &Path) -> rusqlite::Result<Option<usize>> {
    let done: bool = db.query_row("SELECT EXISTS (SELECT 1 FROM local_preferences WHERE key = ?)", [MARKER], |r| r.get(0))?;
    if done || !old.is_file() {
        return Ok(None);
    }
    let source = Connection::open_with_flags(old, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let has_outbox: bool = source.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'outbox')",
        [],
        |r| r.get(0),
    )?;
    if !has_outbox {
        return Ok(None); // an older schema: look again next time
    }
    type Draft = (String, String, String, String, String, String, String, Option<String>, String, String);
    let rows: Vec<Draft> = source
        .prepare("SELECT id, state, to_text, cc_text, bcc_text, subject, body, error, created_at, updated_at FROM outbox WHERE state <> 'sent'")?
        .query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
                r.get(9)?,
            ))
        })?
        .collect::<Result<_, _>>()?;
    let tx = db.transaction()?;
    let mut copied = 0;
    for (id, state, to, cc, bcc, subject, body, error, created, updated) in rows {
        // The same rule as recovery: mid-send may have gone out; waiting its turn never left.
        let (state, error) = match state.as_str() {
            "sending" => ("unknown".to_string(), Some("interrupted".to_string())),
            "queued" => ("failed".to_string(), Some("interrupted".to_string())),
            _ => (state, error),
        };
        copied += tx.execute(
            "INSERT OR IGNORE INTO outbox (id, account_id, state, to_text, cc_text, bcc_text, subject, body, reply_to, provider_message_id, error, created_at, updated_at)
             VALUES (?, NULL, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)",
            params![id, state, to, cc, bcc, subject, body, error, created, updated],
        )?;
    }
    tx.execute(
        "INSERT INTO local_preferences VALUES (?, 'true', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
        [MARKER],
    )?;
    tx.commit()?;
    Ok(Some(copied))
}
