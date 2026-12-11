//! Drafts and messages that were not confirmed as sent.
use crate::compose::{Id, Seed, problem_text};
use crate::dialog::{Dialog, Question};
use crate::icons::{self, Icon};
use crate::state::{Sheet, State};
use crate::tauri::invoke;
use harbor_core::api::*;
use leptos::prelude::*;
use leptos::task::spawn_local;

#[component]
pub fn Drafts(state: State) -> impl IntoView {
    let delete = move |id: String| {
        spawn_local(async move {
            let _ = invoke::<bool>("delete_draft", Id { id }).await;
            state.refresh_outbox();
        })
    };
    view! {
        <Dialog title="Drafts" on_close=move || state.sheet.set(None::<Sheet>)>
            <div class="pad">
                {move || state.outbox.with(Vec::is_empty).then(|| view! { <p class="muted">"No drafts."</p> })}
                <ul data-testid="drafts">
                    {move || {
                        state
                            .outbox
                            .get()
                            .into_iter()
                            .map(|o| {
                                let account = o.account_id.as_deref().and_then(|a| state.account(a));
                                let problem = problem_text(o.state, o.error.as_deref(), account.as_ref().map_or("the mail server", |a| a.provider.name()));
                                let from = account.map(|a| format!(" · from {}", a.email)).unwrap_or_default();
                                let editable = o.state.editable();
                                let subject = if o.subject.is_empty() { "(no subject)".to_string() } else { o.subject.clone() };
                                let (id, state_of, item) = (o.id.clone(), o.state, o.clone());
                                view! {
                                    <li>
                                        <button type="button" class="draft" disabled=!editable on:click=move |_| {
                                            state.sheet.set(None);
                                            state.compose.set(Some(Seed::from(item.clone())));
                                        }>
                                            <span class="line">
                                                <span>{subject.clone()}</span>
                                                {match o.state {
                                                    OutboxState::Failed => Some(view! { <em class="bad">"Not sent"</em> }),
                                                    OutboxState::Unknown => Some(view! { <em class="warn">"Not confirmed"</em> }),
                                                    OutboxState::Queued | OutboxState::Sending => Some(view! { <em class="">"Sending…"</em> }),
                                                    _ => None,
                                                }}
                                            </span>
                                            <small>{if o.to.is_empty() { "No recipient yet".to_string() } else { format!("To {}", o.to) }}{from}</small>
                                            {problem.map(|p| view! { <small>{p}</small><span class="reopen">"Open to try again"</span> })}
                                        </button>
                                        <button type="button" class="tool" disabled=!editable aria-label=format!("Delete draft {subject}") title="Delete" on:click=move |_| {
                                            let id = id.clone();
                                            if state_of == OutboxState::Draft {
                                                delete(id);
                                            } else {
                                                let then = Callback::new(move |()| delete(id.clone()));
                                                state.question.set(Some(Question { title: "Delete this message?".into(), text: "It was not confirmed as sent.".into(), yes: "Delete", danger: true, then }));
                                            }
                                        }>
                                            <Icon d=icons::TRASH />
                                        </button>
                                    </li>
                                }
                            })
                            .collect_view()
                    }}
                </ul>
            </div>
        </Dialog>
    }
}
