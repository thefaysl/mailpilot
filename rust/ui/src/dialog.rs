//! One modal sheet shell (focus moves in, Tab stays inside, Escape closes, focus goes back) and one confirm question.
use crate::icons::{self, Icon};
use crate::state::State;
use leptos::ev::KeyboardEvent;
use leptos::prelude::*;
use wasm_bindgen::JsCast;

const FOCUSABLE: &str = "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

fn focusables(root: &web_sys::Element) -> Vec<web_sys::HtmlElement> {
    let Ok(list) = root.query_selector_all(FOCUSABLE) else { return Vec::new() };
    (0..list.length()).filter_map(|i| list.item(i)?.dyn_into().ok()).collect()
}

fn active() -> Option<web_sys::Element> {
    web_sys::window()?.document()?.active_element()
}

/// Keeps Tab inside the sheet.
fn trap(ev: &KeyboardEvent) {
    if ev.key() != "Tab" {
        return;
    }
    let Some(root) = ev.current_target().and_then(|t| t.dyn_into::<web_sys::Element>().ok()) else {
        return;
    };
    let items = focusables(&root);
    let (Some(first), Some(last)) = (items.first(), items.last()) else {
        return ev.prevent_default();
    };
    let at = active();
    let on = |e: &web_sys::HtmlElement| at.as_ref().is_some_and(|a| a == e.as_ref() as &web_sys::Element);
    if ev.shift_key() && on(first) {
        ev.prevent_default();
        let _ = last.focus();
    } else if !ev.shift_key() && on(last) {
        ev.prevent_default();
        let _ = first.focus();
    }
}

#[component]
pub fn Dialog(
    #[prop(into)] title: String,
    on_close: impl Fn() + Copy + Send + Sync + 'static,
    #[prop(optional)] wide: bool,
    /// Where focus starts: a selector inside the sheet. Default: the first control after the close button.
    #[prop(optional)]
    start: Option<&'static str>,
    /// Drawn over another sheet, which is hidden meanwhile.
    #[prop(optional)]
    over: bool,
    children: Children,
) -> impl IntoView {
    let sheet = NodeRef::<leptos::html::Div>::new();
    let before = StoredValue::new_local(active().and_then(|a| a.dyn_into::<web_sys::HtmlElement>().ok()));
    Effect::new(move |_| {
        let Some(root) = sheet.get() else { return };
        request_animation_frame(move || {
            let root: &web_sys::Element = root.as_ref();
            let chosen = start
                .and_then(|s| root.query_selector(s).ok().flatten())
                .and_then(|e| e.dyn_into::<web_sys::HtmlElement>().ok());
            if let Some(target) = chosen.or_else(|| {
                // The close button comes first; a sheet with nothing else starts on it.
                let items = focusables(root);
                items.get(1).or(items.first()).cloned()
            }) {
                let _ = target.focus();
            }
        });
    });
    // A control that disables or removes itself (Send, Delete) leaves focus on the page, outside the sheet. The top
    // sheet still answers Escape then.
    let outside = window_event_listener(leptos::ev::keydown, move |ev| {
        let lost = active().is_none_or(|a| a.tag_name() == "BODY");
        let top = web_sys::window()
            .and_then(|w| w.document())
            .and_then(|d| d.query_selector_all(".sheet").ok())
            .and_then(|all| all.item(all.length().checked_sub(1)?));
        let mine = sheet.get_untracked().zip(top).is_some_and(|(sheet, top)| {
            let node: &web_sys::Node = sheet.as_ref();
            node.is_same_node(Some(&top))
        });
        if ev.key() == "Escape" && lost && mine {
            ev.stop_immediate_propagation();
            on_close();
        }
    });
    on_cleanup(move || {
        outside.remove();
        if let Some(Some(element)) = before.try_get_value() {
            let _ = element.focus();
        }
    });
    let label = title.clone();
    view! {
        <div class="veil" class:over=over on:mousedown=move |_| on_close()>
            <div
                class="sheet"
                class:wide=wide
                node_ref=sheet
                role="dialog"
                aria-modal="true"
                aria-label=label
                on:mousedown=|ev| ev.stop_propagation()
                on:keydown=move |ev| {
                    if ev.key() == "Escape" {
                        ev.stop_propagation();
                        on_close();
                    }
                    trap(&ev);
                }
            >
                <header>
                    <h2>{title}</h2>
                    <button type="button" class="tool" aria-label="Close" on:click=move |_| on_close()>
                        <Icon d=icons::CLOSE />
                    </button>
                </header>
                {children()}
            </div>
        </div>
    }
}

/// A question before something that cannot be taken back. (The web view has no usable `window.confirm`.)
#[derive(Clone)]
pub struct Question {
    pub title: String,
    pub text: String,
    pub yes: &'static str,
    /// The yes removes something: it is drawn as a warning, not as the usual action.
    pub danger: bool,
    pub then: Callback<()>,
}

#[component]
pub fn Confirm(state: State) -> impl IntoView {
    move || {
        state.question.get().map(|q| {
            let close = move || state.question.set(None);
            view! {
                <Dialog title=q.title on_close=close start="[data-cancel]" over=true>
                    <div class="pad">
                        <p>{q.text}</p>
                        <div class="actions">
                            <button type="button" class="secondary" data-cancel on:click=move |_| close()>"Cancel"</button>
                            <button type="button" class="primary" class:danger=q.danger on:click=move |_| {
                                close();
                                q.then.run(());
                            }>{q.yes}</button>
                        </div>
                    </div>
                </Dialog>
            }
        })
    }
}
