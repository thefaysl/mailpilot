use crate::icons::{self, Icon};
use crate::list::{clock, day_name, sender};
use crate::state::{State, View};
use crate::tauri::invoke;
use harbor_core::api::Action;
use harbor_core::api::*;
use leptos::prelude::*;
use leptos::task::spawn_local;
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Save {
    account_id: String,
    message_id: String,
    attachment_id: String,
}

fn open_error(f: Failure) -> &'static str {
    match f {
        Failure::NotFound => "This message no longer exists.",
        Failure::Offline => "You are offline. This message is not downloaded yet.",
        Failure::AuthExpired => "Sign-in expired. Connect the account again to load this message.",
        Failure::RateLimited => "The mail server asked us to slow down. Try again in a moment.",
        _ => "Could not load this message.",
    }
}

fn action_error(f: Failure) -> &'static str {
    match f {
        Failure::NotFound => "This message no longer exists on the server.",
        Failure::Offline => "Offline. The change was not confirmed.",
        Failure::AuthExpired => "Sign-in expired. The change was not confirmed.",
        Failure::RateLimited => "The mail server asked us to slow down. The change was not confirmed.",
        Failure::NeedsPermission => "Harbor Mail needs permission to change mail. Connect this account again.",
        _ => "The mail server did not confirm the change.",
    }
}

fn save_error(f: Failure) -> &'static str {
    match f {
        Failure::NotFound => "This attachment is no longer on the server.",
        Failure::Offline => "Offline. The attachment was not saved.",
        Failure::AuthExpired => "Sign-in expired. Connect the account again to save attachments.",
        Failure::RateLimited => "The mail server asked us to slow down. Try again in a moment.",
        Failure::SaveFailed => "The file could not be written to your Downloads folder.",
        _ => "The attachment was not saved.",
    }
}

fn size(bytes: u64) -> String {
    match bytes {
        0..1024 => format!("{bytes} B"),
        1024..1_048_576 => format!("{} KB", (bytes + 512) / 1024),
        _ => format!("{:.1} MB", bytes as f64 / 1_048_576.0),
    }
}

#[component]
fn Toolbar(state: State) -> impl IntoView {
    // (in Trash, in Inbox, unread, starred)
    let flags = Memo::new(move |_| {
        state.opened.with(|o| match o {
            Some(Ok(o)) => Some((
                o.labels.iter().any(|l| l == "TRASH"),
                o.labels.iter().any(|l| l == "INBOX"),
                o.message.unread,
                o.message.starred,
            )),
            _ => None,
        })
    });
    let tool = move |action: Action, icon: &'static str, name: &'static str, key: &'static str, label_class: &'static str| {
        view! {
            <button type="button" class="tool" data-testid=format!("action-{action:?}").to_lowercase() disabled=move || state.acting.get().is_some() title=format!("{name} ({key})") on:click=move |_| state.act(action)>
                <Icon d=icon />
                <span class=label_class>{name}</span>
            </button>
        }
    };
    let reply = move |mode: ReplyMode, icon: &'static str, name: &'static str, key: &'static str, label_class: &'static str| {
        view! {
            <button type="button" class="tool" data-testid=format!("reply-{mode:?}").to_lowercase() title=format!("{name} ({key})") on:click=move |_| state.reply(mode)>
                <Icon d=icon />
                <span class=label_class>{name}</span>
            </button>
        }
    };
    view! {
        <div class="toolbar" role="toolbar" aria-label="Message actions" data-tauri-drag-region>
            {move || {
                flags.get().map(|(trash, inbox, unread, starred)| {
                    view! {
                        {reply(ReplyMode::Reply, icons::REPLY, "Reply", "R", "")}
                        {reply(ReplyMode::ReplyAll, icons::REPLY_ALL, "Reply all", "A", "wide")}
                        {reply(ReplyMode::Forward, icons::FORWARD, "Forward", "F", "wide")}
                        <span class="sep" aria-hidden="true"></span>
                        {if trash {
                            Some(tool(Action::Untrash, icons::RESTORE, "Restore", "Z", "").into_any())
                        } else {
                            inbox.then(|| tool(Action::Archive, icons::ARCHIVE, "Archive", "E", "").into_any())
                        }}
                        {(!trash).then(|| tool(Action::Trash, icons::TRASH, "Trash", "#", "mid"))}
                        {if unread { tool(Action::Read, icons::MAIL_OPEN, "Mark read", "U", "wide") } else { tool(Action::Unread, icons::MAIL, "Mark unread", "U", "wide") }}
                        <button type="button" class="tool" aria-pressed=starred.to_string() disabled=move || state.acting.get().is_some() title=if starred { "Unstar (S)" } else { "Star (S)" } on:click=move |_| state.act(if starred { Action::Unstar } else { Action::Star })>
                            <svg class="icon" class:fill=starred viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" aria-hidden="true" inner_html=icons::STAR></svg>
                            <span class="mid">"Star"</span>
                        </button>
                    }
                })
            }}
        </div>
        <Passage state=state />
    }
}

fn doing(action: Action) -> &'static str {
    match action {
        Action::Archive => "Archiving",
        Action::Trash => "Moving to Trash",
        Action::Untrash => "Restoring",
        Action::Read => "Marking read",
        Action::Unread => "Marking unread",
        Action::Star => "Starring",
        Action::Unstar => "Unstarring",
    }
}

/// The signature: the change leaves this Mac and is done only when the provider answers.
#[component]
fn Passage(state: State) -> impl IntoView {
    view! {
        <div role="status">
            {move || {
                let action = state.acting.get()?;
                let provider = state.opened.with(|o| match o { Some(Ok(o)) => Some(o.provider.name()), _ => None })?;
                Some(view! {
                    <div class="passage">
                        <strong>{doing(action)}</strong>
                        <span class="port"></span><span class="origin">"This Mac"</span><span class="leg"></span><span class="port far"></span>
                        <span>{format!("Waiting for {provider}…")}</span>
                    </div>
                })
            }}
        </div>
    }
}

/// Nothing open: what is waiting in each account.
#[component]
fn Overview(state: State) -> impl IntoView {
    view! {
        <div class="empty">
            <strong>"Select a message"</strong>
            <span>"J and K move through the list."</span>
            <ul class="berths" aria-label="Unread in each account">
                {move || {
                    state
                        .accounts
                        .get()
                        .unwrap_or_default()
                        .into_iter()
                        .map(|a| {
                            let unread = state.unread.with(|u| u.get(&a.id).copied().unwrap_or(0));
                            let view = View { account: Some(a.id.clone()), label: "INBOX".into() };
                            view! {
                                <li>
                                    <button type="button" on:click=move |_| state.show(view.clone())>
                                        <span class=format!("flag {}", state.flag(&a.id)) aria-hidden="true"></span>
                                        <span class="name">{a.email}</span>
                                        <span class="num">{if unread == 0 { "all read".to_string() } else { format!("{unread} unread") }}</span>
                                    </button>
                                </li>
                            }
                        })
                        .collect_view()
                }}
            </ul>
        </div>
    }
}

#[component]
pub fn Reader(state: State) -> impl IntoView {
    // The frame is rebuilt only when the body changes, not when a flag does.
    let body = Memo::new(move |_| {
        state.opened.with(|o| match o {
            Some(Ok(o)) => Some(o.body_url.clone()),
            _ => None,
        })
    });
    let heading = Memo::new(move |_| {
        state.opened.with(|o| match o {
            Some(Ok(o)) => Some((
                o.message.clone().account_id,
                o.message.id.clone(),
                o.message.subject.clone(),
                o.message.from.clone(),
                o.message.date,
                o.account_email.clone(),
                o.attachments.clone(),
                (o.message.to.clone(), o.message.cc.clone(), o.provider.name()),
            )),
            _ => None,
        })
    });
    let saving = RwSignal::new(false);
    view! {
        <article class="reader" aria-label="Reading pane" data-testid="reader">
            <Toolbar state=state />
            {move || match (state.selected.get(), state.opened.get().map(|r| r.map(|_| ()))) {
                (None, _) => Some(view! { <Overview state=state /> }.into_any()),
                (Some(_), None) => Some(view! { <p class="note" role="status">"Loading message…"</p> }.into_any()),
                (Some(_), Some(Err(f))) => Some(view! { <p class="note" role="alert">{open_error(f)}</p> }.into_any()),
                _ => None,
            }}
            {move || {
                heading.get().map(|(account, message, subject, from, when, email, files, (to, cc, provider))| {
                    let flag = state.flag(&account);
                    let address = from.split_once('<').map(|(_, a)| a.trim_end_matches('>').to_string());
                    view! {
                        <header class="head">
                            {move || state.action_error.get().map(|f| view! { <p class="error" role="alert">{action_error(f)}</p> })}
                            <h2 class="serif">{if subject.is_empty() { "(no subject)".to_string() } else { subject.clone() }}</h2>
                            <div class="meta">
                                <span class=format!("flag {flag}") aria-hidden="true"></span>
                                <div>
                                    <p class="who"><b>{sender(&from)}</b>" "<span class="to">{address}</span></p>
                                    {(!to.is_empty()).then(|| view! { <p class="to people" title=to.clone()>"to "{to.clone()}</p> })}
                                    {(!cc.is_empty()).then(|| view! { <p class="to people" title=cc.clone()>"cc "{cc.clone()}</p> })}
                                    <p class="to">"in "<b data-testid="reader-account">{email}</b>{format!(" · {provider}")}</p>
                                </div>
                                <time class="num">{format!("{}, {}", day_name(when), clock(when))}</time>
                            </div>
                            {(!files.is_empty()).then(|| view! {
                                <ul class="files" aria-label="Attachments">
                                    {files.into_iter().map(|a| {
                                        let (account_id, message_id, attachment_id) = (account.clone(), message.clone(), a.id.clone());
                                        view! {
                                            <li>
                                                // The name is the sender's: shown as text only. The file is never opened.
                                                <button type="button" class="file" title="Save to Downloads" disabled=move || saving.get() on:click=move |_| {
                                                    let args = Save { account_id: account_id.clone(), message_id: message_id.clone(), attachment_id: attachment_id.clone() };
                                                    saving.set(true);
                                                    spawn_local(async move {
                                                        match invoke::<SaveAttachmentResult>("save_attachment", args).await {
                                                            Ok(Ok(name)) => state.toast(format!("Saved {name} to Downloads › Harbor Mail")),
                                                            Ok(Err(f)) => state.toast(save_error(f)),
                                                            Err(_) => state.toast("The attachment was not saved."),
                                                        }
                                                        saving.set(false);
                                                    });
                                                }>
                                                    <Icon d=icons::CLIP />
                                                    <span class="name">{a.filename.clone()}</span>
                                                    <small class="num">{size(a.size)}</small>
                                                    <Icon d=icons::DOWNLOAD />
                                                </button>
                                            </li>
                                        }
                                    }).collect_view()}
                                </ul>
                            })}
                        </header>
                    }
                })
            }}
            {move || body.get().map(|url| match url {
                // No allow-scripts, no allow-same-origin. Popups only so links reach the app's handler.
                Some(src) => view! { <div class="body"><iframe title="Message body" src=src sandbox="allow-popups allow-popups-to-escape-sandbox"></iframe></div> }.into_any(),
                None => view! { <p class="note">"This message has no text."</p> }.into_any(),
            })}
        </article>
    }
}
