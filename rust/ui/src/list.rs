//! The message list as a timetable: day headings, one time column, the account as a flag stripe plus its name.
use crate::icons::{self, Icon};
use crate::sidebar::FOLDERS;
use crate::state::{Filter, Key, Sheet, State};
use harbor_core::api::{Failure, MessageSummary, SyncState};
use harbor_core::compose::mailbox;
use leptos::prelude::*;

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const DAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

pub fn date(ms: i64) -> js_sys::Date {
    js_sys::Date::new(&wasm_bindgen::JsValue::from_f64(ms as f64))
}

pub fn clock(ms: i64) -> String {
    let d = date(ms);
    format!("{:02}:{:02}", d.get_hours(), d.get_minutes())
}

fn midnight(d: &js_sys::Date) -> f64 {
    js_sys::Date::new_with_year_month_day(d.get_full_year(), d.get_month() as i32, d.get_date() as i32).get_time()
}

/// "Today", "Yesterday", a weekday within the week, else the date.
pub fn day_name(ms: i64) -> String {
    let (d, now) = (date(ms), js_sys::Date::new_0());
    let days = ((midnight(&now) - midnight(&d)) / 86_400_000.0).round() as i64;
    match days {
        0 => "Today".into(),
        1 => "Yesterday".into(),
        2..=6 => DAYS[d.get_day() as usize].into(),
        _ if d.get_full_year() == now.get_full_year() => format!("{} {}", d.get_date(), MONTHS[d.get_month() as usize]),
        _ => format!("{} {} {}", d.get_date(), MONTHS[d.get_month() as usize], d.get_full_year()),
    }
}

/// The name to show for a From header. A name that holds an address is not shown: it would pass as the sender.
pub fn sender(from: &str) -> String {
    let (name, address) = mailbox(from);
    if name.is_empty() || (name.contains(['@', '<']) && name != address) {
        address
    } else {
        name
    }
}

/// The list's own filter: the people, subject and preview of what is loaded.
pub fn matches(m: &MessageSummary, needle: &str) -> bool {
    format!("{} {} {}", m.from, m.subject, m.snippet).to_lowercase().contains(needle)
}

#[derive(Clone, PartialEq, Eq, Hash)]
enum Entry {
    /// The heading and the first message under it: a name alone could come twice, and rows are told apart by key.
    Day(String, Key),
    Message(Key),
}

fn entries(list: &[MessageSummary]) -> Vec<Entry> {
    let mut out = Vec::new();
    let mut day = String::new();
    for m in list {
        let name = day_name(m.date);
        if name != day {
            day.clone_from(&name);
            out.push(Entry::Day(name, (m.account_id.clone(), m.id.clone())));
        }
        out.push(Entry::Message((m.account_id.clone(), m.id.clone())));
    }
    out
}

#[component]
fn Row(state: State, key: Key) -> impl IntoView {
    let find = key.clone();
    let message = Memo::new(move |_| {
        state
            .messages
            .with(|l| l.as_ref().and_then(|l| l.iter().find(|m| m.account_id == find.0 && m.id == find.1).cloned()))
    });
    let (current, pick, account) = (key.clone(), key.clone(), key.0.clone());
    move || {
        message.get().map(|m| {
            let (current, pick) = (current.clone(), pick.clone());
            let flag = state.flag(&account);
            let waiting = current.clone();
            // The account name only matters where several accounts share the list.
            let name = (state.view.get().account.is_none() || state.search.get().is_some()).then(|| state.short_name(&account));
            view! {
                <button
                    type="button"
                    class="row"
                    class:unread=m.unread
                    class:pending={
                        let key = current.clone();
                        move || state.acting.get().is_some() && state.selected.get().as_ref() == Some(&key)
                    }
                    aria-current=move || (state.selected.get().as_ref() == Some(&current)).then_some("true")
                    on:click=move |_| state.open(pick.clone())
                >
                    <span class="time num">{clock(m.date)}</span>
                    <span class=format!("flag {flag}") aria-hidden="true"></span>
                    <span class="what">
                        <span class="line">
                            <span class="from">{sender(&m.from)}</span>
                            {name.map(|n| view! { <span class="acct">{n}</span> })}
                            {m.unread.then(|| view! { <span class="sr">"unread"</span> })}
                            {m.starred.then(|| view! { <svg class="icon star" viewBox="0 0 24 24" aria-hidden="true" inner_html=icons::STAR></svg><span class="sr">"starred"</span> })}
                        </span>
                        <span class="subject">{if m.subject.is_empty() { "(no subject)".to_string() } else { m.subject.clone() }}</span>
                        <span class="line peek">
                            <span class="preview">{
                                let (key, snippet) = (waiting.clone(), m.snippet.clone());
                                move || if state.acting.get().is_some() && state.selected.get().as_ref() == Some(&key) {
                                    "Waiting…".to_string()
                                } else {
                                    snippet.clone()
                                }
                            }</span>
                        </span>
                    </span>
                </button>
            }
        })
    }
}

fn unsearched(failure: Failure) -> &'static str {
    match failure {
        Failure::Offline => "offline, saved mail only",
        Failure::AuthExpired => "sign-in expired, saved mail only",
        Failure::NotFound => "this server cannot search, saved mail only",
        Failure::RateLimited => "the server asked us to slow down",
        _ => "search failed, saved mail only",
    }
}

/// What the search is doing, and which accounts it could not reach.
#[component]
fn Searched(state: State) -> impl IntoView {
    move || {
        let search = state.search.get()?;
        let count = state.messages.with(|m| m.as_ref().map_or(0, Vec::len));
        let words = &search.query;
        let said = match (search.pending, count) {
            (1.., _) => "Searching your accounts…".to_string(),
            (_, 0) => String::new(),
            (_, n) => format!(
                "{n} {}{} for “{words}”",
                if n == 1 { "match" } else { "matches" },
                if search.more.is_empty() { "" } else { " so far" }
            ),
        };
        Some(view! {
            <p class="searched" role="status">
                {said}
                {(!search.failed.is_empty()).then(|| view! {
                    <span class="unsearched">
                        <Icon d=icons::WARNING />
                        <span>{search.failed.iter().map(|(account, failure)| view! { <span class="each">{format!("{}: {}", state.short_name(account), unsearched(*failure))}</span> }).collect_view()}</span>
                    </span>
                })}
            </p>
        })
    }
}

fn problem(state: SyncState, many: bool) -> &'static str {
    match state {
        SyncState::Offline => "Offline. Saved mail is shown.",
        SyncState::AuthExpired if many => "Sign-in expired. Connect them again to sync.",
        SyncState::AuthExpired => "Sign-in expired. Connect it again to sync.",
        SyncState::RateLimited => "The mail server asked us to slow down. It will retry.",
        _ => "Sync failed. Saved mail is shown.",
    }
}

#[component]
fn Banner(state: State) -> impl IntoView {
    move || {
        let bad: Vec<_> = state
            .statuses
            .get()
            .into_iter()
            .filter(|s| s.state != SyncState::Ok && state.account(&s.account_id).is_some())
            .collect();
        let first = bad.first()?.clone();
        let expired = bad.iter().any(|s| s.state == SyncState::AuthExpired);
        let retry = bad.iter().any(|s| s.state != SyncState::AuthExpired);
        let title = match bad.len() {
            1 => state.account(&first.account_id).map(|a| a.email).unwrap_or_default(),
            n => format!("{n} accounts are not syncing"),
        };
        // One line while every account has the same problem, else one line each.
        let text = if bad.iter().all(|s| s.state == first.state) {
            problem(first.state, bad.len() > 1).into_any()
        } else {
            bad.iter()
                .map(|s| view! { <span class="each">{format!("{}: {}", state.short_name(&s.account_id), problem(s.state, false))}</span> })
                .collect_view()
                .into_any()
        };
        Some(view! {
            <div class="banner" role="status">
                <Icon d=icons::WARNING />
                <p><strong title=title.clone()>{title.clone()}</strong>{text}</p>
                {expired.then(|| view! { <button type="button" on:click=move |_| state.sheet.set(Some(Sheet::Accounts))>"Reconnect…"</button> })}
                {retry.then(|| view! { <button type="button" on:click=move |_| state.sync()>"Sync again"</button> })}
            </div>
        })
    }
}

#[component]
pub fn List(state: State) -> impl IntoView {
    let title = move || {
        if state.search.with(Option::is_some) {
            return "Search results".into();
        }
        let view = state.view.get();
        let folder = match view.label.as_str() {
            "INBOX" => None,
            other => Some(match FOLDERS.iter().find(|f| f.0 == other) {
                Some(f) => f.1.to_string(),
                None => state
                    .labels
                    .with(|l| l.iter().find(|x| x.id == other).map_or_else(|| other.to_string(), |x| x.name.clone())),
            }),
        };
        match (view.account, folder) {
            (None, None) => "All inboxes".into(),
            (None, Some(f)) => f,
            (Some(a), None) => state.account(&a).map(|a| a.email).unwrap_or_default(),
            (Some(a), Some(f)) => format!("{f} · {}", state.short_name(&a)),
        }
    };
    let tab = move |filter: Filter, name: &'static str| {
        view! {
            <button type="button" class="tab" aria-pressed=move || (state.filter.get() == filter).to_string() on:click=move |_| state.filter.set(filter)>
                {name}
            </button>
        }
    };
    // Filters what is loaded; search across all mail is a later stage.
    let items = Memo::new(move |_| {
        // Search results are not filtered again: a match may be in text the list does not show.
        let needle = if state.search.with(Option::is_some) {
            String::new()
        } else {
            state.query.get().trim().to_lowercase()
        };
        state.messages.with(|l| {
            let Some(list) = l else { return Vec::new() };
            if needle.is_empty() {
                return entries(list);
            }
            let found: Vec<MessageSummary> = list.iter().filter(|m| matches(m, &needle)).cloned().collect();
            entries(&found)
        })
    });
    let none = move || state.accounts.with(|a| a.as_ref().is_some_and(Vec::is_empty));
    view! {
        <section class="list" aria-label="Messages" id="messages" tabindex="-1">
            <header>
                <div class="title" data-tauri-drag-region>
                    <h1>{title}</h1>
                    <button type="button" class="tool" class:hidden=none class:spin=move || state.syncing.get() disabled=move || state.syncing.get() on:click=move |_| state.sync()>
                        <Icon d=icons::SYNC />
                        {move || if state.syncing.get() { "Syncing" } else { "Sync" }}
                    </button>
                </div>
                <label class="find" class:hidden=none>
                    <Icon d=icons::SEARCH />
                    <span class="sr">"Filter this list, or press Enter to search all mail"</span>
                    <input id="find" type="search" placeholder="Filter, or Enter to search" autocomplete="off" spellcheck="false" maxlength="200" bind:value=state.query
                        on:input=move |ev| {
                            if event_target_value(&ev).is_empty() {
                                state.end_search();
                            }
                        }
                        on:keydown=move |ev| {
                            if ev.key() == "Enter" {
                                ev.prevent_default();
                                state.search_all();
                            }
                        }
                    />
                    <kbd aria-hidden="true">"/"</kbd>
                </label>
                <Searched state=state />
                <div class="filters" role="group" aria-label="Filters" class:hidden=move || state.search.with(Option::is_some) || none()>
                    {tab(Filter::All, "All")}
                    {tab(Filter::Unread, "Unread")}
                    {tab(Filter::Starred, "Starred")}
                </div>
            </header>
            <div class="scroll">
                {move || state.search.with(Option::is_none).then(|| view! { <Banner state=state /> })}
                {move || {
                    if let Some(search) = state.search.get() {
                        let nothing = search.pending == 0 && state.messages.with(|m| m.as_ref().is_some_and(Vec::is_empty));
                        return nothing.then(|| view! {
                            <div class="empty">
                                <strong>"No mail matches."</strong>
                                <span>{format!("Nothing found for “{}”. Try fewer or other words.", search.query)}</span>
                            </div>
                        }.into_any());
                    }
                    let accounts = state.accounts.get();
                    let messages = state.messages.with(|m| m.as_ref().map(Vec::len));
                    // An empty cache while the first sync runs is not an empty mailbox.
                    let filling = state.syncing.get() && state.filter.get() == Filter::All;
                    match (accounts.map(|a| a.len()), messages.filter(|n| *n > 0 || !filling)) {
                        (Some(0), _) => Some(view! {
                            <div class="empty">
                                <strong>"No accounts yet"</strong>
                                <span>"Your mail will be listed here."</span>
                            </div>
                        }.into_any()),
                        (None, _) | (_, None) => Some(view! {
                            <div class="skeleton" role="status" aria-label="Loading messages">
                                {(0..6).map(|_| view! { <div><i></i><i></i><i></i></div> }).collect_view()}
                            </div>
                        }.into_any()),
                        (_, Some(0)) => Some(view! {
                            <div class="empty">
                                <strong>{move || if state.list_error.get() { "Could not load messages." } else if state.filter.get() == Filter::All { "Nothing here." } else { "No messages match." }}</strong>
                                <span>{move || if state.list_error.get() { "The next sync tries again." } else if state.filter.get() == Filter::All { "New mail appears here after a sync." } else { "Choose All to see everything." }}</span>
                            </div>
                        }.into_any()),
                        _ => None,
                    }
                }}
                {move || (state.search.with(Option::is_none) && !state.query.get().trim().is_empty() && items.with(Vec::is_empty)).then(|| view! {
                    <div class="empty"><strong>"No match in this list."</strong><span>"Press Enter to search all mail."</span></div>
                })}
                <ul data-testid="messages">
                    <For
                        each=move || items.get()
                        key=|e| e.clone()
                        children=move |e| match e {
                            Entry::Day(name, _) => view! { <li class="day"><h2 class="serif">{name}</h2></li> }.into_any(),
                            Entry::Message(key) => view! { <li><Row state=state key=key /></li> }.into_any(),
                        }
                    />
                </ul>
                {move || state.search.with(|s| s.as_ref().is_some_and(|s| s.pending == 0 && !s.more.is_empty())).then(|| view! {
                    <div class="more"><button type="button" class="secondary" on:click=move |_| state.search_more()>"Show more results"</button></div>
                })}
            </div>
        </section>
    }
}
