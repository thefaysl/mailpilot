mod accounts;
mod appearance;
mod compose;
mod dialog;
mod drafts;
mod icons;
mod keys;
mod list;
#[cfg(feature = "mock")]
mod mock;
mod palette;
mod reader;
mod settings;
mod sidebar;
mod state;
mod tauri;

use leptos::prelude::*;
use state::{Sheet, State};

const SYNC_EVERY: std::time::Duration = std::time::Duration::from_secs(300);

#[component]
fn App() -> impl IntoView {
    let state = State::new();
    keys::listen(state);
    state.load_accounts();
    state.refresh_outbox();

    // The list follows what is shown.
    Effect::new(move |_| {
        state.view.track();
        state.filter.track();
        state.account_filter.track();
        state.accounts.track();
        if state.accounts.get_untracked().is_some() {
            state.reload();
        }
    });
    // Sync when the set of accounts changes, and every five minutes.
    let ids = Memo::new(move |_| state.accounts.with(|a| a.iter().flatten().map(|a| a.id.clone()).collect::<Vec<_>>()));
    Effect::new(move |_| {
        if !ids.get().is_empty() {
            state.sync();
        }
    });
    let timer = set_interval_with_handle(
        move || {
            if !ids.get_untracked().is_empty() {
                state.sync();
            }
        },
        SYNC_EVERY,
    );
    on_cleanup(move || {
        if let Ok(timer) = timer {
            timer.clear();
        }
    });

    view! {
        <a class="skip" href="#messages">"Skip to messages"</a>
        <div class="app" class:collapsed=move || state.collapsed.get() class:first=move || state.accounts.with(|a| a.as_ref().is_some_and(Vec::is_empty))>
            <sidebar::Sidebar state=state />
            <main style:display="contents">
                <list::List state=state />
                <reader::Reader state=state />
            </main>
        </div>
        <div class="toasts" aria-live="polite">
            <For each=move || state.toasts.get() key=|t| t.0 children=|(_, text)| view! { <p class="toast">{text}</p> } />
        </div>
        {move || state.sheet.get().map(|sheet| match sheet {
            Sheet::Drafts => view! { <drafts::Drafts state=state /> }.into_any(),
            Sheet::Appearance => view! { <settings::Appearance state=state /> }.into_any(),
            Sheet::Shortcuts => view! { <settings::Shortcuts state=state /> }.into_any(),
            Sheet::Accounts => view! {
                <dialog::Dialog title="Accounts" on_close=move || state.sheet.set(None)>
                    <accounts::Accounts state=state />
                </dialog::Dialog>
            }.into_any(),
        })}
        <palette::Palette state=state />
        <compose::Compose state=state />
        <dialog::Confirm state=state />
    }
}

fn main() {
    console_error_panic_hook::set_once();
    appearance::follow_system();
    leptos::mount::mount_to_body(App);
}
