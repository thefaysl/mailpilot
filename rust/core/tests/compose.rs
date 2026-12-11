//! Outgoing mail: recipient parsing, header injection, RFC 2047, reply headers.
use base64::{Engine, engine::general_purpose::STANDARD};
use harbor_core::compose::*;
use harbor_core::provider::ProviderError;

fn address(name: &str, address: &str) -> Address {
    Address {
        name: name.into(),
        address: address.into(),
    }
}

fn base() -> OutgoingMessage {
    OutgoingMessage {
        to: vec![address("", "a@example.com")],
        subject: "Hi".into(),
        text: "Hello".into(),
        ..Default::default()
    }
}

fn mime(message: &OutgoingMessage, in_reply_to: &str, references: &str) -> String {
    build_mime(&Mime {
        from: &address("", "owner@example.com"),
        message,
        in_reply_to,
        references,
    })
    .unwrap()
}

/// Header lines with folding removed.
fn headers(raw: &str) -> Vec<String> {
    let head = raw.split("\r\n\r\n").next().unwrap().replace("\r\n ", " ");
    head.split("\r\n").map(String::from).collect()
}

fn decode_words(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(at) = rest.find("=?UTF-8?B?") {
        out.push_str(rest[..at].trim_start_matches(' '));
        let word = &rest[at + 10..];
        let end = word.find("?=").unwrap();
        out.push_str(&String::from_utf8(STANDARD.decode(&word[..end]).unwrap()).unwrap());
        rest = &word[end + 2..];
    }
    out + rest
}

#[test]
fn parses_plain_named_and_quoted_entries() {
    assert_eq!(
        parse_addresses("a@example.com, Ann Lee <ann@example.com>; \"Lee, Ann\" <ann2@example.com>\nb@example.org").unwrap(),
        vec![
            address("", "a@example.com"),
            address("Ann Lee", "ann@example.com"),
            address("Lee, Ann", "ann2@example.com"),
            address("", "b@example.org")
        ]
    );
    assert_eq!(parse_addresses("  ,, ").unwrap(), vec![]);
    assert_eq!(parse_addresses("A@Example.com, a@example.com").unwrap().len(), 1);
}

#[test]
fn refuses_instead_of_guessing() {
    for input in [
        "not an address",
        "a@b",
        "a@example.com, broken@",
        "a b@example.com",
        "a@exa mple.com",
        "a@example.com\r\nBcc: thief@evil.example",
        "Name\u{7} <a@example.com>",
        "<a@example.com> trailing",
        "ü@example.com",
        "a@-example.com",
    ] {
        assert_eq!(parse_addresses(input), None, "{input:?}");
    }
}

#[test]
fn writes_a_utf8_message_with_crlf_line_ends() {
    let raw = mime(
        &OutgoingMessage {
            text: "Line one\nLine two — ü\r\nLine three".into(),
            ..base()
        },
        "",
        "",
    );
    assert_eq!(
        headers(&raw),
        [
            "From: owner@example.com",
            "To: a@example.com",
            "Subject: Hi",
            "MIME-Version: 1.0",
            "Content-Type: text/plain; charset=UTF-8",
            "Content-Transfer-Encoding: base64"
        ]
    );
    let body = raw.split("\r\n\r\n").nth(1).unwrap().replace("\r\n", "");
    assert_eq!(
        String::from_utf8(STANDARD.decode(body).unwrap()).unwrap(),
        "Line one\r\nLine two — ü\r\nLine three"
    );
    assert!(raw.split("\r\n").all(|l| l.len() <= 78 && !l.contains(['\r', '\n'])));
}

#[test]
fn a_subject_or_name_with_crlf_cannot_add_a_header() {
    let message = OutgoingMessage {
        subject: "Hello\r\nBcc: thief@evil.example\nX-Injected: 1".into(),
        to: vec![address("Ann\r\nBcc: thief@evil.example", "ann@example.com")],
        ..base()
    };
    let lines = headers(&mime(&message, "", ""));
    let names: Vec<&str> = lines.iter().map(|h| h.split(':').next().unwrap()).collect();
    assert_eq!(names, ["From", "To", "Subject", "MIME-Version", "Content-Type", "Content-Transfer-Encoding"]);
    assert_eq!(lines[2], "Subject: Hello  Bcc: thief@evil.example X-Injected: 1");
}

#[test]
fn refuses_an_address_that_is_not_one() {
    let message = OutgoingMessage {
        to: vec![address("", "a@example.com\r\nBcc: x@evil.example")],
        ..base()
    };
    let error = build_mime(&Mime {
        from: &address("", "owner@example.com"),
        message: &message,
        in_reply_to: "",
        references: "",
    })
    .unwrap_err();
    assert_eq!((error.code.as_str(), error.maybe_sent), ("bad_address", false));
}

#[test]
fn encodes_non_ascii_as_encoded_words_of_at_most_75_characters() {
    let subject = "Größe und Maße für die Bestellung — bitte prüfen, vielen Dank für die schnelle Antwort 🙂🙂🙂";
    let raw = mime(
        &OutgoingMessage {
            subject: subject.into(),
            to: vec![address("Jürgen Müller", "j@example.com")],
            ..base()
        },
        "",
        "",
    );
    for word in raw.split_whitespace().filter(|w| w.starts_with("=?")) {
        assert!(word.len() <= 75, "{word}");
    }
    let lines = headers(&raw);
    // Spaces between encoded words are not part of the text (RFC 2047 6.2).
    let line = lines.iter().find(|h| h.starts_with("Subject:")).unwrap();
    assert_eq!(decode_words(line), format!("Subject: {subject}"));
    assert_eq!(
        decode_words(lines.iter().find(|h| h.starts_with("To:")).unwrap()),
        "To: Jürgen Müller <j@example.com>"
    );
}

#[test]
fn quotes_names_with_special_characters() {
    assert_eq!(
        format_address(&address("Lee, Ann \"A\"", "ann@example.com")),
        "\"Lee, Ann \\\"A\\\"\" <ann@example.com>"
    );
    assert_eq!(format_address(&address("Ann Lee", "ann@example.com")), "Ann Lee <ann@example.com>");
}

#[test]
fn reply_headers_are_built_only_from_well_formed_ids() {
    let lines = headers(&mime(
        &base(),
        "<parent@mail.example>",
        "<root@mail.example>\r\nBcc: thief@evil.example <second@mail.example>",
    ));
    assert!(lines.contains(&"In-Reply-To: <parent@mail.example>".to_string()));
    assert!(lines.contains(&"References: <root@mail.example> <second@mail.example> <parent@mail.example>".to_string()));
    assert!(!lines.iter().any(|h| h.starts_with("Bcc")));
    assert_eq!(message_ids("garbage <ok@x> <bad id@x> <ü@x>"), ["<ok@x>"]);
}

#[test]
fn bcc_is_in_the_message_given_to_the_provider() {
    let raw = mime(
        &OutgoingMessage {
            bcc: vec![address("", "hidden@example.com")],
            ..base()
        },
        "",
        "",
    );
    assert!(headers(&raw).contains(&"Bcc: hidden@example.com".to_string()));
}

#[test]
fn only_a_refusal_proves_nothing_was_sent() {
    use ProviderError::*;
    for e in [Unauthorized, RateLimited, InsufficientScope, NotFound, Csrf, Http(400), Http(413)] {
        assert!(!SendError::after_request(e).maybe_sent, "{e}");
    }
    for e in [Network, BadResponse, Http(302), Http(500), Http(503)] {
        assert!(SendError::after_request(e).maybe_sent, "{e}");
    }
}

#[test]
fn a_backslash_in_a_quoted_name_does_not_end_the_name() {
    let parsed = parse_addresses(r#""x\" <victim@a.example>, y" <sender@e.example>"#).unwrap();
    assert_eq!(parsed, [address(r#"x" <victim@a.example>, y"#, "sender@e.example")]);
}

#[test]
fn the_sender_is_the_last_address_whatever_the_name_claims() {
    for (header, name, real) in [
        ("Ann Lee <ann@b.example>", "Ann Lee", "ann@b.example"),
        (
            r#""Boss <boss@company.example>" <evil@x.example>"#,
            "Boss <boss@company.example>",
            "evil@x.example",
        ),
        (
            r#""PayPal <service@pay.example" <evil@x.example>"#,
            "PayPal <service@pay.example",
            "evil@x.example",
        ),
        ("other@evil.example, Support <s@real.example>", "other@evil.example, Support", "s@real.example"),
        ("plain@b.example", "", "plain@b.example"),
        ("<only@b.example>", "", "only@b.example"),
    ] {
        assert_eq!(mailbox(header), (name.to_string(), real.to_string()), "{header}");
    }
}

#[test]
fn a_written_address_reads_back_as_the_same_one_address() {
    for name in ["", "Ann Lee", "Smith, John", "x@evil.example, Support", r#"say "hi" <x@y.example>"#, "Jürgen"] {
        let written = display_address(name, "a@b.example");
        assert_eq!(parse_addresses(&written).unwrap(), [address(name, "a@b.example")], "{written}");
    }
}
