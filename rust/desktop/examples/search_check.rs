//! Owner's check of search on the real Gmail accounts, through the app's own code. Reads mail only; it changes
//! nothing at the provider. Run it on a COPY of the data folder, because search matches are stored:
//! `cargo run -p harbor-desktop --example search_check -- <copy-of-data-folder> <query>...`
//! macOS asks to let this program use each saved sign-in. Prints counts and dates only: no addresses, no subjects.
use harbor_core::api::{AccountStatus, ProviderType};
use harbor_desktop::accounts::{Accounts, Google};
use harbor_desktop::db::{self, Db};
use harbor_desktop::mail::Mail;
use harbor_desktop::{http, store, vault};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

/// `yyyy-mm` of an epoch in milliseconds (days-to-civil, so no date library).
fn month(ms: i64) -> String {
    let z = ms.div_euclid(86_400_000) + 719_468;
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    format!("{}-{m:02}", yoe + z.div_euclid(146_097) * 400 + i64::from(m <= 2))
}

fn main() {
    let mut args = std::env::args().skip(1);
    let dir = PathBuf::from(args.next().expect("a copy of the data folder"));
    let queries: Vec<String> = args.collect();
    assert!(!dir.ends_with("MailPilot-rust"), "run it on a copy, not on the app's folder");

    let value = |v: Option<&str>| v.filter(|v| !v.is_empty()).map(String::from);
    let google = Google {
        client_id: value(option_env!("MAILPILOT_GOOGLE_CLIENT_ID")),
        client_secret: value(option_env!("MAILPILOT_GOOGLE_CLIENT_SECRET")),
    };
    let db = Db::new(db::open(&dir.join("mailpilot.db")).expect("database"));
    let client = http::Client::new().expect("http");
    let accounts = Arc::new(Accounts::new(db.clone(), Arc::new(vault::Keychain), client.clone(), google, |_| {
        Err("no browser".into())
    }));
    let mail = Mail::new(db.clone(), accounts.clone(), client);

    tauri::async_runtime::block_on(async {
        let gmail = accounts.list().expect("accounts").into_iter().filter(|a| a.provider == ProviderType::Gmail);
        for (n, account) in gmail.enumerate() {
            let saved: HashSet<String> = db
                .lock()
                .prepare("SELECT provider_message_id FROM email_messages WHERE account_id = ? AND search_only = 0")
                .and_then(|mut s| s.query_map([&account.id], |r| r.get(0))?.collect())
                .expect("saved ids");
            let status = if account.status == AccountStatus::Connected {
                "connected"
            } else {
                "sign-in expired"
            };
            println!("Gmail #{}: {status}, {} messages saved", n + 1, saved.len());
            for query in &queries {
                let local = store::search_saved(&db.lock(), query).expect("saved search");
                let local = local.iter().filter(|m| m.account_id == account.id).count();
                // Two pages, to see that the second one is older and new.
                let mut page: Option<String> = None;
                for number in 1..=2 {
                    match mail.search_account(&account.id, query, page.as_deref()).await {
                        Err(failure) => println!("  \"{query}\" page {number}: Gmail FAILED: {failure:?}"),
                        Ok(answer) => {
                            let hits = answer.messages;
                            let older: Vec<_> = hits.iter().filter(|m| !saved.contains(&m.id)).collect();
                            let span = match (hits.iter().map(|m| m.date).min(), hits.iter().map(|m| m.date).max()) {
                                (Some(a), Some(b)) => format!(", {} to {}", month(a), month(b)),
                                _ => String::new(),
                            };
                            println!(
                                "  \"{query}\" page {number}: saved {local}, Gmail {}{span}; {} not in the saved mail; more: {}",
                                hits.len(),
                                older.len(),
                                answer.next.is_some()
                            );
                            if let Some(first) = older.first() {
                                match mail.open_message(&account.id, &first.id).await {
                                    Ok(opened) => println!(
                                        "    opening one of them: ok, body {}",
                                        if opened.body_url.is_some() { "present" } else { "empty" }
                                    ),
                                    Err(failure) => println!("    opening one of them: FAILED: {failure:?}"),
                                }
                            }
                            page = answer.next;
                        }
                    }
                    if page.is_none() {
                        break;
                    }
                }
            }
        }
    });
}
