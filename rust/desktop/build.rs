/// Every app command needs an explicit permission in capabilities/: nothing is callable by default.
const COMMANDS: &[&str] = &[
    "gmail_available",
    "list_accounts",
    "check_accounts",
    "connect_gmail",
    "connect_openinbox",
    "disconnect_account",
    "sync_mail",
    "list_labels",
    "list_messages",
    "open_message",
    "message_action",
    "unread_counts",
    "save_attachment",
    "list_outbox",
    "save_draft",
    "send_draft",
    "delete_draft",
    "reply_draft",
    "search_saved",
    "search_account",
    "rebuild_cache",
];
/// The Desktop client ID and its secret, both non-confidential for installed apps per Google. Nothing else is read.
const GOOGLE: [&str; 2] = ["MAILPILOT_GOOGLE_CLIENT_ID", "MAILPILOT_GOOGLE_CLIENT_SECRET"];

fn main() {
    println!("cargo:rerun-if-changed=../../.env.local");
    for name in GOOGLE {
        println!("cargo:rerun-if-env-changed={name}");
    }
    for line in std::fs::read_to_string("../../.env.local").unwrap_or_default().lines() {
        if let Some((name, value)) = line.split_once('=')
            && GOOGLE.contains(&name.trim())
            && std::env::var_os(name.trim()).is_none()
        {
            println!("cargo:rustc-env={}={}", name.trim(), value.trim().trim_matches(['"', '\'']));
        }
    }
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).expect("tauri build");
}
