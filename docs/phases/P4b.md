# P4b — Compose and send (+ attachment download, UX round)

Branch: `p4b-compose`. Scope per `docs/PLAN.md` P4: outbox, send/reply/forward with a From-account choice, drafts,
on-demand attachments. The owner also asked (2026-11-16) for UI/UX improvements in this stage and to drop the Codex
review step from now on.

## What changed
- **Compose** (sidebar **New message**, `C`, ⌘K): From picker (connected accounts), To/Cc/Bcc, subject, plain-text body.
  Saved as a draft on this Mac while typing and on any close. `⌘Enter` sends.
- **Reply / Reply all / Forward** (reader toolbar, `R` / `A` / `F`): prefilled in main (recipients, `Re:`/`Fwd:`, quoted
  text from the cached body). A reply is sent from the account that received the message and threads onto it.
- **Outbox** (`src/main/outbox.ts`, table `outbox`): `draft → queued → sending → sent | failed | unknown`.
  - `sent` is written only with the provider's id for the message; the table has
    `CHECK (state <> 'sent' OR provider_message_id IS NOT NULL)`.
  - `failed`: the provider refused it (a 4xx answer, an expired sign-in before any request, OpenInbox reporting
    `failed`). Nothing went out; sending again is safe.
  - `unknown`: the request may have reached the provider (connection dropped, 5xx, unreadable answer, the app quit
    mid-send). Shown as "could not confirm"; never resent by itself; **Send again** asks first.
  - One account sends one message at a time, in order. At startup `sending` becomes `unknown`, `queued` becomes `failed`.
  - Drafts are user data: not part of the mail cache, and they outlive their account (`ON DELETE SET NULL`).
- **Drafts** sheet (sidebar, ⌘K): drafts and unsent messages with the reason; open to edit, delete.
- **Sending per provider** (contract `MailSession.send`, `src/core/compose.ts`):
  - Gmail: `POST /messages/send` with a text/plain UTF-8 RFC 5322 message (base64url) and the thread id; reply
    headers (`In-Reply-To`, `References`) from the original's `Message-ID`. Scope `gmail.modify` already covers it.
  - OpenInbox: `POST /drafts` then `POST /drafts/:id/send` (shapes read from the OpenInbox source, `sums001/OpenInbox`:
    `routes/compose.ts`, `services/send.ts`). From = the mailbox with the login's address, or the thread's mailbox for
    a reply; a refused send deletes the draft it just saved.
- **Attachments**: listed with the body (table `message_attachments`), shown as chips in the reader. A click downloads
  that one file to `Downloads/Harbor Mail` under a safe name and reveals it in Finder. Nothing is downloaded before
  that, nothing is opened or run, nothing is overwritten.
- **Schema v4** (migration 4): `outbox`, `message_attachments`. Bodies cached before v4 that have attachments are read
  once more to list them.
- **UX round**: unread counts in the sidebar (per account and All inboxes); several sync problems fold into one line
  ("3 accounts are not syncing · Show"); loading skeletons for the list and the reader; the selected row follows J/K;
  toolbar buttons keep icon + tooltip and drop labels as the pane narrows; in dark mode a message sits on the dark
  surface as a sheet of paper instead of a full white pane.

## Security notes
- **Header injection**: recipients are parsed in main (`parseAddresses`, strict ASCII addr-spec); a CR/LF anywhere makes
  the entry invalid and the send is refused before anything is queued. `buildMime` flattens control characters in the
  subject and display names and re-checks every address. `In-Reply-To`/`References` come from a received message
  (untrusted): only well-formed `<id>` tokens are kept.
- **Attachment names** are the sender's: shown as text only; `safeFileName` strips folders, `:`/`\`, control and
  text-direction characters (RLO), leading dots; `saveAttachment` checks the result sits directly in the folder and
  creates the file exclusively (`wx`), so a planted symlink or an existing file is never written through.
- **IPC**: 7 new named calls, each Zod-validated (UUIDs, id patterns, length limits). The renderer never receives
  bodies as data: reply text is built in main. Attachment ids are accepted only if listed for that message.
- **Nothing sensitive logged**; the new tables hold no tokens. Outgoing text is plain text; OpenInbox gets the same
  text HTML-escaped.

## Not in this stage
- Attaching files to outgoing mail, rich-text compose, signatures, send-as aliases, scheduled send, undo send.
- Forward does not carry the original's attachments (the compose sheet says attachments cannot be added yet).
- `Reply-To` headers are not stored, so a reply goes to From.
- Gmail "offline before the request" on a new message ends as `unknown` (the request may or may not have left);
  OpenInbox can tell and reports `failed`.
- Live sends have not been recorded against the real providers (that changes real mailboxes: owner check below).

## Acceptance checks

| # | Criterion (PLAN.md P4) | Command | Expected |
|---|---|---|---|
| 1 | Lint, types, unit tests, build | `pnpm verify` | exit 0, `Tests 349 passed (349)` |
| 2 | **"Sent" never before the provider's id**: state is `sending` on disk and the caller has no answer until the provider resolves; an answer without an id is `unknown`; the DB refuses `sent` without an id | `pnpm test` | `outbox.test.ts › sending` |
| 3 | **Network drop mid-send → `unknown`, never `sent`/`failed`** (the fake Gmail takes the message, then drops the connection) | `pnpm test` | `outbox.test.ts › …connection drops after Gmail took the message…`, `contract.test.ts › a connection that drops…` (both providers) |
| 4 | Refusals are `failed` and nothing goes out: 4xx, read-only grant, expired sign-in (no request made), OpenInbox `failed`, read-only mailbox | `pnpm test` | `outbox.test.ts`, `contract.test.ts`, `openinbox-send.test.ts` |
| 5 | **Drafts/outbox survive a migration**; v3 → v4 keeps accounts and mail; a draft outlives its account | `pnpm test` | `outbox.test.ts › drafts` |
| 6 | **Malicious attachment names stay inside the attachments dir** (16 hostile names incl. `../`, absolute, `~`, NUL, RLO, 400 chars), no overwrite, no write through a symlink | `pnpm test` | `attachments.test.ts` (35 passed) |
| 7 | Restart: `sending` → `unknown`, `queued` → `failed`, neither is resent | `pnpm test`, `pnpm verify:packaged` | `outbox.test.ts › after a restart`, `compose.spec.ts › after a restart…` |
| 8 | Header injection in subject, names, recipients and `References` cannot add a header; non-ASCII headers are RFC 2047 words ≤ 75 chars | `pnpm test` | `compose.test.ts`, `outbox.test.ts › a reply threads…` |
| 9 | Both providers pass one send/attachment contract (send, reply threading, refusal, dropped answer, expired sign-in, attachment download, unknown attachment) | `pnpm test` | `contract.test.ts` (32 passed) |
| 10 | Per-account order; a second Send while in flight is refused; Bcc-only allowed | `pnpm test` | `outbox.test.ts` |
| 11 | Only attachments listed for a message can be asked for (no provider call otherwise); pre-v4 cached bodies are re-read once | `pnpm test` | `mail.test.ts` |
| 12 | Packaged: draft saved while typing; invalid recipient refused in main; expired sign-in → "Nothing was sent."; **no "Sent" while the answer is held**; unconfirmed → "Send again" asks first; reply prefilled by main; hostile attachment name rendered as text; API is exactly the 18 named calls; schema v4 | `pnpm verify:packaged` | `35 passed` |

### Mutation evidence (2026-11-16)
Each applied alone, then reverted: `sent` written before the provider answers → 8 tests fail; dropped connection
treated as a refusal → 2; interrupted send treated as `failed` → 1; attachment name used as given → 9; header text not
flattened → 1; `References` copied as given → 2; unlisted attachment ids accepted → 1; OpenInbox unknown status treated
as sent → 3. (A ninth mutation, removing a second double-send guard, changed nothing: the guard was redundant and was
removed.)

A bug the packaged test found and fixed: with an expired Gmail sign-in the token error surfaced inside the send
request and was classified `unknown` ("may have been delivered") although no request had been made. The Gmail session
now gets the token first (`client.ready()`), so it is `failed` / "Nothing was sent."

## Results recorded on the owner's Mac (2026-11-16, macOS 27.2 arm64)
- `pnpm verify` → exit 0, `Tests 349 passed`.
- `pnpm verify:packaged` → `35 passed`.
- Visual check (packaged app, seeded example.com profile, `screencapture`): reader with attachment chips, reply and
  new-message sheets, "Nothing was sent" state, Drafts sheet, dark reader.
- No Codex review (owner's decision, 2026-11-16).

## Owner check (changes real mail: only you can do it)
1. `pnpm package:mac`, open the app, press **New message**, send a short mail from a Gmail account to yourself.
   Expect "Sent from …" only after Gmail answers, and the message in Sent after the sync.
2. Reply to it from the reader (`R`): it should land in the same thread.
3. The same from your `faysl.shop` account (OpenInbox). This is the first live use of its draft/send calls.
4. Open a mail with an attachment and click its chip: the file appears in `Downloads/Harbor Mail`.
