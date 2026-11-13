---
name: mailpilot-testing
description: Test MailPilot's Electron UI, SQLite, provider adapters and email synchronisation.
---
Read CLAUDE.md and docs/07-roadmap-and-acceptance.md. Use synthetic fixtures and mocked provider responses; never require real credentials in CI. Test migrations, IPC boundaries, account scoping, duplicate sync, transactional cursor updates, token expiry/revocation, network failure, rate limits, invalid cursors, send uncertainty, HTML sanitization, malicious attachment names, restart recovery and offline/auth-error UI. Report exact commands and actual results; distinguish executed tests from recommendations.
