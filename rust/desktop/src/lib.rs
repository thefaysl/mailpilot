//! The services behind the window: database, Keychain, sign-in, sync, actions, outbox and attachments. Nothing here
//! depends on a window, so all of it is tested against in-process fakes.
pub mod accounts;
pub mod attachments;
pub mod db;
pub mod http;
pub mod import;
pub mod loopback;
pub mod mail;
pub mod message;
pub mod outbox;
pub mod sanitize;
pub mod store;
pub mod vault;
