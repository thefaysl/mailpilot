// No console window on Windows release builds (macOS is the only tested platform).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod commands;

use harbor_desktop::accounts::{Accounts, Google};
use harbor_desktop::db::{self, Db};
use harbor_desktop::mail::Mail;
use harbor_desktop::outbox::Outbox;
use harbor_desktop::{attachments, http, message, store, vault};
#[cfg(target_os = "macos")]
use objc2_app_kit::NSWorkspace;
#[cfg(target_os = "macos")]
use objc2_foundation::{NSString, NSURL};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::webview::NewWindowResponse;
#[cfg(target_os = "macos")]
use tauri::window::{Effect, EffectsBuilder};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

pub struct App {
    pub db: Db,
    pub accounts: Arc<Accounts<http::Client>>,
    pub mail: Arc<Mail<http::Client>>,
    pub outbox: Outbox<Mail<http::Client>>,
    pub downloads: PathBuf,
    /// Show a saved attachment in Finder (not in test runs).
    pub reveal: bool,
}

/// The window may only ever show the bundled app (or the dev server in a debug build). The message scheme is allowed
/// for the sandboxed body frame.
fn is_app_url(url: &tauri::Url) -> bool {
    url.scheme() == "tauri" || url.scheme() == message::SCHEME || (cfg!(debug_assertions) && url.host_str() == Some("localhost") && url.port() == Some(1420))
}

/// What the window does with an address it is asked to go to.
#[derive(Debug, PartialEq)]
enum Route {
    Load,
    /// A web or mail link: the system browser or mail handler takes it, the window stays where it is.
    OpenOutside,
    Block,
}

/// Mail cannot move the window by itself: the sanitizer removes scripts, refresh tags and forms, so only a click
/// reaches `OpenOutside`.
fn route(url: &tauri::Url) -> Route {
    if is_app_url(url) {
        Route::Load
    } else if matches!(url.scheme(), "https" | "mailto") {
        Route::OpenOutside
    } else {
        Route::Block
    }
}

/// Asks macOS directly. A command line (`open <url>`) would show the sign-in's `state` to every user of this Mac.
#[cfg(target_os = "macos")]
fn open_externally(url: &str) -> Result<(), String> {
    let url = NSURL::URLWithString(&NSString::from_str(url)).ok_or("not an address")?;
    if NSWorkspace::sharedWorkspace().openURL(&url) {
        Ok(())
    } else {
        Err("macOS did not open the address".into())
    }
}

/// Only macOS is built and tested.
#[cfg(not(target_os = "macos"))]
fn open_externally(_url: &str) -> Result<(), String> {
    Err("opening links is not built for this system".into())
}

fn google() -> Google {
    let value = |v: Option<&str>| v.filter(|v| !v.is_empty()).map(String::from);
    Google {
        client_id: value(option_env!("MAILPILOT_GOOGLE_CLIENT_ID")),
        client_secret: value(option_env!("MAILPILOT_GOOGLE_CLIENT_SECRET")),
    }
}

fn start(app: &tauri::App) -> Result<App, Box<dyn std::error::Error>> {
    // MAILPILOT_USER_DATA is the test hook, in debug builds only: a release always uses its own folder.
    let test = cfg!(debug_assertions)
        .then(|| std::env::var_os("MAILPILOT_USER_DATA"))
        .flatten()
        .map(PathBuf::from);
    let dir = match &test {
        Some(dir) => dir.clone(),
        None => app.path().data_dir()?.join("MailPilot-rust"),
    };
    std::fs::create_dir_all(&dir)?;
    let connection = db::open(&dir.join("mailpilot.db"))?;
    let db = Db::new(connection);
    let client = http::Client::new()?;
    let accounts = Arc::new(Accounts::new(db.clone(), Arc::new(vault::Keychain), client.clone(), google(), open_externally));
    let mail = Arc::new(Mail::new(db.clone(), accounts.clone(), client));
    let outbox = Outbox::new(db.clone(), mail.clone());
    outbox.recover()?;
    let downloads = match &test {
        Some(dir) => dir.join("Downloads"),
        None => app.path().download_dir()?,
    };
    Ok(App {
        db,
        accounts,
        mail,
        outbox,
        downloads: attachments::folder(&downloads),
        reveal: test.is_none(),
    })
}

/// A sanitized body from the cache, under a CSP of its own.
fn serve_body(db: &Db, method: &str, uri: &str) -> tauri::http::Response<Vec<u8>> {
    let found = (method == "GET")
        .then(|| message::parse(uri))
        .flatten()
        .and_then(|(account, id)| store::get_message(&db.lock(), &account, &id).ok().flatten());
    let body = found.filter(|m| m.body_html.is_some() || m.body_text.is_some());
    let response = tauri::http::Response::builder();
    let built = match body {
        Some(m) => response
            .header("content-type", "text/html; charset=utf-8")
            .header("content-security-policy", message::CSP)
            .header("cache-control", "no-store")
            .header("x-content-type-options", "nosniff")
            .body(message::document(m.body_html.as_deref(), m.body_text.as_deref()).into_bytes()),
        None => response.status(404).body(Vec::new()),
    };
    built.expect("fixed headers")
}

fn main() {
    tauri::Builder::default()
        .register_uri_scheme_protocol(message::SCHEME, |context, request| match context.app_handle().try_state::<App>() {
            Some(state) => serve_body(&state.db, request.method().as_str(), &request.uri().to_string()),
            None => tauri::http::Response::new(Vec::new()),
        })
        .setup(|app| {
            let state = start(app)?;
            app.manage(state);
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Harbor Mail")
                .inner_size(1280.0, 800.0)
                .min_inner_size(900.0, 560.0)
                // macOS asks this about a `target="_blank"` link too, and a refusal here is the last the app hears of it.
                .on_navigation(|url| match route(url) {
                    Route::Load => true,
                    Route::OpenOutside => {
                        if open_externally(url.as_str()).is_err() {
                            eprintln!("a link could not be opened");
                        }
                        false
                    }
                    Route::Block => false,
                })
                .on_new_window(|_, _| NewWindowResponse::Deny);
            // No separate title bar: the traffic lights sit on the sidebar's top strip, which drags the window. The sidebar
            // is glass; the other panes are solid.
            #[cfg(target_os = "macos")]
            let window = window
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .transparent(true)
                .effects(EffectsBuilder::new().effect(Effect::Sidebar).build());
            window.build()?;
            Ok(())
        })
        // macOS: closing the window keeps the app (and its sync) running; the Dock icon brings it back. ⌘Q quits.
        .on_window_event(|window, event| {
            #[cfg(target_os = "macos")]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::gmail_available,
            commands::list_accounts,
            commands::check_accounts,
            commands::connect_gmail,
            commands::connect_openinbox,
            commands::disconnect_account,
            commands::sync_mail,
            commands::list_labels,
            commands::list_messages,
            commands::open_message,
            commands::message_action,
            commands::unread_counts,
            commands::save_attachment,
            commands::list_outbox,
            commands::save_draft,
            commands::send_draft,
            commands::delete_draft,
            commands::reply_draft,
            commands::search_saved,
            commands::search_account,
            commands::rebuild_cache,
        ])
        .build(tauri::generate_context!())
        .expect("error while running Harbor Mail")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event
                && let Some(window) = app.get_webview_window("main")
            {
                let _ = window.show();
                let _ = window.set_focus();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// macOS asks the navigation guard about a `target="_blank"` link first, and a refusal there means the new-window
    /// handler never runs. So the guard itself must send web and mail links to the system.
    #[test]
    fn a_clicked_web_or_mail_link_goes_to_the_system_and_never_loads_in_the_app() {
        let url = |s: &str| s.parse::<tauri::Url>().unwrap();
        assert_eq!(route(&url("tauri://localhost/index.html")), Route::Load);
        assert_eq!(route(&url("mailpilot-message://localhost/a/b")), Route::Load);
        for link in ["https://example.com/page", "mailto:a@example.com"] {
            assert_eq!(route(&url(link)), Route::OpenOutside, "{link}");
        }
        for bad in ["http://example.com/", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x"] {
            assert_eq!(route(&url(bad)), Route::Block, "{bad}");
        }
    }

    #[test]
    fn only_the_bundled_app_may_load() {
        let url = |s: &str| s.parse::<tauri::Url>().unwrap();
        assert!(is_app_url(&url("tauri://localhost/index.html")));
        for bad in ["https://example.com/", "file:///etc/passwd", "http://localhost:80/", "data:text/html,x"] {
            assert!(!is_app_url(&url(bad)), "{bad}");
        }
    }
}
