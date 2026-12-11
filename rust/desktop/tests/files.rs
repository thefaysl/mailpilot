//! Hostile attachment names, and the one-time copy of the old app's drafts.
#![allow(clippy::type_complexity)]
mod support;

use harbor_desktop::attachments::{safe_file_name, save_attachment};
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
fn a_saved_file_carries_the_mark_that_makes_macos_check_it() {
    let path = save_attachment(&temp(), "tool.zip", b"x").unwrap();
    let mark = std::process::Command::new("/usr/bin/xattr")
        .args(["-p", "com.apple.quarantine"])
        .arg(&path)
        .output()
        .unwrap();
    assert!(mark.status.success(), "no quarantine mark");
    assert!(String::from_utf8_lossy(&mark.stdout).contains(";Harbor Mail;"));
}
