//! OpenInbox (the owner's own server) as a `MailSession`.
mod client;
mod session;

pub use client::{Cookies, OpenInboxClient, SUPPORTED_MAJOR, server_origin};
pub use session::{OPENINBOX_LIMIT, OpenInboxSession, sync_openinbox};
