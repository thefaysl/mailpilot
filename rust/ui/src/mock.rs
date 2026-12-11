//! Invented mail (example.com only) behind the same command names as the app.
//! Query parameters pick a state: `?scenario=empty|problems|none`, `?hold=<command>` (never answers),
//! `?theme=dark`, `?accent=violet`, `?open=first`.
use harbor_core::api::*;
use serde_json::{Value, json};
use std::cell::RefCell;

pub fn param(name: &str) -> Option<String> {
    let search = web_sys::window()?.location().search().ok()?;
    web_sys::UrlSearchParams::new_with_str(&search).ok()?.get(name)
}

const ACCOUNTS: [(&str, ProviderType); 4] = [
    ("alex@example.com", ProviderType::Gmail),
    ("work@example.com", ProviderType::Gmail),
    ("notes@example.com", ProviderType::Gmail),
    ("me@example.com", ProviderType::OpenInbox),
];

/// (account, from, subject, preview, minutes ago, unread, starred, attachment)
#[allow(clippy::type_complexity)]
const MAIL: [(usize, &str, &str, &str, i64, bool, bool, &str); 14] = [
    (
        3,
        "Parcel updates <dispatch@example.com>",
        "Delivery window confirmed",
        "Your delivery is scheduled for Thursday, 14:00 to 16:00.",
        12,
        true,
        false,
        "",
    ),
    (
        1,
        "R. Chen <r.chen@example.com>",
        "Re: Project notes for review",
        "I added the final comments to the shared draft. Two questions are open.",
        38,
        true,
        true,
        "notes-v3.pdf",
    ),
    (
        0,
        "Billing desk <billing@example.com>",
        "Your monthly statement is ready",
        "The statement for November is available in your account.",
        95,
        false,
        false,
        "statement-november.pdf",
    ),
    (
        1,
        "Sam at Northline <sam@example.com>",
        "Updated delivery address",
        "We have updated the address on your open request.",
        180,
        false,
        false,
        "",
    ),
    (
        0,
        "Harbor receipts <receipts@example.com>",
        "Receipt: desk lamp",
        "Thank you for your order. Your receipt is attached.",
        310,
        false,
        false,
        "receipt-4821.pdf",
    ),
    (
        2,
        "Community list <list@example.com>",
        "December reading group",
        "The next discussion is on 22 December at the library.",
        600,
        true,
        false,
        "",
    ),
    (
        3,
        "Studio Elm <hello@example.com>",
        "Your quote for the shop sign",
        "Attached is the quote we discussed, valid for 30 days.",
        1440,
        false,
        false,
        "quote.pdf",
    ),
    (
        1,
        "Priya N. <priya@example.com>",
        "Kick-off moved to Monday",
        "Same time and room. The agenda is unchanged.",
        1600,
        false,
        true,
        "",
    ),
    (
        0,
        "Rail tickets <tickets@example.com>",
        "Your journey on 3 January",
        "Seat 42, coach C. Show the code at the gate.",
        2900,
        false,
        false,
        "",
    ),
    (
        3,
        "Mira <mira@example.com>",
        "Photos from the weekend",
        "I put the photos in the shared folder. The one by the lake is my favourite.",
        4300,
        true,
        false,
        "",
    ),
    (
        1,
        "Calendar <calendar@example.com>",
        "Weekly planning, Tuesday 09:30",
        "Four people accepted. One person did not reply yet.",
        5800,
        false,
        false,
        "",
    ),
    (
        0,
        "Library <library@example.com>",
        "A book you reserved is ready",
        "You can collect it at the front desk until Friday.",
        8600,
        false,
        false,
        "",
    ),
    (
        3,
        "Anders Holm <anders@example.com>",
        "Invoice 118 for the workshop",
        "Thanks again for Saturday. The invoice is attached.",
        12600,
        false,
        false,
        "invoice-118.pdf",
    ),
    (
        3,
        "Studio Elm <hello@example.com>",
        "The pelican sketch from last year",
        "Here is the first drawing of the sign.",
        500_000,
        false,
        false,
        "",
    ),
];

/// Not in the cached window: only the provider's search finds it.
const SERVER_ONLY: usize = 13;

fn words_match(i: usize, query: &str) -> bool {
    let m = MAIL[i];
    let all = format!("{} {} {}", m.1, m.2, m.3).to_lowercase();
    query.to_lowercase().split_whitespace().all(|w| all.contains(w))
}

struct State {
    labels: Vec<Vec<String>>,
    outbox: Vec<OutboxItem>,
    disconnected: Vec<String>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State {
        labels: MAIL
            .iter()
            .map(|m| {
                let mut l = vec!["INBOX".to_string()];
                if m.5 { l.push("UNREAD".into()) }
                if m.6 { l.push("STARRED".into()) }
                l
            })
            .collect(),
        outbox: Vec::new(),
        disconnected: Vec::new(),
    });
}

fn account_id(i: usize) -> String {
    format!("00000000-0000-4000-8000-00000000000{i}")
}

fn now() -> i64 {
    js_sys::Date::now() as i64
}

fn summary(i: usize, labels: &[String]) -> MessageSummary {
    let m = MAIL[i];
    MessageSummary {
        account_id: account_id(m.0),
        id: format!("{i:x}"),
        from: m.1.into(),
        // One message has more people on it, so the reader shows To and Cc.
        to: if i == 1 {
            format!("{}, Sam <sam@example.com>", ACCOUNTS[m.0].0)
        } else {
            ACCOUNTS[m.0].0.into()
        },
        cc: if i == 1 { "Priya N. <priya@example.com>".into() } else { String::new() },
        subject: m.2.into(),
        snippet: m.3.into(),
        date: now() - m.4 * 60_000,
        unread: labels.iter().any(|l| l == "UNREAD"),
        starred: labels.iter().any(|l| l == "STARRED"),
    }
    .lengthened(i)
}

trait Lengthened {
    fn lengthened(self, i: usize) -> Self;
}

impl Lengthened for MessageSummary {
    fn lengthened(mut self, i: usize) -> Self {
        if heavy() && i < LONG.len() {
            self.from = LONG[i].0.into();
            self.subject = LONG[i].1.into();
        }
        if heavy() && i == 1 {
            self.to = (1..=9)
                .map(|n| format!("Colleague Number {n} <colleague.{n}@department.example.com>"))
                .collect::<Vec<_>>()
                .join(", ");
        }
        self
    }
}

/// `?scenario=heavy`: lengths and counts like a real mailbox, where the default mail is short and tidy.
fn heavy() -> bool {
    param("scenario").as_deref() == Some("heavy")
}

const LONG: [(&str, &str); 4] = [
    (
        "The Weekly Product Newsletter from a Company With a Very Long Name <no-reply@notifications.mail.example.com>",
        "Your December digest: eleven new features, three price changes and one thing you should read before the holidays begin",
    ),
    (
        "Dr. Annemarie Schulz-Hohenfeld (Steuerberatung) <annemarie.schulz-hohenfeld@kanzlei.example.com>",
        "AW: AW: WG: Rechnungsunterlagen und Nachweise für die Steuererklärung 2026 (bitte bis Freitag zurücksenden)",
    ),
    ("no-reply@accounts.example.com", "Security alert"),
    ("bounce+0123456789abcdef0123456789@mailer.notifications.example.com", ""),
];

fn accounts() -> Vec<AccountSummary> {
    if param("scenario").as_deref() == Some("none") {
        return Vec::new();
    }
    ACCOUNTS
        .iter()
        .enumerate()
        .map(|(i, (email, provider))| {
            let expired = i == 2 && param("scenario").as_deref() == Some("problems");
            AccountSummary {
                id: account_id(i),
                provider: *provider,
                email: (*email).into(),
                status: if expired { AccountStatus::AuthExpired } else { AccountStatus::Connected },
            }
        })
        .filter(|a| STATE.with_borrow(|s| !s.disconnected.contains(&a.id)))
        .collect()
}

/// `?send=failed|unknown` chooses how a send ends; `sent` otherwise.
async fn send(id: &str) -> SendOutcome {
    pause(600).await;
    STATE.with_borrow_mut(|s| {
        let item = s.outbox.iter_mut().find(|i| i.id == id).ok_or(SendRefusal::NotFound)?;
        if !item.to.contains('@') {
            return Err(if item.to.trim().is_empty() {
                SendRefusal::NoRecipients
            } else {
                SendRefusal::BadRecipients
            });
        }
        (item.state, item.error) = match param("send").as_deref() {
            Some("failed") => (OutboxState::Failed, Some("rate_limited".into())),
            Some("unknown") => (OutboxState::Unknown, Some("network".into())),
            _ => (OutboxState::Sent, None),
        };
        Ok(item.clone())
    })
}

fn save(draft: DraftInput) -> Option<OutboxItem> {
    STATE.with_borrow_mut(|s| {
        let id = draft
            .id
            .clone()
            .unwrap_or_else(|| format!("11111111-0000-4000-8000-{:012}", s.outbox.len() + 1));
        if s.outbox.iter().any(|i| i.id == id && !i.state.editable()) {
            return None;
        }
        let item = OutboxItem {
            id: id.clone(),
            account_id: draft.account_id,
            state: OutboxState::Draft,
            to: draft.to,
            cc: draft.cc,
            bcc: draft.bcc,
            subject: draft.subject,
            body: draft.body,
            reply_to: draft.reply_to,
            error: None,
            updated_at: now(),
        };
        s.outbox.retain(|i| i.id != id);
        s.outbox.insert(0, item.clone());
        Some(item)
    })
}

fn reply(args: &Value) -> Option<DraftInput> {
    let i = index(args);
    let m = MAIL[i];
    let mode: ReplyMode = serde_json::from_value(args["mode"].clone()).ok()?;
    let forward = mode == ReplyMode::Forward;
    Some(DraftInput {
        account_id: Some(account_id(m.0)),
        to: if forward { String::new() } else { m.1.into() },
        subject: if forward {
            format!("Fwd: {}", m.2)
        } else if m.2.starts_with("Re:") {
            m.2.into()
        } else {
            format!("Re: {}", m.2)
        },
        body: format!("\n\nOn 10 Dec 2026, {} wrote:\n> {}", m.1, m.3),
        reply_to: (!forward).then(|| format!("{i:x}")),
        ..DraftInput::default()
    })
}

fn index(args: &Value) -> usize {
    args["messageId"]
        .as_str()
        .and_then(|s| usize::from_str_radix(s, 16).ok())
        .unwrap_or(0)
        .min(MAIL.len() - 1)
}

async fn pause(ms: i32) {
    let promise = js_sys::Promise::new(&mut |resolve, _| {
        let _ = web_sys::window()
            .expect("a window")
            .set_timeout_with_callback_and_timeout_and_arguments_0(&resolve, ms);
    });
    let _ = wasm_bindgen_futures::JsFuture::from(promise).await;
}

/// `?slow_search=<query>` makes that one search answer late.
async fn slow_search(query: &str) {
    if param("slow_search").as_deref() == Some(query) {
        pause(900).await;
    }
}

fn ok<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

pub async fn call(command: &str, args: Value) -> Result<Value, String> {
    if param("hold").as_deref() == Some(command) {
        std::future::pending::<()>().await;
    }
    let scenario = param("scenario").unwrap_or_default();
    match command {
        "gmail_available" => ok(param("gmail").as_deref() != Some("off")),
        "list_accounts" | "check_accounts" => ok(accounts()),
        "sync_mail" => {
            pause(700).await;
            ok(accounts()
                .into_iter()
                .map(|a| SyncStatus {
                    state: if scenario == "offline" {
                        SyncState::Offline
                    } else if a.status == AccountStatus::AuthExpired {
                        SyncState::AuthExpired
                    } else {
                        SyncState::Ok
                    },
                    account_id: a.id,
                })
                .collect::<Vec<_>>())
        }
        "list_labels" => {
            let mut names = vec!["Inbox", "Starred", "Sent", "Archive", "Trash", "Receipts"];
            if heavy() {
                names.extend([
                    "Important",
                    "Drafts",
                    "Spam",
                    "Clients",
                    "Invoices and tax documents 2026",
                    "Travel",
                    "Family",
                    "Projects/Harbor/Release",
                ]);
            }
            ok(names
                .into_iter()
                .map(|n| LabelSummary {
                    id: n.to_uppercase(),
                    name: n.into(),
                })
                .collect::<Vec<_>>())
        }
        "list_messages" => {
            let q: MessageQuery = serde_json::from_value(args["query"].clone()).map_err(|e| e.to_string())?;
            if scenario == "empty" || scenario == "none" {
                return ok(Vec::<MessageSummary>::new());
            }
            STATE.with_borrow(|s| {
                ok((0..MAIL.len())
                    .filter(|i| *i != SERVER_ONLY && visible_in(&s.labels[*i], &q.label_id))
                    .map(|i| summary(i, &s.labels[i]))
                    .filter(|m| q.account_id.as_ref().is_none_or(|a| *a == m.account_id) && (!q.unread_only || m.unread) && (!q.starred_only || m.starred))
                    .collect::<Vec<_>>())
            })
        }
        "unread_counts" if scenario == "empty" || scenario == "none" => ok(Vec::<UnreadCount>::new()),
        "unread_counts" => STATE.with_borrow(|s| {
            ok((0..ACCOUNTS.len())
                .map(|a| UnreadCount {
                    account_id: account_id(a),
                    unread: (0..MAIL.len())
                        .filter(|i| MAIL[*i].0 == a && visible_in(&s.labels[*i], "INBOX") && s.labels[*i].iter().any(|l| l == "UNREAD"))
                        .count() as i64
                        * if heavy() { 107 } else { 1 },
                })
                .collect::<Vec<_>>())
        }),
        // `?scenario=offline`: the saved list shows; nothing that needs the server works.
        "open_message" if scenario == "offline" => ok::<OpenMessageResult>(Err(Failure::Offline)),
        "open_message" => {
            let i = index(&args);
            // `?slow=<n>` makes one message answer late (an earlier selection must not replace the current one).
            pause(if param("slow").and_then(|s| s.parse::<usize>().ok()) == Some(i) {
                900
            } else {
                60
            })
            .await;
            let m = MAIL[i];
            let labels = STATE.with_borrow(|s| s.labels[i].clone());
            let mut attachments: Vec<AttachmentInfo> = (!m.7.is_empty())
                .then(|| AttachmentInfo {
                    id: "1".into(),
                    filename: m.7.into(),
                    mime_type: "application/pdf".into(),
                    size: 184_320,
                })
                .into_iter()
                .collect();
            if heavy() && i == 1 {
                attachments = (1..=5)
                    .map(|n| AttachmentInfo {
                        id: n.to_string(),
                        filename: format!("Steuerunterlagen_2026_Anlage_{n}_Kopie_endgueltig_unterschrieben.pdf"),
                        mime_type: "application/pdf".into(),
                        size: 2_400_000,
                    })
                    .collect();
            }
            let opened: OpenMessageResult = Ok(OpenedMessage {
                message: summary(i, &labels),
                labels,
                account_email: ACCOUNTS[m.0].0.into(),
                provider: ACCOUNTS[m.0].1,
                body_url: Some(format!("mock-body/{}.html", if heavy() && i == 0 { 3 } else { i % 3 })),
                attachments,
            });
            ok(opened)
        }
        "message_action" if scenario == "offline" => ok::<ActionResult>(Err(Failure::Offline)),
        "message_action" if param("fail").as_deref() == Some("message_action") => ok::<ActionResult>(Err(Failure::Offline)),
        "message_action" => {
            pause(450).await;
            let i = index(&args);
            let action: Action = serde_json::from_value(args["action"].clone()).map_err(|e| e.to_string())?;
            let result: ActionResult = STATE.with_borrow_mut(|s| {
                let l = &mut s.labels[i];
                let (add, remove): (&str, &str) = match action {
                    Action::Read => ("", "UNREAD"),
                    Action::Unread => ("UNREAD", ""),
                    Action::Star => ("STARRED", ""),
                    Action::Unstar => ("", "STARRED"),
                    Action::Archive => ("ARCHIVE", "INBOX"),
                    Action::Trash => ("TRASH", ""),
                    Action::Untrash => ("", "TRASH"),
                };
                l.retain(|x| x != remove && x != add);
                if !add.is_empty() {
                    l.push(add.into());
                }
                Ok(MessageState {
                    message: summary(i, l),
                    labels: l.clone(),
                })
            });
            ok(result)
        }
        "list_outbox" => STATE.with_borrow(|s| ok(s.outbox.iter().filter(|i| i.state != OutboxState::Sent).cloned().collect::<Vec<_>>())),
        "save_draft" if param("fail").as_deref() == Some("save_draft") => Err("invalid request".into()),
        "save_draft" => ok(save(serde_json::from_value(args["draft"].clone()).map_err(|e| e.to_string())?)),
        "send_draft" => ok(send(args["id"].as_str().unwrap_or_default()).await),
        "delete_draft" => STATE.with_borrow_mut(|s| {
            s.outbox.retain(|i| args["id"] != i.id.as_str());
            ok(true)
        }),
        "reply_draft" => ok(reply(&args)),
        "disconnect_account" => STATE.with_borrow_mut(|s| {
            s.disconnected.push(args["accountId"].as_str().unwrap_or_default().to_string());
            ok(())
        }),
        "save_attachment" => ok::<SaveAttachmentResult>(Ok("notes-v3.pdf".into())),
        "search_saved" => {
            let query = args["query"].as_str().unwrap_or_default().to_string();
            slow_search(&query).await;
            STATE.with_borrow(|s| {
                ok((0..MAIL.len())
                    .filter(|i| *i != SERVER_ONLY && words_match(*i, &query) && !s.labels[*i].iter().any(|l| l == "TRASH"))
                    .map(|i| summary(i, &s.labels[i]))
                    .collect::<Vec<_>>())
            })
        }
        // `?search=failed`: the second account cannot be reached.
        "search_account" => {
            let query = args["query"].as_str().unwrap_or_default().to_string();
            slow_search(&query).await;
            pause(250).await;
            let account = args["accountId"].as_str().unwrap_or_default().to_string();
            if param("search").as_deref() == Some("failed") && account == account_id(1) {
                return ok::<SearchResult>(Err(Failure::Offline));
            }
            // `?page_size=<n>`: the account's matches come n at a time.
            let size = param("page_size").and_then(|n| n.parse::<usize>().ok()).unwrap_or(50);
            let from = args["page"].as_str().and_then(|p| p.parse::<usize>().ok()).unwrap_or(0);
            STATE.with_borrow(|s| {
                let all: Vec<usize> = (0..MAIL.len())
                    .filter(|i| words_match(*i, &query) && account == account_id(MAIL[*i].0))
                    .collect();
                ok::<SearchResult>(Ok(SearchPage {
                    messages: all.iter().skip(from).take(size).map(|i| summary(*i, &s.labels[*i])).collect(),
                    next: (from + size < all.len()).then(|| (from + size).to_string()),
                }))
            })
        }
        "rebuild_cache" => ok(()),
        _ => Err(json!({ "unknown": command }).to_string()),
    }
}
