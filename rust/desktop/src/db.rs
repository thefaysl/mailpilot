//! SQLite: append-only migrations. Up to v4 they are the Electron app's.
use rusqlite::Connection;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

/// The one connection, shared by the services. Never held across an `await`.
#[derive(Clone)]
pub struct Db(Arc<Mutex<Connection>>);

impl Db {
    pub fn new(connection: Connection) -> Self {
        Db(Arc::new(Mutex::new(connection)))
    }

    pub fn lock(&self) -> MutexGuard<'_, Connection> {
        // A panic while holding the lock leaves SQLite itself consistent (transactions roll back).
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Append only. Never edit a shipped migration; add a new one.
const MIGRATIONS: &[&str] = &[
    include_str!("sql/1.sql"),
    include_str!("sql/2.sql"),
    include_str!("sql/3.sql"),
    include_str!("sql/4.sql"),
    include_str!("sql/5.sql"),
];

pub fn schema_version(db: &Connection) -> rusqlite::Result<i64> {
    db.pragma_query_value(None, "user_version", |r| r.get(0))
}

/// Applies pending migrations in order, each in one transaction with its version bump. Data is never reset.
fn migrate(db: &mut Connection, migrations: &[&str]) -> Result<(), String> {
    let current = schema_version(db).map_err(|e| e.to_string())?;
    if current > migrations.len() as i64 {
        return Err(format!("database schema v{current} is newer than this app (v{})", migrations.len()));
    }
    for (i, sql) in migrations.iter().enumerate().skip(current as usize) {
        let run = |db: &mut Connection| {
            let tx = db.transaction()?;
            tx.execute_batch(sql)?;
            tx.pragma_update(None, "user_version", i as i64 + 1)?;
            tx.commit()
        };
        run(db).map_err(|e| format!("migration {} failed: {e}", i + 1))?;
    }
    Ok(())
}

pub fn open(file: &Path) -> Result<Connection, String> {
    let mut db = Connection::open(file).map_err(|e| e.to_string())?;
    // secure_delete: removed mail is overwritten, not left readable in free pages.
    db.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;")
        .map_err(|e| e.to_string())?;
    migrate(&mut db, MIGRATIONS)?;
    // Search matches are kept for one run only, so they cannot pile up.
    db.execute("DELETE FROM email_messages WHERE search_only = 1", []).map_err(|e| e.to_string())?;
    Ok(db)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory() -> Connection {
        Connection::open_in_memory().unwrap()
    }

    #[test]
    fn a_new_database_reaches_schema_5_and_keeps_data_on_reopen() {
        let mut db = memory();
        migrate(&mut db, MIGRATIONS).unwrap();
        assert_eq!(schema_version(&db).unwrap(), 5);
        db.execute("INSERT INTO local_preferences VALUES ('k', '1', 'now')", []).unwrap();
        migrate(&mut db, MIGRATIONS).unwrap();
        assert_eq!(db.query_row("SELECT count(*) FROM local_preferences", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    }

    #[test]
    fn a_failing_migration_rolls_back_and_changes_nothing() {
        let mut db = memory();
        migrate(&mut db, MIGRATIONS).unwrap();
        let mut broken = MIGRATIONS.to_vec();
        broken.push("CREATE TABLE half (x); nonsense;");
        assert!(migrate(&mut db, &broken).unwrap_err().contains("migration 6"));
        assert_eq!(schema_version(&db).unwrap(), 5);
        assert!(db.prepare("SELECT * FROM half").is_err());
    }

    #[test]
    fn search_matches_kept_from_the_last_run_are_dropped_on_open() {
        let file = std::env::temp_dir().join(format!("harbor-db-{}.db", uuid::Uuid::new_v4()));
        let db = open(&file).unwrap();
        db.execute_batch(
            "INSERT INTO email_accounts VALUES ('a', 'gmail', 'x', 'a@b.c', 'connected', 'r', 't', 't');
             INSERT INTO email_messages (account_id, provider_message_id, provider_thread_id, from_header, to_header, cc_header, subject, snippet, received_at, unread, starred, search_only)
             VALUES ('a', 'synced', 't', '', '', '', '', '', 1, 0, 0, 0), ('a', 'found', 't', '', '', '', '', '', 1, 0, 0, 1);",
        )
        .unwrap();
        drop(db);
        let db = open(&file).unwrap();
        let left: String = db
            .query_row("SELECT group_concat(provider_message_id) FROM email_messages", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, "synced");
        drop(db);
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn deleted_mail_does_not_stay_readable_in_the_file() {
        let file = std::env::temp_dir().join(format!("harbor-db-{}.db", uuid::Uuid::new_v4()));
        let db = open(&file).unwrap();
        assert_eq!(db.pragma_query_value::<i64, _>(None, "secure_delete", |r| r.get(0)).unwrap(), 1);
        drop(db);
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn a_newer_database_is_refused() {
        let mut db = memory();
        db.pragma_update(None, "user_version", 99).unwrap();
        assert!(migrate(&mut db, MIGRATIONS).unwrap_err().contains("newer"));
    }

    #[test]
    fn sent_without_a_provider_id_is_refused_by_the_database() {
        let mut db = memory();
        migrate(&mut db, MIGRATIONS).unwrap();
        let insert = "INSERT INTO outbox VALUES ('1', NULL, 'sent', '', '', '', '', '', NULL, NULL, NULL, 'now', 'now')";
        assert!(db.execute(insert, []).unwrap_err().to_string().contains("CHECK"));
    }
}
