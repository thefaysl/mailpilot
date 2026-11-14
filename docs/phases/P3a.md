# P3a — Unified inbox (Gmail accounts)

Branch: `p3a-unified-inbox`. Scope per `docs/PLAN.md` (P3 revived 2026-11-14 and moved ahead of P4b): many Gmail
accounts in one app, an "All inboxes" view merged by date with source-account badges, filters by account, unread and
starred, and each account's own labels. Domain mail over IMAP and the shared provider contract are P3b; the owner's
3 Zoho accounts are on Zoho's free plan, which offers neither IMAP nor the Mail API, so they are out of scope.

## Setup
Same as P4a. Reviewer needs nothing: checks use the in-process fake Gmail or a seeded packaged profile.
Owner, before connecting more accounts: publish the Google app (Google Auth Platform → Audience → Publish app). In
Testing, Google signs every account out after 7 days; an unverified published app shows a "Google hasn't verified this
app" screen at sign-in (Advanced → continue) and is limited to 100 users.

## What changed
- **Connect Gmail** sends `prompt=select_account consent`: Google's account chooser every time, so another account can
  be added; the existing upsert by Google account id keeps reconnects from duplicating rows.
- One message query (`queryMessages`) serves both views: `accountId: null` merges all accounts (newest first; ties
  broken by account and id), and `unreadOnly` / `starredOnly` narrow it. The Trash/Spam rule from P4a applies in both.
  The `listMessages` IPC call now takes this query (validated: account UUID or null, label, two booleans).
- Renderer: Mailboxes (All inboxes, then each account with its labels when selected), an Accounts section for
  connecting and disconnecting, a filter bar (Account select in the unified view, Unread, Starred), a coloured badge
  per message in the unified view, and sync problems listed per account. Selection is keyed by account + message id; only the latest list load fills the list; disconnecting an account
  clears it from the view, the account filter and the reader.
- Sync already ran per account with its own error handling; it is now proven with several accounts.

## Acceptance checks

| # | Criterion | Command | Expected |
|---|---|---|---|
| 1 | Lint, types, unit tests, build | `pnpm verify` | exit 0, `Tests 179 passed (179)` |
| 2 | **Merged ordering**: three accounts with interleaved dates come back newest first, each row with its own account | `pnpm test` | `unified.test.ts › merges every account newest first…` |
| 3 | **Provider-ID collision**: the same Gmail id in two accounts is two messages | `pnpm test` | `…the same Gmail message id in two accounts is two messages…` |
| 4 | **Filters** by account, unread and starred, alone and combined | `pnpm test` | `…filters by account, unread and starred…` |
| 5 | Trash/Spam rule holds across accounts; a disconnected account's mail leaves the unified inbox | `pnpm test` | `…applies the Trash/Spam rule across accounts`, `…a disconnected account leaves…` |
| 6 | **One failing account never stops the others** (three accounts, one offline → ok/offline/ok, two accounts' mail stored) | `pnpm test` | `syncing many accounts › each account syncs on its own…` |
| 7 | Connect asks Google for the account chooser and consent | `pnpm test` | `oauth.test.ts` (`prompt` = `select_account consent`) |
| 8 | Packaged: earlier checks; API still exactly 10 calls | `pnpm verify:packaged` | `25 passed` |
| 9 | **Packaged: All inboxes** merges three seeded accounts newest first with a badge each | `pnpm verify:packaged` | `unified.spec.ts › All inboxes merges every account…` |
| 10 | Packaged: the same Gmail id in two accounts opens the right account's message | `pnpm verify:packaged` | `unified.spec.ts › the same Gmail id…` |
| 11 | Packaged: account, unread and starred filters on real matches (seeded starred, unread+starred and read+starred messages), alone and combined, plus the empty "no match" state | `pnpm verify:packaged` | `unified.spec.ts › filters…` |
| 12 | Packaged: one account's mailbox shows only its mail, without badges; sync problems name all three accounts | `pnpm verify:packaged` | `unified.spec.ts` |
| 13 | **Packaged: disconnecting an account whose message is open** closes the reader and removes its mail from All inboxes | `pnpm verify:packaged` | `unified.spec.ts › disconnecting an account…` |
| 14 | **Packaged: a slow list answer for an earlier view never replaces the current one** (main's answers held and released out of order via Playwright; no test hook ships) | `pnpm verify:packaged` | `unified.spec.ts › a slow list answer…` |

### Mutation evidence (2026-11-14)
Each applied alone to `queryMessages`, then reverted (179/179 again): ignoring `accountId: null` (single account only)
→ 6 tests fail; unread filter ignored → `filters…` fails; ordering by account before date → `merges every account…`
fails. Packaged, each applied alone and rebuilt: list-load guard removed → `a slow list answer…` fails; reader not
cleared on disconnect → `disconnecting an account…` fails.

## Results recorded on the owner's Mac (2026-11-14, macOS 27.2.1 arm64)
- `pnpm verify` → exit 0, `Test Files 11 passed`, `Tests 179 passed`.
- `pnpm verify:packaged` → `25 passed`.
- Live: not yet run with several real accounts (the owner adds them after publishing the Google app).

## Design notes for review
- No schema change: every cache table was already keyed by `account_id` (P2b), so the unified view is one query.
- No provider contract yet: all accounts are Gmail. It is extracted in P3b from Gmail + IMAP, as PLAN.md requires.
- Account colours are a fixed list of Tailwind classes in connection order (the app CSP forbids inline styles).
- Sync runs every account in parallel, each with its own 5-request pool and error handling; with 7 accounts the first
  sync makes up to 7 × 300 metadata calls. `ponytail:` no cross-account limit yet; add one if Gmail rate-limits.

## Known limitations / deferred
- The unified view covers the Inbox only; per-label views are per account (user labels are account-specific).
- Up to 300 messages per list; no paging or search yet (P6).
- Zoho (free plan) cannot be read; domain mail arrives in P3b.

## Manual checks (owner, real Gmail)
1. Publish the Google app, then reconnect your existing account.
2. Click **Connect Gmail**, pick another account in Google's chooser; repeat for each. Each appears under Mailboxes.
3. All inboxes shows mail from every account, newest first, with a coloured badge naming the account.
4. Filter to one account, then Unread, then Starred; open a message and check the Account line in the reader.
5. Archive or star a message from the unified view; check it changed in that account's Gmail on the web.
