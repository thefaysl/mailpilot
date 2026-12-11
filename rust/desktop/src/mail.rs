//! Mail for every connected account through the provider contract: sync, open (body fetched and sanitized on first
//! open), actions, send and attachments. Nothing provider-specific beyond choosing the session and its auth handling.
use crate::accounts::Accounts;
use crate::attachments;
use crate::db::Db;
use crate::message;
use crate::store::{self, Cached, SqliteStore};
use futures_util::future::{join, join_all};
use harbor_core::api::{
    AccountStatus, AccountSummary, Action, ActionResult, Failure, MessageState, OpenMessageResult, OpenedMessage, ProviderType, SearchPage, SearchResult,
    SyncState, SyncStatus,
};
use harbor_core::compose::{OutgoingMessage, SendError};
use harbor_core::gmail::{GmailClient, GmailSession, TokenSource};
use harbor_core::http::Http;
use harbor_core::openinbox::OpenInboxSession;
use harbor_core::provider::AttachmentInfo;
use harbor_core::provider::{AttachmentData, Body, Found, MailSession, ProviderError, SyncResult, SyncStore};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Mutex as AsyncMutex;

pub struct AccountToken<H> {
    accounts: Arc<Accounts<H>>,
    id: String,
}

impl<H: Http> TokenSource for AccountToken<H> {
    async fn token(&self) -> Result<String, ProviderError> {
        self.accounts.access_token(&self.id).await
    }
}

fn unauthorized<T>(r: &Result<T, ProviderError>) -> bool {
    matches!(r, Err(ProviderError::Unauthorized))
}

/// One call on an account's session: once more if Gmail refused the token, then the session is settled.
macro_rules! attempt {
    ($mail:ident, $account:ident, $session:ident, $refused:expr, $call:expr) => {{
        let mut result = $call;
        if $mail.retry_after($account, &$session, $refused(&result)) {
            result = $call;
        }
        $mail.settle($account, &$session, $refused(&result));
        result
    }};
}

/// The provider session of one account.
enum Session<'a, H> {
    Gmail(GmailSession<&'a H, AccountToken<H>>),
    OpenInbox(OpenInboxSession<&'a H>),
}

macro_rules! either {
    ($session:expr, $s:ident => $call:expr) => {
        match $session {
            Session::Gmail($s) => $call.await,
            Session::OpenInbox($s) => $call.await,
        }
    };
}

impl<H: Http> Session<'_, H> {
    async fn sync(&self, store: &mut dyn SyncStore) -> Result<SyncResult, ProviderError> {
        either!(self, s => s.sync(store))
    }
    async fn body(&self, id: &str) -> Result<Body, ProviderError> {
        either!(self, s => s.body(id))
    }
    async fn search(&self, query: &str, page: Option<&str>, limit: usize) -> Result<Found, ProviderError> {
        either!(self, s => s.search(query, page, limit))
    }
    async fn act(&self, id: &str, action: Action) -> Result<Vec<String>, ProviderError> {
        either!(self, s => s.act(id, action))
    }
    async fn attachment(&self, id: &str, attachment: &str) -> Result<AttachmentData, ProviderError> {
        either!(self, s => s.attachment(id, attachment))
    }
    async fn send(&self, m: &OutgoingMessage) -> Result<String, SendError> {
        either!(self, s => s.send(m))
    }
}

pub fn sync_state(e: ProviderError) -> SyncState {
    match e {
        ProviderError::Unauthorized => SyncState::AuthExpired,
        ProviderError::Network => SyncState::Offline,
        ProviderError::RateLimited => SyncState::RateLimited,
        _ => SyncState::Error,
    }
}

pub fn failure(e: ProviderError) -> Failure {
    match e {
        ProviderError::NotFound => Failure::NotFound,
        ProviderError::InsufficientScope => Failure::NeedsPermission,
        ProviderError::Unauthorized => Failure::AuthExpired,
        ProviderError::Network => Failure::Offline,
        ProviderError::RateLimited => Failure::RateLimited,
        _ => Failure::Error,
    }
}

const SEARCH_PER_ACCOUNT: usize = 50;
/// The most attachments of one message that are listed: more would freeze the window.
const FILE_LIMIT: usize = 100;

type Queue = Mutex<HashMap<String, Arc<AsyncMutex<()>>>>;

/// One lock per key; tokio's lock is first come, first served, so waiting work keeps its order.
fn lock_for(queue: &Queue, key: &str) -> Arc<AsyncMutex<()>> {
    let mut map = queue.lock().unwrap_or_else(|p| p.into_inner());
    map.retain(|_, l| Arc::strong_count(l) > 1);
    map.entry(key.to_string()).or_default().clone()
}

pub struct Mail<H> {
    db: Db,
    pub accounts: Arc<Accounts<H>>,
    http: H,
    /// The longest one account's sync may take, so a server that stalls cannot hold up the others.
    pub sync_deadline: Duration,
    /// One sync per account at a time.
    syncing: Queue,
    /// One action per message at a time, so answers (and cache writes) arrive in order.
    acting: Queue,
}

impl<H: Http> Mail<H> {
    pub fn new(db: Db, accounts: Arc<Accounts<H>>, http: H) -> Self {
        Mail {
            db,
            accounts,
            http,
            sync_deadline: Duration::from_secs(300),
            syncing: Queue::default(),
            acting: Queue::default(),
        }
    }

    /// OpenInbox mailboxes already owned by a connected login on the same server that was connected earlier: one login
    /// syncs each mailbox, so a mailbox visible to two of your logins shows once. Ownership is that login's cursor.
    fn claimed_before(&self, account: &str) -> HashSet<String> {
        let origin = |id: &str| {
            let db = self.db.lock();
            let provider_id: String = db
                .query_row("SELECT provider_account_id FROM email_accounts WHERE id = ?", [id], |r| r.get(0))
                .unwrap_or_default();
            provider_id.rsplit(" at ").next().unwrap_or_default().to_string()
        };
        let mine = origin(account);
        let mut claimed = HashSet::new();
        for a in self
            .accounts
            .list()
            .unwrap_or_default()
            .iter()
            .filter(|a| a.provider == ProviderType::OpenInbox)
            .take_while(|a| a.id != account)
        {
            if a.status != AccountStatus::Connected || origin(&a.id) != mine {
                continue;
            }
            let cursor = store::cursor(&self.db.lock(), &a.id);
            let owned: HashMap<String, serde_json::Value> = cursor.and_then(|c| serde_json::from_str(&c).ok()).unwrap_or_default();
            claimed.extend(owned.into_keys());
        }
        claimed
    }

    fn session(&self, account: &str) -> Result<Session<'_, H>, ProviderError> {
        let summary = self.accounts.find(account).ok_or(ProviderError::NotFound)?;
        Ok(match summary.provider {
            ProviderType::Gmail => {
                let token = AccountToken {
                    accounts: self.accounts.clone(),
                    id: account.into(),
                };
                Session::Gmail(GmailSession {
                    client: GmailClient::new(&self.http, token),
                    email: summary.email,
                })
            }
            ProviderType::OpenInbox => {
                let client = self.accounts.openinbox_client(account)?;
                Session::OpenInbox(OpenInboxSession {
                    client,
                    email: summary.email,
                    exclude: self.claimed_before(account),
                })
            }
        })
    }

    /// True when the call should run once more: Gmail refused the token, so the next one is refreshed.
    fn retry_after(&self, account: &str, session: &Session<'_, H>, unauthorized: bool) -> bool {
        let retry = unauthorized && matches!(session, Session::Gmail(_));
        if retry {
            self.accounts.invalidate_access_token(account);
        }
        retry
    }

    /// After a call: an OpenInbox session cannot be refreshed without the password (never stored), so a 401 marks the
    /// account expired; the server extends the session while it is used, so the newest cookies are kept.
    fn settle(&self, account: &str, session: &Session<'_, H>, unauthorized: bool) {
        if let Session::OpenInbox(s) = session {
            if unauthorized {
                self.accounts.mark_auth_expired(account);
            }
            self.accounts.save_cookies(account, s.client.cookies());
        }
    }

    pub async fn sync_one(&self, account: &str) -> SyncStatus {
        let lock = lock_for(&self.syncing, account);
        let _turn = lock.lock().await;
        // Dropped at the deadline, a sync leaves the cache and its cursor as they were.
        let state = match tokio::time::timeout(self.sync_deadline, self.try_sync(account)).await {
            Ok(Ok(())) => SyncState::Ok,
            Ok(Err(e)) => sync_state(e),
            Err(_) => SyncState::Error,
        };
        SyncStatus {
            account_id: account.into(),
            state,
        }
    }

    async fn try_sync(&self, account: &str) -> Result<(), ProviderError> {
        let session = self.session(account)?;
        let mut cache = SqliteStore {
            db: self.db.clone(),
            account_id: account.into(),
        };
        attempt!(self, account, session, unauthorized, session.sync(&mut cache).await).map(drop)
    }

    /// Gmail accounts sync in parallel. OpenInbox logins sync one after another in connection order, so the first
    /// login that can see a shared mailbox owns it before the next one looks. One failure never stops the others.
    pub async fn sync_all(&self) -> Result<Vec<SyncStatus>, ProviderError> {
        let list = self.accounts.list()?;
        let one = |a: AccountSummary| async move {
            match a.status {
                AccountStatus::AuthExpired => SyncStatus {
                    account_id: a.id,
                    state: SyncState::AuthExpired,
                },
                AccountStatus::Connected => self.sync_one(&a.id).await,
            }
        };
        let gmail = join_all(list.iter().filter(|a| a.provider == ProviderType::Gmail).cloned().map(one));
        let in_order = async {
            let mut done = Vec::new();
            for a in list.iter().filter(|a| a.provider == ProviderType::OpenInbox) {
                done.push(one(a.clone()).await);
            }
            done
        };
        let (mut all, rest) = join(gmail, in_order).await;
        all.extend(rest);
        Ok(list.iter().filter_map(|a| all.iter().find(|s| s.account_id == a.id).cloned()).collect())
    }

    fn cached(&self, account: &str, message: &str) -> Option<Cached> {
        store::get_message(&self.db.lock(), account, message).ok().flatten()
    }

    async fn fetch_body(&self, account: &str, message: &str) -> Result<Body, ProviderError> {
        let session = self.session(account)?;
        attempt!(self, account, session, unauthorized, session.body(message).await)
    }

    pub async fn open_message(&self, account: &str, message: &str) -> OpenMessageResult {
        let (Some(summary), Some(mut cached)) = (self.accounts.find(account), self.cached(account, message)) else {
            return Err(Failure::NotFound);
        };
        let has_body = cached.body_html.is_some() || cached.body_text.is_some();
        // A body copied without its attachment list (only a count) is read once more.
        let unlisted = cached.attachment_count.unwrap_or(0) > 0 && cached.attachments.is_empty();
        if !has_body || unlisted {
            match self.fetch_body(account, message).await {
                Ok(mut body) => {
                    let (html, text) = message::cached_body(&mut body);
                    body.attachments.truncate(FILE_LIMIT);
                    {
                        let mut db = self.db.lock();
                        store::save_body(&mut db, account, message, html.as_deref(), text.as_deref(), &body.attachments).map_err(|_| Failure::Error)?;
                        if let Some(from) = body.sender {
                            store::set_sender(&db, account, message, &from).map_err(|_| Failure::Error)?;
                            cached.summary.from = from;
                        }
                    }
                    (cached.body_html, cached.body_text, cached.attachments) = (html, text, body.attachments);
                }
                Err(_) if has_body => {} // show what is saved
                Err(e) => return Err(failure(e)),
            }
        }
        let has_text = cached.body_html.is_some() || cached.body_text.as_deref().is_some_and(|t| !t.is_empty());
        Ok(OpenedMessage {
            body_url: has_text.then(|| message::url(account, message)),
            account_email: summary.email,
            provider: summary.provider,
            message: cached.summary,
            labels: cached.labels,
            attachments: cached
                .attachments
                .into_iter()
                .take(FILE_LIMIT)
                // The sender's names, without characters that turn their reading order around.
                .map(|a| AttachmentInfo {
                    filename: attachments::visible_name(&a.filename),
                    ..a
                })
                .collect(),
        })
    }

    /// One page of one account's own search. The matches are stored, so they open like any other message.
    pub async fn search_account(&self, account: &str, query: &str, page: Option<&str>) -> SearchResult {
        let session = self.session(account).map_err(failure)?;
        let found = attempt!(self, account, session, unauthorized, session.search(query, page, SEARCH_PER_ACCOUNT).await).map_err(failure)?;
        store::add_found(&mut self.db.lock(), account, &found.records).map_err(|_| Failure::Error)?;
        Ok(SearchPage {
            messages: found.records.iter().filter_map(|m| self.cached(account, &m.id)).map(|c| c.summary).collect(),
            next: found.next,
        })
    }

    /// Waits for running syncs, then forgets the saved mail. The next sync downloads it again.
    pub async fn rebuild_cache(&self) -> Result<(), ProviderError> {
        let locks: Vec<_> = self.accounts.list()?.iter().map(|a| lock_for(&self.syncing, &a.id)).collect();
        let mut turns = Vec::new();
        for lock in &locks {
            turns.push(lock.lock().await);
        }
        store::clear_cache(&mut self.db.lock()).map_err(|_| ProviderError::Store)
    }

    /// Changes the message at the provider first; the cache is updated only from the provider's answer.
    pub async fn act(&self, account: &str, message: &str, action: Action) -> ActionResult {
        let lock = lock_for(&self.acting, &format!("{account}/{message}"));
        let _turn = lock.lock().await;
        if self.accounts.find(account).is_none() || self.cached(account, message).is_none() {
            return Err(Failure::NotFound);
        }
        let session = self.session(account).map_err(failure)?;
        let result = attempt!(self, account, session, unauthorized, session.act(message, action).await);
        match result {
            Ok(labels) => {
                let applied = store::apply_labels(&mut self.db.lock(), account, message, &labels).map_err(|_| Failure::Error)?;
                // Applied at the provider but the local copy vanished meanwhile (a sync removed it).
                let now = applied.then(|| self.cached(account, message)).flatten().ok_or(Failure::NotFound)?;
                Ok(MessageState {
                    message: now.summary,
                    labels: now.labels,
                })
            }
            Err(ProviderError::NotFound) => {
                let _ = store::delete_message(&self.db.lock(), account, message); // gone at the provider
                Err(Failure::NotFound)
            }
            Err(e) => Err(failure(e)),
        }
    }

    /// Only ids listed for the cached message are accepted: the provider is not asked about anything else.
    pub async fn attachment(&self, account: &str, message: &str, attachment: &str) -> Result<AttachmentData, ProviderError> {
        if !self.cached(account, message).is_some_and(|c| c.attachments.iter().any(|a| a.id == attachment)) {
            return Err(ProviderError::NotFound);
        }
        let session = self.session(account)?;
        attempt!(self, account, session, unauthorized, session.attachment(message, attachment).await)
    }

    /// Sends through the account's provider; the outbox decides what the outcome means.
    pub async fn send(&self, account: &str, m: &OutgoingMessage) -> Result<String, SendError> {
        let session = self.session(account).map_err(SendError::refused)?;
        // A refused token means nothing went out, so one more try with a fresh one is safe.
        let refused = |r: &Result<String, SendError>| matches!(r, Err(e) if !e.maybe_sent && e.code == "unauthorized");
        attempt!(self, account, session, refused, session.send(m).await)
    }
}
