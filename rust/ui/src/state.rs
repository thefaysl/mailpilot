//! What the window knows and how it changes. Same rules as before: nothing is shown as changed before the provider
//! answers; an answer for an earlier selection or list never replaces the current one.
use crate::compose::Seed;
use crate::dialog::Question;
use crate::tauri::invoke;
use harbor_core::api::Action;
use harbor_core::api::*;
use leptos::prelude::*;
use leptos::task::spawn_local;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountRef {
    pub account_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageRef {
    pub account_id: String,
    pub message_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ActionRef {
    account_id: String,
    message_id: String,
    action: Action,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Reply {
    account_id: String,
    message_id: String,
    mode: ReplyMode,
}

#[derive(Serialize)]
struct Query {
    query: MessageQuery,
}

/// `account: None` is every account.
#[derive(Clone, PartialEq)]
pub struct View {
    pub account: Option<String>,
    pub label: String,
}

impl View {
    pub fn inbox() -> Self {
        View {
            account: None,
            label: "INBOX".into(),
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Filter {
    All,
    Unread,
    Starred,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Sheet {
    Accounts,
    Drafts,
    Appearance,
    Shortcuts,
}

#[derive(Serialize)]
struct Words {
    query: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountWords {
    account_id: String,
    query: String,
    page: Option<String>,
}

/// One answer to a search: the saved mail (no account) or a page of an account's own.
type Answer = Result<(Vec<MessageSummary>, Option<String>), Failure>;

/// A search of all mail, while it is shown. The results are in `messages`.
#[derive(Clone, PartialEq)]
pub struct Search {
    /// The words searched, which may no longer be what the field holds.
    pub query: String,
    /// Accounts with an older page, and what asks for it.
    pub more: Vec<(String, String)>,
    /// Answers still to come: the saved mail and each account.
    pub pending: usize,
    /// Accounts whose server was not searched, and why.
    pub failed: Vec<(String, Failure)>,
}

pub type Key = (String, String);

#[derive(Clone, Copy)]
pub struct State {
    /// `None` while loading.
    pub accounts: RwSignal<Option<Vec<AccountSummary>>>,
    pub view: RwSignal<View>,
    pub filter: RwSignal<Filter>,
    pub account_filter: RwSignal<Option<String>>,
    pub messages: RwSignal<Option<Vec<MessageSummary>>>,
    pub list_error: RwSignal<bool>,
    pub labels: RwSignal<Vec<LabelSummary>>,
    pub unread: RwSignal<HashMap<String, i64>>,
    pub statuses: RwSignal<Vec<SyncStatus>>,
    pub syncing: RwSignal<bool>,
    pub selected: RwSignal<Option<Key>>,
    pub opened: RwSignal<Option<OpenMessageResult>>,
    /// The action waiting for the provider.
    pub acting: RwSignal<Option<Action>>,
    /// Typed in the list's filter field.
    pub query: RwSignal<String>,
    pub action_error: RwSignal<Option<Failure>>,
    pub toasts: RwSignal<Vec<(u32, String)>>,
    pub sheet: RwSignal<Option<Sheet>>,
    /// The compose sheet.
    pub compose: RwSignal<Option<Seed>>,
    /// Drafts and messages not confirmed sent.
    pub outbox: RwSignal<Vec<OutboxItem>>,
    pub question: RwSignal<Option<Question>>,
    pub palette: RwSignal<bool>,
    pub collapsed: RwSignal<bool>,
    /// Account colours depend on it: the close one is left out.
    pub accent: RwSignal<String>,
    pub search: RwSignal<Option<Search>>,
    selection: StoredValue<u32>,
    searches: StoredValue<u32>,
    /// A sync was asked for while one ran.
    sync_again: StoredValue<bool>,
    loads: StoredValue<u32>,
    toast_ids: StoredValue<u32>,
}

/// Account colours in connection order. The first ones stay clear of the default accent.
const FLAGS: [&str; 10] = ["c2", "c3", "c4", "c8", "c5", "c6", "c9", "c10", "c7", "c1"];

/// A chosen accent must not look like an account colour, so the close ones are left out.
fn too_close(accent: &str) -> &'static [&'static str] {
    match accent {
        "blue" => &["c8", "c10"],
        "indigo" | "violet" => &["c3", "c6"],
        "rose" => &["c4", "c6"],
        "orange" => &["c2", "c9"],
        "green" => &["c5", "c7"],
        "graphite" => &["c10"],
        _ => &["c1"],
    }
}

impl State {
    pub fn new() -> Self {
        State {
            accounts: RwSignal::new(None),
            view: RwSignal::new(View::inbox()),
            filter: RwSignal::new(Filter::All),
            account_filter: RwSignal::new(None),
            messages: RwSignal::new(None),
            list_error: RwSignal::new(false),
            labels: RwSignal::new(Vec::new()),
            unread: RwSignal::new(HashMap::new()),
            statuses: RwSignal::new(Vec::new()),
            syncing: RwSignal::new(false),
            selected: RwSignal::new(None),
            opened: RwSignal::new(None),
            acting: RwSignal::new(None),
            query: RwSignal::new(String::new()),
            action_error: RwSignal::new(None),
            toasts: RwSignal::new(Vec::new()),
            sheet: RwSignal::new(None),
            compose: RwSignal::new(None),
            outbox: RwSignal::new(Vec::new()),
            question: RwSignal::new(None),
            palette: RwSignal::new(false),
            collapsed: RwSignal::new(false),
            accent: RwSignal::new(crate::appearance::choice("accent").unwrap_or_else(|| "harbor".into())),
            search: RwSignal::new(None),
            selection: StoredValue::new(0),
            searches: StoredValue::new(0),
            sync_again: StoredValue::new(false),
            loads: StoredValue::new(0),
            toast_ids: StoredValue::new(0),
        }
    }

    pub fn set_accent(self, id: &'static str) {
        crate::appearance::set("accent", id);
        self.accent.set(id.into());
    }

    pub fn refresh_outbox(self) {
        spawn_local(async move {
            if let Ok(items) = invoke::<Vec<OutboxItem>>("list_outbox", ()).await {
                self.outbox.set(items);
            }
        })
    }

    pub fn new_message(self) {
        let account = self.view.get_untracked().account;
        self.compose.set(Some(Seed::from(DraftInput {
            account_id: account,
            ..DraftInput::default()
        })));
    }

    pub fn reply(self, mode: ReplyMode) {
        let Some((account_id, message_id)) = self.opened.with_untracked(|o| match o {
            Some(Ok(o)) => Some((o.message.account_id.clone(), o.message.id.clone())),
            _ => None,
        }) else {
            return;
        };
        spawn_local(async move {
            let args = Reply { account_id, message_id, mode };
            match invoke::<Option<DraftInput>>("reply_draft", args).await {
                Ok(Some(draft)) => self.compose.set(Some(Seed::from(draft))),
                _ => self.toast("Could not start a reply to this message."),
            }
        })
    }

    pub fn account(&self, id: &str) -> Option<AccountSummary> {
        self.accounts.with(|a| a.as_ref().and_then(|a| a.iter().find(|a| a.id == id).cloned()))
    }

    pub fn flag(&self, account_id: &str) -> &'static str {
        let at = self.accounts.with(|a| a.as_ref().and_then(|a| a.iter().position(|a| a.id == account_id)));
        let hidden = self.accent.with(|a| too_close(a));
        let count = self.accounts.with(|a| a.as_ref().map_or(0, Vec::len));
        // Every account keeps its own colour. Only one that looks like the accent moves to a spare colour.
        let at = at.unwrap_or(0) % FLAGS.len();
        if !hidden.contains(&FLAGS[at]) {
            return FLAGS[at];
        }
        let before = FLAGS[..at].iter().filter(|f| hidden.contains(f)).count();
        FLAGS
            .iter()
            .skip(count)
            .filter(|f| !hidden.contains(f))
            .nth(before)
            .copied()
            .unwrap_or(FLAGS[at])
    }

    /// The part of an address before the @, for compact rows.
    pub fn short_name(&self, account_id: &str) -> String {
        self.account(account_id)
            .map(|a| a.email.split('@').next().unwrap_or_default().to_string())
            .unwrap_or_default()
    }

    pub fn toast(self, text: impl Into<String>) {
        let id = self.toast_ids.get_value() + 1;
        self.toast_ids.set_value(id);
        self.toasts.update(|t| {
            t.push((id, text.into()));
            if t.len() > 3 {
                t.remove(0);
            }
        });
        set_timeout(move || self.toasts.update(|t| t.retain(|x| x.0 != id)), std::time::Duration::from_millis(3200));
    }

    pub fn show(self, view: View) {
        let searching = self.search.get_untracked().is_some();
        if searching {
            self.search.set(None);
            self.query.set(String::new());
        }
        if searching || self.view.get_untracked() != view {
            self.messages.set(None);
            self.view.set(view);
        }
    }

    /// Searches all mail for what is in the filter field: the saved mail and each account's own server, each answer
    /// shown as it comes. Only the latest search may fill the list.
    pub fn search_all(self) {
        let query = self.query.get_untracked().trim().to_string();
        if query.is_empty() {
            return;
        }
        let mine = self.searches.get_value() + 1;
        self.searches.set_value(mine);
        // A list load still on its way must not replace the results.
        self.loads.set_value(self.loads.get_value() + 1);
        let (usable, expired): (Vec<_>, Vec<_>) = self
            .accounts
            .get_untracked()
            .unwrap_or_default()
            .into_iter()
            .partition(|a| a.status == AccountStatus::Connected);
        self.messages.set(None);
        self.search.set(Some(Search {
            query: query.clone(),
            more: Vec::new(),
            pending: usable.len() + 1,
            failed: expired.into_iter().map(|a| (a.id, Failure::AuthExpired)).collect(),
        }));
        let saved = query.clone();
        spawn_local(async move {
            let found = invoke::<Vec<MessageSummary>>("search_saved", Words { query: saved }).await;
            self.found(mine, None, found.map(|m| (m, None)).map_err(|_| Failure::Error));
        });
        for account in usable {
            self.ask_account(mine, account.id, query.clone(), None);
        }
    }

    fn ask_account(self, mine: u32, account_id: String, query: String, page: Option<String>) {
        let args = AccountWords {
            account_id: account_id.clone(),
            query,
            page,
        };
        spawn_local(async move {
            let found = invoke::<SearchResult>("search_account", args).await.unwrap_or(Err(Failure::Error));
            self.found(mine, Some(account_id), found.map(|p| (p.messages, p.next)));
        });
    }

    /// The next, older page from every account that has one.
    pub fn search_more(self) {
        let Some(search) = self.search.get_untracked() else {
            return;
        };
        let mine = self.searches.get_value();
        self.search.update(|s| {
            if let Some(s) = s {
                s.pending = s.more.len();
                s.more.clear();
            }
        });
        for (account, page) in search.more {
            self.ask_account(mine, account, search.query.clone(), Some(page));
        }
    }

    fn found(self, mine: u32, account: Option<String>, result: Answer) {
        if self.searches.get_value() != mine || self.search.get_untracked().is_none() {
            return;
        }
        self.search.update(|s| {
            if let Some(s) = s {
                s.pending = s.pending.saturating_sub(1);
                match (&result, account) {
                    (Err(failure), Some(account)) => s.failed.push((account, *failure)),
                    (Ok((_, Some(next))), Some(account)) => s.more.push((account, next.clone())),
                    _ => {}
                }
            }
        });
        let mut list = self.messages.get_untracked().unwrap_or_default();
        for m in result.map(|(messages, _)| messages).unwrap_or_default() {
            if !list.iter().any(|x| x.account_id == m.account_id && x.id == m.id) {
                list.push(m);
            }
        }
        list.sort_by_key(|m| std::cmp::Reverse(m.date));
        self.messages.set(Some(list));
    }

    pub fn end_search(self) {
        if self.search.get_untracked().is_some() {
            self.search.set(None);
            self.query.set(String::new());
            self.messages.set(None);
            self.reload();
        }
    }

    /// Loads the list, labels and counts for what is shown now. Only the latest load may fill them.
    pub fn reload(self) {
        let mine = self.loads.get_value() + 1;
        self.loads.set_value(mine);
        // Search results stay as they are; only the counts follow.
        let searching = self.search.get_untracked().is_some();
        let view = self.view.get_untracked();
        let filter = self.filter.get_untracked();
        let query = MessageQuery {
            account_id: view.account.clone().or_else(|| self.account_filter.get_untracked()),
            label_id: view.label.clone(),
            unread_only: filter == Filter::Unread,
            starred_only: filter == Filter::Starred,
        };
        spawn_local(async move {
            let labels = match view.account {
                Some(account_id) => invoke::<Vec<LabelSummary>>("list_labels", AccountRef { account_id }).await.unwrap_or_default(),
                None => Vec::new(),
            };
            let list = invoke::<Vec<MessageSummary>>("list_messages", Query { query }).await;
            if self.loads.get_value() != mine {
                return;
            }
            if !searching {
                self.labels.set(labels);
                self.list_error.set(list.is_err());
                self.messages.set(Some(list.unwrap_or_default()));
            }
            // Browser builds only: `?open=first` opens a message, so screenshots show the reader.
            #[cfg(feature = "mock")]
            if crate::mock::param("open").as_deref() == Some("first") && self.selected.get_untracked().is_none() {
                let first = self
                    .messages
                    .with_untracked(|l| l.as_ref().and_then(|l| l.get(1)).map(|m| (m.account_id.clone(), m.id.clone())));
                if let Some(key) = first {
                    self.open(key);
                }
            }
            if let Ok(counts) = invoke::<Vec<UnreadCount>>("unread_counts", ()).await {
                self.unread.set(counts.into_iter().map(|c| (c.account_id, c.unread)).collect());
            }
        })
    }

    pub fn load_accounts(self) {
        spawn_local(async move {
            match invoke::<Vec<AccountSummary>>("list_accounts", ()).await {
                Ok(list) => {
                    let any = !list.is_empty();
                    self.accounts.set(Some(list));
                    if any && let Ok(checked) = invoke::<Vec<AccountSummary>>("check_accounts", ()).await {
                        self.accounts.set(Some(checked));
                    }
                }
                Err(e) => {
                    self.accounts.set(Some(Vec::new()));
                    self.toast(format!("Could not load accounts: {e}"));
                }
            }
        })
    }

    pub fn sync(self) {
        if self.syncing.get_untracked() {
            self.sync_again.set_value(true);
            return;
        }
        self.syncing.set(true);
        spawn_local(async move {
            match invoke::<Vec<SyncStatus>>("sync_mail", ()).await {
                Ok(statuses) => self.statuses.set(statuses),
                Err(e) => self.toast(format!("Sync did not run: {e}")),
            }
            self.syncing.set(false);
            self.reload();
            if self.sync_again.get_value() {
                self.sync_again.set_value(false);
                self.sync();
            }
        })
    }

    fn next_selection(self) -> u32 {
        let n = self.selection.get_value() + 1;
        self.selection.set_value(n);
        n
    }

    fn is_current(self, n: u32) -> bool {
        self.selection.get_value() == n
    }

    pub fn close(self) {
        self.next_selection();
        self.selected.set(None);
        self.opened.set(None);
        self.acting.set(None);
        self.action_error.set(None);
    }

    pub fn open(self, key: Key) {
        let mine = self.next_selection();
        self.selected.set(Some(key.clone()));
        self.opened.set(None);
        self.acting.set(None);
        self.action_error.set(None);
        spawn_local(async move {
            let args = MessageRef {
                account_id: key.0,
                message_id: key.1,
            };
            let result = invoke::<OpenMessageResult>("open_message", args).await.unwrap_or(Err(Failure::Error));
            if !self.is_current(mine) {
                return;
            }
            let unread = result
                .as_ref()
                .ok()
                .filter(|o| o.message.unread)
                .map(|o| (o.message.account_id.clone(), o.message.id.clone()));
            self.opened.set(Some(result));
            // Opening marks the message read. If the provider does not confirm, it simply stays unread.
            if let Some(key) = unread {
                self.send_action(key, Action::Read).await.ok();
            }
        })
    }

    /// Sends an action and applies the provider's answer. Nothing changes before it arrives.
    async fn send_action(self, key: Key, action: Action) -> ActionResult {
        let args = ActionRef {
            account_id: key.0.clone(),
            message_id: key.1.clone(),
            action,
        };
        let result = invoke::<ActionResult>("message_action", args).await.unwrap_or(Err(Failure::Error));
        if let Ok(state) = &result {
            self.opened.update(|o| {
                if let Some(Ok(o)) = o
                    && o.message.account_id == key.0
                    && o.message.id == key.1
                {
                    o.message = state.message.clone();
                    o.labels = state.labels.clone();
                }
            });
            if self.search.get_untracked().is_some() {
                self.messages.update(|list| {
                    if let Some(list) = list {
                        if state.labels.iter().any(|l| l == "TRASH") {
                            list.retain(|m| !(m.account_id == key.0 && m.id == key.1));
                        } else if let Some(m) = list.iter_mut().find(|m| m.account_id == key.0 && m.id == key.1) {
                            *m = state.message.clone();
                        }
                    }
                });
            }
            self.reload();
        }
        result
    }

    pub fn act(self, action: Action) {
        if self.acting.get_untracked().is_some() {
            return;
        }
        let Some(key) = self.opened.with_untracked(|o| match o {
            Some(Ok(o)) => Some((o.message.account_id.clone(), o.message.id.clone())),
            _ => None,
        }) else {
            return;
        };
        let mine = self.selection.get_value();
        self.acting.set(Some(action));
        self.action_error.set(None);
        spawn_local(async move {
            let result = self.send_action(key, action).await;
            if result.is_ok() {
                self.toast(done(action));
            }
            if !self.is_current(mine) {
                return;
            }
            self.acting.set(None);
            match result {
                Err(failure) => {
                    self.action_error.set(Some(failure));
                    if failure == Failure::NotFound {
                        self.reload();
                    }
                }
                // In search results only Trash takes a message away; in a folder, leaving the folder does.
                Ok(state)
                    if if self.search.get_untracked().is_some() {
                        state.labels.iter().any(|l| l == "TRASH")
                    } else {
                        !visible_in(&state.labels, &self.view.get_untracked().label)
                    } =>
                {
                    self.close()
                }
                Ok(_) => {}
            }
        })
    }

    /// The next or previous message in the list.
    pub fn step(self, by: isize) {
        let selected = self.selected.get_untracked();
        let next = self.messages.with_untracked(|list| {
            let list = list.as_ref()?;
            let at = list.iter().position(|m| Some((m.account_id.clone(), m.id.clone())) == selected);
            let index = match at {
                Some(i) => i.checked_add_signed(by)?,
                None => 0,
            };
            list.get(index).map(|m| (m.account_id.clone(), m.id.clone()))
        });
        if let Some(key) = next {
            self.open(key);
            // After the row is marked current.
            request_animation_frame(reveal_current);
        }
    }
}

fn reveal_current() {
    let row = web_sys::window()
        .and_then(|w| w.document())
        .and_then(|d| d.query_selector(".row[aria-current]").ok().flatten());
    if let Some(row) = row {
        let options = web_sys::ScrollIntoViewOptions::new();
        options.set_block(web_sys::ScrollLogicalPosition::Nearest);
        row.scroll_into_view_with_scroll_into_view_options(&options);
    }
}

/// Said only after the provider confirmed.
fn done(action: Action) -> &'static str {
    match action {
        Action::Archive => "Archived",
        Action::Trash => "Moved to Trash",
        Action::Untrash => "Restored from Trash",
        Action::Read => "Marked read",
        Action::Unread => "Marked unread",
        Action::Star => "Starred",
        Action::Unstar => "Unstarred",
    }
}
