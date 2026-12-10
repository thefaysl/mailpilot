//! Email HTML is untrusted. Allow-list sanitizer: no scripts, event handlers, forms, frames, embeds, <style> blocks or
//! remote resources. Remote images are removed and counted. The result is additionally shown in a sandboxed iframe
//! under a CSP that blocks every network load (see message.rs).
use ammonia::{Builder, UrlRelative};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

const TAGS: &[&str] = &[
    "a",
    "abbr",
    "address",
    "b",
    "big",
    "blockquote",
    "br",
    "caption",
    "center",
    "cite",
    "code",
    "col",
    "colgroup",
    "dd",
    "del",
    "div",
    "dl",
    "dt",
    "em",
    "figcaption",
    "figure",
    "font",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "i",
    "img",
    "ins",
    "li",
    "ol",
    "p",
    "pre",
    "s",
    "small",
    "span",
    "strike",
    "strong",
    "sub",
    "sup",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "u",
    "ul",
];
const COMMON: &[&str] = &[
    "style",
    "align",
    "valign",
    "width",
    "height",
    "bgcolor",
    "color",
    "dir",
    "lang",
    "title",
    "colspan",
    "rowspan",
    "cellpadding",
    "cellspacing",
    "border",
];
/// Dropped together with their contents, so e.g. <title> or <script> text never leaks into the body.
const DROP_WITH_CONTENT: &[&str] = &[
    "script", "style", "textarea", "option", "noscript", "title", "head", "template", "iframe", "object", "embed", "svg", "math", "xmp", "noembed", "noframes",
    "select", "button",
];

/// Anything that could fetch, execute or escape inside an inline style.
fn unsafe_style(value: &str) -> bool {
    let v: String = value.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_ascii_lowercase();
    [
        "url(",
        "image-set",
        "expression(",
        "@import",
        "behavior",
        "behaviour",
        "-moz-binding",
        "javascript:",
        "\\",
    ]
    .iter()
    .any(|bad| v.contains(bad))
}

fn scheme_is(value: &str, allowed: &[&str]) -> bool {
    url::Url::parse(value.trim()).is_ok_and(|u| allowed.contains(&u.scheme()))
}

fn local_image(src: &str) -> bool {
    let s = src.trim_start().to_ascii_lowercase();
    s.starts_with("cid:") || s.starts_with("data:image/")
}

fn filter<'a>(element: &str, attribute: &str, value: &'a str) -> Option<Cow<'a, str>> {
    let keep = match (element, attribute) {
        (_, "style") => !unsafe_style(value),
        ("a", "href") => scheme_is(value, &["https", "http", "mailto"]),
        ("img", "src") => local_image(value),
        _ => true,
    };
    keep.then_some(Cow::Borrowed(value))
}

pub struct Sanitized {
    pub html: String,
    pub remote_images_blocked: usize,
}

/// Removes every `<img>` that lost its `src`. The input is the serializer's output: attribute values are always
/// double-quoted with `"` escaped, and `<` in text is escaped, so a quote-aware scan for tags is exact.
fn drop_images_without_source(html: &str) -> (String, usize) {
    let mut out = String::with_capacity(html.len());
    let (mut rest, mut dropped) = (html, 0);
    while let Some(at) = rest.find('<') {
        out.push_str(&rest[..at]);
        let mut quoted = false;
        let end = rest[at..]
            .char_indices()
            .find(|(_, c)| {
                quoted ^= *c == '"';
                !quoted && *c == '>'
            })
            .map_or(rest.len(), |(i, _)| at + i + 1);
        let tag = &rest[at..end];
        if (tag.starts_with("<img ") || tag == "<img>") && !tag.contains(" src=\"") {
            dropped += 1;
        } else {
            out.push_str(tag);
        }
        rest = &rest[end..];
    }
    out.push_str(rest);
    (out, dropped)
}

pub fn sanitize_email_html(dirty: &str) -> Sanitized {
    let tag_attributes: HashMap<&str, HashSet<&str>> = [("a", vec!["href", "name"]), ("img", vec!["src", "alt"]), ("font", vec!["face", "size"])]
        .into_iter()
        .map(|(t, a)| (t, a.into_iter().collect()))
        .collect();
    let clean = Builder::new()
        .tags(TAGS.iter().copied().collect())
        .clean_content_tags(DROP_WITH_CONTENT.iter().copied().collect())
        .generic_attributes(COMMON.iter().copied().collect())
        .tag_attributes(tag_attributes)
        .url_schemes(HashSet::from(["https", "http", "mailto", "data", "cid"]))
        .url_relative(UrlRelative::Deny)
        .link_rel(Some("noopener noreferrer"))
        .attribute_filter(filter)
        .clean(dirty)
        .to_string();
    let (html, remote_images_blocked) = drop_images_without_source(&clean);
    Sanitized { html, remote_images_blocked }
}

/// Readable text from an already sanitized HTML body, for quoting in a reply.
pub fn html_to_text(html: &str) -> String {
    let mut broken = html.to_string();
    for end in [
        "<br>",
        "</p>",
        "</div>",
        "</tr>",
        "</li>",
        "</h1>",
        "</h2>",
        "</h3>",
        "</h4>",
        "</h5>",
        "</h6>",
        "</blockquote>",
    ] {
        broken = broken.replace(end, &format!("{end}\n"));
    }
    let text = Builder::empty()
        .clean_content_tags(HashSet::from(["script", "style"]))
        .clean(&broken)
        .to_string();
    let text = text
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&");
    let mut lines: Vec<&str> = text.split('\n').map(str::trim_end).collect();
    lines.dedup_by(|a, b| a.is_empty() && b.is_empty());
    lines.join("\n").trim().to_string()
}

pub fn escape_text(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
