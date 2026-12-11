//! The Appearance and Shortcuts sheets.
use crate::appearance::{ACCENTS, BACKGROUNDS, GRADIENTS, choice};
use crate::dialog::Dialog;
use crate::state::State;
use leptos::prelude::*;

#[component]
fn Segmented(label: &'static str, options: &'static [(&'static str, &'static str)], value: Signal<String>, pick: Callback<&'static str>) -> impl IntoView {
    view! {
        <div>
            <p class="set-name">{label}</p>
            <div class="segmented" role="radiogroup" aria-label=label>
                {options
                    .iter()
                    .map(|(id, name)| {
                        let id: &'static str = id;
                        view! { <button type="button" role="radio" aria-checked=move || (value.get() == id).to_string() on:click=move |_| pick.run(id)>{*name}</button> }
                    })
                    .collect_view()}
            </div>
        </div>
    }
}

/// A row of colour samples; the chosen one is ringed.
#[component]
fn Samples(
    label: &'static str,
    options: &'static [(&'static str, &'static str)],
    kind: &'static str,
    value: RwSignal<String>,
    pick: Callback<&'static str>,
) -> impl IntoView {
    view! {
        <div>
            <p class="set-name">{label}</p>
            <div class="samples" role="radiogroup" aria-label=label>
                {options
                    .iter()
                    .map(|(id, name)| {
                        let id: &'static str = id;
                        view! {
                            <button type="button" role="radio" aria-checked=move || (value.get() == id).to_string() on:click=move |_| pick.run(id)>
                                <i class=format!("{kind}-{id}") aria-hidden="true"></i>
                                <span>{*name}</span>
                            </button>
                        }
                    })
                    .collect_view()}
            </div>
        </div>
    }
}

#[component]
pub fn Appearance(state: State) -> impl IntoView {
    let signal = move |name: &'static str, default: &'static str| RwSignal::new(choice(name).unwrap_or_else(|| default.into()));
    let (theme, density) = (signal("theme", "system"), signal("density", "comfortable"));
    let (shade, background, gradient) = (signal("shade", "black"), signal("bg", "default"), signal("grad", "none"));
    let glass = RwSignal::new(crate::appearance::glass().to_string());
    // Black dark mode keeps the sidebar solid.
    let solid = move || {
        let dark = match theme.get().as_str() {
            "dark" => true,
            "light" => false,
            _ => web_sys::window()
                .and_then(|w| w.match_media("(prefers-color-scheme: dark)").ok().flatten())
                .is_some_and(|m| m.matches()),
        };
        dark && shade.get() == "black"
    };
    let pick = move |name: &'static str, value: RwSignal<String>| {
        Callback::new(move |v: &'static str| {
            value.set(v.into());
            crate::appearance::set(name, v);
        })
    };
    view! {
        <Dialog title="Appearance" on_close=move || state.sheet.set(None)>
            <div class="pad">
                <Segmented label="Theme" options=&[("system", "System"), ("light", "Light"), ("dark", "Dark")] value=theme.into() pick=pick("theme", theme) />
                <Segmented label="Dark mode shade" options=&[("black", "Black"), ("grey", "Grey")] value=shade.into() pick=pick("shade", shade) />
                <Samples label="Background" options=&BACKGROUNDS kind="paper" value=background pick=pick("bg", background) />
                {move || solid().then(|| view! { <p class="muted">"Black dark mode has no background tint. Light and grey use it."</p> })}
                <Samples label="Gradient behind the sidebar" options=&GRADIENTS kind="blend" value=gradient pick=pick("grad", gradient) />
                <label class="slide">
                    <span class="set-name">{move || if solid() { "Glass: off in black dark mode".to_string() } else { format!("Glass: {}% of the desktop shows through", glass.get()) }}</span>
                    <input type="range" min="0" max="80" step="5" prop:value=move || glass.get() disabled=solid on:input=move |ev| {
                        let value = event_target_value(&ev);
                        crate::appearance::set("glass", &value);
                        glass.set(value);
                    } />
                </label>
                <div>
                    <p class="set-name">"Accent colour"</p>
                    <div class="swatches" role="radiogroup" aria-label="Accent colour">
                        {ACCENTS
                            .iter()
                            .map(|(id, name)| {
                                let id: &'static str = id;
                                view! {
                                    <button type="button" role="radio" aria-label=*name title=*name aria-checked=move || (state.accent.get() == id).to_string() on:click=move |_| state.set_accent(id)>
                                        <i class=format!("swatch-{id}")></i>
                                    </button>
                                }
                            })
                            .collect_view()}
                    </div>
                </div>
                <Segmented label="Density" options=&[("comfortable", "Comfortable"), ("compact", "Compact")] value=density.into() pick=pick("density", density) />
            </div>
        </Dialog>
    }
}

const KEYS: [(&str, &str); 15] = [
    ("J / K", "Next / previous message"),
    ("C", "New message"),
    ("R / A / F", "Reply / reply all / forward"),
    ("⌘Enter", "Send (while writing)"),
    ("E", "Archive"),
    ("#", "Move to Trash"),
    ("S", "Star / unstar"),
    ("U", "Mark read / unread"),
    ("Z", "Restore from Trash"),
    ("/", "Filter the list"),
    ("Enter", "Search all mail (in the filter field)"),
    ("⌘K", "Go to accounts, actions and settings"),
    ("⌘\\", "Show / hide the sidebar"),
    ("Esc", "Close a sheet"),
    ("?", "This list"),
];

#[component]
pub fn Shortcuts(state: State) -> impl IntoView {
    view! {
        <Dialog title="Keyboard shortcuts" on_close=move || state.sheet.set(None)>
            <dl class="keys">
                {KEYS.into_iter().map(|(key, what)| view! { <dt><kbd>{key}</kbd></dt><dd>{what}</dd> }).collect_view()}
            </dl>
        </Dialog>
    }
}
