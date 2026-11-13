# Security and Privacy

Email content is sensitive. Security is a release requirement.

## Electron
- contextIsolation true; nodeIntegration false; sandbox where compatible.
- Strict CSP and narrow preload bridge.
- Allowlisted IPC methods with schema validation.
- Deny unexpected navigation/new windows.
- External links open in system browser after validation.
- Keep Electron/dependencies updated.

## Credentials and OAuth
- Use macOS Keychain-backed secure storage.
- Verify Electron safeStorage backend; do not assume secure OS encryption is always available.
- Fail closed or clearly warn if secure storage unavailable; never silently store plaintext.
- SQLite stores opaque credential references only.
- Redact tokens, OAuth codes, passwords and message content from logs/crash reports.
- External browser OAuth; validate state, use PKCE where supported, validate callback URI.
- Least privilege; no confidential client secret embedded in distributed app.

## Email and attachments
- Email is untrusted.
- Sanitize HTML; remove scripts, forms, iframes and active content.
- Block remote images by default.
- Never execute attachments or preview active content.
- Validate filenames and prevent path traversal.
- Store attachments in app-managed directories with size limits.
- Prevent email HTML from accessing Electron privileges.

## Data handling
Minimise local data; configurable import window; on-demand attachments; clear account disconnect/cache deletion; transactional migrations; no message body/recipient logging by default. Document storage locations. Local-first does not eliminate risk from device compromise.

## Future AI boundary
When AI is approved later, do not transmit email content externally without informed opt-in and privacy review. AI suggestions must not execute send/delete/archive/forward/unsubscribe without explicit approval.
