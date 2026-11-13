# Claude Code Build Prompts

Run one milestone at a time.

## First instruction
Read `CLAUDE.md` and every file in `docs/`. Inspect repository. Summarise architecture, product boundary, risks and plan. Do not write code yet. Identify blockers only.

## M1 — Foundation
Implement secure Electron + React + TypeScript + Vite, typed IPC, three-pane shell, SQLite and migrations. No providers or AI. Run lint, typecheck, tests and build. Report exact results.

## M2 — Domain model
Implement normalized email/account types, SQLite repositories, migrations, provider capability contracts and mock provider. UI uses services, not arrays in components. Add synthetic fixtures and tests.

## M3 — Gmail read-only
Implement Gmail OAuth and read-only sync using current official Google desktop guidance. Use system browser, state validation, PKCE where supported and secure token storage. Bounded initial sync, pagination, history cursor persistence and cursor-expiry recovery. Test with mocks. Do not request send scopes yet.

## M4 — Gmail operations
Add Gmail search, labels, read state, star, archive, trash, drafts, send, reply, forward and on-demand attachments. Provider confirmation before success. Add reconciliation and idempotency.

## M5 — Microsoft Graph
Implement delegated OAuth, PKCE as appropriate, bounded sync, delta queries, throttling, auth recovery, read/search/send and provider folder semantics. Test personal and organisational accounts.

## M6 — IMAP/SMTP
Implement iCloud, Yahoo and custom-domain setup. Secure TLS, app-specific credentials where required, UIDVALIDITY/UID, IDLE with polling fallback, Sent-folder reconciliation. Never downgrade silently to plaintext.

## M7 — Unified inbox
Merge messages chronologically, account filters/source identity, unread/starred filters, local search, per-account sync status, offline/auth/error states. Test ID collisions and partial failures.

## M8 — Release readiness
Review security, privacy, accessibility, performance, migrations, recovery, logs, packaging, signing and notarization plan. Produce macOS test build. Do not claim signing/notarization unless performed.

## End-of-milestone report
Files changed; features implemented; exact commands/results; manual setup; limitations; security concerns; next milestone.
