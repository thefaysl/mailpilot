//! The Appearance and Shortcuts sheets.
use crate::appearance::{ACCENTS, BACKGROUNDS, GRADIENTS, choice, is_dark};
use crate::dialog::Dialog;
use crate::state::State;
use leptos::prelude::*;

/// One choice of several. With `swatch`, each is a colour sample and the chosen one is ringed.
#[component]
fn Choices(
    label: &'static str,
    options: &'static [(&'static str, &'static str)],
    value: RwSignal<String>,
    pick: Callback<&'static str>,
    #[prop(optional)] swatch: Option<&'static str>,
) -> impl IntoView {
    view! {
        <div>
            <p class="set-name">{label}</p>
            <div class=if swatch.is_some() { "samples" } else { "segmented" } role="radiogroup" aria-label=label>
                {options
                    .iter()
                    .map(|(id, name)| {
                        let id: &'static str = id;
                        view! {
                            <button type="button" role="radio" aria-checked=move || (value.get() == id).to_string() on:click=move |_| pick.run(id)>
                                {match swatch {
                                    Some(kind) => view! { <i class=format!("{kind}-{id}") aria-hidden="true"></i><span>{*name}</span> }.into_any(),
                                    None => (*name).into_any(),
                                }}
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
    let accent = signal("accent", "harbor");
    let glass = RwSignal::new(crate::appearance::glass().to_string());
    // Black dark mode keeps the sidebar solid.
    let solid = move || is_dark(Some(&theme.get())) && shade.get() == "black";
    let pick = move |name: &'static str, value: RwSignal<String>| {
        Callback::new(move |v: &'static str| {
            value.set(v.into());
            crate::appearance::set(name, v);
        })
    };
    let pick_accent = pick("accent", accent);
    view! {
        <Dialog title="Appearance" on_close=move || state.sheet.set(None)>
            <div class="pad">
                <Choices label="Theme" options=&[("system", "System"), ("light", "Light"), ("dark", "Dark")] value=theme pick=pick("theme", theme) />
                <Choices label="Dark mode shade" options=&[("black", "Black"), ("grey", "Grey")] value=shade pick=pick("shade", shade) />
                <Choices label="Background" options=&BACKGROUNDS swatch="paper" value=background pick=pick("bg", background) />
                {move || solid().then(|| view! { <p class="muted">"Black dark mode has no background tint. Light and grey use it."</p> })}
                <Choices label="Gradient behind the sidebar" options=&GRADIENTS swatch="blend" value=gradient pick=pick("grad", gradient) />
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
                                    <button type="button" role="radio" aria-label=*name title=*name aria-checked=move || (accent.get() == id).to_string() on:click=move |_| pick_accent.run(id)>
                                        <i class=format!("swatch-{id}")></i>
                                    </button>
                                }
                            })
                            .collect_view()}
                    </div>
                </div>
                <Choices label="Density" options=&[("comfortable", "Comfortable"), ("compact", "Compact")] value=density pick=pick("density", density) />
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
