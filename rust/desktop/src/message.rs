//! Serves sanitized message bodies at mailpilot-message://localhost/<account>/<message> into a sandboxed iframe.
//! Its own origin and CSP: no scripts, no network (remote images, fonts, CSS), inline styles allowed.
use crate::sanitize::{escape_text, html_to_text, sanitize_email_html};
use harbor_core::provider::{Body, ThreadMessage};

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

/// The most of one message that is kept: mail can be any size, and every search reads the cache.
const BODY_LIMIT: usize = 2 * 1024 * 1024;

fn cut(mut text: String, max: usize) -> String {
    if text.len() > max {
        let mut at = max;
        while !text.is_char_boundary(at) {
            at -= 1;
        }
        text.truncate(at);
    }
    text
}

fn preformatted(text: &str) -> String {
    format!("<pre style=\"white-space:pre-wrap;font:inherit\">{}</pre>", escape_text(text))
}

/// A thread as one document: every message cleaned on its own, in a box that its own styles cannot leave.
fn thread_html(thread: Vec<ThreadMessage>) -> String {
    const BOX: &str = "overflow:hidden;position:relative;contain:paint";
    let each = (BODY_LIMIT / thread.len()).max(16 * 1024);
    thread
        .into_iter()
        .map(|m| {
            let body = match m.html {
                Some(html) => sanitize_email_html(&cut(html, each)).html,
                None => preformatted(&cut(m.text.unwrap_or_default(), each)),
            };
            format!(
                "<div style=\"{BOX};border-top:1px solid;padding-top:4px\"><p><b>{}</b></p><div style=\"{BOX}\">{body}</div></div>",
                escape_text(&m.head)
            )
        })
        .collect()
}

/// What is cached for a fetched body: the cleaned HTML, and readable text so a search finds it.
pub fn cached_body(body: &mut Body) -> (Option<String>, Option<String>) {
    let thread = std::mem::take(&mut body.thread);
    let (html, text) = if thread.is_empty() {
        let html = body.html.take().map(|h| sanitize_email_html(&cut(h, BODY_LIMIT)).html);
        (html, body.text.take().map(|t| cut(t, BODY_LIMIT)))
    } else {
        (Some(thread_html(thread)), None)
    };
    let text = text.or_else(|| Some(html.as_deref().map(html_to_text).unwrap_or_default()));
    (html, text)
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
        None => (preformatted(text.unwrap_or("")), FOLLOW),
    };
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><base target=\"_blank\">\n\
         <style>body{{font:14px/1.45 -apple-system,system-ui,sans-serif;margin:20px 32px;overflow-wrap:anywhere;color-scheme:light;background:#fff;color:#111}}img{{max-width:100%;height:auto}}table{{max-width:100%!important;height:auto!important}}td,th,div{{max-width:100%}}@media (max-width:520px){{body{{margin:14px 16px}}}}{theme}</style>\n\
         </head><body>{body}</body></html>"
    )
}
