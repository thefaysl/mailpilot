//! Sync, reading and actions on the real SQLite cache, for both providers.
mod support;

use harbor_core::api::{AccountStatus, Action, Failure, MessageQuery, SyncState, visible_in};
use harbor_core::provider::{Changes, Folder, MessageRecord, ProviderError, SyncStore};
use harbor_desktop::store::{self, SqliteStore};
use std::sync::atomic::Ordering;
use support::common::body_of;
use support::common::gmail::{clone_message, metadata};
use support::common::openinbox::PASSWORD;
use support::{Rig, memory_db, openinbox_settings, rig};

const UNREAD: &str = "18f0000000000002"; // unread, in INBOX, not starred (recorded)

fn query(account: Option<&str>, label: &str) -> MessageQuery {
    MessageQuery {
        account_id: account.map(String::from),
        label_id: label.into(),
        unread_only: false,
        starred_only: false,
    }
}

fn ids(r: &Rig, account: Option<&str>, label: &str) -> Vec<String> {
    store::query_messages(&r.db.lock(), &query(account, label))
        .unwrap()
        .into_iter()
        .map(|m| m.id)
        .collect()
}

async fn gmail(r: &Rig) -> String {
    let id = r.accounts.connect_gmail().await.unwrap().id;
    assert!(r.mail.sync_all().await.unwrap().iter().all(|s| s.state == SyncState::Ok));
    id
}

async fn openinbox(r: &Rig, threads: u64) -> String {
    {
        let mut s = r.world.openinbox.state();
        let mailbox = s.mailbox_id(0);
        for _ in 0..threads {
            s.add_thread(mailbox, 1);
        }
    }
    let id = r.accounts.connect_openinbox(&openinbox_settings(PASSWORD, "")).await.unwrap().id;
    r.mail.sync_all().await.unwrap();
    id
}

#[tokio::test]
async fn both_providers_merge_into_one_inbox_and_one_failing_account_does_not_stop_the_other() {
    let r = rig();
    let g = gmail(&r).await;
    let oi = openinbox(&r, 3).await;
    let all = store::query_messages(&r.db.lock(), &query(None, "INBOX")).unwrap();
    assert!(all.iter().any(|m| m.account_id == g) && all.iter().any(|m| m.account_id == oi));
    assert!(all.windows(2).all(|w| w[0].date >= w[1].date));
    r.world.openinbox.state().network = false;
    let states: Vec<SyncState> = r.mail.sync_all().await.unwrap().into_iter().map(|s| s.state).collect();
    assert_eq!(states, [SyncState::Ok, SyncState::Offline]);
    let unread: i64 = store::unread_counts(&r.db.lock()).unwrap().iter().map(|u| u.unread).sum();
    assert!(unread > 0);
}

#[tokio::test]
async fn new_and_removed_mail_and_a_resync_keep_the_cache_exact() {
    let r = rig();
    let g = gmail(&r).await;
    let new = clone_message(&metadata(1), 70);
    let added = new["id"].as_str().unwrap().to_string();
    r.world.gmail.state().add(new);
    r.world.gmail.state().remove(UNREAD);
    r.mail.sync_one(&g).await;
    let now = ids(&r, Some(&g), "INBOX");
    assert!(now.contains(&added) && !now.contains(&UNREAD.to_string()));
    r.world.gmail.state().min_history_id = 10_000_000;
    r.world.gmail.state().messages.retain(|m| m["id"] == added.as_str());
    assert_eq!(r.mail.sync_one(&g).await.state, SyncState::Ok);
    assert_eq!(ids(&r, Some(&g), "INBOX"), [added]);
}

#[test]
fn the_store_applies_everything_at_once_and_drops_a_stale_body() {
    let db = memory_db();
    db.lock()
        .execute(
            "INSERT INTO email_accounts VALUES ('a', 'openinbox', 'x', 'a@b.c', 'connected', 'r', 't', 't')",
            [],
        )
        .unwrap();
    let mut cache = SqliteStore {
        db: db.clone(),
        account_id: "a".into(),
    };
    let record = |id: &str, date: i64| MessageRecord {
        id: id.into(),
        thread_id: id.into(),
        label_ids: vec!["INBOX".into()],
        date,
        ..Default::default()
    };
    let changes = |upserts: Vec<MessageRecord>, keep: &[&str]| Changes {
        labels: vec![Folder {
            id: "INBOX".into(),
            name: "INBOX".into(),
            system: true,
        }],
        upserts,
        cursor: "1".into(),
        keep_only: Some(keep.iter().map(|s| s.to_string()).collect()),
        ..Default::default()
    };
    cache.apply(changes(vec![record("1", 10), record("2", 10)], &["1", "2"])).unwrap();
    store::save_body(&mut db.lock(), "a", "1", Some("<p>old</p>"), None, &[]).unwrap();
    cache.apply(changes(vec![record("1", 10)], &["1"])).unwrap();
    let get = || store::get_message(&db.lock(), "a", "1").unwrap().unwrap();
    assert_eq!(get().body_html.as_deref(), Some("<p>old</p>"));
    assert!(store::get_message(&db.lock(), "a", "2").unwrap().is_none(), "keep_only removed it");
    cache.apply(changes(vec![record("1", 11)], &["1"])).unwrap();
    assert_eq!(get().body_html, None, "a newer message in the thread");
    assert_eq!(cache.cursor().as_deref(), Some("1"));
    assert_eq!(store::list_labels(&db.lock(), "a").unwrap()[0].name, "Inbox");
}

#[tokio::test]
async fn a_body_is_fetched_once_stored_sanitized_and_attachments_are_listed() {
    let r = rig();
    r.world.gmail.state().add(body_of("gmail/messages.get.full.4"));
    let g = gmail(&r).await;
    let id = body_of("gmail/messages.get.full.4")["id"].as_str().unwrap().to_string();
    let opened = r.mail.open_message(&g, &id).await.unwrap();
    assert_eq!(opened.body_url.as_deref(), Some(format!("mailpilot-message://localhost/{g}/{id}").as_str()));
    assert!(!opened.attachments.is_empty());
    r.world.gmail.state().calls.clear();
    r.mail.open_message(&g, &id).await.unwrap();
    assert!(r.world.gmail.state().calls.is_empty(), "served from the cache");
    let file = r.mail.attachment(&g, &id, "1").await.unwrap();
    assert_eq!(file.data, b"png bytes 1");
    r.world.gmail.state().calls.clear();
    assert_eq!(r.mail.attachment(&g, &id, "999").await.unwrap_err(), ProviderError::NotFound);
    assert!(r.world.gmail.state().calls.is_empty(), "an unlisted id never reaches the provider");
}

#[tokio::test]
async fn nothing_changes_locally_unless_the_provider_confirms() {
    let r = rig();
    let g = gmail(&r).await;
    let labels = || store::get_message(&r.db.lock(), &g, UNREAD).unwrap().unwrap().labels;
    let before = labels();
    for (state, failure) in [(500, Failure::Error), (429, Failure::RateLimited)] {
        r.world.gmail.state().fail = Some((format!("/messages/{UNREAD}/modify"), state, "backendError"));
        assert_eq!(r.mail.act(&g, UNREAD, Action::Star).await.unwrap_err(), failure);
        assert_eq!(labels(), before);
    }
    r.world.gmail.state().fail = None;
    r.world.gmail.state().can_modify = false;
    assert_eq!(r.mail.act(&g, UNREAD, Action::Star).await.unwrap_err(), Failure::NeedsPermission);
    r.world.gmail.state().can_modify = true;
    r.world.gmail.state().network = false;
    assert_eq!(r.mail.act(&g, UNREAD, Action::Star).await.unwrap_err(), Failure::Offline);
    assert_eq!(labels(), before);
    r.world.gmail.state().network = true;
    let done = r.mail.act(&g, UNREAD, Action::Trash).await.unwrap();
    assert!(done.labels.contains(&"TRASH".to_string()) && !visible_in(&done.labels, "INBOX"));
    assert!(!ids(&r, Some(&g), "INBOX").contains(&UNREAD.to_string()));
}

#[tokio::test]
async fn a_message_gone_at_the_provider_leaves_the_cache_and_unknown_ids_make_no_call() {
    let r = rig();
    let g = gmail(&r).await;
    r.world.gmail.state().remove(UNREAD);
    assert_eq!(r.mail.act(&g, UNREAD, Action::Read).await.unwrap_err(), Failure::NotFound);
    assert!(!ids(&r, Some(&g), "INBOX").contains(&UNREAD.to_string()));
    r.world.gmail.state().calls.clear();
    assert_eq!(r.mail.act(&g, "abc123", Action::Read).await.unwrap_err(), Failure::NotFound);
    assert!(r.world.gmail.state().calls.is_empty());
}

#[tokio::test]
async fn two_actions_on_one_message_arrive_in_order() {
    let r = rig();
    let g = gmail(&r).await;
    let (a, b) = tokio::join!(r.mail.act(&g, UNREAD, Action::Star), r.mail.act(&g, UNREAD, Action::Unstar));
    assert!(a.is_ok() && !b.unwrap().message.starred);
}

#[tokio::test]
async fn a_refused_token_is_refreshed_once_and_an_ended_openinbox_session_means_sign_in_again() {
    let r = rig();
    let g = gmail(&r).await;
    let oi = openinbox(&r, 1).await;
    r.world.gmail.state().token = "access-2".into(); // the cached one is now refused
    r.world.token_calls.lock().unwrap().clear();
    assert!(r.mail.act(&g, UNREAD, Action::Star).await.is_ok());
    assert_eq!(r.world.token_calls.lock().unwrap().len(), 1);
    r.world.openinbox.state().sessions.clear();
    assert_eq!(r.mail.sync_one(&oi).await.state, SyncState::AuthExpired);
    assert_eq!(r.accounts.find(&oi).unwrap().status, AccountStatus::AuthExpired);
    assert!(r.world.token_calls.lock().unwrap().len() == 1, "no Google call for OpenInbox");
}

#[tokio::test]
async fn a_revoked_google_grant_shows_as_expired_not_as_a_generic_error() {
    let r = rig();
    let g = gmail(&r).await;
    r.accounts.invalidate_access_token(&g);
    r.world.grant_revoked.store(true, Ordering::SeqCst);
    assert_eq!(r.mail.sync_one(&g).await.state, SyncState::AuthExpired);
    assert_eq!(r.mail.act(&g, UNREAD, Action::Star).await.unwrap_err(), Failure::AuthExpired);
}

#[test]
fn the_same_provider_id_in_two_accounts_is_two_messages_and_removing_one_account_removes_only_its_mail() {
    let db = memory_db();
    for (id, email) in [("a", "a@x.y"), ("b", "b@x.y")] {
        db.lock()
            .execute(
                "INSERT INTO email_accounts VALUES (?, 'gmail', ?, ?, 'connected', ?, 't', 't')",
                [id, id, email, id],
            )
            .unwrap();
        let record = MessageRecord {
            id: "abc1".into(),
            thread_id: "abc1".into(),
            label_ids: vec!["INBOX".into()],
            date: 1,
            ..Default::default()
        };
        let mut cache = SqliteStore {
            db: db.clone(),
            account_id: id.into(),
        };
        cache
            .apply(Changes {
                upserts: vec![record],
                cursor: "1".into(),
                ..Default::default()
            })
            .unwrap();
        let file = harbor_core::api::AttachmentInfo {
            id: "1".into(),
            filename: "f".into(),
            mime_type: "text/plain".into(),
            size: 1,
        };
        store::save_body(&mut db.lock(), id, "abc1", Some("<p>x</p>"), None, &[file]).unwrap();
    }
    let owners = || {
        store::query_messages(&db.lock(), &query(None, "INBOX"))
            .unwrap()
            .into_iter()
            .map(|m| m.account_id)
            .collect::<Vec<_>>()
    };
    assert_eq!(owners(), ["a", "b"]);
    db.lock().execute("DELETE FROM email_accounts WHERE id = 'a'", []).unwrap();
    assert_eq!(owners(), ["b"]);
    for table in ["email_messages", "message_folder_memberships", "message_attachments", "sync_states"] {
        let left: String = db
            .lock()
            .query_row(&format!("SELECT group_concat(account_id) FROM {table}"), [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, "b", "{table}");
    }
}

#[tokio::test]
async fn a_mailbox_two_logins_can_see_is_synced_by_the_earlier_login_only() {
    let r = rig();
    let (first, second) = {
        let mut s = r.world.openinbox.state();
        let (first, second) = (s.mailbox_id(0), s.mailbox_id(1));
        s.add_thread(first, 1);
        s.add_thread(second, 1);
        (first, second)
    };
    // An earlier login on the same server that already owns the first mailbox.
    r.db.lock().execute("INSERT INTO email_accounts VALUES ('earlier', 'openinbox', 'other@x at https://mail.faysl.example', 'other@x', 'connected', 'r', '2020-01-01', '2020-01-01')", []).unwrap();
    r.db.lock()
        .execute("INSERT INTO sync_states VALUES ('earlier', ?, NULL)", [format!("{{\"{first}\":1}}")])
        .unwrap();
    let mine = r.accounts.connect_openinbox(&openinbox_settings(PASSWORD, "")).await.unwrap().id;
    assert_eq!(r.mail.sync_one(&mine).await.state, SyncState::Ok);
    let cursor = store::cursor(&r.db.lock(), &mine).unwrap();
    assert!(cursor.contains(&second.to_string()) && !cursor.contains(&first.to_string()), "{cursor}");
    assert_eq!(ids(&r, Some(&mine), "INBOX").len(), 1);
}

#[tokio::test]
async fn the_newest_session_cookie_is_kept_so_a_rotating_server_does_not_sign_you_out() {
    let r = rig();
    let id = openinbox(&r, 1).await;
    r.world.openinbox.state().rotate_sessions = true;
    for _ in 0..2 {
        assert_eq!(r.mail.sync_one(&id).await.state, SyncState::Ok);
    }
}

/// A message the account has at Gmail that the cached window does not (no history record, so no sync brings it).
fn older_at_gmail(r: &Rig, words: &str) -> String {
    let mut old = clone_message(&metadata(2), 90); // an unread one
    old["internalDate"] = "1000000000000".into();
    old["bodyText"] = words.into();
    let id = old["id"].as_str().unwrap().to_string();
    r.world.gmail.state().messages.push(old);
    id
}

fn found(r: &Rig, words: &str) -> Vec<String> {
    store::search_saved(&r.db.lock(), words).unwrap().into_iter().map(|m| m.id).collect()
}

#[tokio::test]
async fn saved_mail_is_searched_by_every_word_and_by_the_text_of_opened_messages() {
    let r = rig();
    let g = gmail(&r).await;
    let first = store::query_messages(&r.db.lock(), &query(Some(&g), "INBOX")).unwrap()[0].clone();
    let word = first.subject.split_whitespace().next().unwrap().to_uppercase();
    assert!(found(&r, &word).contains(&first.id), "case does not matter");
    assert!(found(&r, &format!("{word} no-such-word")).is_empty(), "every word must match");
    assert!(found(&r, "   ").is_empty());
    // An HTML body has no plain text from the provider: its readable text is kept so it can be found.
    r.db.lock()
        .execute("UPDATE email_messages SET body_text = 'Pelican' WHERE provider_message_id = ?", [&first.id])
        .unwrap();
    assert_eq!(found(&r, "pelican"), std::slice::from_ref(&first.id));
    r.mail.act(&g, &first.id, Action::Trash).await.unwrap();
    assert!(found(&r, "pelican").is_empty(), "Trash is left out");
}

#[tokio::test]
async fn a_server_match_can_be_opened_but_does_not_join_the_inbox_or_its_count() {
    let r = rig();
    let g = gmail(&r).await;
    let old = older_at_gmail(&r, "the pelican report");
    let (list, unread) = (ids(&r, Some(&g), "INBOX"), store::unread_counts(&r.db.lock()).unwrap());
    let answer = r.mail.search_account(&g, "pelican", None).await.unwrap();
    assert_eq!(answer.next, None);
    let hits = answer.messages;
    assert_eq!(hits.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), [old.as_str()]);
    assert_eq!(ids(&r, Some(&g), "INBOX"), list);
    assert_eq!(store::unread_counts(&r.db.lock()).unwrap(), unread);
    assert!(r.mail.open_message(&g, &old).await.is_ok());
    assert!(r.mail.act(&g, &old, Action::Star).await.is_ok());
    // A sync that prunes the cached window leaves search matches alone.
    r.db.lock().execute("UPDATE sync_states SET cursor = cursor", []).unwrap();
    r.mail.sync_one(&g).await;
    assert!(store::get_message(&r.db.lock(), &g, &old).unwrap().is_some());
}

#[test]
fn pruning_a_synced_window_keeps_search_matches_and_a_sync_that_lists_one_makes_it_normal() {
    let db = memory_db();
    db.lock()
        .execute(
            "INSERT INTO email_accounts VALUES ('a', 'openinbox', 'x', 'a@b.c', 'connected', 'r', 't', 't')",
            [],
        )
        .unwrap();
    let record = |id: &str| MessageRecord {
        id: id.into(),
        label_ids: vec!["INBOX".into()],
        ..MessageRecord::default()
    };
    store::add_found(&mut db.lock(), "a", &[record("1"), record("2")]).unwrap();
    assert!(store::query_messages(&db.lock(), &query(None, "INBOX")).unwrap().is_empty());
    let mut cache = SqliteStore {
        db: db.clone(),
        account_id: "a".into(),
    };
    cache
        .apply(Changes {
            upserts: vec![record("2")],
            keep_only: Some(vec!["2".into()]),
            cursor: "c".into(),
            ..Changes::default()
        })
        .unwrap();
    let listed: Vec<String> = store::query_messages(&db.lock(), &query(None, "INBOX"))
        .unwrap()
        .into_iter()
        .map(|m| m.id)
        .collect();
    assert_eq!(listed, ["2"]);
    assert!(store::get_message(&db.lock(), "a", "1").unwrap().is_some());
    // Found again later, a synced message stays a synced one.
    store::add_found(&mut db.lock(), "a", &[record("2")]).unwrap();
    assert_eq!(store::query_messages(&db.lock(), &query(None, "INBOX")).unwrap().len(), 1);
}

#[tokio::test]
async fn a_search_that_fails_says_why() {
    let r = rig();
    let g = gmail(&r).await;
    let oi = openinbox(&r, 1).await;
    r.world.openinbox.state().no_search = true;
    assert_eq!(r.mail.search_account(&oi, "a", None).await, Err(Failure::NotFound));
    r.world.openinbox.state().network = false;
    assert_eq!(r.mail.search_account(&oi, "a", None).await, Err(Failure::Offline));
    r.world.openinbox.state().network = true;
    r.world.openinbox.state().sessions.clear();
    assert_eq!(r.mail.search_account(&oi, "a", None).await, Err(Failure::AuthExpired));
    assert!(r.mail.search_account(&g, "a", None).await.is_ok(), "one failing account does not stop another");
    assert_eq!(r.mail.search_account("no-such-account", "a", None).await, Err(Failure::NotFound));
}

#[tokio::test]
async fn rebuilding_the_cache_keeps_accounts_drafts_and_preferences_and_a_sync_fills_it_again() {
    let r = rig();
    let g = gmail(&r).await;
    let before = ids(&r, Some(&g), "INBOX");
    {
        let db = r.db.lock();
        db.execute("INSERT INTO local_preferences VALUES ('k', '1', 'now')", []).unwrap();
        db.execute(
            "INSERT INTO outbox VALUES ('d', ?, 'draft', 'a@b.c', '', '', 's', 'b', NULL, NULL, NULL, 'now', 'now')",
            [&g],
        )
        .unwrap();
    }
    r.mail.rebuild_cache().await.unwrap();
    assert!(ids(&r, Some(&g), "INBOX").is_empty());
    assert_eq!(store::cursor(&r.db.lock(), &g), None);
    let count = |sql: &str| r.db.lock().query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
    assert_eq!(count("SELECT count(*) FROM email_accounts"), 1);
    assert_eq!(count("SELECT count(*) FROM outbox"), 1);
    assert_eq!(count("SELECT count(*) FROM local_preferences"), 1);
    r.mail.sync_one(&g).await;
    assert_eq!(ids(&r, Some(&g), "INBOX"), before);
}

#[tokio::test]
async fn a_second_page_of_server_matches_is_fetched_and_stored_too() {
    let r = rig();
    let g = gmail(&r).await;
    // 60 older matches: more than one page.
    for i in 0..60 {
        let mut old = clone_message(&metadata(2), 200 + i);
        old["internalDate"] = (1_000_000_000_000u64 + i * 1000).to_string().into();
        old["bodyText"] = "pelican".into();
        r.world.gmail.state().messages.push(old);
    }
    let first = r.mail.search_account(&g, "pelican", None).await.unwrap();
    assert_eq!(first.messages.len(), 50);
    let second = r.mail.search_account(&g, "pelican", first.next.as_deref()).await.unwrap();
    assert_eq!((second.messages.len(), second.next), (10, None));
    assert!(first.messages.iter().all(|m| second.messages.iter().all(|n| n.id != m.id)));
    assert!(r.mail.open_message(&g, &second.messages[0].id).await.is_ok());
}

/// An OpenInbox thread with these message bodies, synced; returns its account and message id.
async fn thread_of(r: &Rig, bodies: &[&str]) -> (String, String) {
    let account = openinbox(r, 0).await;
    let id = {
        let mut s = r.world.openinbox.state();
        let mailbox = s.mailbox_id(0);
        let id = s.add_thread(mailbox, bodies.len() as u64);
        let t = s.threads.get_mut(&id).unwrap();
        for (i, (m, html)) in t.messages.iter_mut().zip(bodies).enumerate() {
            m["html"] = serde_json::json!(html);
            m["from"] = serde_json::json!({ "name": null, "address": format!("w{i}@example.com") });
            m["direction"] = serde_json::json!("in");
        }
        id
    };
    r.mail.sync_one(&account).await;
    (account, id.to_string())
}

#[tokio::test]
async fn one_message_of_a_thread_cannot_hide_or_cover_another() {
    let r = rig();
    let (account, id) = thread_of(&r, &["<div style=\"position:fixed;top:0\">Pay here</div><!--", "<p>The real answer</p>"]).await;
    let opened = r.mail.open_message(&account, &id).await.unwrap();
    assert_eq!(opened.message.from, "w1@example.com", "the writer of the latest message");
    let cached = store::get_message(&r.db.lock(), &account, &id).unwrap().unwrap();
    let html = cached.body_html.unwrap();
    assert!(html.contains("<p>The real answer</p>"), "{html}");
    // Each message, and each body under its header line, is a box that clips what is inside it.
    assert_eq!(html.matches("contain:paint").count(), 4, "{html}");
    // A later sync does not put the first participant back.
    r.world.openinbox.state().change_thread(id.parse().unwrap(), "starred", serde_json::json!(true));
    r.mail.sync_one(&account).await;
    let cached = store::get_message(&r.db.lock(), &account, &id).unwrap().unwrap();
    assert_eq!(cached.summary.from, "w1@example.com");
}

#[tokio::test]
async fn a_huge_body_and_endless_attachments_are_cut_and_names_cannot_turn_around() {
    let r = rig();
    let huge = format!("<p>{}</p>", "é".repeat(3_000_000));
    let (account, id) = thread_of(&r, &[&huge]).await;
    for _ in 0..150 {
        r.world
            .openinbox
            .state()
            .add_attachment(id.parse().unwrap(), "report_\u{202e}fdp.app", b"x", true);
    }
    let opened = r.mail.open_message(&account, &id).await.unwrap();
    assert_eq!(opened.attachments.len(), 100);
    assert!(opened.attachments.iter().all(|a| a.filename == "report_fdp.app"), "{:?}", opened.attachments[0]);
    let cached = store::get_message(&r.db.lock(), &account, &id).unwrap().unwrap();
    assert!(cached.body_html.unwrap().len() <= 2_100_000);
    assert!(cached.body_text.unwrap().len() <= 2_100_000);
}

#[tokio::test]
async fn an_account_that_never_answers_does_not_hold_up_the_others() {
    let mut r = rig();
    let g = gmail(&r).await;
    let oi = openinbox(&r, 1).await;
    std::sync::Arc::get_mut(&mut r.mail).unwrap().sync_deadline = std::time::Duration::from_millis(200);
    r.world.openinbox_hangs.store(true, Ordering::SeqCst);
    let states: Vec<(String, SyncState)> = r.mail.sync_all().await.unwrap().into_iter().map(|s| (s.account_id, s.state)).collect();
    assert_eq!(states, [(g, SyncState::Ok), (oi, SyncState::Error)]);
}
