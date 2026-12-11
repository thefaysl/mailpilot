//! The portable part of Harbor Mail: the provider contract, Gmail, OpenInbox, Google sign-in and outgoing mail.
//! No Tauri, file system or SQLite here. HTTP is injected (`http::Http`), so tests run against in-process fakes.
pub mod api;
pub mod compose;
pub mod gmail;
pub mod http;
pub mod oauth;
pub mod openinbox;
pub mod provider;
