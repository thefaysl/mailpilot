//! Sign-ins live in the macOS Keychain, one item per account under this app's own service name. The database holds
//! only an opaque reference. Nothing here ever touches the Electron app's "MailPilot Safe Storage" item.
use security_framework::passwords::{delete_generic_password, get_generic_password, set_generic_password};

const SERVICE: &str = "Harbor Mail sign-ins (Rust)";
/// errSecItemNotFound
const NOT_FOUND: i32 = -25300;

/// A short code only; never the secret.
#[derive(Debug)]
pub struct VaultError(pub i32);

pub trait Vault: Send + Sync {
    /// False when secrets cannot be stored safely: the app then refuses to connect accounts.
    fn available(&self) -> bool;
    fn get(&self, key: &str) -> Result<Option<String>, VaultError>;
    fn put(&self, key: &str, value: &str) -> Result<(), VaultError>;
    fn delete(&self, key: &str) -> Result<(), VaultError>;
}

pub struct Keychain;

impl Vault for Keychain {
    fn available(&self) -> bool {
        // Asking for an item that does not exist proves the Keychain answers; it never prompts.
        self.get("availability-probe").is_ok()
    }

    fn get(&self, key: &str) -> Result<Option<String>, VaultError> {
        match get_generic_password(SERVICE, key) {
            Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| VaultError(0)),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(VaultError(e.code())),
        }
    }

    fn put(&self, key: &str, value: &str) -> Result<(), VaultError> {
        set_generic_password(SERVICE, key, value.as_bytes()).map_err(|e| VaultError(e.code()))
    }

    fn delete(&self, key: &str) -> Result<(), VaultError> {
        match delete_generic_password(SERVICE, key) {
            Err(e) if e.code() != NOT_FOUND => Err(VaultError(e.code())),
            _ => Ok(()),
        }
    }
}
