---
name: mailpilot-security-review
description: Review MailPilot Electron, OAuth, credential storage, email rendering and local data security.
---
Read CLAUDE.md and docs/06-security-and-privacy.md. Review Electron isolation, sandbox, preload/IPC allowlists, OAuth state/PKCE/callback validation, Keychain-backed storage and safeStorage backend, secret/body log redaction, HTML sanitization, remote-image blocking, attachment path traversal, external links, account-scoped IDs, database integrity, sync idempotency and account disconnect/cache deletion. Report severity, file/line references and concrete fixes. Do not claim certification.
