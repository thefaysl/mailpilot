# P2b — Gmail read

Branch: `p2b-gmail-read`. Scope per `docs/PLAN.md`. Read-only: no mark-as-read, archive or send (P4).

## Setup
Same as P2a. Reviewer needs nothing: all checks replay the recorded fixtures through an in-process fake Gmail
(`tests/unit/fake-gmail.ts`) or a seeded profile; no Google account is contacted.

## Fixtures (`tests/fixtures/gmail/`, 16 files)
Recorded once from the owner's mailbox by `scripts/record-gmail-fixtures.mjs` (run with
`pnpm build && pnpm exec electron scripts/record-gmail-fixtures.mjs`). Raw responses never touch disk. The scrubber
replaces every personal value (addresses → `Person N <personN@example.com>`, subjects/snippets/bodies → `Subject N`/
`Snippet N`/`Body N`, user labels → `Label N`, IDs → stable synthetic hex, history IDs and dates → synthetic values
that **preserve order**) and drops headers outside an allow-list. Unknown fields (message, part and response level) become `REDACTED`
(final run: none); the scrubber lives in `scripts/gmail-scrub.mjs` and is tested by `tests/unit/scrub.test.ts`. An automated audit after recording found no non-`example.com` address, no owner address, no URL
other than `https://example.com/unsubscribe`, and only `Body N` bodies.

What the recording showed (and the types follow): Gmail returns header values already decoded (0 RFC 2047 words, so
no decoder); history records carry `messages` + `messagesAdded`; bodies come as `multipart/alternative` or
`multipart/related` with inline image parts (`attachmentId`) and per-part `charset`; both a missing message and an
expired `startHistoryId` answer 404 `notFound`.

## Acceptance checks

| # | Criterion | Command | Expected |
|---|---|---|---|
| 1 | Lint, types, unit tests, build | `pnpm verify` | exit 0, `Tests 143 passed (143)` |
| 2 | Every recorded message parses; records/bodies/attachments/charset extracted | `pnpm test` | `gmail.test.ts › recorded fixtures` (5) |
| 3 | Gmail errors mapped: 404 → not_found, 401, 429/403-rateLimit → rate_limited, network, malformed; token never in errors | `pnpm test` | `gmail.test.ts › GmailClient errors` |
| 4 | **Bounded initial sync**: newest N only, across pages; cursor taken *before* download, so a message added or relabelled mid-download is applied by the next sync | `pnpm test` | `sync.test.ts › initial sync` |
| 5 | **Interrupted initial sync retries cleanly** (all-or-nothing, not resumable): failure mid-initial stores nothing; retry + rerun store each message once | `pnpm test` | `…a failure part-way stores nothing…` |
| 6 | Incremental: adds, label changes (incl. archive), deletions (not refetched), vanished messages; cursor advances | `pnpm test` | `sync.test.ts › incremental sync` |
| 7 | Failure during incremental keeps data and cursor; next run catches up | `pnpm test` | `…keeps the old data and cursor` |
| 8 | **Expired history → controlled resync** of that account only; the old cache is replaced in the same transaction, so a failed resync keeps it | `pnpm test` | `…expired history triggers a controlled resync…` |
| 9 | Account scoping: same Gmail id in two accounts = two rows; disconnect cascades one account's cache | `pnpm test` | `sync.test.ts › account scoping` |
| 10 | **Sanitizer XSS corpus** (37 cases: scripts, handlers, forms, iframes, `javascript:`/`vbscript:`/`data:` links, CSS `url()`/`image-set`/escapes/`expression`, remote/srcset/protocol-relative images, mXSS, noscript/template smuggling) | `pnpm test` | `sanitize.test.ts` |
| 11 | Message protocol: strict URL parsing; CSP `default-src 'none'; img-src data:`; text bodies escaped | `pnpm test` | `sanitize.test.ts › message protocol` |
| 12 | Mail service: body fetched once then cached, stored sanitized only; 401 → one forced refresh + retry; offline/rate-limited/auth-expired/error states; concurrent syncs share one run | `pnpm test` | `mail.test.ts` |
| 13 | Packaged: schema v3, API is exactly the 9 named calls, earlier P1/P2a checks | `pnpm verify:packaged` | `13 passed` |
| 14 | **Packaged: remote image URLs not requested.** Seeded *unsanitized* hostile body (remote img, CSS bg, stylesheet, script, iframe) → local server receives 0 requests, script does not run, iframe is sandboxed | `pnpm verify:packaged` | `reading.spec.ts` (included in 13) |
| 15 | Packaged: links in a body reach the system-browser handler; the frame does not navigate | `pnpm verify:packaged` | (included in 13) |
| 16 | Fixture scrubber replaces personal values and redacts unknown fields at every level; error messages kept only if known-generic | `pnpm test` | `scrub.test.ts` |

### Mutation evidence (2026-11-14)
Each change applied alone made the suite fail, then was reverted (143/143 again): expired history without replacing the cache · cursor taken after download · cache wiped before the resync
succeeds · scrubber passing unknown part fields through ·
ignoring `messagesDeleted` · ignoring vanished (404) messages · wrong cursor · stale label memberships · resync clearing
all accounts · no inline-style filter · remote images allowed · protocol-relative URLs allowed · message CSP allowing
remote images · no 401 retry · body stored unsanitized. E2E: message CSP with `img-src data: http:` → `reading.spec.ts`
failed (tracker hit); restored → 13 passed.

## Results recorded on the owner's Mac (2026-11-14, macOS 27.2.1 arm64)
- `pnpm verify` → exit 0, `Test Files 9 passed`, `Tests 143 passed`.
- `pnpm verify:packaged` → `13 passed`.
- **Live initial sync** (owner's Gmail, packaged app): schema v3; 300 messages (the bound), 17 labels, 292 in INBOX,
  0 duplicate rows, cursor saved, account `connected`, 0 bodies cached before any message is opened.

## Design notes for review
- Portable core: `src/core/gmail/{client,parse,sync}.ts` (injected fetch, Zod, no Node/DOM). SQLite is behind the
  small `SyncStore` interface (`src/main/mail-store.ts`), needed because sync lives in core for the mobile app.
- Sync atomicity: each sync applies labels, upserts, deletes and the new cursor in **one SQLite transaction**. The
  initial cursor is read before listing, so changes during download are replayed by the next incremental sync;
  upserts are idempotent by `(account_id, provider_message_id)`.
- Incremental sync refetches metadata for every touched message rather than patching labels from history deltas:
  simpler and always converges; deleted messages are not refetched.
- Schema v3 (cache, wipeable): `email_folders`, `email_messages`, `message_folder_memberships`, `sync_states`, all keyed
  by `account_id` with `ON DELETE CASCADE` from `email_accounts`. Composite natural keys instead of surrogate IDs.
- Body display, two independent layers:
  1. `sanitize-html` allow-list in main before storage (new dependency: pure JS, no DOM; `parseStyleAttributes` off,
     so no PostCSS). Remote images dropped and counted; `<style>` blocks dropped.
  2. Rendered from a custom `mailpilot-message://` scheme into `<iframe sandbox="allow-popups
     allow-popups-to-escape-sandbox">` (no scripts, opaque origin) with response CSP `default-src 'none'; img-src data:;
     style-src 'unsafe-inline'`. App CSP changed `frame-src 'none'` → `frame-src mailpilot-message:`. Subframes may not
     navigate (`will-frame-navigate` guard); links open via `<base target="_blank">` → the existing window-open handler.
- Sync runs at startup, every 5 minutes, and on **Sync**; per-account runs are de-duplicated.

## Known limitations / deferred
- Only `https:` and `mailto:` links open (existing P1 policy); `http:` links do nothing yet.
- Inline `cid:` images are not shown; `<style>` blocks are dropped, so some newsletters render plainly.
- No "load remote images" toggle; no mark-as-read on open (writes are P4); no search UI.
- Shows the first account only; the unified inbox is P3.
- Initial sync is all-or-nothing (300 metadata calls, about 5–10 s); an interruption restarts it.
- Electron 45 deprecates the synchronous `safeStorage` calls used by the vault (they still work); moving to the
  async API is deferred to P6 hardening.

## Manual checks (owner, real Gmail)
1. Open the packaged app → Inbox lists recent mail with sender, subject, snippet, date; unread in bold.
2. Open a newsletter → body renders; remote images are absent; clicking an `https` link opens the default browser.
3. Archive or star a message in Gmail on the web, click **Sync** → the change shows in MailPilot.
4. Turn off Wi-Fi, click **Sync** → "Offline. Showing saved mail."; already-opened messages still display.
