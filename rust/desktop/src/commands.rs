//! The commands the window may call. Every argument is validated here: the window is not trusted.
use crate::App;
use harbor_core::api::*;
use harbor_desktop::attachments::save_attachment as write_attachment;
use harbor_desktop::mail::failure;
use harbor_desktop::message::{is_account_id, is_message_id};
use harbor_desktop::{db, store};
use tauri::{AppHandle, State};

type Answer<T> = Result<T, String>;

fn check(valid: bool) -> Answer<()> {
    if valid { Ok(()) } else { Err("invalid request".into()) }
}

fn unavailable<E>(_: E) -> String {
    "the database is unavailable".into()
}

fn message_ref(account_id: &str, message_id: &str) -> Answer<()> {
    check(is_account_id(account_id) && is_message_id(message_id))
}

#[tauri::command]
pub fn app_info(app: AppHandle, state: State<'_, App>) -> Answer<AppInfo> {
    let db = state.db.lock();
    Ok(AppInfo {
        app_version: app.package_info().version.to_string(),
        schema_version: db::schema_version(&db).map_err(unavailable)?,
        fts5: db::has_fts5(&db),
    })
}

#[tauri::command]
pub fn list_accounts(state: State<'_, App>) -> Answer<Vec<AccountSummary>> {
    state.accounts.list().map_err(unavailable)
}

#[tauri::command]
pub async fn check_accounts(state: State<'_, App>) -> Answer<Vec<AccountSummary>> {
    state.accounts.check().await.map_err(unavailable)
}

#[tauri::command]
pub async fn connect_gmail(state: State<'_, App>) -> Answer<ConnectResult> {
    Ok(state.accounts.connect_gmail().await)
}

#[tauri::command]
pub async fn connect_openinbox(state: State<'_, App>, settings: OpenInboxSettings) -> Answer<ConnectResult> {
    let s = &settings;
    check((1..=253).contains(&s.server.len()) && (3..=254).contains(&s.email.len()) && s.email.contains('@') && (1..=512).contains(&s.password.len()))?;
    check(s.code.len() <= 64 && s.code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))?;
    Ok(state.accounts.connect_openinbox(&settings).await)
}

#[tauri::command]
pub async fn disconnect_account(state: State<'_, App>, account_id: String) -> Answer<()> {
    check(is_account_id(&account_id))?;
    state
        .accounts
        .disconnect(&account_id)
        .await
        .map_err(|_| "could not disconnect the account".into())
}

#[tauri::command]
pub async fn sync_mail(state: State<'_, App>) -> Answer<Vec<SyncStatus>> {
    state.mail.sync_all().await.map_err(unavailable)
}

#[tauri::command]
pub fn list_labels(state: State<'_, App>, account_id: String) -> Answer<Vec<LabelSummary>> {
    check(is_account_id(&account_id))?;
    store::list_labels(&state.db.lock(), &account_id).map_err(unavailable)
}

#[tauri::command]
pub fn list_messages(state: State<'_, App>, query: MessageQuery) -> Answer<Vec<MessageSummary>> {
    check(query.account_id.as_deref().is_none_or(is_account_id) && (1..=256).contains(&query.label_id.len()))?;
    store::query_messages(&state.db.lock(), &query).map_err(unavailable)
}

#[tauri::command]
pub async fn open_message(state: State<'_, App>, account_id: String, message_id: String) -> Answer<OpenMessageResult> {
    message_ref(&account_id, &message_id)?;
    Ok(state.mail.open_message(&account_id, &message_id).await)
}

#[tauri::command]
pub async fn message_action(state: State<'_, App>, account_id: String, message_id: String, action: Action) -> Answer<ActionResult> {
    message_ref(&account_id, &message_id)?;
    Ok(state.mail.act(&account_id, &message_id, action).await)
}

#[tauri::command]
pub fn unread_counts(state: State<'_, App>) -> Answer<Vec<UnreadCount>> {
    store::unread_counts(&state.db.lock()).map_err(unavailable)
}

/// Downloads one attachment into Downloads/Harbor Mail under a safe name and shows it in Finder. Never opens it.
#[tauri::command]
pub async fn save_attachment(state: State<'_, App>, account_id: String, message_id: String, attachment_id: String) -> Answer<SaveAttachmentResult> {
    message_ref(&account_id, &message_id)?;
    check((1..=32).contains(&attachment_id.len()) && attachment_id.bytes().all(|b| b.is_ascii_digit() || b == b'.'))?;
    let file = match state.mail.attachment(&account_id, &message_id, &attachment_id).await {
        Ok(file) => file,
        Err(e) => return Ok(Err(failure(e))),
    };
    Ok(match write_attachment(&state.downloads, &file.filename, &file.data) {
        Ok(path) => {
            if state.reveal {
                // Reveal only: the file is never opened or run by the app.
                let _ = std::process::Command::new("/usr/bin/open").arg("-R").arg(&path).spawn();
            }
            Ok(path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
        }
        Err(_) => Err(Failure::SaveFailed),
    })
}

#[tauri::command]
pub fn list_outbox(state: State<'_, App>) -> Answer<Vec<OutboxItem>> {
    state.outbox.list().map_err(unavailable)
}

#[tauri::command]
pub fn save_draft(state: State<'_, App>, draft: DraftInput) -> Answer<Option<OutboxItem>> {
    check(draft.id.as_deref().is_none_or(is_account_id) && draft.account_id.as_deref().is_none_or(is_account_id))?;
    check([&draft.to, &draft.cc, &draft.bcc].iter().all(|s| s.len() <= 10_000) && draft.subject.len() <= 998 && draft.body.len() <= 1_000_000)?;
    check(draft.reply_to.as_deref().is_none_or(is_message_id))?;
    Ok(state.outbox.save(&draft))
}

#[tauri::command]
pub async fn send_draft(state: State<'_, App>, id: String) -> Answer<SendOutcome> {
    check(is_account_id(&id))?;
    Ok(state.outbox.send(&id).await)
}

#[tauri::command]
pub fn delete_draft(state: State<'_, App>, id: String) -> Answer<bool> {
    check(is_account_id(&id))?;
    Ok(state.outbox.delete(&id))
}

#[tauri::command]
pub async fn reply_draft(state: State<'_, App>, account_id: String, message_id: String, mode: ReplyMode) -> Answer<Option<DraftInput>> {
    message_ref(&account_id, &message_id)?;
    Ok(state.outbox.reply(&account_id, &message_id, mode).await)
}

fn search_text(query: &str) -> Answer<&str> {
    let query = query.trim();
    check((1..=200).contains(&query.chars().count()))?;
    Ok(query)
}

#[tauri::command]
pub fn search_saved(state: State<'_, App>, query: String) -> Answer<Vec<MessageSummary>> {
    store::search_saved(&state.db.lock(), search_text(&query)?).map_err(unavailable)
}

#[tauri::command]
pub async fn search_account(state: State<'_, App>, account_id: String, query: String, page: Option<String>) -> Answer<SearchResult> {
    check(is_account_id(&account_id))?;
    // A page token is the provider's own: short and plain.
    check(
        page.as_deref()
            .is_none_or(|p| (1..=200).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')),
    )?;
    Ok(state.mail.search_account(&account_id, search_text(&query)?, page.as_deref()).await)
}

#[tauri::command]
pub async fn rebuild_cache(state: State<'_, App>) -> Answer<()> {
    state.mail.rebuild_cache().await.map_err(unavailable)
}
