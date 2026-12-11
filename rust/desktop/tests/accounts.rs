//! Sign-in: Google through the loopback listener, OpenInbox with its password used once. Secrets stay in the vault.
mod support;

use harbor_core::api::{AccountStatus, ConnectError};
use harbor_core::provider::ProviderError;
use harbor_desktop::accounts::Google;
use std::sync::atomic::Ordering;
use std::time::Duration;
use support::common::openinbox::PASSWORD;
use support::{Browser, openinbox_settings, rig};

fn code(r: harbor_core::api::ConnectResult) -> (ConnectError, Option<String>) {
    let f = r.expect_err("not connected");
    (f.error, f.detail)
}

#[tokio::test]
async fn connects_gmail_with_state_and_a_verified_pkce_challenge_and_keeps_tokens_out_of_the_database() {
    let r = rig();
    let account = r.accounts.connect_gmail().await.unwrap();
    assert_eq!((account.email.as_str(), account.status), ("owner@example.com", AccountStatus::Connected));
    assert!(r.vault.items.lock().unwrap().values().any(|v| v.contains("refresh-secret-1")));
    let dump: String =
        r.db.lock()
            .query_row(
                "SELECT group_concat(provider_account_id || email_address || credential_ref) FROM email_accounts",
                [],
                |x| x.get(0),
            )
            .unwrap();
    assert!(!dump.contains("refresh-secret-1") && !dump.contains("access-1"));
    // Reconnecting the same Google account updates it.
    r.accounts.connect_gmail().await.unwrap();
    assert_eq!(r.accounts.list().unwrap().len(), 1);
}

#[tokio::test]
async fn a_forged_state_a_denial_and_a_timeout_connect_nothing() {
    let mut r = rig();
    *r.world.browser.lock().unwrap() = Browser::Deny;
    assert_eq!(code(r.accounts.connect_gmail().await).0, ConnectError::AccessDenied);
    *r.world.browser.lock().unwrap() = Browser::Away;
    let mail = r.mail;
    drop(mail);
    std::sync::Arc::get_mut(&mut r.accounts).unwrap().timeout = Duration::from_millis(300);
    assert_eq!(code(r.accounts.connect_gmail().await).0, ConnectError::Timeout);
    // A forged state is not an answer: nothing is exchanged and the app keeps waiting.
    *r.world.browser.lock().unwrap() = Browser::WrongState;
    assert_eq!(code(r.accounts.connect_gmail().await).0, ConnectError::Timeout);
    assert!(r.world.token_calls.lock().unwrap().is_empty(), "the code was not exchanged");
    assert!(r.accounts.list().unwrap().is_empty());
}

#[tokio::test]
async fn a_second_sign_in_cancels_the_pending_one() {
    let r = rig();
    *r.world.browser.lock().unwrap() = Browser::Away;
    let first = tokio::spawn({
        let accounts = r.accounts.clone();
        async move { accounts.connect_gmail().await }
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    *r.world.browser.lock().unwrap() = Browser::Approve;
    assert!(r.accounts.connect_gmail().await.is_ok());
    assert_eq!(code(first.await.unwrap()).0, ConnectError::Cancelled);
}

#[tokio::test]
async fn fails_closed_without_secure_storage_and_without_a_client_id() {
    let r = rig();
    r.vault.broken.store(true, Ordering::SeqCst);
    assert_eq!(code(r.accounts.connect_gmail().await).0, ConnectError::SecureStorageUnavailable);
    assert_eq!(
        code(r.accounts.connect_openinbox(&openinbox_settings(PASSWORD, "")).await).0,
        ConnectError::SecureStorageUnavailable
    );
    assert!(r.world.challenge.lock().unwrap().is_empty(), "no browser");
    assert!(r.world.openinbox.state().requests.is_empty(), "no request");
    let none = harbor_desktop::accounts::Accounts::new(
        r.db.clone(),
        r.vault.clone(),
        r.world.clone(),
        Google {
            client_id: None,
            client_secret: None,
        },
        |_| Ok(()),
    );
    assert_eq!(code(none.connect_gmail().await).0, ConnectError::NotConfigured);
}

#[tokio::test]
async fn refreshes_near_expiry_marks_a_revoked_grant_expired_and_offline_is_not_expired() {
    let r = rig();
    let id = r.accounts.connect_gmail().await.unwrap().id;
    r.world.token_calls.lock().unwrap().clear();
    assert_eq!(r.accounts.access_token(&id).await.unwrap(), "access-1");
    assert!(r.world.token_calls.lock().unwrap().is_empty(), "still valid");
    r.accounts.invalidate_access_token(&id);
    r.world.google_offline.store(true, Ordering::SeqCst);
    assert_eq!(r.accounts.access_token(&id).await.unwrap_err(), ProviderError::Network);
    assert_eq!(r.accounts.check().await.unwrap()[0].status, AccountStatus::Connected);
    r.world.google_offline.store(false, Ordering::SeqCst);
    r.world.grant_revoked.store(true, Ordering::SeqCst);
    assert_eq!(r.accounts.check().await.unwrap()[0].status, AccountStatus::AuthExpired);
    assert_eq!(r.accounts.access_token(&id).await.unwrap_err(), ProviderError::Unauthorized);
}

#[tokio::test]
async fn disconnect_removes_the_secret_and_the_row_and_does_not_end_google_access() {
    let r = rig();
    let id = r.accounts.connect_gmail().await.unwrap().id;
    let calls = r.world.token_calls.lock().unwrap().len();
    r.accounts.disconnect(&id).await.unwrap();
    // The old app shares the Google client: a revoke here would sign it out too.
    assert_eq!(r.world.token_calls.lock().unwrap().len(), calls);
    assert!(r.vault.items.lock().unwrap().is_empty() && r.accounts.list().unwrap().is_empty());
}

#[tokio::test]
async fn openinbox_keeps_only_the_session_cookies_and_never_the_password() {
    let r = rig();
    let account = r.accounts.connect_openinbox(&openinbox_settings(PASSWORD, "")).await.unwrap();
    let secrets: String = r.vault.items.lock().unwrap().values().cloned().collect();
    assert!(secrets.contains("oi_session") && !secrets.contains(PASSWORD));
    let rows: String =
        r.db.lock()
            .query_row("SELECT provider_account_id FROM email_accounts", [], |x| x.get(0))
            .unwrap();
    assert_eq!(rows, "me@faysl.example at https://mail.faysl.example");
    r.accounts.connect_openinbox(&openinbox_settings(PASSWORD, "")).await.unwrap();
    assert_eq!(r.accounts.list().unwrap().len(), 1);
    r.accounts.disconnect(&account.id).await.unwrap();
    assert!(r.world.openinbox.state().requests.iter().any(|q| q.1 == "/auth/logout"));
    assert!(r.world.token_calls.lock().unwrap().is_empty(), "Google is never called");
}

#[tokio::test]
async fn openinbox_failures_have_their_own_codes_and_save_nothing() {
    let r = rig();
    assert_eq!(
        code(r.accounts.connect_openinbox(&openinbox_settings("wrong", "")).await).0,
        ConnectError::AuthFailed
    );
    r.world.openinbox.state().totp = Some("123456".into());
    assert_eq!(
        code(r.accounts.connect_openinbox(&openinbox_settings(PASSWORD, "")).await).0,
        ConnectError::MfaRequired
    );
    assert!(r.vault.items.lock().unwrap().is_empty() && r.accounts.list().unwrap().is_empty());
    r.accounts.connect_openinbox(&openinbox_settings(PASSWORD, "123456")).await.unwrap();
    r.world.openinbox.state().network = false;
    assert_eq!(
        code(r.accounts.connect_openinbox(&openinbox_settings(PASSWORD, "")).await).0,
        ConnectError::Network
    );
    let mut insecure = openinbox_settings(PASSWORD, "");
    insecure.server = "http://mail.faysl.example".into();
    assert_eq!(
        code(r.accounts.connect_openinbox(&insecure).await),
        (ConnectError::Failed, Some("server_url".into()))
    );
}

#[tokio::test]
async fn no_token_is_anywhere_in_the_database_files() {
    let r = rig();
    r.accounts.connect_gmail().await.unwrap();
    r.mail.sync_all().await.unwrap();
    let file: String =
        r.db.lock()
            .query_row("SELECT file FROM pragma_database_list WHERE name = 'main'", [], |x| x.get(0))
            .unwrap();
    let mut bytes = std::fs::read(&file).unwrap();
    bytes.extend(std::fs::read(format!("{file}-wal")).unwrap_or_default());
    let holds = |needle: &str| bytes.windows(needle.len()).any(|w| w == needle.as_bytes());
    assert!(holds("owner@example.com"), "the files read are the ones in use");
    assert!(!holds("refresh-secret-1") && !holds("access-1"));
}

#[tokio::test]
async fn a_forged_request_does_not_end_the_sign_in() {
    let r = rig();
    *r.world.browser.lock().unwrap() = Browser::ForgedThenApprove;
    assert!(r.accounts.connect_gmail().await.is_ok());
}

#[tokio::test]
async fn a_token_refresh_that_ends_after_disconnect_stores_nothing() {
    let r = rig();
    let id = r.accounts.connect_gmail().await.unwrap().id;
    r.accounts.invalidate_access_token(&id);
    r.world.hold_refresh.store(true, Ordering::SeqCst);
    let refresh = tokio::spawn({
        let (accounts, id) = (r.accounts.clone(), id.clone());
        async move { accounts.access_token(&id).await }
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    r.accounts.disconnect(&id).await.unwrap();
    r.world.release.notify_one();
    assert!(refresh.await.unwrap().is_err());
    assert!(r.vault.items.lock().unwrap().is_empty(), "no sign-in is left behind");
}

#[tokio::test]
async fn gmail_is_an_option_that_a_build_without_google_does_not_offer() {
    let r = rig();
    assert!(r.accounts.gmail_available());
    let none = harbor_desktop::accounts::Accounts::new(
        r.db.clone(),
        r.vault.clone(),
        r.world.clone(),
        Google {
            client_id: None,
            client_secret: None,
        },
        |_| Ok(()),
    );
    assert!(!none.gmail_available());
}
