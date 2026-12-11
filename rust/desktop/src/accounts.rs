//! Account connection lifecycle. SQLite holds account rows with an opaque credential reference; tokens and session
//! cookies live only in the vault.
use crate::db::Db;
use crate::loopback;
use crate::vault::Vault;
use harbor_core::api::{AccountStatus, AccountSummary, ConnectError, ConnectFailure, ConnectResult, OpenInboxSettings, ProviderType};
use harbor_core::http::Http;
use harbor_core::oauth;
use harbor_core::openinbox::{Cookies, OpenInboxClient, server_origin};
use harbor_core::provider::ProviderError;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::oneshot;

const EXPIRY_SKEW_MS: i64 = 60_000;

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

#[derive(Serialize, Deserialize)]
struct SavedTokens {
    access_token: String,
    refresh_token: String,
    expires_at: i64,
}

/// What the vault keeps for an OpenInbox account: the server and its session cookies. Never the password.
#[derive(Serialize, Deserialize)]
struct SavedOpenInbox {
    origin: String,
    email: String,
    cookies: Cookies,
}

#[derive(Clone)]
pub struct Google {
    pub client_id: Option<String>,
    /// Desktop-client secret; required by Google's token endpoint, not confidential.
    pub client_secret: Option<String>,
}

type OpenBrowser = Box<dyn Fn(&str) -> Result<(), String> + Send + Sync>;

pub struct Accounts<H> {
    db: Db,
    vault: Arc<dyn Vault>,
    http: H,
    google: Google,
    open_browser: OpenBrowser,
    pub timeout: Duration,
    /// Cancels the sign-in that is waiting for the browser, if any.
    pending: Mutex<Option<oneshot::Sender<()>>>,
    /// Held while a saved sign-in is rewritten or removed, so a late write cannot bring a removed one back.
    secrets: Mutex<()>,
}

struct Row {
    provider: ProviderType,
    status: AccountStatus,
    credential: String,
}

fn provider_of(s: String) -> ProviderType {
    if s == "openinbox" { ProviderType::OpenInbox } else { ProviderType::Gmail }
}

fn status_of(s: String) -> AccountStatus {
    if s == "connected" {
        AccountStatus::Connected
    } else {
        AccountStatus::AuthExpired
    }
}

fn failed(error: ConnectError) -> ConnectResult {
    Err(ConnectFailure { error, detail: None })
}

/// OAuth error codes are sanitized (`[a-z0-9_]`), so they are safe to show for diagnosis.
fn oauth_failure(code: String) -> ConnectResult {
    match code.as_str() {
        "access_denied" => failed(ConnectError::AccessDenied),
        "timeout" => failed(ConnectError::Timeout),
        "network" => failed(ConnectError::Network),
        _ => Err(ConnectFailure {
            error: ConnectError::Failed,
            detail: Some(code),
        }),
    }
}

fn random() -> Result<String, ProviderError> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| ProviderError::Store)?;
    Ok(oauth::token_from(&bytes))
}

impl<H: Http> Accounts<H> {
    pub fn new(db: Db, vault: Arc<dyn Vault>, http: H, google: Google, open_browser: impl Fn(&str) -> Result<(), String> + Send + Sync + 'static) -> Self {
        Accounts {
            db,
            vault,
            http,
            google,
            open_browser: Box::new(open_browser),
            timeout: Duration::from_secs(300),
            pending: Mutex::new(None),
            secrets: Mutex::new(()),
        }
    }

    /// Gmail is an option: a build without a Google client does not offer it.
    pub fn gmail_available(&self) -> bool {
        self.google.client_id.is_some()
    }

    pub fn list(&self) -> Result<Vec<AccountSummary>, ProviderError> {
        let db = self.db.lock();
        let run = || -> rusqlite::Result<Vec<AccountSummary>> {
            db.prepare("SELECT id, provider_type, email_address, connection_status FROM email_accounts ORDER BY created_at, rowid")?
                .query_map([], |r| {
                    Ok(AccountSummary {
                        id: r.get(0)?,
                        provider: provider_of(r.get(1)?),
                        email: r.get(2)?,
                        status: status_of(r.get(3)?),
                    })
                })?
                .collect()
        };
        run().map_err(|_| ProviderError::Store)
    }

    pub fn find(&self, id: &str) -> Option<AccountSummary> {
        self.list().ok()?.into_iter().find(|a| a.id == id)
    }

    fn row(&self, id: &str) -> Result<Row, ProviderError> {
        self.db
            .lock()
            .query_row(
                "SELECT provider_type, connection_status, credential_ref FROM email_accounts WHERE id = ?",
                [id],
                |r| {
                    Ok(Row {
                        provider: provider_of(r.get(0)?),
                        status: status_of(r.get(1)?),
                        credential: r.get(2)?,
                    })
                },
            )
            .map_err(|_| ProviderError::NotFound)
    }

    pub fn mark_auth_expired(&self, id: &str) {
        let _ = self.db.lock().execute(
            "UPDATE email_accounts SET connection_status = 'auth_expired', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
            [id],
        );
    }

    fn secret<T: for<'a> Deserialize<'a>>(&self, credential: &str) -> Result<Option<T>, ProviderError> {
        let raw = self.vault.get(credential).map_err(|_| ProviderError::Store)?;
        Ok(raw.and_then(|r| serde_json::from_str(&r).ok()))
    }

    fn put(&self, credential: &str, value: &impl Serialize) -> Result<(), ProviderError> {
        let json = serde_json::to_string(value).map_err(|_| ProviderError::Store)?;
        self.vault.put(credential, &json).map_err(|_| ProviderError::Store)
    }

    /// Reconnecting the same account updates its row instead of adding a duplicate.
    fn save(&self, provider: ProviderType, provider_id: &str, email: &str, secret: &impl Serialize) -> Result<AccountSummary, ProviderError> {
        let kind = if provider == ProviderType::Gmail { "gmail" } else { "openinbox" };
        let existing: Option<(String, String)> = self
            .db
            .lock()
            .query_row(
                "SELECT id, credential_ref FROM email_accounts WHERE provider_type = ? AND provider_account_id = ?",
                params![kind, provider_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|_| ProviderError::Store)?;
        let (id, credential) = existing.unwrap_or_else(|| (uuid::Uuid::new_v4().to_string(), uuid::Uuid::new_v4().to_string()));
        // The secret first: a crash between the two steps leaves an unused Keychain item, never a row without one.
        self.put(&credential, secret)?;
        self.db
            .lock()
            .execute(
                "INSERT INTO email_accounts (id, provider_type, provider_account_id, email_address, connection_status, credential_ref, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 'connected', ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                 ON CONFLICT (provider_type, provider_account_id)
                 DO UPDATE SET email_address = excluded.email_address, connection_status = 'connected', updated_at = excluded.updated_at",
                params![id, kind, provider_id, email, credential],
            )
            .map_err(|_| ProviderError::Store)?;
        Ok(AccountSummary {
            id,
            provider,
            email: email.into(),
            status: AccountStatus::Connected,
        })
    }

    /// Google sign-in in the system browser. A new call cancels a pending one.
    pub async fn connect_gmail(&self) -> ConnectResult {
        let Some(client_id) = self.google.client_id.clone() else {
            return failed(ConnectError::NotConfigured);
        };
        // Fail closed before any browser or network activity.
        if !self.vault.available() {
            return failed(ConnectError::SecureStorageUnavailable);
        }
        let (cancel, cancelled) = oneshot::channel();
        // Replacing the sender drops the old one, which cancels the earlier attempt.
        *self.pending.lock().unwrap_or_else(|p| p.into_inner()) = Some(cancel);
        tokio::select! {
            biased;
            _ = cancelled => failed(ConnectError::Cancelled),
            result = self.sign_in(&client_id) => result,
        }
    }

    async fn sign_in(&self, client_id: &str) -> ConnectResult {
        let (Ok(state), Ok(verifier)) = (random(), random()) else {
            return failed(ConnectError::Failed);
        };
        let receiver = match loopback::start().await {
            Ok(r) => r,
            Err(code) => return oauth_failure(code),
        };
        let redirect = receiver.redirect_uri.clone();
        let url = oauth::authorization_url(client_id, &redirect, &state, &oauth::pkce_challenge(&verifier));
        if (self.open_browser)(&url).is_err() {
            return failed(ConnectError::Failed);
        }
        let code = match receiver.code(&state, self.timeout).await {
            Ok(code) => code,
            Err(e) => return oauth_failure(e),
        };
        let client = oauth::Client {
            id: client_id,
            secret: self.google.client_secret.as_deref(),
        };
        match oauth::exchange_code(&self.http, &client, &code, &verifier, &redirect, now_ms()).await {
            Ok((t, identity)) => {
                let saved = SavedTokens {
                    access_token: t.access_token,
                    refresh_token: t.refresh_token,
                    expires_at: t.expires_at,
                };
                self.save(ProviderType::Gmail, &identity.sub, &identity.email, &saved)
                    .or_else(|e| oauth_failure(e.to_string()))
            }
            Err(e) => oauth_failure(e.0),
        }
    }

    /// Only the session cookies are saved; the password is used for this one login and never stored. A 2FA account
    /// first answers `MfaRequired`; the form then asks for the code and calls again with it.
    pub async fn connect_openinbox(&self, s: &OpenInboxSettings) -> ConnectResult {
        let Some(origin) = server_origin(&s.server) else {
            return Err(ConnectFailure {
                error: ConnectError::Failed,
                detail: Some("server_url".into()),
            });
        };
        if !self.vault.available() {
            return failed(ConnectError::SecureStorageUnavailable);
        }
        let client = OpenInboxClient::new(origin.clone(), &self.http, Cookies::default());
        let email = s.email.trim();
        if let Err(e) = client.login(email, &s.password, Some(s.code.as_str())).await {
            use ProviderError as P;
            return match e {
                P::Unauthorized => failed(ConnectError::AuthFailed),
                P::MfaRequired => failed(ConnectError::MfaRequired),
                P::PasswordChangeRequired => failed(ConnectError::PasswordChangeRequired),
                P::RateLimited => failed(ConnectError::RateLimited),
                P::UnsupportedServer => failed(ConnectError::UnsupportedServer),
                P::Network => failed(ConnectError::Network),
                other => Err(ConnectFailure {
                    error: ConnectError::Failed,
                    detail: Some(other.to_string()),
                }),
            };
        }
        let saved = SavedOpenInbox {
            origin: origin.clone(),
            email: email.into(),
            cookies: client.cookies(),
        };
        // The login is sent as typed; the account key is lowercased so a reconnect matches.
        self.save(ProviderType::OpenInbox, &format!("{} at {origin}", email.to_lowercase()), email, &saved)
            .or_else(|e| oauth_failure(e.to_string()))
    }

    /// A client carrying the account's saved session. `Err(Unauthorized)` (and the account marked expired) when there
    /// is none. Call `save_cookies` after using it: the server extends the session as it is used.
    pub fn openinbox_client(&self, id: &str) -> Result<OpenInboxClient<&H>, ProviderError> {
        let row = self.row(id)?;
        if row.provider != ProviderType::OpenInbox {
            return Err(ProviderError::NotFound);
        }
        let saved = if row.status == AccountStatus::Connected {
            self.secret::<SavedOpenInbox>(&row.credential)?
        } else {
            None
        };
        let Some(saved) = saved else {
            self.mark_auth_expired(id);
            return Err(ProviderError::Unauthorized);
        };
        Ok(OpenInboxClient::new(saved.origin, &self.http, saved.cookies))
    }

    fn secrets(&self) -> std::sync::MutexGuard<'_, ()> {
        self.secrets.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn save_cookies(&self, id: &str, cookies: Cookies) {
        let _held = self.secrets();
        let Ok(row) = self.row(id) else { return }; // disconnected meanwhile
        if let Ok(Some(saved)) = self.secret::<SavedOpenInbox>(&row.credential) {
            let _ = self.put(&row.credential, &SavedOpenInbox { cookies, ..saved });
        }
    }

    /// A valid Gmail access token, refreshed if needed. A revoked or expired grant marks the account expired.
    pub async fn access_token(&self, id: &str) -> Result<String, ProviderError> {
        let row = self.row(id)?;
        if row.status == AccountStatus::AuthExpired {
            return Err(ProviderError::Unauthorized);
        }
        let Some(tokens) = self.secret::<SavedTokens>(&row.credential)? else {
            self.mark_auth_expired(id);
            return Err(ProviderError::Unauthorized);
        };
        if tokens.expires_at - EXPIRY_SKEW_MS > now_ms() {
            return Ok(tokens.access_token);
        }
        let client_id = self.google.client_id.as_deref().ok_or(ProviderError::BadResponse)?;
        let client = oauth::Client {
            id: client_id,
            secret: self.google.client_secret.as_deref(),
        };
        match oauth::refresh(&self.http, &client, &tokens.refresh_token, now_ms()).await {
            Ok(t) => {
                let _held = self.secrets();
                // Disconnected while Google answered: nothing is stored.
                self.row(id)?;
                self.put(
                    &row.credential,
                    &SavedTokens {
                        access_token: t.access_token.clone(),
                        refresh_token: t.refresh_token,
                        expires_at: t.expires_at,
                    },
                )?;
                Ok(t.access_token)
            }
            Err(e) if e.0 == "invalid_grant" => {
                self.mark_auth_expired(id);
                Err(ProviderError::Unauthorized)
            }
            Err(e) if e.0 == "network" => Err(ProviderError::Network),
            Err(_) => Err(ProviderError::BadResponse),
        }
    }

    /// Forgets the cached access token (after a 401), so the next `access_token` refreshes.
    pub fn invalidate_access_token(&self, id: &str) {
        let _held = self.secrets();
        let Ok(row) = self.row(id) else { return };
        if let Ok(Some(tokens)) = self.secret::<SavedTokens>(&row.credential) {
            let _ = self.put(&row.credential, &SavedTokens { expires_at: 0, ..tokens });
        }
    }

    /// Checks every connected Gmail account (OpenInbox sessions are checked by sync). Offline is not expired.
    pub async fn check(&self) -> Result<Vec<AccountSummary>, ProviderError> {
        for a in self.list()? {
            if a.status == AccountStatus::Connected && a.provider == ProviderType::Gmail {
                let _ = self.access_token(&a.id).await;
            }
        }
        self.list()
    }

    /// Removes the account from this app: its saved sign-in, then its row (cached mail goes with it, drafts stay).
    /// Google access is not revoked: the old app uses the same Google client, so a revoke would sign it out too.
    /// OpenInbox signs out this app's own session (best effort, e.g. offline).
    pub async fn disconnect(&self, id: &str) -> Result<(), ProviderError> {
        let row = self.row(id)?;
        if row.provider == ProviderType::OpenInbox
            && let Ok(Some(s)) = self.secret::<SavedOpenInbox>(&row.credential)
        {
            let client = OpenInboxClient::new(s.origin, &self.http, s.cookies);
            let _ = client.post_only("/auth/logout", serde_json::json!({})).await;
        }
        let _held = self.secrets();
        self.vault.delete(&row.credential).map_err(|_| ProviderError::Store)?;
        self.db
            .lock()
            .execute("DELETE FROM email_accounts WHERE id = ?", [id])
            .map(drop)
            .map_err(|_| ProviderError::Store)
    }
}
