# P3b — Domain mail via OpenInbox + the provider contract

Branch: `p3b-openinbox`. Scope per `docs/PLAN.md` (P3b changed 2026-11-15 from IMAP to OpenInbox: the owner's
`faysl.shop` mail runs on their own OpenInbox deployment, an HTTPS JSON API with no IMAP/POP/SMTP). This stage adds an
OpenInbox account type and extracts the provider contract that Gmail and OpenInbox both implement.

## Setup
Reviewer needs nothing: checks use in-process fakes (Gmail and OpenInbox) or a seeded packaged profile.
Owner: **Add OpenInbox account** in the Accounts panel (server `mail.faysl.shop`, OpenInbox login, password, and a
2FA code when asked). Only the session cookies are stored (vault/Keychain); the password is never stored.

## Fixtures (`tests/fixtures/openinbox/`, 15 files)
Recorded from the owner's server by `scripts/record-openinbox-fixtures.mjs` (GET requests only, about 15 requests,
every connected login), scrubbed by `scripts/openinbox-scrub.mjs` (tested in `scrub.test.ts`): addresses, names,
subjects, snippets, bodies, file and label names replaced; IDs and times synthetic but order-preserving; enums
(folder, kind, auth results) kept; unknown fields `REDACTED` (final run: `signature`, `deliveredTo`). Audit after
recording: only `example.com` addresses, no owner names or domains.

What the recording showed: `GET /auth/session` sets `oi_csrf` and answers `{setupComplete, instanceName, version,
storageMode, remoteImages, user}`; errors are `{error: {code, message}}` (401 `unauthorized`, 403 `csrf`, 404
`not_found`); `/sync` is `{states: {"<mailboxId>": n}}`; thread summaries and a one-message thread with an inline body
(`htmlDeferred: false`) and `auth {spf, dkim, dmarc}`. One login (role admin) sees two mailboxes, another (role owner)
one of them: mailboxes can be shared between logins.

Not seen live yet (no such mail existed): multi-message threads, sent threads, attachments, deferred bodies. They follow
the owner's API notes, are schema-checked (a mismatch fails as `bad_response`), and are exercised by the fake.

## Acceptance checks

| # | Criterion | Command | Expected |
|---|---|---|---|
| 1 | Lint, types, unit tests, build | `pnpm verify` | exit 0, `Tests 238 passed (238)` |
| 2 | **Provider contract**: Gmail and OpenInbox pass one suite (first sync, idempotent resync, new/removed mail, star/read/archive/trash and their opposites, bodies, shared error codes) | `pnpm test` | `contract.test.ts` (18 passed) |
| 3 | Sign-in: CSRF cookie + matching header on every POST, never an Origin header, **never follows a redirect** (a cross-origin 307 cannot receive the password or cookies); wrong password, 2FA (asked, accepted, wrong code), forced password change, rate limit, unsupported server (before the password is sent), non-https address, unreachable server, no secure storage; reconnect updates in place | `pnpm test` | `openinbox-connect.test.ts` |
| 4 | **Password never stored**; only session cookies, encrypted; disconnect ends the session at the server and never calls Google | `pnpm test` | `openinbox-connect.test.ts` |
| 5 | Stale CSRF token → refreshed once and retried | `pnpm test` | `…a stale CSRF token is refreshed once…` |
| 6 | **Free-tier budget**: unchanged `/sync` → no thread lists fetched | `pnpm test` | `openinbox-sync.test.ts › stays inside the free-tier budget…` |
| 7 | Paging; removed threads pruned; **API change fails safe**: a missing `/sync` counter, an unknown folder value or a missing summary field → state `error`, cache and cursor kept, recovery once the API is back | `pnpm test` | `openinbox-sync.test.ts › API change (…)` |
| 8 | A thread with a newer message drops its cached body; the new one is read on open | `pnpm test` | `…a thread that got a newer message…` |
| 9 | **A mailbox shared by two logins is synced once** (by the login connected first); the other picks it up after a disconnect | `pnpm test` | `…a mailbox visible to two of your logins…` |
| 10 | Rotated session cookies are kept; an ended session → `auth_expired` | `pnpm test` | `openinbox-sync.test.ts` |
| 11 | Actions send `{threadIds, action}` with CSRF; restore maps to OpenInbox `inbox`; the cache takes the state read back | `pnpm test` | `…actions go to OpenInbox…` |
| 12 | Thread bodies: one document, sender lines escaped (no injected markup); deferred bodies fetched in full | `pnpm test` | `OpenInbox thread bodies` |
| 13 | Packaged: earlier checks; API is exactly the 11 named calls (adds `connectOpenInbox`) | `pnpm verify:packaged` | `26 passed` |

### Mutation evidence (2026-11-15)
Each applied alone, then reverted (238/238 again): no `/sync` short-cut → 2 tests fail; no shared-mailbox exclusion → 1;
no pruning → 2; sender line not escaped → 1; rotated cookies not saved → 1; stale body kept → 1; restore sent as
`untrash` → 2; missing-counter check removed → 1; folder accepted as any string → 1; redirects followed → `never follows a redirect…` fails.

## Results recorded on the owner's Mac (2026-11-15, macOS 27.2.1 arm64)
- `pnpm verify` → exit 0, `Test Files 14 passed`, `Tests 238 passed`.
- `pnpm verify:packaged` → `26 passed`.
- **Live** (packaged app, owner's real profile): the `me@` login synced its thread into INBOX (`to: me@`,
  read, as on the server); the `admin@` login synced its own (empty) mailbox; the `me@` login skipped the `admin@`
  mailbox, which the earlier login owns (its cursor lists only its own mailbox), so nothing is duplicated. Gmail
  synced as before (308 messages).

## Design notes for review
- **Contract** (`src/core/provider.ts`): `MailSession { sync(store), body(id), act(id, action) }`, `SyncStore`,
  `MessageRecord`, `Folder`, shared error codes read by `errorCode()`. `src/core/gmail/session.ts` and
  `src/core/openinbox/session.ts` implement it; `MailService` only chooses the session and handles each provider's
  auth (Gmail: refresh + one retry on 401; OpenInbox: save rotated cookies, mark `auth_expired` on 401).
- Schema strictness: every owned mailbox must have an integer `/sync` counter and every thread a known folder
  (`inbox, archive, sent, drafts, spam, trash, snoozed, scheduled`); anything else is `bad_response`.
- OpenInbox rows are **threads**; folders map to the existing ids (INBOX, SENT, ARCHIVE, SPAM, TRASH, STARRED, UNREAD,
  `label:<id>`) so the unified inbox and the Trash/Spam rule need no changes. `to` holds the mailbox address.
- Sync per changed login: `/mailboxes`, `/sync`; if the per-mailbox counters equal the cursor, stop. Otherwise each
  owned mailbox's `allmail`, `spam` and `trash` lists (paged, 300 each) replace the window in one transaction
  (`keepOnly`). The cursor is the counters, which also records which mailboxes the login owns.
- OpenInbox logins sync one after another in connection order (Gmail in parallel), so ownership is decided before the
  next login looks.
- The store now drops a cached body when an upsert carries a newer `received_at` (a thread got a new message).
- No schema change.

## Known limitations / deferred
- New OpenInbox mail appears on the next sync (startup, every 5 minutes, or **Sync**); polling `/sync` every minute and
  notifications are P6.
- OpenInbox's API is internal and in beta; Harbor Mail accepts 1.x only and fails safe on shape changes.
- Snooze, assign, labels as actions, and per-mailbox badges (admin@ vs me@ show under the login's badge) are not
  built. Compose/send via OpenInbox drafts is P4b.
- Multi-message threads, sent mail, attachments and deferred bodies are untested against the live server (see Fixtures).

## Manual checks (owner)
1. All inboxes shows your OpenInbox thread next to Gmail mail, with the login's badge.
2. Open it: the body shows; the Account line reads `(OpenInbox)`.
3. Star it, then check OpenInbox's web app shows it starred; unstar.
4. Archive it; it leaves the Inbox and appears under that login's Archive. Move it back from OpenInbox's web app and
   click **Sync**.
