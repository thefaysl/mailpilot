# P4a — Gmail message actions

Branch: `p4-gmail-writes`. Scope per `docs/PLAN.md` (P4 split; Gmail only while IMAP is parked): read/unread (and mark
read on open), star/unstar, archive, trash/restore. Compose and send are P4b.

## Setup
Same as P2b. The OAuth scope changed from `gmail.readonly` to **`gmail.modify`** (read, label changes and trash; also
drafts and send for P4b; not permanent deletion). An account connected before P4a keeps reading but every action
answers "needs permission" until the owner clicks **Connect Gmail** again (the row and credential are updated in place).
Reviewer needs nothing: all checks use the in-process fake Gmail or a seeded profile.

## Fixtures
- `messages.modify.insufficient_scope.json`: recorded (scrubbed) from the owner's account with the old read-only
  grant: `403 PERMISSION_DENIED`, reason `insufficientPermissions`. Nothing in the mailbox changed (Gmail refused).
- Success responses were **not** recorded: that needs real changes to the owner's mailbox, which the owner declined.
  The success type follows the Gmail API reference (modify/trash/untrash return a `Message`); MailPilot reads only
  `id`, `threadId` and `labelIds` from it. The owner's manual checks below exercise the real responses.
- Recorder: `pnpm exec electron scripts/record-gmail-fixtures.mjs --writes`. With a read-only token it records the
  refusal; with a `gmail.modify` token it refuses to run unless `--allow-mailbox-changes` is also given.

## Acceptance checks

| # | Criterion | Command | Expected |
|---|---|---|---|
| 1 | Lint, types, unit tests, build | `pnpm verify` | exit 0, `Tests 173 passed (173)` |
| 2 | Client: modify/trash/untrash are POSTs with JSON bodies; recorded read-only 403 → `insufficient_scope`; other 403 → `http_403` | `pnpm test` | `actions.test.ts › GmailClient writes`, `gmail.test.ts › GmailClient errors` |
| 3 | **No optimistic state**: while Gmail has not answered, the cached message (flags and labels) is unchanged | `pnpm test` | `…changes nothing locally while Gmail has not answered` |
| 4 | Each of the 7 actions applies exactly the labels Gmail returns (flags and memberships); a cached copy that vanishes mid-request is reported `not_found`, never re-created | `pnpm test` | `MailService.act › <action>…: applies the labels Gmail returns`, `…the cached copy vanishing…` |
| 4b | **Actions on one message are serialized** in main (mark-read on open, then a quick Star): the second request waits for the first answer, so the last answer is the newest state; a failure, even an unexpected throw, does not block the next action | `pnpm test` | `…two actions on one message are sent one after another…`, `…a failed action does not block…`, `…an unexpected throw rejects that call only…` |
| 5 | Offline, rate-limited, server error, expired sign-in: reported, cached message unchanged | `pnpm test` | `…reports it and leaves the cached message as it was` |
| 6 | Read-only grant → `needs_permission`, nothing changes | `pnpm test` | `…a read-only grant asks for permission…` |
| 7 | 404 → reported and the stale copy dropped; unknown account/message never reaches Gmail; 401 → one refresh + retry | `pnpm test` | `MailService.act` |
| 8 | Trash hides a message from every other label even if Gmail keeps INBOX on it; restore brings it back; the next sync agrees with the cache | `pnpm test` | `…trash: applies…`, `…trash then restore…`, `visibleIn` |
| 9 | Packaged: API is exactly the 10 named calls (adds `messageAction`); earlier checks | `pnpm verify:packaged` | `18 passed` |
| 10 | **Packaged: an unconfirmed action changes nothing on screen** (seeded account without credential → Archive shows "not confirmed", message stays listed, still unread) | `pnpm verify:packaged` | `reading.spec.ts › an action Gmail does not confirm…` |
| 11 | **Packaged: while the answer is pending** the reader shows the message unchanged (button disabled, still "Star"), and changes only when the answer arrives. The test holds main's `messageAction` answer via Playwright's main-process access; no test hook ships in the app | `pnpm verify:packaged` | `reading.spec.ts › while Gmail has not answered…` |
| 12 | **Packaged: an action answer arriving after the user opened another message** does not clear or annotate the new message | `pnpm verify:packaged` | `reading.spec.ts › an action that finishes after…` |
| 13 | Packaged: leaving a message and returning before its action is answered → the reader shows Gmail's confirmed state for that message (intended: it is the true state) | `pnpm verify:packaged` | `reading.spec.ts › leaving a message and coming back…` |
| 14 | **Packaged: a slow `openMessage` answer for an earlier selection** never replaces the current message (answers released out of order) | `pnpm verify:packaged` | `reading.spec.ts › a slow openMessage answer…` |

### Mutation evidence (2026-11-14)
Each applied alone, then reverted: cache updated before Gmail answers → 4 unit tests fail (pending, offline,
rate_limited, error); Trash/Spam rule removed from `listMessages` → `trash: applies…` fails; renderer stale-action
guard removed (packaged) → `an action that finishes after…` fails; per-message queue removed → `two actions on one
message…` fails; queue without recovery from a rejected predecessor → `an unexpected throw…` fails; stale-open guard removed (packaged) →
`a slow openMessage answer…` fails.

## Results recorded on the owner's Mac (2026-11-14, macOS 27.2.1 arm64)
- `pnpm verify` → exit 0, `Test Files 10 passed`, `Tests 173 passed`.
- `pnpm verify:packaged` → `18 passed` (right after a fresh repackage, then twice more).
- E2E hang found and fixed: on some first runs after repackaging, `reading.spec.ts` (the only spec with an account)
  never rendered and could not be closed. Cause: `safeStorage` reads the "MailPilot Safe Storage" item in the owner's
  login Keychain; each re-signed build triggers a macOS permission prompt that blocks the app until answered. Both
  specs now launch with `--use-mock-keychain`, so e2e never touches the owner's Keychain (diagnosis from the code path
  and the timing pattern; the prompt itself was not captured).
- Owner reconnected Gmail; the refreshed grant includes `gmail.modify` (checked with the recorder, which then refused
  to change anything without `--allow-mailbox-changes`). The guard fails closed: a refresh response without a scope
  list is treated as able to modify.

## Design notes for review
- Actions are label changes in portable core (`src/core/gmail/actions.ts`): read = −UNREAD, star = +STARRED,
  archive = −INBOX; trash/untrash use their own endpoints. The answer's `labelIds` is the only thing written to the
  cache (`applyLabels`: flags + memberships in one transaction).
- Renderer: every selection bumps a counter; an open or action answer for an older selection updates the list but
  never the reader. Buttons are disabled while an action waits; on failure the message stays as it was with a reason. The
  copy says "not confirmed", not "not changed": a request that dropped mid-flight may still have reached Gmail; the
  next sync shows the real state. Mark-read on open uses the same path and fails silently (the message stays bold).
- Ordering: main queues actions per message, so their answers resolve (over IPC) in the order they were sent; the
  renderer applies answers in arrival order, so the reader always ends on the newest confirmed state.
- `visibleIn()` (shared) and the `listMessages` SQL implement one rule: Trash/Spam hide a message from other labels.
- A sync already in flight may briefly write labels fetched before an action; the action's history record makes the
  next incremental sync converge.

## Known limitations / deferred
- `--use-mock-keychain` is a Chromium switch the packaged app also honours if launched with it; rejecting it in
  production builds belongs to P6 hardening.
- No undo toast; Restore exists only from the Trash view (or a trashed message still open).
- No keyboard shortcuts for actions yet (toolbar buttons are keyboard reachable).
- No bulk actions or thread-level actions (message-level only).

## Manual checks (owner, real Gmail)
1. Open an unread message → it turns read in MailPilot and in Gmail on the web.
2. Star, then Unstar → Gmail on the web shows the same.
3. Archive a message from Inbox → it leaves the Inbox list; in Gmail it is in All Mail.
4. Trash a message → it leaves Inbox and appears under Trash; open it there and click Restore → back in Inbox.
5. Turn off Wi-Fi, click Star → "Offline. The change was not confirmed."; the message is unchanged.
