use crate::icons::{self, Icon};
use crate::state::{Sheet, State, View};
use leptos::prelude::*;

#[component]
fn Item(
    #[prop(into)] label: String,
    active: Signal<bool>,
    on_pick: impl Fn() + 'static,
    #[prop(optional)] icon: Option<&'static str>,
    #[prop(optional)] flag: Option<&'static str>,
    #[prop(optional)] count: Option<Signal<i64>>,
    #[prop(optional)] warn: Option<Signal<bool>>,
    #[prop(optional)] hint: Option<&'static str>,
    /// What the count counts, for a screen reader.
    #[prop(default = "unread")]
    unit: &'static str,
) -> impl IntoView {
    let title = label.clone();
    // The narrow sidebar has no room for names: an account shows its first letter.
    let initial = flag.is_some().then(|| label.chars().next().unwrap_or(' ').to_uppercase().to_string());
    view! {
        <button type="button" class="nav" title=title aria-current=move || active.get().then_some("page") on:click=move |_| on_pick()>
            {icon.map(|d| view! { <Icon d=d /> })}
            {flag.map(|c| view! { <span class=format!("flag {c}") aria-hidden="true"></span> })}
            {initial.map(|i| view! { <span class="initial" aria-hidden="true">{i}</span> })}
            <span class="name">{label}</span>
            {move || warn.is_some_and(|w| w.get()).then(|| view! { <span class="warn" title="Needs attention"><Icon d=icons::WARNING /><span class="sr">"Needs attention"</span></span> })}
            {move || count.map(|c| c.get()).filter(|c| *c > 0).map(|c| view! { <span class="count num">{c}<span class="sr">{format!(" {unit}")}</span></span> })}
            {hint.map(|h| view! { <kbd>{h}</kbd> })}
        </button>
    }
}

/// Folders shown across every account.
pub const FOLDERS: [(&str, &str, &str); 3] = [
    ("SENT", "Sent", icons::SEND),
    ("ARCHIVE", "Archive", icons::ARCHIVE),
    ("TRASH", "Trash", icons::TRASH),
];

#[component]
pub fn Sidebar(state: State) -> impl IntoView {
    // While search results are shown, no folder is the one on screen.
    let is = move |view: View| Signal::derive(move || state.search.with(Option::is_none) && state.view.get() == view);
    let none = move || state.accounts.with(|a| a.as_ref().is_some_and(Vec::is_empty));
    let total = Signal::derive(move || state.unread.with(|u| u.values().sum()));
    view! {
        <nav class="side" aria-label="Mailboxes">
            <div class="drag" data-tauri-drag-region></div>
            <button type="button" class="compose" class:hidden=none title="New message (C)" on:click=move |_| state.new_message()>
                <Icon d=icons::COMPOSE />
                <span class="name">"New message"</span>
            </button>
            <div class="boxes" class:hidden=none>
                <ul>
                    <li><Item label="All inboxes" icon=icons::INBOX count=total active=is(View::inbox()) on_pick=move || state.show(View::inbox()) /></li>
                    {move || {
                        state
                            .accounts
                            .get()
                            .unwrap_or_default()
                            .into_iter()
                            .map(|a| {
                                let view = View { account: Some(a.id.clone()), label: "INBOX".into() };
                                let (id, id2) = (a.id.clone(), a.id.clone());
                                let count = Signal::derive(move || state.unread.with(|u| u.get(&id).copied().unwrap_or(0)));
                                let expired = a.status == harbor_core::api::AccountStatus::AuthExpired;
                                let trouble = a.id.clone();
                                let target = view.clone();
                                view! {
                                    <li>
                                        <Item
                                            label=a.email.clone()
                                            flag=state.flag(&a.id)
                                            count=Signal::derive(move || if expired { 0 } else { count.get() })
                                            warn=Signal::derive(move || {
                                                expired
                                                    || state.statuses.with(|s| s.iter().any(|s| s.account_id == trouble && s.state != harbor_core::api::SyncState::Ok))
                                                    || state.search.with(|s| s.as_ref().is_some_and(|s| s.failed.iter().any(|f| f.0 == trouble)))
                                            })
                                            active=is(view)
                                            on_pick=move || state.show(target.clone())
                                        />
                                        {move || {
                                            (state.view.get().account.as_deref() == Some(id2.as_str())).then(|| {
                                                let account = id2.clone();
                                                view! {
                                                    <ul class="sub" aria-label="Labels">
                                                        {state
                                                            .labels
                                                            .get()
                                                            .into_iter()
                                                            .map(|l| {
                                                                let view = View { account: Some(account.clone()), label: l.id };
                                                                let target = view.clone();
                                                                view! { <li><Item label=l.name active=is(view) on_pick=move || state.show(target.clone()) /></li> }
                                                            })
                                                            .collect_view()}
                                                    </ul>
                                                }
                                            })
                                        }}
                                    </li>
                                }
                            })
                            .collect_view()
                    }}
                </ul>
                <h2 class="sr">"Folders"</h2>
                <ul style:margin-top="14px">
                    {FOLDERS
                        .into_iter()
                        .map(|(id, name, icon)| {
                            let view = View { account: None, label: id.into() };
                            let target = view.clone();
                            view! { <li><Item label=name icon=icon active=is(view) on_pick=move || state.show(target.clone()) /></li> }
                        })
                        .collect_view()}
        {move || (!state.outbox.with(Vec::is_empty)).then(|| {
            let count = Signal::derive(move || state.outbox.with(|o| o.len() as i64));
            let unsent = Signal::derive(move || state.outbox.with(|o| o.iter().any(|i| matches!(i.state, harbor_core::api::OutboxState::Failed | harbor_core::api::OutboxState::Unknown))));
            view! { <li><Item label="Drafts" icon=icons::DRAFTS count=count unit="saved" warn=unsent active=Signal::derive(move || false) on_pick=move || state.sheet.set(Some(Sheet::Drafts)) /></li> }
        })}
                </ul>
            </div>
            <div class="foot">
                <Item label="Commands" icon=icons::COMMAND hint="⌘K" active=Signal::derive(move || false) on_pick=move || state.palette.set(true) />
                <Item label="Appearance" icon=icons::APPEARANCE active=Signal::derive(move || false) on_pick=move || state.sheet.set(Some(Sheet::Appearance)) />
                <Item label="Hide or show sidebar" icon=icons::SIDEBAR active=Signal::derive(move || false) on_pick=move || state.collapsed.update(|c| *c = !*c) />
                <Item label="Accounts" icon=icons::ACCOUNTS active=Signal::derive(move || false) on_pick=move || state.sheet.set(Some(Sheet::Accounts)) />
            </div>
        </nav>
    }
}
