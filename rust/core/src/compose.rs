//! Outgoing mail: recipients, the RFC 5322 text Gmail is given, and how a send can end. Everything a person types and
//! every header copied from a received message is hostile: nothing here can add a header line (CR/LF) to a message.
use crate::provider::ProviderError;
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Address {
    /// Display name; may be empty.
    pub name: String,
    pub address: String,
}

/// What a session is asked to send. The From address is the session's own account.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct OutgoingMessage {
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub bcc: Vec<Address>,
    pub subject: String,
    pub text: String,
    /// The list item (Gmail message id or OpenInbox thread id) this answers, so the provider threads the reply.
    pub reply_to: Option<String>,
}

/// A send that did not end in "sent". `maybe_sent: false`: the provider refused, nothing went out, sending again is
/// safe. `maybe_sent: true`: the request may have reached the provider, so the app says "unknown", never "failed".
#[derive(Clone, Debug, PartialEq)]
pub struct SendError {
    pub code: String,
    pub maybe_sent: bool,
}

impl SendError {
    pub fn refused(code: impl ToString) -> Self {
        SendError {
            code: code.to_string(),
            maybe_sent: false,
        }
    }

    pub fn unconfirmed(code: impl ToString) -> Self {
        SendError {
            code: code.to_string(),
            maybe_sent: true,
        }
    }

    /// After the send request left: only a refusal proves that nothing went out.
    pub fn after_request(e: ProviderError) -> Self {
        SendError {
            code: e.to_string(),
            maybe_sent: !e.refused(),
        }
    }
}

/// A strict ASCII addr-spec with a dotted domain. No quoted local parts, comments, IP literals or non-ASCII.
pub fn is_address(s: &str) -> bool {
    let Some((local, domain)) = s.split_once('@') else { return false };
    s.len() <= 254
        && !local.is_empty()
        && local.bytes().all(|b| b.is_ascii_alphanumeric() || b".!#$%&'*+/=?^_`{|}~-".contains(&b))
        && domain.contains('.')
        && domain.split('.').all(|label| {
            (1..=63).contains(&label.len()) && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') && !label.starts_with('-') && !label.ends_with('-')
        })
}

/// A display name without its surrounding quotes and escapes.
fn unquote(name: &str) -> String {
    let Some(inner) = name.strip_prefix('"').and_then(|n| n.strip_suffix('"')) else {
        return name.to_string();
    };
    let mut out = String::new();
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        out.extend(if c == '\\' { chars.next() } else { Some(c) });
    }
    out.trim().to_string()
}

/// A From header as its display name and its real address: the last `<…>` outside quotes, so a name that holds an
/// address or a comma stays a name.
pub fn mailbox(header: &str) -> (String, String) {
    let (mut quoted, mut escaped, mut open) = (false, false, None);
    for (i, c) in header.char_indices() {
        match c {
            _ if escaped => escaped = false,
            '\\' if quoted => escaped = true,
            '"' => quoted = !quoted,
            '<' if !quoted => open = Some(i),
            _ => {}
        }
    }
    // A quote that never closes hides nothing: the last `<` is then the address.
    match open.or_else(|| quoted.then(|| header.rfind('<')).flatten()) {
        Some(i) => (unquote(header[..i].trim()), header[i + 1..].trim().trim_end_matches('>').trim().to_string()),
        None => (String::new(), header.trim().to_string()),
    }
}

/// `Name <a@b.c>` for the To and Cc fields, quoted when the name could be read as more than a name. Nothing is encoded:
/// this is the text a person sees, and `parse_addresses` reads it back as the same one address.
pub fn display_address(name: &str, address: &str) -> String {
    let name: String = one_line(name).chars().take(200).collect();
    if name.is_empty() {
        return address.to_string();
    }
    if name.chars().all(|c| c.is_alphanumeric() || " !#$%&'*+/=?^_`{|}~-.".contains(c)) {
        format!("{name} <{address}>")
    } else {
        format!("\"{}\" <{address}>", name.replace('\\', "\\\\").replace('"', "\\\""))
    }
}

/// Parses what a person types in To/Cc/Bcc: `a@b.c, Ann Lee <ann@b.c>; "Lee, Ann" <ann@b.c>`. `None` when any entry
/// is not a valid address: nothing is ever sent to a guessed one.
pub fn parse_addresses(input: &str) -> Option<Vec<Address>> {
    let mut parts = vec![String::new()];
    let (mut quoted, mut angle, mut escaped) = (false, false, false);
    for ch in input.chars() {
        match ch {
            _ if escaped => escaped = false,
            '\\' if quoted => escaped = true,
            '"' => quoted = !quoted,
            '<' if !quoted => angle = true,
            '>' if !quoted => angle = false,
            _ => {}
        }
        if !quoted && !angle && matches!(ch, ',' | ';' | '\n') {
            parts.push(String::new());
        } else {
            parts.last_mut().expect("never empty").push(ch);
        }
    }
    let mut out: Vec<Address> = Vec::new();
    for raw in &parts {
        let p = raw.trim();
        if p.is_empty() {
            continue;
        }
        let (name, address) = match p.strip_suffix('>').and_then(|head| head.rsplit_once('<')) {
            Some((name, address)) if !address.contains('>') => (name.trim(), address.trim()),
            _ => ("", p),
        };
        let name = unquote(name);
        if !is_address(address) || name.chars().any(char::is_control) || name.chars().count() > 200 {
            return None;
        }
        if !out.iter().any(|a| a.address.eq_ignore_ascii_case(address)) {
            out.push(Address {
                name: name.clone(),
                address: address.to_string(),
            });
        }
    }
    Some(out)
}

/// base64url without padding, as the Gmail API wants `raw`.
pub fn base64_url(s: &str) -> String {
    URL_SAFE_NO_PAD.encode(s)
}

/// Every control character (CR and LF included) becomes a space: the text cannot start a new header.
pub fn one_line(s: &str) -> String {
    s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect::<String>().trim().to_string()
}

fn printable_ascii(s: &str) -> bool {
    s.bytes().all(|b| (b' '..=b'~').contains(&b))
}

/// RFC 2047 encoded-words (UTF-8, base64), each at most 75 characters, never splitting a character.
fn encoded_words(s: &str) -> String {
    let mut words = Vec::new();
    let mut chunk = String::new();
    for ch in s.chars() {
        if chunk.len() + ch.len_utf8() > 45 {
            words.push(std::mem::take(&mut chunk));
        }
        chunk.push(ch);
    }
    if !chunk.is_empty() {
        words.push(chunk);
    }
    words
        .iter()
        .map(|w| format!("=?UTF-8?B?{}?=", STANDARD.encode(w)))
        .collect::<Vec<_>>()
        .join("\r\n ")
}

pub fn format_address(a: &Address) -> String {
    let name = one_line(&a.name);
    if name.is_empty() {
        return a.address.clone();
    }
    if !printable_ascii(&name) {
        return format!("{} <{}>", encoded_words(&name), a.address);
    }
    let plain = name.bytes().all(|b| b.is_ascii_alphanumeric() || b" !#$%&'*+/=?^_`{|}~-".contains(&b));
    let name = if plain {
        name
    } else {
        format!("\"{}\"", name.replace('\\', "\\\\").replace('"', "\\\""))
    };
    format!("{name} <{}>", a.address)
}

/// Only well-formed `<id>` tokens survive: these come from a received message's headers (untrusted).
pub fn message_ids(header: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut start = None;
    for (i, c) in header.char_indices() {
        match c {
            '<' => start = Some(i),
            '>' => {
                if let Some(s) = start.take() {
                    let id = &header[s..=i];
                    if id.len() > 2 && id.len() <= 998 && printable_ascii(id) {
                        out.push(id.to_string());
                    }
                }
            }
            c if c.is_whitespace() || c.is_control() => start = None,
            _ => {}
        }
    }
    out
}

pub struct Mime<'a> {
    pub from: &'a Address,
    pub message: &'a OutgoingMessage,
    /// Message-ID of the message being answered, and its References, exactly as its headers gave them.
    pub in_reply_to: &'a str,
    pub references: &'a str,
}

/// A text/plain UTF-8 message, base64 body, CRLF line ends. The provider adds Date and Message-ID.
pub fn build_mime(m: &Mime) -> Result<String, SendError> {
    let msg = m.message;
    let everyone = std::iter::once(m.from).chain(&msg.to).chain(&msg.cc).chain(&msg.bcc);
    if !everyone.into_iter().all(|a| is_address(&a.address)) {
        return Err(SendError::refused("bad_address"));
    }
    let list = |a: &[Address]| a.iter().map(format_address).collect::<Vec<_>>().join(",\r\n ");
    let mut headers = vec![format!("From: {}", format_address(m.from))];
    for (name, addresses) in [("To", &msg.to), ("Cc", &msg.cc), ("Bcc", &msg.bcc)] {
        if !addresses.is_empty() {
            headers.push(format!("{name}: {}", list(addresses)));
        }
    }
    let subject = one_line(&msg.subject);
    headers.push(format!(
        "Subject: {}",
        if printable_ascii(&subject) { subject } else { encoded_words(&subject) }
    ));
    if let Some(parent) = message_ids(m.in_reply_to).first() {
        let mut refs: Vec<String> = message_ids(m.references).into_iter().filter(|r| r != parent).collect();
        refs.drain(..refs.len().saturating_sub(20));
        refs.push(parent.clone());
        headers.push(format!("In-Reply-To: {parent}"));
        headers.push(format!("References: {}", refs.join("\r\n ")));
    }
    headers.extend(
        [
            "MIME-Version: 1.0",
            "Content-Type: text/plain; charset=UTF-8",
            "Content-Transfer-Encoding: base64",
        ]
        .map(String::from),
    );
    let text = msg.text.replace("\r\n", "\n").replace('\r', "\n").replace('\n', "\r\n");
    let encoded = STANDARD.encode(text);
    let body: Vec<&str> = encoded
        .as_bytes()
        .chunks(76)
        .map(|c| std::str::from_utf8(c).expect("base64 is ASCII"))
        .collect();
    Ok(format!("{}\r\n\r\n{}\r\n", headers.join("\r\n"), body.join("\r\n")))
}
