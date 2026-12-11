//! Speed with a large cache, against the owner's limits (2026-12-11): list under 50 ms, search under 300 ms. Not part of
//! the normal run:
//! `cargo test --release -p harbor-desktop --test speed -- --ignored --nocapture`
mod support;

use harbor_core::api::MessageQuery;
use harbor_desktop::store;
use std::time::Instant;
use support::memory_db;

#[test]
#[ignore = "a measurement, run by hand"]
fn fifty_thousand_saved_messages() {
    let db = memory_db(); // a real file, as in the app
    {
        let mut db = db.lock();
        let tx = db.transaction().unwrap();
        for a in 0..10 {
            tx.execute(
                "INSERT INTO email_accounts VALUES (?1, 'gmail', ?1, ?1, 'connected', ?1, 't', 't')",
                [format!("a{a}")],
            )
            .unwrap();
        }
        let body = "The quarterly report is attached with notes for the next meeting. ".repeat(30); // about 2 KB
        for i in 0..50_000 {
            let account = format!("a{}", i % 10);
            tx.execute(
                "INSERT INTO email_messages (account_id, provider_message_id, provider_thread_id, from_header, to_header, cc_header,
                   subject, snippet, received_at, unread, starred, body_text)
                 VALUES (?1, ?2, ?2, 'Sam <sam@example.com>', 'me@example.com', '', 'Weekly update', 'Short preview of the message', ?3, ?4, 0, ?5)",
                rusqlite::params![account, i.to_string(), i, i % 7 == 0, body],
            )
            .unwrap();
            tx.execute("INSERT INTO message_folder_memberships VALUES (?, ?, 'INBOX')", [&account, &i.to_string()])
                .unwrap();
        }
        tx.commit().unwrap();
    }
    let query = MessageQuery {
        account_id: None,
        label_id: "INBOX".into(),
        unread_only: false,
        starred_only: false,
    };
    let time = |name: &str, limit: u128, work: &dyn Fn() -> usize| {
        let mut times: Vec<u128> = Vec::new();
        let mut size = 0;
        for _ in 0..5 {
            let start = Instant::now();
            size = work();
            times.push(start.elapsed().as_millis());
        }
        times.sort();
        println!("{name}: median {} ms, worst {} ms ({size} rows)", times[2], times[4]);
        assert!(times[2] < limit, "{name} took {} ms, limit {limit} ms", times[2]);
    };
    time("unified inbox list", 50, &|| store::query_messages(&db.lock(), &query).unwrap().len());
    time("unread counts", 50, &|| store::unread_counts(&db.lock()).unwrap().len());
    time("search, many matches", 300, &|| store::search_saved(&db.lock(), "report").unwrap().len());
    time("search, no match", 300, &|| store::search_saved(&db.lock(), "pelican").unwrap().len());
}
