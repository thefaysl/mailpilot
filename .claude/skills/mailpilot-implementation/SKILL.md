---
name: mailpilot-implementation
description: Implement MailPilot's local-first Electron email client using its approved provider roadmap.
---
Read root CLAUDE.md and relevant docs before coding. Keep Phase 1 free of AI/LLM features. Respect Electron security boundaries; keep provider operations and SQLite in main process/services, expose narrow typed IPC, use provider adapters and capability contracts, scope provider IDs by account, treat SQLite as cache, use provider-specific cursors, migrations and idempotent sync. Never report send/action success before provider confirmation. Add tests for rate limits, cursor expiry, duplicate events, auth failures and partial sync. Update docs and report actual test results.
