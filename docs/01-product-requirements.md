# Product Requirements — Phase 1

MailPilot is a Mac-first desktop email client consolidating multiple real email accounts into one unified inbox.

## Goals
- Connect multiple real accounts.
- Chronological unified inbox with visible source-account identity.
- Read, search, compose, send, reply and forward.
- Manage read state, stars, folders/labels, archive and trash where supported.
- Local cache persists across restarts.
- Reliable sync and clear per-account status/errors.

## Providers and order
1. Gmail — official Gmail API + OAuth.
2. Outlook/Hotmail/Microsoft 365 — Microsoft Graph + OAuth.
3. iCloud — IMAP/SMTP and app-specific password where required.
4. Yahoo — IMAP/SMTP and provider-approved authentication.
5. Custom domains — user-configured IMAP/SMTP.

Provider capabilities differ. Do not force folder, label, thread or search semantics to be identical.

## Screens
Unified inbox, account inbox, starred, sent, drafts, archive/all mail where supported, trash/deleted, folders/labels, search, compose, account management and settings.

## Journeys
**Connect:** choose provider → authenticate/configure → validate → store credentials securely → initial sync → show account and status.
**Read:** load cached/fetched message → sanitized HTML/plain text → attachments listed and downloaded on demand.
**Send:** select From account → compose → validate → provider send → confirm only after provider success → reconcile sent copy.
**Unified inbox:** merge accounts by timestamp; show source account; filter by account/unread/starred.
**Recovery:** resume cursors after restart; handle throttling, network errors, expired auth and invalid cursors without duplicates or silent data loss.

## UX
Three-pane layout, account indicators, sender/subject/preview/date/unread/attachment states, visible From account, light/dark theme, keyboard shortcuts, accessible focus, offline/auth/error/empty/loading states.

## Non-goals
No AI, LLM, OpenRouter, Ollama, briefing, summaries, classification, AI drafts, automation, cloud database, SaaS user system, mobile app or multi-device sync in Phase 1.
