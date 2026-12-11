//! Writing mail. The same rules as the app's outbox: saved while typing and however the sheet closes; "Sent" only when
//! the provider confirmed; "not confirmed" is never sent again without asking.
use crate::dialog::{Dialog, Question};
use crate::icons::{self, Icon};
use crate::state::{State, View};
use crate::tauri::invoke;
use harbor_core::api::*;
use leptos::ev::SubmitEvent;
use leptos::prelude::*;
use leptos::task::spawn_local;
use serde::Serialize;

#[derive(Serialize)]
pub struct Draft {
    pub draft: DraftInput,
}

#[derive(Serialize)]
pub struct Id {
    pub id: String,
}

/// What the sheet starts from.
#[derive(Clone)]
pub struct Seed {
    pub input: DraftInput,
    /// Set for a saved message that did not end as sent.
    pub problem: Option<(OutboxState, Option<String>)>,
}

impl From<DraftInput> for Seed {
    fn from(input: DraftInput) -> Self {
        Seed { input, problem: None }
    }
}

impl From<OutboxItem> for Seed {
    fn from(i: OutboxItem) -> Self {
        let input = DraftInput {
            id: Some(i.id),
            account_id: i.account_id,
            to: i.to,
            cc: i.cc,
            bcc: i.bcc,
            subject: i.subject,
            body: i.body,
            reply_to: i.reply_to,
        };
        Seed {
            input,
            problem: Some((i.state, i.error)),
        }
    }
}

/// One line for a message that did not end as sent.
pub fn problem_text(state: OutboxState, error: Option<&str>, provider: &str) -> Option<String> {
    match state {
        OutboxState::Failed => Some(
            match error.unwrap_or_default() {
                "unauthorized" => "Sign-in expired. Connect the account again, then send. Nothing was sent.",
                "insufficient_scope" => "Harbor Mail needs permission to send. Connect this account again. Nothing was sent.",
                "rate_limited" => "The mail server asked us to slow down. Nothing was sent. Try again in a moment.",
                "cannot_send" => "This mailbox is read-only. Choose another From account.",
                "delivery_failed" => "OpenInbox could not hand the message to its mail service. Nothing was sent.",
                "not_found" => "The message you are answering no longer exists on the server. Nothing was sent.",
                "interrupted" => "Harbor Mail quit before this was sent. Nothing was sent.",
                "network" => "Offline. Nothing was sent.",
                _ => "The mail server refused the message. Nothing was sent.",
            }
            .into(),
        ),
        OutboxState::Unknown => Some(format!(
            "Harbor Mail could not confirm that this was sent. It may have been delivered. Check Sent in {provider} before you send again."
        )),
        _ => None,
    }
}

fn refusal(r: SendRefusal) -> &'static str {
    match r {
        SendRefusal::BadRecipients => "One of the addresses is not valid. Check To, Cc and Bcc.",
        SendRefusal::NoRecipients => "Add at least one recipient.",
        SendRefusal::NoAccount => "Choose which account sends this message.",
        SendRefusal::Busy => "This message is already being sent.",
        SendRefusal::NotFound => "This draft no longer exists.",
    }
}

#[derive(Clone, Copy)]
struct Form {
    id: StoredValue<Option<String>>,
    reply_to: StoredValue<Option<String>>,
    account: RwSignal<String>,
    to: RwSignal<String>,
    cc: RwSignal<String>,
    bcc: RwSignal<String>,
    subject: RwSignal<String>,
    body: RwSignal<String>,
    /// A save is on its way: the next one waits, so one message never becomes two drafts.
    saving: StoredValue<bool>,
}

impl Form {
    fn input(&self) -> DraftInput {
        let account = self.account.get_untracked();
        DraftInput {
            id: self.id.get_value(),
            account_id: (!account.is_empty()).then_some(account),
            to: self.to.get_untracked(),
            cc: self.cc.get_untracked(),
            bcc: self.bcc.get_untracked(),
            subject: self.subject.get_untracked(),
            body: self.body.get_untracked(),
            reply_to: self.reply_to.get_value(),
        }
    }

    fn empty(&self) -> bool {
        [self.to, self.cc, self.bcc, self.subject, self.body]
            .iter()
            .all(|f| f.with_untracked(|v| v.trim().is_empty()))
    }

    /// The stored draft, or `None` when this text could not be saved.
    async fn save(self, state: State) -> Option<OutboxItem> {
        while self.saving.try_get_value()? {
            sleep(30).await;
        }
        let input = self.input();
        self.saving.set_value(true);
        let saved = invoke::<Option<OutboxItem>>("save_draft", Draft { draft: input }).await;
        // The sheet may have closed while we waited.
        let _ = self.saving.try_set_value(false);
        let saved = saved.ok().flatten();
        if let Some(item) = &saved {
            let _ = self.id.try_set_value(Some(item.id.clone()));
        }
        state.refresh_outbox();
        saved
    }
}

pub async fn sleep(ms: u64) {
    let promise = js_sys::Promise::new(&mut |resolve, _| {
        set_timeout(
            move || {
                let _ = resolve.call0(&wasm_bindgen::JsValue::NULL);
            },
            std::time::Duration::from_millis(ms),
        )
    });
    let _ = wasm_bindgen_futures::JsFuture::from(promise).await;
}

#[component]
pub fn Compose(state: State) -> impl IntoView {
    move || state.compose.get().map(|seed| view! { <Sheet state=state seed=seed /> })
}

#[component]
fn Sheet(state: State, seed: Seed) -> impl IntoView {
    let mut input = seed.input;
    // A draft keeps its own sender, even with an expired sign-in: it is never moved to another account unasked.
    let own = input.account_id.clone();
    let usable: Vec<AccountSummary> = state
        .accounts
        .get_untracked()
        .unwrap_or_default()
        .into_iter()
        .filter(|a| a.status == AccountStatus::Connected || Some(&a.id) == own.as_ref())
        .collect();
    let chosen = own
        .filter(|id| usable.iter().any(|a| a.id == *id))
        .or_else(|| usable.first().map(|a| a.id.clone()));
    // The account was disconnected: the draft stays, but it can no longer answer inside that mailbox.
    if input.account_id.is_none() {
        input.reply_to = None;
    }
    let is_reply = input.reply_to.is_some();
    let title = if seed.problem.is_some() {
        "Draft"
    } else if is_reply {
        "Reply"
    } else {
        "New message"
    };
    let form = Form {
        id: StoredValue::new(input.id),
        reply_to: StoredValue::new(input.reply_to),
        account: RwSignal::new(chosen.unwrap_or_default()),
        to: RwSignal::new(input.to.clone()),
        cc: RwSignal::new(input.cc.clone()),
        bcc: RwSignal::new(input.bcc.clone()),
        subject: RwSignal::new(input.subject),
        body: RwSignal::new(input.body),
        saving: StoredValue::new(false),
    };
    let show_cc = RwSignal::new(!input.cc.is_empty() || !input.bcc.is_empty());
    let sending = RwSignal::new(false);
    let saved = RwSignal::new("");
    // Typed since the last save.
    let dirty = StoredValue::new(false);
    let discarded = StoredValue::new(false);
    let provider = move || state.account(&form.account.get()).map_or("the mail server", |a| a.provider.name());
    // (text, may have been delivered)
    let problem = RwSignal::new(seed.problem.and_then(|(s, e)| {
        let name = state.account(&form.account.get_untracked()).map_or("the mail server", |a| a.provider.name());
        problem_text(s, e.as_deref(), name).map(|t| (t, s == OutboxState::Unknown))
    }));

    // Save 700 ms after typing stops.
    let timer = StoredValue::new(None::<TimeoutHandle>);
    Effect::new(move |previous: Option<()>| {
        for field in [form.account, form.to, form.cc, form.bcc, form.subject, form.body] {
            field.track();
        }
        if previous.is_none() || sending.get_untracked() {
            return;
        }
        dirty.set_value(true);
        saved.set("Saving…");
        if let Some(t) = timer.get_value() {
            t.clear();
        }
        let handle = set_timeout_with_handle(
            move || {
                spawn_local(async move {
                    let _ = dirty.try_set_value(false);
                    let kept = form.save(state).await.is_some();
                    let _ = saved.try_set(if kept {
                        "Draft saved on this Mac"
                    } else {
                        "Not saved: the text may be too long"
                    });
                })
            },
            std::time::Duration::from_millis(700),
        );
        timer.set_value(handle.ok());
    });
    // However the sheet closes, text typed since the last save is kept.
    on_cleanup(move || {
        if let Some(t) = timer.get_value() {
            t.clear();
        }
        if dirty.get_value() && !discarded.get_value() && !form.empty() {
            let draft = form.input();
            spawn_local(async move {
                if !matches!(invoke::<Option<OutboxItem>>("save_draft", Draft { draft }).await, Ok(Some(_))) {
                    state.toast("The last changes to your draft were not saved.");
                }
                state.refresh_outbox();
            });
        }
    });

    let close = move || state.compose.set(None);
    let discard = move |_| {
        discarded.set_value(true);
        if let Some(t) = timer.get_value() {
            t.clear();
        }
        spawn_local(async move {
            while form.saving.try_get_value() == Some(true) {
                sleep(30).await;
            }
            if let Some(Some(id)) = form.id.try_get_value() {
                let _ = invoke::<bool>("delete_draft", Id { id }).await;
                state.refresh_outbox();
            }
            state.compose.set(None);
        });
    };
    // `again`: the person was asked about a message that may already have gone out, and said yes.
    let deliver = Callback::new(move |again: bool| {
        if sending.get_untracked() {
            return;
        }
        sending.set(true);
        problem.set(None);
        dirty.set_value(false);
        if let Some(t) = timer.get_value() {
            t.clear();
        }
        spawn_local(async move {
            let name = state.account(&form.account.get_untracked()).map_or("the mail server", |a| a.provider.name());
            let show = |text: String, unknown: bool| {
                let _ = sending.try_set(false);
                let _ = problem.try_set(Some((text, unknown)));
                let _ = saved.try_set("");
            };
            // What is sent is the stored draft, so it must be the text on screen.
            let Some(item) = form.save(state).await else {
                return show(
                    "This message could not be saved, so it was not sent. Shorten the subject or the recipients.".into(),
                    false,
                );
            };
            // The stored state decides, not what this sheet knew when it opened.
            if item.state == OutboxState::Unknown && !again {
                return show(problem_text(item.state, None, name).unwrap_or_default(), true);
            }
            let outcome = invoke::<SendOutcome>("send_draft", Id { id: item.id }).await;
            state.refresh_outbox();
            match outcome {
                // "Sent" is said only for a message the provider confirmed with an id.
                Ok(Ok(item)) if item.state == OutboxState::Sent => {
                    let from = item
                        .account_id
                        .as_deref()
                        .and_then(|a| state.account(a))
                        .map_or("your account".to_string(), |a| a.email);
                    state.compose.set(None);
                    state.toast(format!("Sent from {from}"));
                    state.sync();
                }
                Ok(Ok(item)) => show(
                    problem_text(item.state, item.error.as_deref(), name).unwrap_or_else(|| "The message was not sent.".into()),
                    item.state == OutboxState::Unknown,
                ),
                Ok(Err(r)) => show(refusal(r).into(), false),
                // The app's own backend did not answer; it records what happened, shown in Drafts.
                Err(_) => show(
                    "Harbor Mail could not confirm that this was sent. Check Drafts and your Sent mail before you send again.".into(),
                    true,
                ),
            }
        });
    });
    let send = move || {
        if problem.get_untracked().is_some_and(|p| p.1) {
            state.question.set(Some(Question {
                title: "Send again?".into(),
                text: "This message may already have been delivered.".into(),
                yes: "Send again",
                danger: false,
                then: Callback::new(move |()| deliver.run(true)),
            }));
        } else {
            deliver.run(false);
        }
    };

    let usable_options = usable.clone();
    let start = if is_reply { "[name=body]" } else { "[name=to]" };
    view! {
        <Dialog title=title on_close=close wide=true start=start>
            <form
                class="compose-form"
                data-testid="compose"
                on:submit=move |ev: SubmitEvent| {
                    ev.prevent_default();
                    send();
                }
                on:keydown=move |ev| {
                    if (ev.meta_key() || ev.ctrl_key()) && ev.key() == "Enter" {
                        ev.prevent_default();
                        send();
                    }
                }
            >
                <label class="field">
                    <span>"From"</span>
                    {move || state.account(&form.account.get()).map(|a| view! { <i class=format!("flag {}", state.flag(&a.id)) aria-hidden="true"></i> })}
                    <select
                        data-testid="compose-from"
                        disabled=move || sending.get() || is_reply
                        title=is_reply.then_some("A reply is sent from the account that received the message")
                        on:change=move |ev| form.account.set(event_target_value(&ev))
                    >
                        {usable_options.is_empty().then(|| view! { <option value="">"No connected account"</option> })}
                        {usable_options
                            .into_iter()
                            .map(|a| {
                                let chosen = form.account.get_untracked() == a.id;
                                view! { <option value=a.id.clone() selected=chosen>{format!("{} · {}", a.email, a.provider.name())}</option> }
                            })
                            .collect_view()}
                    </select>
                </label>
                <div class="field">
                    <label for="to">"To"</label>
                    <input id="to" name="to" bind:value=form.to disabled=move || sending.get() placeholder="name@example.com, …" spellcheck="false" autocomplete="off" />
                    {move || (!show_cc.get()).then(|| view! { <button type="button" class="tab" on:click=move |_| show_cc.set(true)>"Cc / Bcc"</button> })}
                </div>
                {move || show_cc.get().then(|| view! {
                    <label class="field"><span>"Cc"</span><input name="cc" bind:value=form.cc disabled=move || sending.get() spellcheck="false" autocomplete="off" /></label>
                    <label class="field"><span>"Bcc"</span><input name="bcc" bind:value=form.bcc disabled=move || sending.get() spellcheck="false" autocomplete="off" /></label>
                })}
                <label class="field"><span>"Subject"</span><input name="subject" bind:value=form.subject disabled=move || sending.get() maxlength="900" /></label>
                <textarea name="body" aria-label="Message" prop:value=move || form.body.get() on:input=move |ev| form.body.set(event_target_value(&ev)) disabled=move || sending.get() placeholder="Write your message…">{form.body.get_untracked()}</textarea>
                {move || problem.get().map(|(text, unknown)| view! {
                    <p class="problem" class:unknown=unknown role="alert" data-testid="compose-problem"><Icon d=icons::WARNING /><span>{text}</span></p>
                })}
                <div class="actions">
                    <button type="button" class="tool" on:click=discard disabled=move || sending.get() title="Delete this draft"><Icon d=icons::TRASH />"Discard"</button>
                    <span class="status" aria-live="polite" data-testid="compose-status">
                        {move || if sending.get() {
                            view! { <span class="voyage"><span class="port"></span>"This Mac"<span class="leg"></span><span class="port far"></span>{format!("Sending with {}…", provider())}</span> }.into_any()
                        } else {
                            saved.get().into_any()
                        }}
                    </span>
                    // After a send with no answer, looking in Sent comes first and sending again second.
                    <button type="submit" class=move || if problem.get().is_some_and(|p| p.1) { "secondary" } else { "primary" } disabled=move || sending.get() || form.account.get().is_empty() title="Send (⌘Enter)">
                        <Icon d=icons::SEND />
                        {move || if problem.get().is_some_and(|p| p.1) { "Send again" } else { "Send" }}
                    </button>
                    {move || problem.get().is_some_and(|p| p.1).then(|| view! {
                        <button type="button" class="primary" on:click=move |_| {
                            let account = form.account.get_untracked();
                            close();
                            state.show(View { account: (!account.is_empty()).then_some(account), label: "SENT".into() });
                            state.sync();
                        }>"Check Sent"</button>
                    })}
                </div>
                <p class="hint">"Plain text, no attachments yet. Your draft is saved as you type; Esc closes."</p>
            </form>
        </Dialog>
    }
}
