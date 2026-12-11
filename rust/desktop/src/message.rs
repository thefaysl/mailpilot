//! Serves sanitized message bodies at mailpilot-message://localhost/<account>/<message> into a sandboxed iframe.
//! Its own origin and CSP: no scripts, no network (remote images, fonts, CSS), inline styles allowed.
use crate::sanitize::escape_text;

pub const SCHEME: &str = "mailpilot-message";

pub const CSP: &str = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

pub fn url(account_id: &str, message_id: &str) -> String {
    format!("{SCHEME}://localhost/{account_id}/{message_id}")
}

pub fn is_account_id(id: &str) -> bool {
    id.len() == 36 && uuid::Uuid::try_parse(id).is_ok()
}

/// Gmail ids are hex; OpenInbox ids are decimal.
pub fn is_message_id(id: &str) -> bool {
    (1..=32).contains(&id.len()) && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// `(account, message)` from a request URI, or `None` for anything unexpected.
pub fn parse(uri: &str) -> Option<(String, String)> {
    let url = url::Url::parse(uri).ok()?;
    if url.scheme() != SCHEME || url.host_str() != Some("localhost") || url.query().is_some() {
        return None;
    }
    let (account, message) = url.path().strip_prefix('/')?.split_once('/')?;
    (is_account_id(account) && is_message_id(message)).then(|| (account.to_string(), message.to_string()))
}

/// Whether the sender chose colours or a layout. Dark text on a dark ground must never come of guessing wrong, so
/// anything that could set a colour counts.
fn is_designed(html: &str) -> bool {
    let html = html.to_ascii_lowercase();
    ["color", "background", "<table", "<font"].iter().any(|mark| html.contains(mark))
}

/// `html` must already be sanitized. Links open in the system browser (see the new-window handler).
pub fn document(html: Option<&str>, text: Option<&str>) -> String {
    // A sender's own design is made for white. Plain text, and HTML without colours or tables, follow the app: their
    // ground is transparent, so the reader's chosen background and shade show through.
    const FOLLOW: &str =
        "body{background:transparent}@media (prefers-color-scheme:dark){:root{color-scheme:dark}body{color-scheme:dark;color:#ececee}a{color:#7fd6ce}}";
    let (body, theme) = match html {
        Some(html) => (html.to_string(), if is_designed(html) { "" } else { FOLLOW }),
        None => (
            format!("<pre style=\"white-space:pre-wrap;font:inherit\">{}</pre>", escape_text(text.unwrap_or(""))),
            FOLLOW,
        ),
    };
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><base target=\"_blank\">\n\
         <style>body{{font:14px/1.45 -apple-system,system-ui,sans-serif;margin:20px 32px;overflow-wrap:anywhere;color-scheme:light;background:#fff;color:#111}}img{{max-width:100%;height:auto}}table{{max-width:100%!important;height:auto!important}}td,th,div{{max-width:100%}}@media (max-width:520px){{body{{margin:14px 16px}}}}{theme}</style>\n\
         </head><body>{body}</body></html>"
    )
}
