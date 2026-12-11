//! ⌘K: go to a mailbox, act on the open message, change the look.
use crate::appearance::ACCENTS;
use crate::icons::{self, Icon};
use crate::state::{Sheet, State, View};
use harbor_core::api::{Action, ReplyMode};
use leptos::prelude::*;

#[derive(Clone)]
struct Command {
    group: &'static str,
    title: String,
    icon: &'static str,
    /// An account's colour, shown in place of the icon.
    flag: &'static str,
    key: &'static str,
    run: Callback<()>,
}

fn commands(state: State) -> Vec<Command> {
    let mut out = Vec::new();
    let mut add = |group, title: String, icon, key, run: Callback<()>| {
        out.push(Command {
            group,
            title,
            icon,
            flag: "",
            key,
            run,
        })
    };
    let go = move |view: View| Callback::new(move |()| state.show(view.clone()));
    let sheet = move |s: Sheet| Callback::new(move |()| state.sheet.set(Some(s)));

    add("Go to", "All inboxes".into(), icons::INBOX, "", go(View::inbox()));
    for a in state.accounts.get_untracked().unwrap_or_default() {
        add(
            "Go to",
            a.email,
            icons::ACCOUNTS,
            "",
            go(View {
                account: Some(a.id),
                label: "INBOX".into(),
            }),
        );
    }
    for (id, name, icon) in [
        ("SENT", "Sent", icons::SEND),
        ("ARCHIVE", "Archive", icons::ARCHIVE),
        ("TRASH", "Trash", icons::TRASH),
    ] {
        add(
            "Go to",
            name.into(),
            icon,
            "",
            go(View {
                account: None,
                label: id.into(),
            }),
        );
    }
    add(
        "Actions",
        "New message".into(),
        icons::COMPOSE,
        "C",
        Callback::new(move |()| state.new_message()),
    );
    add("Actions", "Sync all accounts".into(), icons::SYNC, "", Callback::new(move |()| state.sync()));
    add("Actions", "Drafts".into(), icons::DRAFTS, "", sheet(Sheet::Drafts));
    add("Actions", "Accounts".into(), icons::ACCOUNTS, "", sheet(Sheet::Accounts));

    let open = state.opened.with_untracked(|o| match o {
        Some(Ok(o)) => Some((o.labels.clone(), o.message.starred)),
        _ => None,
    });
    if let Some((labels, starred)) = open {
        let reply = move |mode| Callback::new(move |()| state.reply(mode));
        let act = move |action| Callback::new(move |()| state.act(action));
        add("This message", "Reply".into(), icons::REPLY, "R", reply(ReplyMode::Reply));
        add("This message", "Forward".into(), icons::FORWARD, "F", reply(ReplyMode::Forward));
        let trashed = labels.iter().any(|l| l == "TRASH");
        if !trashed && labels.iter().any(|l| l == "INBOX") {
            add("This message", "Archive".into(), icons::ARCHIVE, "E", act(Action::Archive));
        }
        if !trashed {
            add("This message", "Move to Trash".into(), icons::TRASH, "#", act(Action::Trash));
        } else {
            add("This message", "Restore from Trash".into(), icons::RESTORE, "Z", act(Action::Untrash));
        }
        add(
            "This message",
            if starred { "Unstar".into() } else { "Star".into() },
            icons::STAR,
            "S",
            act(if starred { Action::Unstar } else { Action::Star }),
        );
    }

    add("Settings", "Appearance".into(), icons::APPEARANCE, "", sheet(Sheet::Appearance));
    add("Settings", "Keyboard shortcuts".into(), icons::SEARCH, "?", sheet(Sheet::Shortcuts));
    add(
        "Settings",
        "Show or hide the sidebar".into(),
        icons::SIDEBAR,
        "⌘\\",
        Callback::new(move |()| state.collapsed.update(|c| *c = !*c)),
    );
    for (theme, name) in [("system", "Theme: System"), ("light", "Theme: Light"), ("dark", "Theme: Dark")] {
        let icon = if theme == "dark" { icons::MOON } else { icons::SUN };
        add(
            "Settings",
            name.into(),
            icon,
            "",
            Callback::new(move |()| crate::appearance::set("theme", theme)),
        );
    }
    for (id, name) in ACCENTS {
        add(
            "Settings",
            format!("Accent: {name}"),
            icons::APPEARANCE,
            "",
            Callback::new(move |()| state.set_accent(id)),
        );
    }
    // An account is shown by its colour, as everywhere else.
    for a in state.accounts.get_untracked().unwrap_or_default() {
        if let Some(command) = out.iter_mut().find(|c| c.title == a.email) {
            command.flag = state.flag(&a.id);
        }
    }
    out
}

#[component]
pub fn Palette(state: State) -> impl IntoView {
    move || state.palette.get().then(|| view! { <Open state=state /> })
}

#[component]
fn Open(state: State) -> impl IntoView {
    let all = StoredValue::new_local(commands(state));
    let typed = RwSignal::new(String::new());
    let at = RwSignal::new(0usize);
    let input = NodeRef::<leptos::html::Input>::new();
    let found = Memo::new(move |_| {
        let needle = typed.get().trim().to_lowercase();
        all.with_value(|c| {
            c.iter()
                .enumerate()
                .filter(|(_, c)| needle.split_whitespace().all(|w| format!("{} {}", c.group, c.title).to_lowercase().contains(w)))
                .map(|(i, _)| i)
                .collect::<Vec<_>>()
        })
    });
    Effect::new(move |_| {
        if let Some(input) = input.get() {
            request_animation_frame(move || {
                let _ = input.focus();
            });
        }
    });
    let close = move || state.palette.set(false);
    let run = move |index: usize| {
        if let Some(command) = all.with_value(|c| c.get(index).cloned()) {
            close();
            command.run.run(());
        }
    };
    let selected = move || found.with(|f| f.get(at.get().min(f.len().saturating_sub(1))).copied());
    view! {
        <div class="veil top" on:mousedown=move |_| close()>
            <div class="palette" role="dialog" aria-modal="true" aria-label="Commands" on:mousedown=|ev| ev.stop_propagation()>
                <input
                    node_ref=input
                    type="text"
                    role="combobox"
                    aria-expanded="true"
                    aria-controls="commands"
                    aria-activedescendant=move || selected().map(|i| format!("command-{i}"))
                    placeholder="Go to an account, run an action or change a setting"
                    autocomplete="off"
                    spellcheck="false"
                    on:input=move |ev| {
                        typed.set(event_target_value(&ev));
                        at.set(0);
                    }
                    on:keydown=move |ev| {
                        let count = found.with(Vec::len);
                        match ev.key().as_str() {
                            "Escape" => close(),
                            "ArrowDown" => at.update(|a| *a = (*a + 1).min(count.saturating_sub(1))),
                            "ArrowUp" => at.update(|a| *a = a.saturating_sub(1)),
                            "Enter" => {
                                if let Some(i) = selected() {
                                    run(i);
                                }
                            }
                            "Tab" => {}
                            _ => return,
                        }
                        ev.prevent_default();
                    }
                />
                <ul id="commands" role="listbox" aria-label="Commands">
                    {move || {
                        let mut group = "";
                        found
                            .get()
                            .into_iter()
                            .map(|i| {
                                let c = all.with_value(|c| c[i].clone());
                                let heading = (c.group != group).then(|| view! { <li class="group" role="presentation">{c.group}</li> });
                                group = c.group;
                                view! {
                                    {heading}
                                    <li id=format!("command-{i}") role="option" class="command" aria-selected=move || (selected() == Some(i)).to_string() on:click=move |_| run(i)>
                                        {if c.flag.is_empty() {
                                            view! { <Icon d=c.icon /> }.into_any()
                                        } else {
                                            view! { <span class=format!("flag {}", c.flag) aria-hidden="true"></span> }.into_any()
                                        }}
                                        <span>{c.title}</span>
                                        {(!c.key.is_empty()).then(|| view! { <kbd>{c.key}</kbd> })}
                                    </li>
                                }
                            })
                            .collect_view()
                    }}
                </ul>
                {move || found.with(Vec::is_empty).then(|| view! { <p class="muted none">"Nothing matches."</p> })}
            </div>
        </div>
    }
}
