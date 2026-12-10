//! Gmail message → app records. Gmail returns header values already decoded (no RFC 2047 words).
use super::client::{Message, Part};
use crate::provider::{AttachmentInfo, Body, MessageRecord};
use base64::{
    Engine, alphabet,
    engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig},
};

pub fn header<'a>(part: &'a Part, name: &str) -> &'a str {
    part.headers.iter().find(|h| h.name.eq_ignore_ascii_case(name)).map_or("", |h| &h.value)
}

pub fn to_record(m: &Message) -> MessageRecord {
    let has = |l: &str| m.label_ids.iter().any(|x| x == l);
    MessageRecord {
        id: m.id.clone(),
        thread_id: m.thread_id.clone(),
        label_ids: m.label_ids.clone(),
        from: header(&m.payload, "From").into(),
        to: header(&m.payload, "To").into(),
        cc: header(&m.payload, "Cc").into(),
        subject: header(&m.payload, "Subject").into(),
        snippet: m.snippet.clone(),
        date: m.internal_date.parse().unwrap_or(0),
        unread: has("UNREAD"),
        starred: has("STARRED"),
    }
}

/// Gmail's base64url, with or without padding.
pub fn bytes_of(data: &str) -> Option<Vec<u8>> {
    let engine = GeneralPurpose::new(
        &alphabet::URL_SAFE,
        GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
    );
    engine.decode(data.replace('+', "-").replace('/', "_")).ok()
}

fn decode(data: &str, content_type: &str) -> String {
    let bytes = bytes_of(data).unwrap_or_default();
    let lower = content_type.to_ascii_lowercase();
    let label = lower
        .split_once("charset=")
        .map(|(_, rest)| rest.trim_start_matches('"').split(['"', ';', ' ']).next().unwrap_or(""));
    let encoding = label.and_then(|l| encoding_rs::Encoding::for_label(l.as_bytes())).unwrap_or(encoding_rs::UTF_8);
    encoding.decode(&bytes).0.into_owned()
}

fn is_attachment(p: &Part) -> bool {
    p.filename.as_deref().is_some_and(|f| !f.is_empty()) || header(p, "Content-Disposition").trim_start().to_ascii_lowercase().starts_with("attachment")
}

fn walk(p: &Part, out: &mut Body) {
    if is_attachment(p) {
        out.attachments.push(AttachmentInfo {
            // The part id is stable for a message; Gmail's attachmentId token changes between requests.
            id: p.part_id.clone().unwrap_or_default(),
            filename: p.filename.clone().filter(|f| !f.is_empty()).unwrap_or_else(|| "attachment".into()),
            mime_type: p.mime_type.clone(),
            size: p.body.as_ref().map_or(0, |b| b.size),
        });
        return;
    }
    if let Some(data) = p.body.as_ref().and_then(|b| b.data.as_deref()) {
        let content_type = Some(header(p, "Content-Type")).filter(|c| !c.is_empty()).unwrap_or(&p.mime_type);
        if p.mime_type == "text/html" && out.html.is_none() {
            out.html = Some(decode(data, content_type));
        } else if p.mime_type == "text/plain" && out.text.is_none() {
            out.text = Some(decode(data, content_type));
        }
    }
    p.parts.iter().for_each(|child| walk(child, out));
}

/// The first HTML and first plain-text body parts outside attachments, and the attachments.
pub fn extract_body(m: &Message) -> Body {
    let mut out = Body::default();
    walk(&m.payload, &mut out);
    out
}

/// The attachment part with this part id, if the message has one.
pub fn find_attachment<'a>(m: &'a Message, part_id: &str) -> Option<&'a Part> {
    fn find<'a>(p: &'a Part, id: &str) -> Option<&'a Part> {
        if is_attachment(p) {
            return (p.part_id.as_deref() == Some(id)).then_some(p);
        }
        p.parts.iter().find_map(|child| find(child, id))
    }
    if part_id.is_empty() { None } else { find(&m.payload, part_id) }
}
