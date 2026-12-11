//! Saving an attachment, only when asked. The file name comes from the sender, so it is hostile input: it must never
//! choose the folder, overwrite a file or hide what it is. Nothing here opens or runs the file.
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
#[cfg(target_os = "macos")]
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_NAME: usize = 120;

fn hidden_direction(c: char) -> bool {
    c.is_control() || matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// A name as it may be shown: no characters that turn the reading order around, so its end is its real type.
pub fn visible_name(name: &str) -> String {
    name.chars().filter(|c| !hidden_direction(*c)).collect()
}

/// macOS checks a marked file before it opens it (Gatekeeper). Without the mark it does not ask.
#[cfg(target_os = "macos")]
fn quarantine(file: &File) -> io::Result<()> {
    let at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let mark = format!("0081;{at:x};Harbor Mail;");
    // SAFETY: an open descriptor, a nul-terminated name, and a buffer that is passed with its own length.
    let done = unsafe { libc::fsetxattr(file.as_raw_fd(), c"com.apple.quarantine".as_ptr(), mark.as_ptr().cast(), mark.len(), 0, 0) };
    if done == 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
}

#[cfg(not(target_os = "macos"))]
fn quarantine(_file: &File) -> io::Result<()> {
    Ok(())
}

/// A plain file name: no folders, no control or text-direction characters, no leading dot, never empty.
pub fn safe_file_name(name: &str) -> String {
    // Path separators (also the ones macOS shows as "/" or ":").
    let last = name.rsplit(['/', '\\', ':']).next().unwrap_or("");
    let visible: String = last
        .chars()
        .filter(|c| !hidden_direction(*c))
        .map(|c| if "<>\"|?*".contains(c) { '_' } else { c })
        .collect();
    let spaced = visible.split_whitespace().collect::<Vec<_>>().join(" ");
    let base = spaced.trim_start_matches(['.', ' ']).trim_end_matches(['.', ' ']);
    if base.is_empty() {
        return "attachment".into();
    }
    // The file system limit is 255 bytes; leave room for " (999)".
    if base.chars().count() <= MAX_NAME && base.len() <= 240 {
        return base.to_string();
    }
    let extension = base
        .rfind('.')
        .filter(|i| *i > 0 && base[*i..].chars().count() <= 16)
        .map_or("", |i| &base[i..]);
    let mut stem = String::new();
    for c in base.chars().take(MAX_NAME - extension.chars().count()) {
        if stem.len() + c.len_utf8() + extension.len() > 240 {
            break;
        }
        stem.push(c);
    }
    stem + extension
}

/// Writes the bytes into `dir` under a safe, unused name and returns the path. The file is created exclusively, so an
/// existing file or a planted symlink is never written through.
pub fn save_attachment(dir: &Path, name: &str, data: &[u8]) -> io::Result<PathBuf> {
    fs::create_dir_all(dir)?;
    let safe = safe_file_name(name);
    let (stem, extension) = match safe.rfind('.').filter(|i| *i > 0) {
        Some(i) => safe.split_at(i),
        None => (safe.as_str(), ""),
    };
    for n in 0..1000 {
        let file = if n == 0 { safe.clone() } else { format!("{stem} ({n}){extension}") };
        let path = dir.join(&file);
        // Belt and braces: whatever safe_file_name returned, the result must sit directly inside the folder.
        if path.parent() != Some(dir) {
            return Err(io::Error::other("unsafe attachment path"));
        }
        match OpenOptions::new().write(true).create_new(true).mode(0o600).open(&path) {
            Ok(mut file) => {
                // Marked while still empty; a file that cannot be marked or written is not left behind.
                if let Err(e) = quarantine(&file).and_then(|()| file.write_all(data)) {
                    let _ = fs::remove_file(&path);
                    return Err(e);
                }
                return Ok(path);
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::other("too many files with this name"))
}

/// Where saved attachments go.
pub fn folder(downloads: &Path) -> PathBuf {
    downloads.join("Harbor Mail")
}
