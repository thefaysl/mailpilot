---
name: mailpilot-security-review
description: Review MailPilot web view, OAuth, credential storage, email rendering and local data security.
---
Read CLAUDE.md and docs/06-security-and-privacy.md. Review the web view isolation, CSP, command allowlist, OAuth state/PKCE/callback validation, Keychain storage, secret/body log redaction, HTML sanitization, remote-image blocking, attachment path traversal, external links, account-scoped IDs, database integrity, sync idempotency and account disconnect/cache deletion. Report severity, file/line references and concrete fixes. Do not claim certification.
