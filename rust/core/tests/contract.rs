//! The provider contract: one suite, run against every provider adapter.
mod common;

use common::gmail::{FakeGmail, clone_message, metadata};
use common::openinbox::FakeOpenInbox;
use common::{MemoryStore, body_of};
use harbor_core::compose::{Address, OutgoingMessage};
use harbor_core::provider::{Action, MailSession, ProviderError, SyncKind, SyncStore};
use pollster::block_on;

trait Harness {
    type Session<'a>: MailSession
    where
        Self: 'a;
    fn new() -> Self;
    fn session(&self) -> Self::Session<'_>;
    /// Adds one item on the provider side; returns its id.
    fn add(&self) -> String;
    fn remove(&self, id: &str);
    fn offline(&self);
    fn sign_out(&self);
    fn sent_count(&self) -> usize;
    /// The last accepted message was threaded as a reply to this item.
    fn replied_to(&self, id: &str) -> bool;
    fn refuse_sends(&self);
    /// The provider takes the send, then the connection drops before its answer arrives.
    fn drop_send_answer(&self);
    /// An item with a downloadable attachment: (item id, attachment id, content).
    fn attachment(&self) -> (String, String, &'static str);
}

struct Gmail(FakeGmail, std::cell::Cell<u64>);

impl Harness for Gmail {
    type Session<'a> = <FakeGmail as Sessions>::S<'a>;
    fn new() -> Self {
        Gmail(FakeGmail::new(), 50.into())
    }
    fn session(&self) -> Self::Session<'_> {
        self.0.session()
    }
    fn add(&self) -> String {
        self.1.set(self.1.get() + 1);
        let m = clone_message(&metadata(1), self.1.get());
        let id = m["id"].as_str().unwrap().to_string();
        self.0.state().add(m);
        id
    }
    fn remove(&self, id: &str) {
        self.0.state().remove(id);
    }
    fn offline(&self) {
        self.0.state().network = false;
    }
    fn sign_out(&self) {
        self.0.state().token = "revoked".into();
    }
    fn sent_count(&self) -> usize {
        self.0.state().sent.len()
    }
    fn replied_to(&self, id: &str) -> bool {
        let s = self.0.state();
        let (raw, thread) = s.sent.last().unwrap();
        thread.as_deref() == s.get(id).unwrap()["threadId"].as_str() && raw.contains(&format!("In-Reply-To: <{id}@mail.example>"))
    }
    fn refuse_sends(&self) {
        self.0.state().fail = Some(("/messages/send".into(), 400, "invalidArgument"));
    }
    fn drop_send_answer(&self) {
        self.0.state().drop_after = Some("/messages/send".into());
    }
    fn attachment(&self) -> (String, String, &'static str) {
        let m = body_of("gmail/messages.get.full.4");
        let id = m["id"].as_str().unwrap().to_string();
        self.0.state().add(m);
        (id, "1".into(), "png bytes 1")
    }
}

struct OpenInbox(FakeOpenInbox);

impl Harness for OpenInbox {
    type Session<'a> = <FakeOpenInbox as Sessions>::S<'a>;
    fn new() -> Self {
        let oi = FakeOpenInbox::new();
        {
            let mut s = oi.state();
            let mailbox = s.mailbox_id(0);
            s.add_thread(mailbox, 1);
            s.add_thread(mailbox, 1);
            s.add_thread(mailbox, 3);
        }
        OpenInbox(oi)
    }
    fn session(&self) -> Self::Session<'_> {
        self.0.session("person2@example.com")
    }
    fn add(&self) -> String {
        let mut s = self.0.state();
        let mailbox = s.mailbox_id(0);
        s.add_thread(mailbox, 1).to_string()
    }
    fn remove(&self, id: &str) {
        self.0.state().delete_thread(id.parse().unwrap());
    }
    fn offline(&self) {
        self.0.state().network = false;
    }
    fn sign_out(&self) {
        self.0.state().sessions.clear();
    }
    fn sent_count(&self) -> usize {
        self.0.state().sent_count()
    }
    fn replied_to(&self, id: &str) -> bool {
        let s = self.0.state();
        let last = s.drafts.values().last().unwrap();
        let thread: u64 = id.parse().unwrap();
        last.thread_id == thread && s.threads[&thread].messages.iter().any(|m| m["id"] == last.input["replyToMessageId"])
    }
    fn refuse_sends(&self) {
        for m in &mut self.0.state().mailboxes {
            m["canSend"] = false.into();
        }
    }
    fn drop_send_answer(&self) {
        self.0.state().drop_after = Some("/send");
    }
    fn attachment(&self) -> (String, String, &'static str) {
        let id: u64 = self.add().parse().unwrap();
        let file = self.0.state().add_attachment(id, "report.pdf", b"pdf bytes", true);
        (id.to_string(), file.to_string(), "pdf bytes")
    }
}

trait Sessions {
    type S<'a>: MailSession;
}
impl Sessions for FakeGmail {
    type S<'a> = harbor_core::gmail::GmailSession<&'a FakeGmail, common::gmail::Token>;
}
impl Sessions for FakeOpenInbox {
    type S<'a> = harbor_core::openinbox::OpenInboxSession<&'a FakeOpenInbox>;
}

fn synced<S: MailSession>(s: &S) -> MemoryStore {
    let mut store = MemoryStore::default();
    block_on(s.sync(&mut store)).expect("sync");
    store
}

fn mail() -> OutgoingMessage {
    OutgoingMessage {
        to: vec![Address {
            name: "Ann".into(),
            address: "ann@example.com".into(),
        }],
        subject: "Hello".into(),
        text: "Line one\nLine two".into(),
        ..Default::default()
    }
}

fn first_sync_then_nothing_changes<H: Harness>() {
    let h = H::new();
    let s = h.session();
    let mut store = MemoryStore::default();
    assert_eq!(block_on(s.sync(&mut store)).unwrap().kind, SyncKind::Initial);
    let first = store.inbox();
    assert!(first.len() >= 2);
    let again = block_on(s.sync(&mut store)).unwrap();
    assert_eq!((again.kind, again.upserted, again.deleted), (SyncKind::Incremental, 0, 0));
    assert_eq!(store.inbox(), first);
}

fn new_mail_arrives_and_removed_mail_disappears<H: Harness>() {
    let h = H::new();
    let s = h.session();
    let mut store = synced(&s);
    let added = h.add();
    let gone = store.inbox()[0].clone();
    h.remove(&gone);
    block_on(s.sync(&mut store)).unwrap();
    assert!(store.inbox().contains(&added));
    assert!(!store.inbox().contains(&gone));
}

fn actions_report_the_changed_labels_and_can_be_undone<H: Harness>() {
    let h = H::new();
    let s = h.session();
    let id = synced(&s).inbox()[0].clone();
    let act = |a| block_on(s.act(&id, a)).unwrap();
    let has = |labels: Vec<String>, l: &str| labels.iter().any(|x| x == l);
    assert!(has(act(Action::Star), "STARRED"));
    assert!(!has(act(Action::Unstar), "STARRED"));
    assert!(!has(act(Action::Read), "UNREAD"));
    assert!(has(act(Action::Unread), "UNREAD"));
    assert!(!has(act(Action::Archive), "INBOX"));
    assert!(has(act(Action::Trash), "TRASH"));
    let back = act(Action::Untrash);
    assert!(!has(back, "TRASH"));
}

fn a_body_comes_back_as_html_or_text<H: Harness>() {
    let h = H::new();
    let s = h.session();
    let id = synced(&s).inbox()[0].clone();
    let body = block_on(s.body(&id)).unwrap();
    assert!(body.html.is_some() || body.text.is_some() || !body.thread.is_empty());
}

fn send_resolves_with_an_id_once_accepted<H: Harness>() {
    let h = H::new();
    let s = h.session();
    assert_eq!(h.sent_count(), 0);
    assert!(!block_on(s.send(&mail())).unwrap().is_empty());
    assert_eq!(h.sent_count(), 1);
}

fn a_reply_is_threaded_onto_the_item_it_answers<H: Harness>() {
    let h = H::new();
    let s = h.session();
    let parent = synced(&s).inbox()[0].clone();
    block_on(s.send(&OutgoingMessage {
        reply_to: Some(parent.clone()),
        ..mail()
    }))
    .unwrap();
    assert!(h.replied_to(&parent));
}

fn a_refused_send_sends_nothing<H: Harness>() {
    let h = H::new();
    let s = h.session();
    h.refuse_sends();
    assert!(!block_on(s.send(&mail())).unwrap_err().maybe_sent);
    assert_eq!(h.sent_count(), 0);
}

fn a_reply_to_a_gone_item_is_refused_before_anything_is_sent<H: Harness>() {
    let h = H::new();
    let s = h.session();
    let error = block_on(s.send(&OutgoingMessage {
        reply_to: Some("999999999".into()),
        ..mail()
    }))
    .unwrap_err();
    assert_eq!((error.code.as_str(), error.maybe_sent), ("not_found", false));
    assert_eq!(h.sent_count(), 0);
}

fn a_dropped_answer_after_sending_is_unconfirmed<H: Harness>() {
    let h = H::new();
    let s = h.session();
    h.drop_send_answer();
    let error = block_on(s.send(&mail())).unwrap_err();
    assert_eq!((error.code.as_str(), error.maybe_sent), ("network", true));
    assert_eq!(h.sent_count(), 1); // it did go out
}

fn an_expired_sign_in_refuses_the_send<H: Harness>() {
    let h = H::new();
    let s = h.session();
    h.sign_out();
    let error = block_on(s.send(&mail())).unwrap_err();
    assert_eq!((error.code.as_str(), error.maybe_sent), ("unauthorized", false));
}

fn an_attachment_is_listed_and_downloads_as_bytes<H: Harness>() {
    let h = H::new();
    let s = h.session();
    let (item, file, content) = h.attachment();
    let listed = block_on(s.body(&item)).unwrap().attachments;
    let info = listed.iter().find(|a| a.id == file).expect("listed");
    let data = block_on(s.attachment(&item, &file)).unwrap();
    assert_eq!(data.data, content.as_bytes());
    assert_eq!(data.filename, info.filename);
    assert_eq!(block_on(s.attachment(&item, "999")).unwrap_err(), ProviderError::NotFound);
}

fn errors_use_the_shared_codes<H: Harness>() {
    let h = H::new();
    let s = h.session();
    let mut store = synced(&s);
    assert_eq!(block_on(s.body("999999999")).unwrap_err(), ProviderError::NotFound);
    assert_eq!(block_on(s.act("999999999", Action::Star)).unwrap_err(), ProviderError::NotFound);
    let cursor = store.cursor();
    h.sign_out();
    assert_eq!(block_on(s.sync(&mut store)).unwrap_err(), ProviderError::Unauthorized);
    h.offline();
    assert_eq!(block_on(s.sync(&mut store)).unwrap_err(), ProviderError::Network);
    assert_eq!(store.cursor(), cursor); // a failed sync changes nothing
}

macro_rules! contract {
    ($module:ident, $harness:ty, [$($test:ident),+ $(,)?]) => {
        mod $module {
            $(#[test] fn $test() { super::$test::<$harness>() })+
        }
    };
}
macro_rules! suite {
    ($module:ident, $harness:ty) => {
        contract!(
            $module,
            $harness,
            [
                first_sync_then_nothing_changes,
                new_mail_arrives_and_removed_mail_disappears,
                actions_report_the_changed_labels_and_can_be_undone,
                a_body_comes_back_as_html_or_text,
                send_resolves_with_an_id_once_accepted,
                a_reply_is_threaded_onto_the_item_it_answers,
                a_refused_send_sends_nothing,
                a_reply_to_a_gone_item_is_refused_before_anything_is_sent,
                a_dropped_answer_after_sending_is_unconfirmed,
                an_expired_sign_in_refuses_the_send,
                an_attachment_is_listed_and_downloads_as_bytes,
                errors_use_the_shared_codes,
            ]
        );
    };
}
suite!(gmail, super::Gmail);
suite!(openinbox, super::OpenInbox);
