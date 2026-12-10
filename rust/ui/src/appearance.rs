//! Theme, accent, glass and density on <html>. The saved choice wins; in a browser build a query parameter is the
//! starting value.
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::Closure;

pub const ACCENTS: [(&str, &str); 8] = [
    ("harbor", "Harbor"),
    ("blue", "Blue"),
    ("indigo", "Indigo"),
    ("violet", "Violet"),
    ("rose", "Rose"),
    ("orange", "Orange"),
    ("green", "Green"),
    ("graphite", "Graphite"),
];

fn storage() -> Option<web_sys::Storage> {
    web_sys::window()?.local_storage().ok()?
}

pub fn choice(name: &str) -> Option<String> {
    if let Some(saved) = storage().and_then(|s| s.get_item(&format!("hm.{name}")).ok().flatten()) {
        return Some(saved);
    }
    #[cfg(feature = "mock")]
    if let Some(v) = crate::mock::param(name) {
        return Some(v);
    }
    None
}

pub fn set(name: &str, value: &str) {
    if let Some(s) = storage() {
        let _ = s.set_item(&format!("hm.{name}"), value);
    }
    apply();
}

/// The native glass follows the window's theme, so it must match the chosen one.
fn native_theme() {
    #[derive(serde::Serialize)]
    struct Theme {
        theme: Option<String>,
    }
    let theme = choice("theme").filter(|t| t == "dark" || t == "light");
    // Not Leptos's spawn: this also runs before the app is mounted.
    wasm_bindgen_futures::spawn_local(async move {
        let _ = crate::tauri::invoke::<()>("plugin:app|set_app_theme", Theme { theme }).await;
    });
}

pub fn apply() {
    let Some(window) = web_sys::window() else { return };
    let Some(root) = window.document().and_then(|d| d.document_element()) else {
        return;
    };
    let system = window.match_media("(prefers-color-scheme: dark)").ok().flatten();
    let dark = match choice("theme").as_deref() {
        Some("dark") => true,
        Some("light") => false,
        _ => system.as_ref().is_some_and(web_sys::MediaQueryList::matches),
    };
    let _ = root.class_list().toggle_with_force("dark", dark);
    native_theme();
    // A browser has no desktop behind the page for the glass sidebar to show.
    let _ = root.class_list().toggle_with_force("browser", cfg!(feature = "mock"));
    for (name, default) in [("accent", "harbor"), ("glass", "on"), ("density", "comfortable")] {
        let _ = root.set_attribute(&format!("data-{name}"), choice(name).as_deref().unwrap_or(default));
    }
}

/// Applies now, and again when macOS changes between light and dark.
pub fn follow_system() {
    apply();
    let Some(query) = web_sys::window().and_then(|w| w.match_media("(prefers-color-scheme: dark)").ok().flatten()) else {
        return;
    };
    let changed = Closure::<dyn Fn()>::new(apply);
    query.set_onchange(Some(changed.as_ref().unchecked_ref()));
    changed.forget(); // lives as long as the window
}
