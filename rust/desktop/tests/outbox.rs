//! The outbox state machine: draft → queued → sending → sent | failed | unknown.
mod support;

use harbor_core::api::*;
use harbor_core::compose::{OutgoingMessage, SendError};
use harbor_desktop::db::Db;
use harbor_desktop::outbox::{Deliver, Outbox};
use harbor_desktop::store;
use std::sync::{Arc, Mutex};
use support::memory_db;
use tokio::sync::Notify;

const ACCOUNT: &str = "0b6c1f8e-1d2a-4b3c-8d4e-5f6a7b8c9d0e";

#[derive(Default)]
struct Provider {
    /// What the next sends answer; `Ok("sent-1")` once empty.
    answers: Mutex<Vec<Result<String, SendError>>>,
    sent: Mutex<Vec<OutgoingMessage>>,
    /// Sends wait here while `hold` is set.
    hold: Mutex<bool>,
    release: Notify,
    /// The state on disk while the request is out.
    seen: Mutex<Vec<String>>,
    db: Mutex<Option<Db>>,
}

impl Deliver for Provider {
    fn accounts(&self) -> Vec<AccountSummary> {
        vec![AccountSummary {
            id: ACCOUNT.into(),
            provider: ProviderType::Gmail,
            email: "owner@example.com".into(),
            status: AccountStatus::Connected,
        }]
    }
    async fn deliver(&self, _account: &str, message: &OutgoingMessage) -> Result<String, SendError> {
        let state: String = self
            .db
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .lock()
            .query_row("SELECT group_concat(state) FROM outbox", [], |r| r.get(0))
            .unwrap();
        self.seen.lock().unwrap().push(state);
        self.sent.lock().unwrap().push(message.clone());
        if *self.hold.lock().unwrap() {
            self.release.notified().await;
        }
        let mut answers = self.answers.lock().unwrap();
        if answers.is_empty() { Ok("sent-1".into()) } else { answers.remove(0) }
    }
    async fn ensure_body(&self, _account: &str, _message: &str) {}
}

fn setup() -> (Db, Arc<Provider>, Outbox<Provider>) {
    let db = memory_db();
    db.lock()
        .execute(
            "INSERT INTO email_accounts VALUES (?, 'gmail', 'x', 'owner@example.com', 'connected', 'r', 't', 't')",
            [ACCOUNT],
        )
        .unwrap();
    let provider = Arc::new(Provider::default());
    *provider.db.lock().unwrap() = Some(db.clone());
    (db.clone(), provider.clone(), Outbox::new(db, provider))
}

fn draft(to: &str) -> DraftInput {
    DraftInput {
        account_id: Some(ACCOUNT.into()),
        to: to.into(),
        subject: "Hello".into(),
        body: "Text".into(),
        ..Default::default()
    }
}

#[tokio::test]
async fn sent_only_with_the_providers_id_and_sending_is_on_disk_first() {
    let (db, provider, outbox) = setup();
    let id = outbox.save(&draft("a@example.com")).unwrap().id;
    let done = outbox.send(&id).await.unwrap();
    assert_eq!(done.state, OutboxState::Sent);
    assert_eq!(provider.seen.lock().unwrap()[..], ["sending"]);
    let stored: String = db.lock().query_row("SELECT provider_message_id FROM outbox", [], |r| r.get(0)).unwrap();
    assert_eq!(stored, "sent-1");
    assert!(outbox.list().unwrap().is_empty());
    assert_eq!(outbox.send(&id).await, Err(SendRefusal::Busy), "a sent message is not sent again");
}

#[tokio::test]
async fn a_refusal_is_failed_a_dropped_connection_is_unknown_and_neither_is_resent_by_itself() {
    let (_db, provider, outbox) = setup();
    *provider.answers.lock().unwrap() = vec![
        Err(SendError::refused("rate_limited")),
        Err(SendError::unconfirmed("network")),
        Ok(String::new()),
    ];
    for (state, error) in [
        (OutboxState::Failed, "rate_limited"),
        (OutboxState::Unknown, "network"),
        (OutboxState::Unknown, "bad_response"),
    ] {
        let id = outbox.save(&draft("a@example.com")).unwrap().id;
        let item = outbox.send(&id).await.unwrap();
        assert_eq!((item.state, item.error.as_deref()), (state, Some(error)));
    }
    assert_eq!(provider.sent.lock().unwrap().len(), 3);
    assert_eq!(outbox.list().unwrap().len(), 3, "all kept for the person to act on");
}

#[tokio::test]
async fn a_second_send_while_in_flight_is_refused_and_the_message_cannot_be_edited_or_deleted() {
    let (_db, provider, outbox) = setup();
    let outbox = Arc::new(outbox);
    *provider.hold.lock().unwrap() = true;
    let id = outbox.save(&draft("a@example.com")).unwrap().id;
    let first = tokio::spawn({
        let (outbox, id) = (outbox.clone(), id.clone());
        async move { outbox.send(&id).await }
    });
    tokio::task::yield_now().await;
    assert_eq!(outbox.send(&id).await, Err(SendRefusal::Busy));
    assert!(
        outbox
            .save(&DraftInput {
                id: Some(id.clone()),
                ..draft("b@example.com")
            })
            .is_none()
    );
    assert!(!outbox.delete(&id));
    *provider.hold.lock().unwrap() = false;
    provider.release.notify_one();
    assert_eq!(first.await.unwrap().unwrap().state, OutboxState::Sent);
    assert_eq!(provider.sent.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn bad_input_is_refused_before_anything_is_queued() {
    let (_db, provider, outbox) = setup();
    let send = async |input: DraftInput| {
        let id = outbox.save(&input).unwrap().id;
        (outbox.send(&id).await.unwrap_err(), outbox.get(&id).unwrap().state)
    };
    assert_eq!(send(draft("not an address")).await, (SendRefusal::BadRecipients, OutboxState::Draft));
    assert_eq!(
        send(draft("a@example.com\r\nBcc: x@evil.example")).await,
        (SendRefusal::BadRecipients, OutboxState::Draft)
    );
    assert_eq!(send(draft("  ")).await, (SendRefusal::NoRecipients, OutboxState::Draft));
    assert_eq!(
        send(DraftInput {
            account_id: Some("nobody".into()),
            ..draft("a@example.com")
        })
        .await,
        (SendRefusal::NoAccount, OutboxState::Draft)
    );
    assert!(provider.sent.lock().unwrap().is_empty());
    let bcc = outbox
        .save(&DraftInput {
            bcc: "b@example.com".into(),
            ..draft("")
        })
        .unwrap()
        .id;
    assert_eq!(outbox.send(&bcc).await.unwrap().state, OutboxState::Sent);
}

#[tokio::test]
async fn after_a_restart_mid_send_is_unknown_waiting_is_failed_and_old_sent_rows_go() {
    let (db, provider, outbox) = setup();
    let states = ["sending", "queued", "draft"];
    for state in states {
        let id = outbox.save(&draft("a@example.com")).unwrap().id;
        db.lock().execute("UPDATE outbox SET state = ? WHERE id = ?", [state, &id]).unwrap();
    }
    db.lock()
        .execute(
            "INSERT INTO outbox VALUES ('old', NULL, 'sent', '', '', '', '', '', NULL, 'p', NULL, '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z')",
            [],
        )
        .unwrap();
    outbox.recover().unwrap();
    let mut after: Vec<String> = outbox
        .list()
        .unwrap()
        .iter()
        .map(|i| format!("{:?} {}", i.state, i.error.clone().unwrap_or_default()))
        .collect();
    after.sort();
    assert_eq!(after, ["Draft ", "Failed interrupted", "Unknown interrupted"]);
    assert!(outbox.get("old").is_none());
    assert!(provider.sent.lock().unwrap().is_empty());
}

#[tokio::test]
async fn reply_and_forward_are_filled_from_the_cached_message() {
    let (db, _provider, outbox) = setup();
    db.lock()
        .execute(
            "INSERT INTO email_messages (account_id, provider_message_id, provider_thread_id, from_header, to_header, cc_header, subject, snippet, received_at, unread, starred, body_html)
             VALUES (?, 'abc1', 'abc1', 'Ann <ann@example.com>', 'owner@example.com, bo@example.com', 'cy@example.com', 'Plans', '', 1795000000000, 0, 0, '<p>See you &amp; bring <b>snacks</b></p><p>Ann</p>')",
            [ACCOUNT],
        )
        .unwrap();
    assert!(store::get_message(&db.lock(), ACCOUNT, "abc1").unwrap().is_some());
    let all = outbox.reply(ACCOUNT, "abc1", ReplyMode::ReplyAll).await.unwrap();
    assert_eq!(
        (all.to.as_str(), all.cc.as_str(), all.subject.as_str(), all.reply_to.as_deref()),
        ("Ann <ann@example.com>", "bo@example.com, cy@example.com", "Re: Plans", Some("abc1"))
    );
    assert!(
        all.body.contains("Ann <ann@example.com> wrote:\n> See you & bring snacks\n> Ann"),
        "{}",
        all.body
    );
    assert!(all.body.starts_with("\n\nOn ") && all.body.contains(" Nov 2026, "), "{}", all.body);
    let forward = outbox.reply(ACCOUNT, "abc1", ReplyMode::Forward).await.unwrap();
    assert_eq!((forward.to.as_str(), forward.subject.as_str(), forward.reply_to), ("", "Fwd: Plans", None));
    assert!(outbox.reply(ACCOUNT, "ffff", ReplyMode::Reply).await.is_none());
}

/// A cached message with these headers, and the reply the app starts for it.
async fn reply_to(from: &str, to: &str, mode: ReplyMode) -> DraftInput {
    let (db, _provider, outbox) = setup();
    db.lock()
        .execute(
            "INSERT INTO email_messages (account_id, provider_message_id, provider_thread_id, from_header, to_header, cc_header, subject, snippet, received_at, unread, starred)
             VALUES (?, 'abc1', 'abc1', ?, ?, '', 'Plans', '', 1795000000000, 0, 0)",
            [ACCOUNT, from, to],
        )
        .unwrap();
    outbox.reply(ACCOUNT, "abc1", mode).await.unwrap()
}

fn recipients(field: &str) -> Vec<String> {
    harbor_core::compose::parse_addresses(field)
        .expect(field)
        .into_iter()
        .map(|a| a.address)
        .collect()
}

#[tokio::test]
async fn a_reply_goes_to_the_senders_own_address_whatever_the_name_holds() {
    for from in [
        "other@evil.example, Support <s@real.example>",
        r#""x\" <other@evil.example>, y" <s@real.example>"#,
        r#""Boss <boss@company.example>" <s@real.example>"#,
    ] {
        let draft = reply_to(from, "owner@example.com", ReplyMode::Reply).await;
        assert_eq!(recipients(&draft.to), ["s@real.example"], "{from} -> {}", draft.to);
    }
}

#[tokio::test]
async fn reply_all_keeps_a_name_with_a_comma_as_one_person() {
    let draft = reply_to(
        "Ann <ann@example.com>",
        r#"owner@example.com, "Smith, John" <john@example.com>"#,
        ReplyMode::ReplyAll,
    )
    .await;
    assert_eq!(recipients(&draft.cc), ["john@example.com"], "{}", draft.cc);
}

#[tokio::test]
async fn a_failed_second_try_does_not_say_that_nothing_was_sent() {
    let (_db, provider, outbox) = setup();
    provider
        .answers
        .lock()
        .unwrap()
        .extend([Err(SendError::unconfirmed("network")), Err(SendError::refused("network"))]);
    let saved = outbox.save(&draft("a@example.com")).unwrap();
    assert_eq!(outbox.send(&saved.id).await.unwrap().state, OutboxState::Unknown);
    // The first try may have been delivered, whatever happens to the second.
    assert_eq!(outbox.send(&saved.id).await.unwrap().state, OutboxState::Unknown);
}

#[tokio::test]
async fn a_second_try_that_was_still_waiting_when_the_app_quit_stays_unconfirmed() {
    let (db, _provider, outbox) = setup();
    let saved = outbox.save(&draft("a@example.com")).unwrap();
    db.lock()
        .execute("UPDATE outbox SET state = 'queued', error = 'maybe_sent' WHERE id = ?", [&saved.id])
        .unwrap();
    outbox.recover().unwrap();
    assert_eq!(outbox.get(&saved.id).unwrap().state, OutboxState::Unknown);
}

#[tokio::test]
async fn a_reply_to_a_very_long_subject_can_still_be_saved() {
    let (db, _provider, outbox) = setup();
    db.lock()
        .execute(
            "INSERT INTO email_messages (account_id, provider_message_id, provider_thread_id, from_header, to_header, cc_header, subject, snippet, received_at, unread, starred)
             VALUES (?, 'abc1', 'abc1', 'a@example.com', '', '', ?, '', 1, 0, 0)",
            [ACCOUNT, &"é".repeat(2000)],
        )
        .unwrap();
    let draft = outbox.reply(ACCOUNT, "abc1", ReplyMode::Reply).await.unwrap();
    assert!(draft.subject.len() <= 998 && draft.subject.starts_with("Re: é"), "{}", draft.subject.len());
}

#[tokio::test]
async fn a_confirmed_message_leaves_no_copy_on_this_mac() {
    let (db, _provider, outbox) = setup();
    let saved = outbox.save(&draft("a@example.com")).unwrap();
    assert_eq!(outbox.send(&saved.id).await.unwrap().state, OutboxState::Sent);
    let left: String = db
        .lock()
        .query_row("SELECT to_text || cc_text || bcc_text || subject || body FROM outbox", [], |r| r.get(0))
        .unwrap();
    assert_eq!(left, "", "the provider keeps it in Sent");
}
