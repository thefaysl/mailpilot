//! The keyboard. ⌘K palette, ⌘\ sidebar, / filter, ? list of keys; J K move; C writes; R A F answer; E # S U change.
use crate::state::{Sheet, State};
use harbor_core::api::{Action, ReplyMode};
use leptos::prelude::*;
use wasm_bindgen::JsCast;

pub fn listen(state: State) {
    window_event_listener(leptos::ev::keydown, move |ev| {
        let modal = state.sheet.get_untracked().is_some() || state.compose.get_untracked().is_some() || state.question.get_untracked().is_some();
        let command = ev.meta_key() || ev.ctrl_key();
        if command && ev.key() == "k" {
            ev.prevent_default();
            if !modal {
                state.palette.update(|open| *open = !*open);
            }
            return;
        }
        if modal || state.palette.get_untracked() {
            return;
        }
        if command && ev.key() == "\\" {
            ev.prevent_default();
            return state.collapsed.update(|c| *c = !*c);
        }
        let typing = ev
            .target()
            .and_then(|t| t.dyn_into::<web_sys::Element>().ok())
            .and_then(|e| e.closest("input, textarea, select").ok().flatten());
        if let Some(field) = typing {
            // Escape leaves the filter field.
            if ev.key() == "Escape" && field.id() == "find" {
                state.end_search();
                state.query.set(String::new());
                if let Ok(field) = field.dyn_into::<web_sys::HtmlElement>() {
                    let _ = field.blur();
                }
            }
            return;
        }
        if command || ev.alt_key() {
            return;
        }
        let flags = state.opened.with_untracked(|o| match o {
            Some(Ok(o)) => Some((
                o.labels.iter().any(|l| l == "TRASH"),
                o.labels.iter().any(|l| l == "INBOX"),
                o.message.unread,
                o.message.starred,
            )),
            _ => None,
        });
        match (ev.key().as_str(), flags) {
            ("j" | "ArrowDown", _) => state.step(1),
            ("k" | "ArrowUp", _) => state.step(-1),
            ("c", _) => state.new_message(),
            ("?", _) => state.sheet.set(Some(Sheet::Shortcuts)),
            ("/", _) => {
                let field = web_sys::window().and_then(|w| w.document()).and_then(|d| d.get_element_by_id("find"));
                if let Some(field) = field.and_then(|f| f.dyn_into::<web_sys::HtmlElement>().ok()) {
                    let _ = field.focus();
                }
            }
            ("r", Some(_)) => state.reply(ReplyMode::Reply),
            ("a", Some(_)) => state.reply(ReplyMode::ReplyAll),
            ("f", Some(_)) => state.reply(ReplyMode::Forward),
            ("Escape", _) => state.end_search(),
            ("e", Some((false, true, _, _))) => state.act(Action::Archive),
            ("z", Some((true, ..))) => state.act(Action::Untrash),
            ("#", Some((false, ..))) => state.act(Action::Trash),
            ("s", Some((.., starred))) => state.act(if starred { Action::Unstar } else { Action::Star }),
            ("u", Some((_, _, unread, _))) => state.act(if unread { Action::Read } else { Action::Unread }),
            _ => return,
        }
        ev.prevent_default();
    });
}
