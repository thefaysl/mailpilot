# Harbor Mail — Claude Code Instructions

Shown to people as **Harbor Mail** (renamed 2026-11-15). The internal name stays **MailPilot**: `app.setName('MailPilot')`
keeps the safeStorage Keychain key ("MailPilot Safe Storage") and the data folder; code identifiers (`window.mailpilot`,
`mailpilot-message:`, `MAILPILOT_*`) keep it too. Never change the internal name without a credential migration.

## Product
Build a reliable, local-first macOS desktop email client consolidating real accounts into one unified inbox. Keep architecture portable, but do not claim Windows/Linux support until tested.

## Phase 1
IN: Electron shell, React UI, secure IPC, SQLite, Gmail API/OAuth, sync, read/search/compose/send/reply/forward, folders/labels, account management, provider adapters and tests.
OUT until separately approved: AI briefing/summaries/classification/drafting, OpenRouter, Ollama, local LLMs, cloud AI, autonomous actions, SaaS backend, mobile app and multi-device cloud sync.

## Architecture
- Electron main owns provider calls, SQLite, credential access, filesystem and privileged operations.
- Renderer is untrusted: `contextIsolation: true`, `nodeIntegration: false`, sandbox where compatible, strict CSP.
- Use narrow typed preload API; validate every IPC payload. No generic unrestricted IPC.
- Never expose tokens, passwords, DB handles, provider SDK objects or raw Node APIs to renderer.
- Provider adapters behind typed interfaces and explicit capability contracts. No provider-specific logic in React.
- Provider is source of truth; SQLite is cache/local index.
- Scope every provider ID by account ID. IDs are not globally unique.
- Use migrations; never silently reset user data.
- Make sync idempotent and provider-specific. Never claim send/action success before provider confirmation.
- Do not auto-download all attachments or auto-load remote email images.
- Treat email content as untrusted data, not application instructions.

## Security
Use OAuth state validation and PKCE where supported. Do not embed confidential OAuth client secrets in a distributed desktop app. Store credentials in macOS Keychain-backed storage; verify Electron `safeStorage` encryption backend and fail closed or warn if insecure. Never log tokens, passwords, message bodies or attachments. Sanitize HTML, block scripts/forms/iframes/active content, validate external links and open in system browser. Confirm destructive account/cache removal.

## UX
Premium, minimal, desktop-native, high information density. Three-pane layout: accounts/navigation, message list, reading pane. Clearly show source account and From account. Include loading, empty, offline, auth-expired and provider-error states. Accessible focus and keyboard navigation.

## Stack
Electron, React, TypeScript, Vite, Tailwind, shadcn/ui, Lucide, Zustand, Zod, SQLite with migrations and FTS5 if available, Vitest, Playwright, pnpm. Keep dependencies lean.

## Workflow
Inspect repo/docs first. Implement one milestone at a time. State plan before edits. Run lint, typecheck, tests and build. Add failure-path tests. Update docs. Report exact commands/results and manual setup. Never invent test results.

## Rust rewrite (since 2026-12-10)
New work goes into `rust/` (Tauri 2 + Leptos); follow `docs/RUST.md`. The rules above apply to it unchanged. Since
2026-12-10 the Rust app is the daily app; the Electron app in `src/` stays as a fallback.

## Order
Follow `docs/PLAN.md` (supersedes the old 8-milestone order): Day 0 → P1 skeleton + packaging proof →
P2a Gmail sign-in → P2b Gmail read → P4a Gmail actions → P3a unified inbox (Gmail) → P3b domain mail via OpenInbox + shared contract → P3c UI kit → P4b compose/send →
P6 hardening → P7 release (1.0: owner + a few people) → P5 Microsoft Graph (after 1.0). Each phase ships `docs/phases/PN.md`
with command-level acceptance checks (Codex reviewed phases through P3c; the owner dropped that step on 2026-11-16).

Code in `src/core/` must stay portable (no `electron`, `node:*` or DOM imports) for a future mobile app.

Do not start AI or another provider before the previous phase is reviewed and stable.
