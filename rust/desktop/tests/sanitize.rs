//! The XSS corpus (carried over from the old Electron app), plus the message view.
use harbor_desktop::message;
use harbor_desktop::sanitize::{html_to_text, sanitize_email_html};

/// (name, hostile HTML, strings that must not survive, compare ignoring case)
const XSS: &[(&str, &str, &[&str], bool)] = &[
    (
        r##"script tag"##,
        r##"<p>hi</p><script>alert(1)</script>"##,
        &[r##"<script"##, r##"alert"##],
        true,
    ),
    (
        r##"script with odd casing"##,
        r##"<ScRiPt>alert(1)</sCrIpT>"##,
        &[r##"script"##, r##"alert"##],
        true,
    ),
    (r##"img onerror"##, r##"<img src=x onerror=alert(1)>"##, &[r##"onerror"##, r##"alert"##], true),
    (r##"body onload"##, r##"<body onload=alert(1)>x</body>"##, &[r##"onload"##, r##"alert"##], true),
    (
        r##"svg onload"##,
        r##"<svg onload=alert(1)><circle/></svg>"##,
        &[r##"svg"##, r##"onload"##, r##"alert"##],
        true,
    ),
    (
        r##"svg script"##,
        r##"<svg><script>alert(1)</script></svg>"##,
        &[r##"svg"##, r##"script"##, r##"alert"##],
        true,
    ),
    (
        r##"math mxss"##,
        r##"<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>"##,
        &[r##"onerror"##, r##"alert"##, r##"<math"##, r##"<style"##],
        true,
    ),
    (
        r##"javascript: link"##,
        r##"<a href="javascript:alert(1)">x</a>"##,
        &[r##"javascript:"##, r##"href"##],
        true,
    ),
    (
        r##"javascript: with entities"##,
        r##"<a href="jav&#x09;ascript:alert(1)">x</a>"##,
        &[r##"ascript"##, r##"href"##],
        true,
    ),
    (
        r##"javascript: uppercase"##,
        r##"<a href="JAVASCRIPT:alert(1)">x</a>"##,
        &[r##"javascript"##, r##"href"##],
        true,
    ),
    (
        r##"vbscript: link"##,
        r##"<a href="vbscript:msgbox(1)">x</a>"##,
        &[r##"vbscript"##, r##"href"##],
        true,
    ),
    (
        r##"data:text/html link"##,
        r##"<a href="data:text/html,<script>alert(1)</script>">x</a>"##,
        &[r##"data:"##, r##"href"##, r##"script"##],
        true,
    ),
    (
        r##"iframe"##,
        r##"<iframe src="https://evil.example"></iframe>"##,
        &[r##"iframe"##, r##"evil"##],
        true,
    ),
    (
        r##"iframe srcdoc"##,
        r##"<iframe srcdoc="<script>alert(1)</script>"></iframe>"##,
        &[r##"iframe"##, r##"srcdoc"##, r##"alert"##],
        true,
    ),
    (
        r##"object/embed"##,
        r##"<object data="x.swf"></object><embed src="x.swf">"##,
        &[r##"object"##, r##"embed"##, r##"swf"##],
        true,
    ),
    (
        r##"form and inputs"##,
        r##"<form action="https://evil.example"><input name=p><button>Go</button></form>"##,
        &[r##"form"##, r##"input"##, r##"button"##, r##"evil"##],
        true,
    ),
    (
        r##"meta refresh"##,
        r##"<meta http-equiv="refresh" content="0;url=https://evil.example">"##,
        &[r##"meta"##, r##"refresh"##, r##"evil"##],
        true,
    ),
    (r##"base href"##, r##"<base href="https://evil.example/">"##, &[r##"base"##, r##"evil"##], true),
    (
        r##"link stylesheet"##,
        r##"<link rel=stylesheet href="https://evil.example/a.css">"##,
        &[r##"link"##, r##"evil"##],
        true,
    ),
    (
        r##"style block"##,
        r##"<style>body{background:url(https://evil.example/x)}</style><p>t</p>"##,
        &[r##"style"##, r##"url"##, r##"evil"##],
        true,
    ),
    (
        r##"inline style url()"##,
        r##"<p style="background:url(https://evil.example/x)">t</p>"##,
        &[r##"url("##, r##"evil"##],
        true,
    ),
    (
        r##"inline style url() escaped"##,
        r##"<p style="background:u\72l(https://evil.example/x)">t</p>"##,
        &[r##"evil"##, r##"\72"##],
        true,
    ),
    (
        r##"inline style image-set"##,
        r##"<p style="background:image-set('https://evil.example/x' 1x)">t</p>"##,
        &[r##"evil"##],
        true,
    ),
    (
        r##"inline style expression"##,
        r##"<p style="width:expression(alert(1))">t</p>"##,
        &[r##"expression"##, r##"alert"##],
        true,
    ),
    (
        r##"inline style @import"##,
        r##"<p style="@import 'https://evil.example'">t</p>"##,
        &[r##"import"##, r##"evil"##],
        true,
    ),
    (
        r##"background attribute"##,
        r##"<table background="https://evil.example/x.png"><tr><td>t</td></tr></table>"##,
        &[r##"background"##, r##"evil"##],
        true,
    ),
    (
        r##"remote image"##,
        r##"<img src="http://tracker.example/p.gif">"##,
        &[r##"tracker"##, r##"<img"##],
        true,
    ),
    (
        r##"protocol-relative image"##,
        r##"<img src="//tracker.example/p.gif">"##,
        &[r##"tracker"##, r##"<img"##],
        true,
    ),
    (
        r##"protocol-relative link"##,
        r##"<a href="//evil.example/x">x</a>"##,
        &[r##"evil"##, r##"href"##],
        true,
    ),
    (
        r##"srcset image"##,
        r##"<img src="data:image/png;base64,AA==" srcset="http://tracker.example/p.gif 2x">"##,
        &[r##"srcset"##, r##"tracker"##],
        true,
    ),
    (
        r##"video poster"##,
        r##"<video poster="http://tracker.example/p.gif"><source src="http://tracker.example/p.gif"></video>"##,
        &[r##"video"##, r##"poster"##, r##"tracker"##],
        true,
    ),
    (
        r##"audio"##,
        r##"<audio src="http://tracker.example/p.gif" autoplay></audio>"##,
        &[r##"audio"##, r##"tracker"##],
        true,
    ),
    (
        r##"noscript smuggling"##,
        r##"<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>"##,
        &[r##"onerror"##, r##"alert"##],
        true,
    ),
    (
        r##"template"##,
        r##"<template><img src=x onerror=alert(1)></template>"##,
        &[r##"onerror"##, r##"alert"##],
        true,
    ),
    (r##"title text"##, r##"<title>hidden</title><p>shown</p>"##, &[r##"hidden"##], false),
    (
        r##"event handler on allowed tag"##,
        r##"<div onclick="alert(1)" onmouseover="x()">t</div>"##,
        &[r##"onclick"##, r##"onmouseover"##, r##"alert"##],
        true,
    ),
    (
        r##"formaction"##,
        r##"<button formaction="javascript:alert(1)">x</button>"##,
        &[r##"formaction"##, r##"javascript"##],
        true,
    ),
];

#[test]
fn every_attack_is_neutralized() {
    for (name, dirty, forbidden, ignore_case) in XSS {
        let clean = sanitize_email_html(dirty).html;
        let seen = if *ignore_case { clean.to_ascii_lowercase() } else { clean.clone() };
        for bad in *forbidden {
            assert!(!seen.contains(&bad.to_ascii_lowercase()), "{name}: {bad:?} in {clean:?}");
        }
    }
    let all = sanitize_email_html(&XSS.iter().map(|x| x.1).collect::<Vec<_>>().join("\n"))
        .html
        .to_ascii_lowercase();
    assert!(
        !all.split('<').skip(1).any(|tag| tag
            .split('>')
            .next()
            .unwrap()
            .split_whitespace()
            .skip(1)
            .any(|a| a.starts_with("on") && a.contains('='))),
        "{all}"
    );
}

#[test]
fn normal_mail_survives_with_noopener_links_and_inline_images() {
    let html = sanitize_email_html(r#"<table width="600"><tr><td style="color:#333;padding:8px"><b>Hello</b> <a href="https://example.com/x">link</a> <a href="mailto:a@example.com">mail</a></td></tr></table>"#).html;
    for part in [
        "<b>Hello</b>",
        "style=\"color:#333;padding:8px\"",
        "href=\"https://example.com/x\"",
        "rel=\"noopener noreferrer\"",
        "href=\"mailto:a@example.com\"",
    ] {
        assert!(html.contains(part), "{part} in {html}");
    }
    let r = sanitize_email_html(
        r#"<img src="data:image/png;base64,AAAA" alt="a > b"><img src="http://tracker.example/p.gif" alt="x>y"><img src="https://x.example/a.png"><p>after</p>"#,
    );
    assert!(r.html.contains("data:image/png;base64,AAAA") && r.html.ends_with("<p>after</p>"), "{}", r.html);
    assert_eq!((r.remote_images_blocked, r.html.matches("<img").count()), (2, 1));
    assert!(!r.html.contains("x.example") && !r.html.contains("tracker"));
}

#[test]
fn quoting_text_keeps_lines_and_decodes_entities() {
    assert_eq!(
        html_to_text("<div>one &lt;two&gt;</div><p>three<br>four &amp; five</p>"),
        "one <two>\nthree\nfour & five"
    );
}

const ACCOUNT: &str = "0b6c1f8e-1d2a-4b3c-8d4e-5f6a7b8c9d0e";

#[test]
fn only_exact_message_urls_are_served() {
    assert_eq!(message::parse(&message::url(ACCOUNT, "abc123")), Some((ACCOUNT.into(), "abc123".into())));
    for bad in [
        format!("mailpilot-message://localhost/{ACCOUNT}/../etc"),
        "mailpilot-message://localhost/not-a-uuid/abc123".into(),
        format!("mailpilot-message://localhost/{ACCOUNT}/ABC!"),
        format!("mailpilot-message://localhost/{ACCOUNT}/abc123?x=1"),
        format!("mailpilot-message://evil.example/{ACCOUNT}/abc123"),
        format!("https://localhost/{ACCOUNT}/abc123"),
        "garbage".into(),
    ] {
        assert_eq!(message::parse(&bad), None, "{bad}");
    }
}

#[test]
fn the_body_page_blocks_scripts_and_network_and_escapes_plain_text() {
    assert!(message::CSP.contains("default-src 'none'") && !message::CSP.contains("script-src") && !message::CSP.contains("http"));
    assert!(message::document(None, Some("<script>alert(1)</script> & \"q\"")).contains("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot;"));
}

#[test]
fn mail_without_a_design_follows_the_dark_theme_a_senders_design_stays_on_white() {
    assert!(message::document(None, Some("hello")).contains("prefers-color-scheme:dark"));
    assert!(message::document(Some("<p>hello <a href=\"https://example.com\">there</a></p>"), None).contains("prefers-color-scheme:dark"));
    for designed in [
        r#"<p style="color:#000">x</p>"#,
        r#"<div style="BACKGROUND-COLOR: white">x</div>"#,
        r##"<font color="#111">x</font>"##,
        "<table><tr><td>x</td></tr></table>",
    ] {
        assert!(!message::document(Some(designed), None).contains("prefers-color-scheme"), "{designed}");
    }
    // Without a design the pane's colour shows through, in light too, so a chosen background covers the message.
    assert!(message::document(None, Some("hello")).contains("body{background:transparent}@media"));
    // A fixed-width table must fit a narrow reader.
    assert!(message::document(Some("<table width=\"640\"></table>"), None).contains("table{max-width:100%!important"));
}

/// Mail built to stall the parser: deeply nested, also behind comments that would fool a count of the tags.
#[test]
fn mail_built_to_stall_the_cleaner_is_shown_as_words_in_time() {
    let deep = "<div><!--</div>-->".repeat(100_000) + "end";
    let started = std::time::Instant::now();
    let html = sanitize_email_html(&deep).html;
    assert!(html.contains("end") && html.contains("too complex"), "{}", &html[..html.len().min(200)]);
    assert!(started.elapsed().as_secs() < 10, "{:?}", started.elapsed());
}

#[test]
fn every_link_says_where_it_goes_and_the_sender_cannot_say_otherwise() {
    let html = sanitize_email_html(r#"<a href="https://evil.example/a?x=1&y=2" title="https://bank.example">your bank</a>"#).html;
    assert!(html.contains(r#"title="https://evil.example/a?x=1&amp;y=2""#), "{html}");
    assert!(!html.contains("bank.example"), "{html}");
}
