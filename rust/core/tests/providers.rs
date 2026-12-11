//! Provider-specific behaviour the shared contract does not cover.
mod common;

use common::MemoryStore;
use common::gmail::{FakeGmail, clone_message, metadata};
use common::openinbox::{EMAIL, FakeOpenInbox, PASSWORD};
use harbor_core::compose::{Address, OutgoingMessage};
use harbor_core::gmail::sync_gmail;
use harbor_core::http::Method;
use harbor_core::openinbox::{server_origin, sync_openinbox};
use harbor_core::provider::{Action, MailSession, ProviderError, SyncKind, SyncStore};
use pollster::block_on;
use serde_json::json;
use std::collections::HashSet;

fn mail() -> OutgoingMessage {
    OutgoingMessage {
        to: vec![Address {
            name: "Ann".into(),
            address: "ann@example.com".into(),
        }],
        subject: "Hello".into(),
        text: "One <b>\n\nTwo & three".into(),
        ..Default::default()
    }
}

#[test]
fn gmail_sync_is_bounded_and_pages() {
    let g = FakeGmail::new();
    let mut store = MemoryStore::default();
    block_on(sync_gmail(&g.session().client, &mut store, 3)).unwrap();
    assert_eq!(store.messages.len(), 3);
}

#[test]
fn gmail_a_failure_part_way_stores_nothing() {
    let g = FakeGmail::new();
    g.state().fail = Some(("/messages/18f0000000000003".into(), 500, "backendError"));
    let mut store = MemoryStore::default();
    assert_eq!(block_on(g.session().sync(&mut store)).unwrap_err(), ProviderError::Http(500));
    assert_eq!((store.applies, store.cursor()), (0, None));
    g.state().fail = None;
    assert_eq!(block_on(g.session().sync(&mut store)).unwrap().upserted, 5);
}

#[test]
fn gmail_expired_history_resyncs_and_a_failed_resync_keeps_the_cache() {
    let g = FakeGmail::new();
    let s = g.session();
    let mut store = MemoryStore::default();
    block_on(s.sync(&mut store)).unwrap();
    let cursor = store.cursor();
    g.state().min_history_id = 200_000;
    g.state().fail = Some(("/profile".into(), 500, "backendError"));
    assert!(block_on(s.sync(&mut store)).is_err());
    assert_eq!((store.messages.len(), store.cursor()), (5, cursor));
    g.state().fail = None;
    assert_eq!(block_on(s.sync(&mut store)).unwrap().kind, SyncKind::Resync);
}

#[test]
fn gmail_a_message_changed_then_deleted_before_the_fetch_is_removed_not_an_error() {
    let g = FakeGmail::new();
    let s = g.session();
    let mut store = MemoryStore::default();
    block_on(s.sync(&mut store)).unwrap();
    let new = clone_message(&metadata(1), 60);
    let id = new["id"].as_str().unwrap().to_string();
    g.state().add(new);
    g.state().messages.retain(|m| m["id"] != id.as_str()); // gone without a history record
    let result = block_on(s.sync(&mut store)).unwrap();
    assert_eq!((result.upserted, result.deleted), (0, 1));
}

#[test]
fn gmail_rate_limit_and_missing_scope_have_their_own_codes() {
    let g = FakeGmail::new();
    let id = "18f0000000000002";
    g.state().can_modify = false;
    assert_eq!(block_on(g.session().act(id, Action::Star)).unwrap_err(), ProviderError::InsufficientScope);
    g.state().fail = Some((format!("/messages/{id}/modify"), 403, "userRateLimitExceeded"));
    assert_eq!(block_on(g.session().act(id, Action::Star)).unwrap_err(), ProviderError::RateLimited);
}

fn oi_with(threads: u64) -> FakeOpenInbox {
    let oi = FakeOpenInbox::new();
    {
        let mut s = oi.state();
        let mailbox = s.mailbox_id(0);
        for _ in 0..threads {
            s.add_thread(mailbox, 1);
        }
    }
    oi
}

#[test]
fn openinbox_pages_and_does_not_fetch_lists_when_nothing_changed() {
    let oi = oi_with(5);
    let s = oi.session("person2@example.com");
    let mut store = MemoryStore::default();
    assert_eq!(block_on(s.sync(&mut store)).unwrap().upserted, 5);
    oi.state().requests.clear();
    block_on(s.sync(&mut store)).unwrap();
    let paths: Vec<String> = oi.state().requests.iter().map(|r| r.1.clone()).collect();
    assert_eq!(paths, ["/mailboxes", "/sync"]); // the free tier has daily read limits
}

#[test]
fn openinbox_an_api_change_fails_safe() {
    let oi = oi_with(3);
    let s = oi.session("person2@example.com");
    let mut store = MemoryStore::default();
    block_on(s.sync(&mut store)).unwrap();
    let (cursor, count) = (store.cursor(), store.messages.len());
    let first = *oi.state().threads.keys().next().unwrap();
    let mailbox = oi.state().mailbox_id(0);
    type Break = Box<dyn Fn(&FakeOpenInbox)>;
    let changes: [Break; 3] = [
        Box::new(move |oi| oi.state().omit_counter = Some(mailbox)),
        Box::new(move |oi| oi.state().change_thread(first, "folder", json!("outbox"))),
        Box::new(move |oi| {
            let mut s = oi.state();
            s.drop_summary_field = Some("lastSentAt"); // nullable, but must be present
            s.add_thread(mailbox, 1);
        }),
    ];
    for change in changes {
        change(&oi);
        assert_eq!(block_on(s.sync(&mut store)).unwrap_err(), ProviderError::BadResponse);
        assert_eq!((store.cursor(), store.messages.len()), (cursor.clone(), count));
        let mut state = oi.state();
        state.omit_counter = None;
        state.drop_summary_field = None;
        state.threads.get_mut(&first).unwrap().summary["folder"] = json!("inbox");
    }
}

#[test]
fn openinbox_excluded_mailboxes_are_left_to_the_other_login() {
    let oi = oi_with(2);
    let s = oi.session("person2@example.com");
    let exclude = HashSet::from([oi.state().mailbox_id(0).to_string()]);
    let mut store = MemoryStore::default();
    assert_eq!(block_on(sync_openinbox(&s.client, &mut store, &exclude, 300)).unwrap().upserted, 0);
}

#[test]
fn openinbox_a_stale_csrf_token_is_refreshed_once() {
    let oi = oi_with(1);
    let s = oi.session("person2@example.com");
    let id = *oi.state().threads.keys().next().unwrap();
    oi.state().rotate_csrf();
    assert!(block_on(s.act(&id.to_string(), Action::Star)).unwrap().contains(&"STARRED".to_string()));
}

#[test]
fn openinbox_sign_in_cases() {
    let login = |oi: &FakeOpenInbox, password: &str, code: Option<&str>| block_on(oi.client().login(EMAIL, password, code));
    let oi = oi_with(0);
    assert_eq!(login(&oi, "wrong", None).unwrap_err(), ProviderError::Unauthorized);
    oi.state().totp = Some("123456".into());
    assert_eq!(login(&oi, PASSWORD, None).unwrap_err(), ProviderError::MfaRequired);
    assert_eq!(login(&oi, PASSWORD, Some("000000")).unwrap_err(), ProviderError::Http(400));
    login(&oi, PASSWORD, Some("123456")).unwrap();
    oi.state().must_change_password = true;
    assert_eq!(login(&oi, PASSWORD, Some("123456")).unwrap_err(), ProviderError::PasswordChangeRequired);
    oi.state().version = "2.0.0".into();
    oi.state().requests.clear();
    assert_eq!(login(&oi, PASSWORD, None).unwrap_err(), ProviderError::UnsupportedServer);
    assert!(oi.state().requests.iter().all(|r| r.0 == Method::Get), "the password was not sent");
}

#[test]
fn openinbox_only_a_plain_https_origin_is_accepted() {
    assert_eq!(server_origin(" mail.faysl.example ").as_deref(), Some("https://mail.faysl.example"));
    assert_eq!(server_origin("https://mail.faysl.example/api/").as_deref(), Some("https://mail.faysl.example"));
    for bad in [
        "http://mail.faysl.example",
        "https://user:pw@mail.faysl.example",
        "https://mail.faysl.example/x",
        "https://mail.faysl.example?a=1",
        "",
    ] {
        assert_eq!(server_origin(bad), None, "{bad}");
    }
}

#[test]
fn openinbox_send_saves_a_draft_then_sends_it_and_escapes_the_text() {
    let oi = oi_with(0);
    let s = oi.session("person2@example.com");
    block_on(s.send(&mail())).unwrap();
    let state = oi.state();
    let draft = state.drafts.values().next().unwrap();
    assert_eq!(draft.status, "sent");
    assert_eq!(draft.input["from"], "person2@example.com");
    assert_eq!(draft.input["to"], json!([{ "name": "Ann", "address": "ann@example.com" }]));
    assert_eq!(draft.input["html"], "<div>One &#60;b&#62;</div><div><br></div><div>Two &#38; three</div>");
    assert_eq!(draft.input["replyToMessageId"], json!(null));
}

#[test]
fn openinbox_send_status_decides_the_outcome() {
    for (status, maybe_sent, code) in [
        ("failed", false, "delivery_failed"),
        ("sending", true, "bad_response"),
        ("something-new", true, "bad_response"),
    ] {
        let oi = oi_with(0);
        let s = oi.session("person2@example.com");
        oi.state().send_status = status.into();
        let error = block_on(s.send(&mail())).unwrap_err();
        assert_eq!((error.maybe_sent, error.code.as_str()), (maybe_sent, code), "{status}");
    }
}

#[test]
fn openinbox_a_refused_send_deletes_its_draft() {
    let oi = oi_with(0);
    let s = oi.session("person2@example.com");
    let error = block_on(s.send(&OutgoingMessage { to: vec![], ..mail() })).unwrap_err();
    assert_eq!((error.code.as_str(), error.maybe_sent), ("http_400", false));
    assert!(oi.state().drafts.is_empty());
}

#[test]
fn openinbox_attachments_are_reachable_only_through_their_own_thread() {
    let oi = oi_with(2);
    let ids: Vec<u64> = oi.state().threads.keys().copied().collect();
    let lost = oi.state().add_attachment(ids[0], "lost.pdf", b"x", false);
    let other = oi.state().add_attachment(ids[1], "other.pdf", b"x", true);
    let s = oi.session("person2@example.com");
    for file in [lost, other] {
        assert_eq!(
            block_on(s.attachment(&ids[0].to_string(), &file.to_string())).unwrap_err(),
            ProviderError::NotFound
        );
    }
    assert!(!oi.state().requests.iter().any(|r| r.1.starts_with("/attachments/")));
}

#[test]
fn openinbox_a_thread_keeps_each_message_apart_and_names_who_wrote_last() {
    let oi = oi_with(0);
    let id = {
        let mut s = oi.state();
        let mailbox = s.mailbox_id(0);
        let id = s.add_thread(mailbox, 3);
        let t = s.threads.get_mut(&id).unwrap();
        t.messages[0]["from"] = json!({ "name": "<img src=x>", "address": "p@example.com" });
        t.messages[1]["htmlDeferred"] = json!(true);
        t.messages[1]["from"] = json!({ "name": "Later, Author", "address": "later@example.com" });
        t.messages[2]["from"] = json!({ "name": null, "address": "me@example.com" });
        for (m, direction) in t.messages.iter_mut().zip(["in", "in", "out"]) {
            m["direction"] = json!(direction);
        }
        id
    };
    let body = block_on(oi.session("person2@example.com").body(&id.to_string())).unwrap();
    assert_eq!((body.html, body.text), (None, None), "the app joins them after it cleaned each one");
    assert_eq!(body.thread.len(), 3);
    assert!(body.thread[0].head.starts_with("\"<img src=x>\" <p@example.com> · "), "{}", body.thread[0].head);
    assert!(body.thread[0].head.ends_with(" UTC"));
    assert_eq!(body.thread[1].html.as_deref(), Some(format!("<p>Body {id}.1</p>").as_str()));
    // The newest message that someone else wrote.
    assert_eq!(body.sender.as_deref(), Some("\"Later, Author\" <later@example.com>"));
}

#[test]
fn gmail_a_token_that_cannot_be_had_means_nothing_was_sent() {
    // E.g. the refresh failed offline. Inside the send request this would read as "may have been delivered".
    struct Offline;
    impl harbor_core::gmail::TokenSource for Offline {
        async fn token(&self) -> Result<String, ProviderError> {
            Err(ProviderError::Network)
        }
    }
    let g = FakeGmail::new();
    let s = harbor_core::gmail::GmailSession {
        client: harbor_core::gmail::GmailClient::new(&g, Offline),
        email: "owner@example.com".into(),
    };
    let error = block_on(s.send(&mail())).unwrap_err();
    assert_eq!((error.code.as_str(), error.maybe_sent), ("network", false));
    assert!(g.state().calls.is_empty());
}

#[test]
fn gmail_a_deleted_message_is_removed_without_fetching_it() {
    let g = FakeGmail::new();
    let s = g.session();
    let mut store = MemoryStore::default();
    block_on(s.sync(&mut store)).unwrap();
    g.state().remove("18f0000000000002");
    g.state().calls.clear();
    assert_eq!(block_on(s.sync(&mut store)).unwrap().deleted, 1);
    assert!(!store.messages.contains_key("18f0000000000002"));
    assert!(!g.state().calls.iter().any(|c| c.starts_with("/messages/18f0000000000002")));
}

#[test]
fn openinbox_an_empty_success_answer_to_2fa_or_an_action_is_still_a_success() {
    let oi = oi_with(1);
    {
        let mut s = oi.state();
        s.totp = Some("123456".into());
        s.empty_answers = true;
    }
    let client = oi.client();
    block_on(client.login(EMAIL, PASSWORD, Some("123456"))).unwrap();
    let id = *oi.state().threads.keys().next().unwrap();
    let s = harbor_core::openinbox::OpenInboxSession {
        client,
        email: String::new(),
        exclude: HashSet::new(),
    };
    assert!(block_on(s.act(&id.to_string(), Action::Star)).unwrap().contains(&"STARRED".to_string()));
}

#[test]
fn gmail_search_returns_the_matches_with_their_labels_and_changes_no_cache() {
    let g = FakeGmail::new();
    let mut hidden = clone_message(&metadata(1), 80);
    hidden["bodyText"] = json!("a pelican in the body only");
    let id = hidden["id"].as_str().unwrap().to_string();
    g.state().add(hidden);
    let found = block_on(g.session().search("pelican", None, 50)).unwrap().records;
    assert_eq!(found.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), [id.as_str()]);
    assert!(!found[0].label_ids.is_empty());
    assert!(block_on(g.session().search("no-such-word", None, 50)).unwrap().records.is_empty());
    // Pages: each asks for the next, none repeats, and the last one says so.
    let (mut seen, mut page) = (Vec::new(), None::<String>);
    loop {
        let answer = block_on(g.session().search("a", page.as_deref(), 2)).unwrap();
        assert!(answer.records.len() <= 2);
        seen.extend(answer.records.into_iter().map(|m| m.id));
        page = answer.next;
        if page.is_none() {
            break;
        }
    }
    assert!(seen.len() > 2);
    assert_eq!(seen.iter().collect::<HashSet<_>>().len(), seen.len());
}

#[test]
fn openinbox_search_returns_only_owned_mailboxes_and_says_when_the_server_cannot_search() {
    let o = FakeOpenInbox::new();
    // One lock at a time: two `state()` guards in one statement block each other.
    let first = o.state().mailbox_id(0);
    let second = o.state().mailbox_id(1);
    let mine = o.state().add_thread(first, 1);
    let other = o.state().add_thread(second, 1);
    o.state().change_thread(mine, "subject", json!("pelican report"));
    o.state().change_thread(other, "subject", json!("pelican invoice"));
    let mut session = o.session(EMAIL);
    session.exclude = HashSet::from([second.to_string()]);
    let answer = block_on(session.search("pelican", None, 50)).unwrap();
    assert!(answer.next.is_none());
    let found = answer.records;
    assert_eq!(found.iter().map(|m| m.id.clone()).collect::<Vec<_>>(), [mine.to_string()]);
    assert!(found[0].label_ids.contains(&"INBOX".to_string()));
    o.state().no_search = true;
    assert_eq!(block_on(session.search("pelican", None, 50)).unwrap_err(), ProviderError::NotFound);
}

#[test]
fn openinbox_a_received_subject_cannot_add_a_line_to_what_is_sent() {
    let oi = oi_with(0);
    let s = oi.session("person2@example.com");
    block_on(s.send(&OutgoingMessage {
        subject: "Re: x\r\nBcc: evil@x.example".into(),
        ..mail()
    }))
    .unwrap();
    let state = oi.state();
    assert_eq!(state.drafts.values().next().unwrap().input["subject"], "Re: x  Bcc: evil@x.example");
}

#[test]
fn openinbox_empty_pages_that_never_end_fail_the_sync_and_change_nothing() {
    let oi = oi_with(1);
    let s = oi.session("person2@example.com");
    oi.state().endless_pages = true;
    let mut store = MemoryStore::default();
    assert_eq!(block_on(s.sync(&mut store)).unwrap_err(), ProviderError::BadResponse);
    assert_eq!(store.applies, 0);
}
