//! The Accounts sheet: connect Gmail or an OpenInbox login. The password goes to the app once and is never kept.
use crate::dialog::Question;
use crate::icons::{self, Icon};
use crate::state::{State, View};
use crate::tauri::invoke;
use harbor_core::api::*;
use leptos::ev::SubmitEvent;
use leptos::prelude::*;
use leptos::task::spawn_local;
use serde::Serialize;

#[derive(Serialize)]
struct Settings {
    settings: OpenInboxSettings,
}

fn connect_message(f: &ConnectFailure) -> String {
    use ConnectError::*;
    let text = match f.error {
        NotConfigured => "Google sign-in is not set up in this build.",
        SecureStorageUnavailable => "The Keychain is not available, so the account was not connected.",
        Cancelled => "Sign-in was cancelled.",
        AccessDenied => "Access was not granted in the browser.",
        Timeout => "Sign-in took too long. Try again.",
        Network => "Could not reach the server. Check your connection.",
        AuthFailed => "OpenInbox rejected the email or password.",
        MfaRequired => "Enter the 6-digit code from your authenticator app, then sign in again.",
        PasswordChangeRequired => "OpenInbox wants a new password. Sign in once in the OpenInbox web app first.",
        RateLimited => "Too many attempts. Wait a few minutes.",
        UnsupportedServer => "That server is not an OpenInbox 1.x server.",
        Failed => "Sign-in failed.",
    };
    match &f.detail {
        Some(detail) => format!("{text} (code: {detail})"),
        None => text.into(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Id {
    account_id: String,
}

fn ask_rebuild(state: State) {
    let then = Callback::new(move |()| {
        spawn_local(async move {
            match invoke::<()>("rebuild_cache", ()).await {
                Ok(()) => state.toast("Saved mail is downloading again"),
                Err(e) => state.toast(e),
            }
            state.close();
            state.end_search();
            state.messages.set(None);
            state.reload();
            state.sync();
        })
    });
    state.question.set(Some(Question {
        title: "Rebuild the mail cache?".into(),
        text: "Harbor Mail deletes the mail saved on this Mac and downloads it again. Accounts, drafts and settings stay. Mail on the server is not changed."
            .into(),
        yes: "Rebuild",
        danger: false,
        then,
    }));
}

fn ask_disconnect(state: State, account: AccountSummary) {
    let kept = match account.provider {
        ProviderType::Gmail => "Mail on the server stays and your drafts stay. To end Google's access, also remove Harbor Mail in your Google account.",
        ProviderType::OpenInbox => "Mail on the server stays and your drafts stay.",
    };
    let id = account.id.clone();
    let then = Callback::new(move |()| {
        let args = Id { account_id: id.clone() };
        let id = id.clone();
        spawn_local(async move {
            match invoke::<()>("disconnect_account", args).await {
                Ok(()) => state.toast("Account disconnected"),
                Err(e) => state.toast(e),
            }
            if state.selected.get_untracked().is_some_and(|k| k.0 == id) {
                state.close();
            }
            state.show(View::inbox());
            state.load_accounts();
            state.refresh_outbox();
        })
    });
    state.question.set(Some(Question {
        title: format!("Disconnect {}?", account.email),
        text: format!("Harbor Mail removes the account and its saved sign-in from this app. {kept}"),
        yes: "Disconnect",
        danger: true,
        then,
    }));
}

#[component]
pub fn Accounts(state: State) -> impl IntoView {
    let problem = RwSignal::new(None::<String>);
    let busy = RwSignal::new(false);
    let form = RwSignal::new(false);
    let server = RwSignal::new(String::new());
    let (email, password, code) = (RwSignal::new(String::new()), RwSignal::new(String::new()), RwSignal::new(String::new()));

    let connected = move |result: Result<ConnectResult, String>| {
        busy.set(false);
        match result {
            Ok(Ok(account)) => {
                problem.set(None);
                form.set(false);
                password.set(String::new());
                code.set(String::new());
                state.toast(format!("Connected {}", account.email));
                state.load_accounts();
            }
            Ok(Err(f)) => problem.set(Some(connect_message(&f))),
            Err(e) => problem.set(Some(e)),
        }
    };
    let gmail = move || {
        problem.set(Some("Finish the sign-in in your browser.".into()));
        spawn_local(async move { connected(invoke("connect_gmail", ()).await) });
    };
    let openinbox = move |ev: SubmitEvent| {
        ev.prevent_default();
        // Authenticator apps show "123 456": the spaces are not part of the code.
        let settings = OpenInboxSettings {
            server: server.get().trim().into(),
            email: email.get().trim().into(),
            password: password.get(),
            code: code.get().split_whitespace().collect(),
        };
        busy.set(true);
        spawn_local(async move { connected(invoke("connect_openinbox", Settings { settings }).await) });
    };

    view! {
        <div class="pad">
            // Adding a domain account takes the whole sheet, so its button is never below the fold.
            <div class="pad" style:padding="0" class:hidden=move || form.get()>
            {move || {
                let accounts = state.accounts.get().unwrap_or_default();
                (!accounts.is_empty()).then(|| view! {
                    <ul>
                        {accounts.into_iter().map(|a| {
                            let flag = state.flag(&a.id);
                            let expired = a.status == AccountStatus::AuthExpired;
                            let again = a.clone();
                            view! {
                                <li>
                                    <span class=format!("flag {flag}") aria-hidden="true"></span>
                                    <div>
                                        {a.email.clone()}
                                        <small class:warn=expired>{a.provider.name()}{expired.then_some(" · Sign-in expired")}</small>
                                    </div>
                                    {expired.then(|| view! {
                                        <button type="button" class="primary" aria-label=format!("Reconnect {}", again.email) on:click=move |_| match again.provider {
                                            ProviderType::Gmail => gmail(),
                                            ProviderType::OpenInbox => {
                                                email.set(again.email.clone());
                                                form.set(true);
                                            }
                                        }>"Reconnect"</button>
                                    })}
                                    <button type="button" class="secondary" aria-label=format!("Disconnect {}", a.email) on:click=move |_| ask_disconnect(state, a.clone())>"Disconnect"</button>
                                </li>
                            }
                        }).collect_view()}
                    </ul>
                })
            }}
            <div style:display="flex" style:gap="8px" style:flex-wrap="wrap">
                <button type="button" class=move || if state.accounts.with(|a| a.iter().flatten().any(|a| a.status == AccountStatus::AuthExpired)) { "secondary" } else { "primary" } on:click=move |_| form.set(true)>"Add OpenInbox account"</button>
                {move || state.gmail.get().then(|| view! { <button type="button" class="secondary" on:click=move |_| gmail()>"Connect Gmail"</button> })}
            </div>
            {move || state.accounts.with(|a| a.as_ref().is_some_and(|a| !a.is_empty())).then(|| view! {
                <div class="upkeep">
                    <span>"Mail missing or out of date?"</span>
                    <button type="button" class="secondary" on:click=move |_| ask_rebuild(state)>"Rebuild mail cache"</button>
                </div>
            })}
            </div>
            {move || form.get().then(|| view! {
                <form on:submit=openinbox class="pad" style:padding="0">
                    <h3>"Add OpenInbox account"</h3>
                    <label>"Server"<input bind:value=server required autofocus placeholder="mail.yourdomain.com" spellcheck="false" /></label>
                    <label>"Email"<input type="email" bind:value=email required /></label>
                    <label>"Password"<input type="password" bind:value=password required /></label>
                    <label>"2FA code, if asked"<input inputmode="numeric" autocomplete="one-time-code" bind:value=code /></label>
                    <small class="muted">"The password is used once to sign in. Only the session is kept, in your Keychain."</small>
                    <div class="actions">
                        <button type="button" class="secondary" on:click=move |_| form.set(false)>"Back"</button>
                        <button type="submit" class="primary" disabled=move || busy.get()>{move || if busy.get() { "Signing in…" } else { "Sign in" }}</button>
                    </div>
                </form>
            })}
            {move || problem.get().map(|p| view! { <p role="alert"><Icon d=icons::WARNING />" "{p}</p> })}
        </div>
    }
}
