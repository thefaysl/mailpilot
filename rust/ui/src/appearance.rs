//! Theme, dark shade, background, gradient, glass, accent and density on <html>. The saved choice wins; in a browser build a query parameter is the
//! starting value.
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::Closure;

pub const ACCENTS: [(&str, &str); 14] = [
    ("harbor", "Harbor"),
    ("blue", "Blue"),
    ("indigo", "Indigo"),
    ("violet", "Violet"),
    ("rose", "Rose"),
    ("orange", "Orange"),
    ("green", "Green"),
    ("graphite", "Graphite"),
    ("red", "Red"),
    ("amber", "Amber"),
    ("olive", "Olive"),
    ("cyan", "Cyan"),
    ("magenta", "Magenta"),
    ("brown", "Brown"),
];

fn storage() -> Option<web_sys::Storage> {
    web_sys::window()?.local_storage().ok()?
}

fn system_dark() -> Option<web_sys::MediaQueryList> {
    web_sys::window()?.match_media("(prefers-color-scheme: dark)").ok().flatten()
}

/// Whether this theme choice is dark now; anything but "dark" and "light" follows macOS.
pub fn is_dark(theme: Option<&str>) -> bool {
    match theme {
        Some("dark") => true,
        Some("light") => false,
        _ => system_dark().is_some_and(|q| q.matches()),
    }
}

/// Light and grey-dark backgrounds. Black dark has no tint.
pub const BACKGROUNDS: [(&str, &str); 12] = [
    ("default", "Neutral"),
    ("paper", "Paper"),
    ("sand", "Sand"),
    ("slate", "Slate"),
    ("sage", "Sage"),
    ("plum", "Plum"),
    ("sky", "Sky"),
    ("mint", "Mint"),
    ("rose", "Rose"),
    ("peach", "Peach"),
    ("honey", "Honey"),
    ("stone", "Stone"),
];

pub const GRADIENTS: [(&str, &str); 9] = [
    ("none", "None"),
    ("dawn", "Dawn"),
    ("ocean", "Ocean"),
    ("forest", "Forest"),
    ("dusk", "Dusk"),
    ("sunset", "Sunset"),
    ("aurora", "Aurora"),
    ("berry", "Berry"),
    ("lagoon", "Lagoon"),
];

/// How much of the desktop shows through the sidebar, in percent. The older on/off choice still counts.
pub fn glass() -> u32 {
    match choice("glass").as_deref() {
        Some("off") => 0,
        Some("on") | None => 45,
        Some(v) => v.parse().unwrap_or(45).min(80),
    }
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
    let dark = is_dark(choice("theme").as_deref());
    let _ = root.class_list().toggle_with_force("dark", dark);
    native_theme();
    // A browser has no desktop behind the page for the glass sidebar to show.
    let _ = root.class_list().toggle_with_force("browser", cfg!(feature = "mock"));
    for (name, default) in [
        ("accent", "harbor"),
        ("density", "comfortable"),
        ("shade", "black"),
        ("bg", "default"),
        ("grad", "none"),
    ] {
        let _ = root.set_attribute(&format!("data-{name}"), choice(name).as_deref().unwrap_or(default));
    }
    // Black is meant to be black: nothing shows through.
    let black = dark && choice("shade").as_deref() != Some("grey");
    let see = if black { 0 } else { glass() };
    let _ = root.set_attribute("data-glass", if see == 0 { "off" } else { "on" });
    if let Ok(element) = root.dyn_into::<web_sys::HtmlElement>() {
        let _ = element.style().set_property("--glass", &format!("{see}%"));
    }
}

/// Applies now, and again when macOS changes between light and dark.
pub fn follow_system() {
    apply();
    let Some(query) = system_dark() else {
        return;
    };
    let changed = Closure::<dyn Fn()>::new(apply);
    query.set_onchange(Some(changed.as_ref().unchecked_ref()));
    changed.forget(); // lives as long as the window
}
