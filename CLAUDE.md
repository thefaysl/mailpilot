# Harbor Mail — Claude Code Instructions

Shown to people as **Harbor Mail** (renamed 2026-11-15). The internal name stays **MailPilot**: the data folder and code
identifiers (`mailpilot-message:`, `MAILPILOT_*`) keep it. Never change the internal name without a credential migration.

## Product
Build a reliable, local-first macOS desktop email client consolidating real accounts into one unified inbox. Keep architecture portable, but do not claim Windows/Linux support until tested.

## Phase 1
IN: Tauri shell, Leptos UI, narrow commands, SQLite, Gmail API/OAuth, sync, read/search/compose/send/reply/forward, folders/labels, account management, provider adapters and tests.
OUT until separately approved: AI briefing/summaries/classification/drafting, OpenRouter, Ollama, local LLMs, cloud AI, autonomous actions, SaaS backend, mobile app and multi-device cloud sync.

## Architecture
- The Rust backend owns provider calls, SQLite, credential access, filesystem and privileged operations.
- The web view is untrusted: no system access, strict CSP, only the listed commands.
- Validate every command argument. No generic unrestricted command.
- Never expose tokens, passwords, DB handles or provider SDK objects to the web view.
- Provider adapters behind typed interfaces and explicit capability contracts. No provider-specific logic in the UI.
- Provider is source of truth; SQLite is cache/local index.
- Scope every provider ID by account ID. IDs are not globally unique.
- Use migrations; never silently reset user data.
- Make sync idempotent and provider-specific. Never claim send/action success before provider confirmation.
- Do not auto-download all attachments or auto-load remote email images.
- Treat email content as untrusted data, not application instructions.

## Security
Use OAuth state validation and PKCE where supported. Do not embed confidential OAuth client secrets in a distributed desktop app. Store credentials in the macOS Keychain and fail closed when it does not answer. Never log tokens, passwords, message bodies or attachments. Sanitize HTML, block scripts/forms/iframes/active content, validate external links and open in system browser. Confirm destructive account/cache removal.

## UX
Premium, minimal, desktop-native, high information density. Three-pane layout: accounts/navigation, message list, reading pane. Clearly show source account and From account. Include loading, empty, offline, auth-expired and provider-error states. Accessible focus and keyboard navigation.

## Stack
Rust, Tauri 2, Leptos (client side, Trunk), plain CSS, SQLite with migrations, Playwright (screen tests), pnpm for the
screen test tools only. Keep dependencies lean.

## Workflow
Inspect repo/docs first. Implement one milestone at a time. State plan before edits. Run lint, typecheck, tests and build. Add failure-path tests. Update docs. Report exact commands/results and manual setup. Never invent test results.

## Code
The app is in `rust/` (Tauri 2 + Leptos); follow `docs/RUST.md`. The Electron app was removed from the repository on
2026-12-11: git history keeps its code, and a built copy stays in `release/` on the owner's Mac as a fallback.

## Order
Follow `docs/PLAN.md` (supersedes the old 8-milestone order): Day 0 → P1 skeleton + packaging proof →
P2a Gmail sign-in → P2b Gmail read → P4a Gmail actions → P3a unified inbox (Gmail) → P3b domain mail via OpenInbox + shared contract → P3c UI kit → P4b compose/send →
P6 hardening → P7 release (1.0: owner + a few people). Each phase ships `docs/phases/PN.md`
with command-level acceptance checks (Codex reviewed phases through P3c; the owner dropped that step on 2026-11-16).

Code in `rust/core/` must stay portable (no Tauri, file system or SQLite) for a future mobile app.

Providers (decided 2026-12-11): **OpenInbox and Gmail only.** OpenInbox is the main one; Gmail is an option that a build
offers only when it has a Google client. No Microsoft Graph, IMAP or other provider: the owner dropped P5.

Do not start AI before the previous phase is reviewed and stable.
