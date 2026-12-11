//! Hostile attachment names, and the one-time copy of the old app's drafts.
#![allow(clippy::type_complexity)]
mod support;

use harbor_desktop::attachments::{safe_file_name, save_attachment};
use harbor_desktop::{db, import};
use rusqlite::Connection;
use std::path::PathBuf;

fn temp() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("harbor-files-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn hostile_names_become_plain_files_inside_the_folder() {
    let long = "é".repeat(400) + ".pdf";
    let hostile = [
        "../../etc/passwd",
        "/etc/passwd",
        "..\\..\\evil.exe",
        "a:b:c",
        "~/.ssh/authorized_keys",
        ".hidden",
        "..",
        ".",
        "",
        "   ",
        "bad\u{0}nul.txt",
        "line\r\nbreak.txt",
        "invoice\u{202e}fdp.exe",
        "<img src=x onerror=alert(1)>.pdf",
        "con|pipe?.txt",
        &long,
    ];
    let dir = temp().join("out");
    for name in hostile {
        let safe = safe_file_name(name);
        assert!(
            !safe.is_empty() && !safe.contains(['/', '\\', ':', '\u{202e}']) && !safe.starts_with('.') && !safe.chars().any(char::is_control),
            "{name:?} -> {safe:?}"
        );
        assert!(safe.len() <= 240, "{safe:?}");
        let path = save_attachment(&dir, name, b"x").unwrap();
        assert_eq!(path.parent(), Some(dir.as_path()), "{name:?}");
    }
    assert!(safe_file_name(&long).ends_with(".pdf"));
    assert_eq!(safe_file_name("Größe report.pdf"), "Größe report.pdf");
}

#[test]
fn nothing_is_overwritten_or_written_through_a_symlink() {
    let dir = temp();
    let outside = temp().join("target");
    std::fs::write(&outside, "keep").unwrap();
    std::os::unix::fs::symlink(&outside, dir.join("report.pdf")).unwrap();
    let first = save_attachment(&dir, "report.pdf", b"one").unwrap();
    let second = save_attachment(&dir, "report.pdf", b"two").unwrap();
    assert_eq!(first.file_name().unwrap(), "report (1).pdf");
    assert_eq!(second.file_name().unwrap(), "report (2).pdf");
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "keep");
}

#[test]
fn old_drafts_are_copied_once_without_accounts_and_the_old_database_is_not_changed() {
    let old = temp().join("mailpilot.db");
    {
        let source = db::open(&old).unwrap();
        source
            .execute("INSERT INTO email_accounts VALUES ('a', 'gmail', 'x', 'a@b.c', 'connected', 'r', 't', 't')", [])
            .unwrap();
        for (id, state) in [("d", "draft"), ("s", "sending"), ("q", "queued"), ("f", "failed")] {
            source
                .execute(
                    "INSERT INTO outbox VALUES (?, 'a', ?, 'to@x.y', '', '', 'Subject', 'Body', 'abc1', NULL, NULL, 't', 't')",
                    [id, state],
                )
                .unwrap();
        }
        source
            .execute(
                "INSERT INTO outbox VALUES ('done', 'a', 'sent', '', '', '', '', '', NULL, 'p', NULL, 't', 't')",
                [],
            )
            .unwrap();
    }
    let before = std::fs::read(&old).unwrap();
    let mut new = db::open(&temp().join("mailpilot.db")).unwrap();
    assert_eq!(import::copy_drafts(&mut new, &old).unwrap(), Some(4));
    let rows: Vec<(String, String, Option<String>, Option<String>, Option<String>)> = new
        .prepare("SELECT id, state, account_id, reply_to, error FROM outbox ORDER BY id")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let states: Vec<(&str, &str)> = rows.iter().map(|r| (r.0.as_str(), r.1.as_str())).collect();
    assert_eq!(states, [("d", "draft"), ("f", "failed"), ("q", "failed"), ("s", "unknown")]);
    assert!(rows.iter().all(|r| r.2.is_none() && r.3.is_none()));
    new.execute("DELETE FROM outbox", []).unwrap();
    assert_eq!(
        import::copy_drafts(&mut new, &old).unwrap(),
        None,
        "only once: a deleted draft does not come back"
    );
    assert_eq!(std::fs::read(&old).unwrap(), before);
}

#[test]
fn no_old_database_or_an_older_schema_is_not_an_error() {
    let mut new = db::open(&temp().join("mailpilot.db")).unwrap();
    assert_eq!(import::copy_drafts(&mut new, &temp().join("missing.db")).unwrap(), None);
    let v3 = temp().join("v3.db");
    Connection::open(&v3).unwrap().execute_batch("CREATE TABLE email_accounts (id TEXT)").unwrap();
    assert_eq!(import::copy_drafts(&mut new, &v3).unwrap(), None);
}
