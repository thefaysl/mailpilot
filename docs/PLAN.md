# MailPilot Build Plan (authoritative)

Decided 2026-11-13 by LLM council review of the starter pack. **This file supersedes the milestone order in
`CLAUDE.md`, `docs/07-roadmap-and-acceptance.md` and `docs/08-claude-code-build-prompts.md`.** Those docs still
govern product scope, architecture and security rules.

## Goal

Personal daily-driver on macOS. Later: the same app on other desktops and a mobile app, each **running locally
and syncing directly with the mail providers** (no MailPilot server, no device-to-device sync).

Consequences:
- Google stays in "Testing" mode with ≤100 test users → no CASA assessment. Revisit only if distributing.
- Ad-hoc signing is enough. Developer ID signing/notarization only if distributing (P7).
- **Portable core.** Provider adapters, sync logic and domain types live in `src/core/` and must not import
  `electron`, `node:*` or browser DOM APIs (HTTP via injected `fetch`). This keeps them reusable in a future
  React Native app. Enforced by lint (P1 onward). IMAP needs raw TCP, so on mobile it will need a native socket
  module — accepted, decided later.

## Rules for every phase

1. One phase per branch. A phase is not started until the previous one is reviewed by Codex and accepted.
2. Each phase ships `docs/phases/PN.md`: every acceptance criterion → exact command → expected output.
   Codex verifies by running those commands, not by reading claims.
3. `pnpm verify` (lint + typecheck + unit tests + build) must pass at the end of every phase.
4. Nothing that needs a real account is a Codex criterion. Real-account behaviour is captured once as
   **recorded fixtures** (secrets and personal content scrubbed) and replayed in tests. Live checks go in a
   separate "manual" list run by the owner.
5. Cache policy: messages/folders/threads are a **cache** — a failed or incompatible migration may wipe and
   resync them. **Drafts, outbox and settings are user data** — they must migrate safely and are never wiped.
6. No AI, no extra providers ahead of order, no new dependency without a stated reason.

## Phases

### Day 0 — owner, manual (no code)
- Google Cloud project, Gmail API enabled, OAuth consent screen in Testing, owner added as test user,
  "Desktop app" OAuth client (loopback redirect).
- Microsoft Entra app registration (public client, personal + work accounts) — needed by P5, can wait.
- IMAP account — not needed while IMAP is parked (see P3).
- Done when: client IDs (not secrets) are recorded in `.env.local` (git-ignored) and the consent screen loads.

### P1 — Walking skeleton + packaging proof
Secure Electron shell, three-pane placeholder UI, one validated IPC call, SQLite migration runner, FTS5,
packaged unsigned `.app`, pinned Electron, security test harness, portable-core lint rule.
Accept: Playwright run against the **packaged** app gets `fts5: true` and the schema version over IPC;
tests prove `contextIsolation`/`sandbox`/no `nodeIntegration`, CSP blocks `eval`, navigation and new windows
are denied, invalid IPC payloads are rejected, a failing migration rolls back. Details: `docs/phases/P1.md`.

### P2a — Gmail sign-in
System-browser OAuth (loopback redirect, `state`, PKCE), tokens in Keychain via `safeStorage` (fail closed if
unavailable), refresh, revocation → "auth expired" state, account record in SQLite with opaque credential ref.
Accept: tests against a local fake OAuth server cover state mismatch, PKCE verifier, refresh, revoked token;
grep of DB file and logs finds no token; `safeStorage` unavailable → connect refused.

### P2b — Gmail read
Labels, bounded initial sync (last N), messages/threads into SQLite, `historyId` incremental sync, expired-history
recovery, three-pane UI shows real mail, HTML sanitizer, remote images blocked. Domain types are written
**from the recorded Gmail fixtures**.
Accept: fixture replay — restart resumes without duplicates; expired history triggers controlled resync;
sanitizer passes an XSS corpus (scripts, event handlers, forms, iframes, `javascript:` links, CSS url()); remote
image URLs not requested.

### P3 — IMAP read (iCloud) + shared contract + unified inbox — **parked** (2026-11-14)
Owner decision: MailPilot stays Gmail-only for now (iCloud not used; Zoho's free plan has no IMAP). Started work
(TLS-only IMAP connect, account form, in-repo fake IMAP server, fixture recorder) is parked, unreviewed, on branch
`p3a-imap-read`. The shared contract and unified inbox come back with the next provider.
IMAP read-only with TLS, UIDVALIDITY/UID, IDLE with polling fallback. **Now** extract the provider contract from two
real shapes (Gmail labels vs IMAP mailboxes). Unified inbox read path with source-account badges and filters.
Accept: Gmail and IMAP adapters pass one shared contract test suite; UIDVALIDITY reset test against a local IMAP
test server; merged inbox ordering + per-account filter tests; provider-ID collision across accounts test.

### P4 — Write operations (Gmail only while IMAP is parked)
Split (2026-11-14): **P4a** read/unread (mark read on open), star, archive, trash/untrash; scope `gmail.readonly` →
`gmail.modify` (also covers drafts and send). **P4b** outbox, send/reply/forward, drafts, attachments.
Outbox state machine (draft → queued → sending → sent | failed | unknown), send/reply/forward, read/star/
archive/trash, drafts, on-demand attachments with path-traversal-safe filenames.
Accept: test fails if UI shows "sent" before the provider returns an ID; network drop mid-send → "unknown", never
"sent"; drafts/outbox survive a migration; malicious attachment names stay inside the attachments dir.

### P5 — Microsoft Graph
Read + write via the same contract, delta sync with opaque delta links, expired delta recovery, 429/Retry-After.
Accept: passes the shared contract suite; throttling and expired-delta fixture tests.

### P6 — Hardening (numbers, not adjectives)
Offline state, auth-expired/provider-error states, keyboard navigation + focus, performance, cache wipe+rebuild,
local FTS search across accounts.
Accept: Playwright offline test with network stubbed; 50k-message list renders and scrolls within an agreed
budget (set in P6 from a measured baseline); keymap test covers every triage action; cache wipe preserves
drafts/outbox/settings.

### P7 — Release (only if distributing)
Before distributing: the Google Desktop client secret is baked into personal builds (see `docs/phases/P2a.md`); revisit.
Developer ID signing, hardened runtime, notarization, Google verification/CASA, Microsoft publisher verification.

## Known open items
- Local IMAP test server for P3: no Docker/Java on this Mac yet → pick a Node-based fake or install one in P3.
- Electron fuses: left at defaults so Playwright can drive the packaged app; tighten in P7.
- Unsigned rebuilds may trigger Keychain access prompts in P2a; ad-hoc signing with a stable identifier mitigates.
