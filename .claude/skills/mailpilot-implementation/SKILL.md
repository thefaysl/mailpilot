---
name: mailpilot-implementation
description: Implement MailPilot's local-first Tauri email client using its approved provider roadmap.
---
Read root CLAUDE.md and relevant docs before coding. Keep Phase 1 free of AI/LLM features. The web view is untrusted: keep provider operations and SQLite in the Rust backend, expose narrow typed commands, use provider adapters and capability contracts, scope provider IDs by account, treat SQLite as cache, use provider-specific cursors, migrations and idempotent sync. Never report send/action success before provider confirmation. Add tests for rate limits, cursor expiry, duplicate events, auth failures and partial sync. Update docs and report actual test results.
