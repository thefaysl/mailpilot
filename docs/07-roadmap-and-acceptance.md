# Roadmap and Acceptance

## M1 — Secure desktop foundation
Electron + React + TS + Vite, secure main/preload/renderer, typed IPC, three-pane shell, SQLite and migrations.
Done: app launches on Mac, renderer has no Node integration, IPC and migration tests pass.

## M2 — Domain model
Normalized account/folder/thread/message types, repositories, provider capability model, mock provider and synthetic fixtures.
Done: UI consumes service interfaces, not embedded mock arrays.

## M3 — Gmail read-only
OAuth, secure token refresh, bounded initial sync, labels/threads, message view, history ID incremental sync and cursor recovery.
Done: test Gmail account connects, selected history syncs and restart resumes without duplicates.

## M4 — Gmail operations
Search, read/unread, star, labels/archive/trash, drafts, send/reply/forward and on-demand attachments.
Done: provider confirms actions and local state reconciles; failures visible.

## M5 — Microsoft Graph
OAuth, initial/delta sync, folders, search, read/send and throttling/auth recovery. Test personal and work/school accounts.

## M6 — IMAP/SMTP
iCloud, Yahoo and custom setup; TLS; UIDVALIDITY/UID; IDLE/poll fallback; Sent-folder reconciliation.

## M7 — Unified inbox reliability
Chronological merge, account filters/source indicators, local search, offline/auth states, accessibility, keyboard shortcuts and performance.

## M8 — macOS release
Packaging, icon, signing/notarization plan, installer/update strategy, privacy/setup docs.

## Later only
Phase 2: local AI runtime evaluation, briefing, summaries, classification, task/deadline extraction, optional AI drafts with approval.
Phase 3: Windows/Linux, encrypted multi-device sync and mobile clients after validation.
