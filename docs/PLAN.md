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

## Rust rewrite (decided 2026-12-10)

The owner decided to rewrite the app in Rust (Tauri + Leptos) with a new UI. The stages and decisions are in
`docs/RUST.md`. The remaining Electron stages (P6, P7) move into the Rust plan. The Rust app is the daily app since
2026-12-10; the Electron app stays as a fallback.

## Rules for every phase

1. One phase per branch. A phase is not started until the previous one is reviewed and accepted (by Codex through
   P3c; from P4b, 2026-11-16, the owner dropped the Codex step and accepts a phase by testing it).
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
- Google app moved from Testing to In production (unverified, personal use): Testing signs every account out after
  7 days. Domain mailbox IMAP details for P3b.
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

### P3 — Unified inbox (revived 2026-11-14, ahead of P4b)
Owner has 7 Gmail accounts, a domain mailbox on a web host (IMAP) and 3 Zoho accounts (free plan: no IMAP, no Mail
API, so left out unless upgraded to Mail Lite). Split:
- **P3a — Gmail accounts + unified inbox.** Many Gmail accounts (account chooser on connect), "All inboxes" merged by
  date with source-account badges, filters by account/unread/starred, per-account labels, independent per-account
  sync. Accept: merged ordering and filter tests; provider-ID collision across accounts; one failing account never
  blocks the others; packaged test of the merged view.
- **P3b — Domain mail via OpenInbox + shared contract** (changed 2026-11-15). The owner's `faysl.shop` mail is
  hosted on their own OpenInbox deployment (Cloudflare Worker + D1): an HTTPS JSON API with session-cookie + CSRF
  login and optional 2FA, thread-based, no IMAP/POP/SMTP. So P3b adds an **OpenInbox adapter**: sign-in (session
  cookies in the vault, password never stored), thread sync driven by polling `/sync` (free-tier D1 budget: never
  poll thread lists), bodies sanitized as P2b, thread actions; then extracts the provider contract from Gmail +
  OpenInbox; OpenInbox threads join "All inboxes". Accept: both adapters pass one shared contract suite; CSRF and
  expired-session handling against an in-repo fake OpenInbox server; API drift (schema mismatch) fails safe.
  IMAP stays parked on branch `p3a-imap-read` (no IMAP account needed).
- **P3c — UI kit and brand** (added 2026-11-15): apply the owner's UI kit and the brand kit in `brand/` (Dock icon,
  Inter font, tokens, light/dark) before P4b, so compose is built once on the final design.

### P4 — Write operations (Gmail only while IMAP is parked)
Split (2026-11-14): **P4a** (done) read/unread (mark read on open), star, archive, trash/untrash; scope `gmail.readonly` →
`gmail.modify` (also covers drafts and send). **P4b** outbox, send/reply/forward with a From-account choice, drafts, attachments (after P3).
Outbox state machine (draft → queued → sending → sent | failed | unknown), send/reply/forward, read/star/
archive/trash, drafts, on-demand attachments with path-traversal-safe filenames.
Accept: test fails if UI shows "sent" before the provider returns an ID; network drop mid-send → "unknown", never
"sent"; drafts/outbox survive a migration; malicious attachment names stay inside the attachments dir.
P4b as built (2026-11-16, `docs/phases/P4b.md`): plain-text compose/reply/forward from any account (Gmail API;
OpenInbox drafts-then-send), outbox and drafts, on-demand attachment download, plus a UX round the owner asked for
(unread counts, loading states, folded sync banner). Left for later: attaching files to outgoing mail, rich text,
signatures. From this stage on there is no Codex review step (owner's decision); phase docs keep command-level checks.

### 1.0 target (decided 2026-11-15)
Harbor Mail 1.0 is for the owner and a few people, on macOS. Required: P3b, P3c, P4b, P6, P7 (signed + notarized,
installer, update path, setup notes for friends). Outlook (P5) comes after 1.0. Zoho stays out (free plan).

### P5 — Microsoft Graph (after 1.0)
Read + write via the same contract, delta sync with opaque delta links, expired delta recovery, 429/Retry-After.
Accept: passes the shared contract suite; throttling and expired-delta fixture tests.

### P6 — Hardening (numbers, not adjectives)
Offline state, auth-expired/provider-error states, keyboard navigation + focus, performance, cache wipe+rebuild,
local FTS search across accounts.
Accept: Playwright offline test with network stubbed; 50k-message list renders and scrolls within an agreed
budget (set in P6 from a measured baseline); keymap test covers every triage action; cache wipe preserves
drafts/outbox/settings.

### P7 — Release (required for 1.0: the owner + a few people)
Before distributing: the Google Desktop client secret is baked into personal builds (see `docs/phases/P2a.md`); revisit.
Developer ID signing, hardened runtime, notarization, Google verification/CASA, Microsoft publisher verification.

## Known open items
- Name (2026-11-15): shown as **Harbor Mail** ("MailPilot" is taken by Mindsense's Mail Pilot; Apple/Claris is
  reportedly testing a Mac app called "Harbor", hence "Harbor Mail"). Internal name stays MailPilot (Keychain key and
  data folder; see CLAUDE.md). Bundle id unchanged (`local.mailpilot.app`).
- Local IMAP test server for P3: no Docker/Java on this Mac yet → pick a Node-based fake or install one in P3.
- Electron fuses: left at defaults so Playwright can drive the packaged app; tighten in P7.
- Unsigned rebuilds may trigger Keychain access prompts in P2a; ad-hoc signing with a stable identifier mitigates.
