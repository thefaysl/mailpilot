// Drafts and sending (P4b). One row per message in `outbox`:
//   draft → queued → sending → sent | failed | unknown
// "sent" is written only with the provider's id for the message. "failed" means the provider refused it (nothing went
// out; sending again is safe). "unknown" means the request may have reached the provider (dropped connection, server
// error, the app quit mid-send): it may have been delivered, so it is never shown as failed and never resent by itself.
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import sanitizeHtml from 'sanitize-html'
import { SendError, parseAddresses, type OutgoingMessage } from '../core/compose'
import { errorCode } from '../core/provider'
import type { AccountSummary, DraftInput, OutboxItem, OutboxState, ReplyMode, SendOutcome } from '../shared/api'
import { AuthExpiredError } from './accounts'
import { getMessage } from './mail-store'

interface Row {
  id: string
  account_id: string | null
  state: OutboxState
  to_text: string
  cc_text: string
  bcc_text: string
  subject: string
  body: string
  reply_to: string | null
  provider_message_id: string | null
  error: string | null
  updated_at: string
}

const toItem = (r: Row): OutboxItem => ({
  id: r.id,
  accountId: r.account_id,
  state: r.state,
  to: r.to_text,
  cc: r.cc_text,
  bcc: r.bcc_text,
  subject: r.subject,
  body: r.body,
  replyTo: r.reply_to,
  error: r.error,
  updatedAt: Date.parse(r.updated_at),
})

const EDITABLE: OutboxState[] = ['draft', 'failed', 'unknown']
const SENT_KEPT_DAYS = 30
const QUOTE_LIMIT = 200_000

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' }
/** Readable text from a (already sanitized) HTML body, for quoting in a reply. */
export function htmlToText(html: string): string {
  const withBreaks = html.replace(/<(br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/blockquote)\b[^>]*>/gi, '$&\n')
  return sanitizeHtml(withBreaks, { allowedTags: [], allowedAttributes: {} })
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ENTITIES[e]!)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const addressOf = (header: string) => /<([^<>]+)>\s*$/.exec(header)?.[1]?.trim() ?? header.trim()

export class OutboxService {
  /** Per-account chain: an account sends one message at a time, in the order Send was pressed. */
  private chains = new Map<string, Promise<unknown>>()

  constructor(
    private readonly db: Database.Database,
    private readonly accounts: { list(): AccountSummary[] },
    private readonly deliver: (accountId: string, message: OutgoingMessage) => Promise<{ id: string }>,
    /** Makes sure a message's body is cached (the reader's open), so a reply can quote it. */
    private readonly ensureBody: (accountId: string, messageId: string) => Promise<unknown> = async () => undefined,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Run once at startup. A message that was mid-send when the app quit may have gone out: it becomes "unknown".
   * One that was only waiting its turn was never handed to the provider: it becomes "failed" (safe to send again).
   */
  recover(): void {
    const at = this.now().toISOString()
    this.db.prepare(`UPDATE outbox SET state = 'unknown', error = 'interrupted', updated_at = ? WHERE state = 'sending'`).run(at)
    this.db.prepare(`UPDATE outbox SET state = 'failed', error = 'interrupted', updated_at = ? WHERE state = 'queued'`).run(at)
    const cutoff = new Date(this.now().getTime() - SENT_KEPT_DAYS * 86_400_000).toISOString()
    this.db.prepare(`DELETE FROM outbox WHERE state = 'sent' AND updated_at < ?`).run(cutoff)
  }

  private row(id: string): Row | undefined {
    return this.db.prepare('SELECT * FROM outbox WHERE id = ?').get(id) as Row | undefined
  }

  get(id: string): OutboxItem | null {
    const r = this.row(id)
    return r ? toItem(r) : null
  }

  /** Everything not yet confirmed sent, newest first. */
  list(): OutboxItem[] {
    return (this.db.prepare(`SELECT * FROM outbox WHERE state <> 'sent' ORDER BY updated_at DESC, id`).all() as Row[]).map(toItem)
  }

  /** Creates or updates a draft. A message that is queued, sending or sent can no longer be edited (null). */
  save(input: DraftInput): OutboxItem | null {
    const at = this.now().toISOString()
    const accountId = input.accountId !== null && this.accounts.list().some((a) => a.id === input.accountId) ? input.accountId : null
    const fields = { account: accountId, to: input.to, cc: input.cc, bcc: input.bcc, subject: input.subject, body: input.body, reply: input.replyTo, at }
    if (input.id === null) {
      const id = randomUUID()
      this.db
        .prepare(
          `INSERT INTO outbox (id, account_id, state, to_text, cc_text, bcc_text, subject, body, reply_to, created_at, updated_at)
           VALUES (@id, @account, 'draft', @to, @cc, @bcc, @subject, @body, @reply, @at, @at)`,
        )
        .run({ ...fields, id })
      return this.get(id)
    }
    const { changes } = this.db
      .prepare(
        `UPDATE outbox SET account_id = @account, to_text = @to, cc_text = @cc, bcc_text = @bcc, subject = @subject, body = @body,
           reply_to = @reply, updated_at = @at
         WHERE id = @id AND state IN ('draft', 'failed', 'unknown')`,
      )
      .run({ ...fields, id: input.id })
    return changes ? this.get(input.id) : null
  }

  /** Deletes a draft or a failed/unknown message. Refused (false) while it is queued or being sent. */
  delete(id: string): boolean {
    return this.db.prepare(`DELETE FROM outbox WHERE id = ? AND state NOT IN ('queued', 'sending')`).run(id).changes > 0
  }

  private set(id: string, state: OutboxState, extra: { error?: string | null; providerId?: string } = {}): void {
    this.db
      .prepare('UPDATE outbox SET state = ?, error = ?, provider_message_id = coalesce(?, provider_message_id), updated_at = ? WHERE id = ?')
      .run(state, extra.error ?? null, extra.providerId ?? null, this.now().toISOString(), id)
  }

  /**
   * Sends a saved message. Resolves when the provider answered (or could not be reached): the returned item's state
   * is `sent` only if the provider gave an id for it. Bad input is refused before anything is queued.
   */
  async send(id: string): Promise<SendOutcome> {
    const r = this.row(id)
    if (!r) return { ok: false, error: 'not_found' }
    if (!EDITABLE.includes(r.state)) return { ok: false, error: 'busy' }
    const account = this.accounts.list().find((a) => a.id === r.account_id)
    if (!account) return { ok: false, error: 'no_account' }
    const [to, cc, bcc] = [parseAddresses(r.to_text), parseAddresses(r.cc_text), parseAddresses(r.bcc_text)]
    if (!to || !cc || !bcc) return { ok: false, error: 'bad_recipients' }
    if (to.length + cc.length + bcc.length === 0) return { ok: false, error: 'no_recipients' }
    const message: OutgoingMessage = { to, cc, bcc, subject: r.subject, text: r.body, ...(r.reply_to && { replyTo: r.reply_to }) }

    // Queued before this function first awaits anything, so a second Send on the same message (a double click)
    // already finds it not editable above.
    this.set(id, 'queued')

    const run = (this.chains.get(account.id) ?? Promise.resolve()).then(async () => {
      this.set(id, 'sending') // on disk before the request leaves: a crash from here on reads as "unknown"
      try {
        const { id: providerId } = await this.deliver(account.id, message)
        if (!providerId) throw new SendError('bad_response', true)
        this.set(id, 'sent', { providerId })
      } catch (e) {
        if (e instanceof SendError) this.set(id, e.maybeSent ? 'unknown' : 'failed', { error: e.code })
        // The sign-in could not be refreshed, so no request was made.
        else if (e instanceof AuthExpiredError) this.set(id, 'failed', { error: 'unauthorized' })
        // Anything unexpected: we cannot prove it did not go out.
        else this.set(id, 'unknown', { error: errorCode(e) ?? 'error' })
      }
    })
    const settled = run.catch(() => undefined)
    this.chains.set(account.id, settled)
    void settled.then(() => {
      if (this.chains.get(account.id) === settled) this.chains.delete(account.id)
    })
    await settled
    const item = this.get(id)
    return item ? { ok: true, item } : { ok: false, error: 'not_found' }
  }

  /** A new draft answering or forwarding a cached message (not saved until the person types or sends). */
  async reply(accountId: string, messageId: string, mode: ReplyMode): Promise<DraftInput | null> {
    const account = this.accounts.list().find((a) => a.id === accountId)
    if (!account) return null
    await this.ensureBody(accountId, messageId)
    const m = getMessage(this.db, accountId, messageId)
    if (!m) return null
    const s = m.summary
    const mine = (h: string) => addressOf(h).toLowerCase() === account.email.toLowerCase()
    const original = (m.bodyText || (m.bodyHtml ? htmlToText(m.bodyHtml) : '')).slice(0, QUOTE_LIMIT)
    // Month as a word: "16 Nov 2026, 14:05" reads the same everywhere (the recipient's locale is unknown).
    const date = new Date(s.date).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
    const prefix = (p: string, re: RegExp) => (re.test(s.subject) ? s.subject : `${p}: ${s.subject}`)
    if (mode === 'forward') {
      const head = ['---------- Forwarded message ----------', `From: ${s.from}`, `Date: ${date}`, `Subject: ${s.subject}`, `To: ${s.to}`]
      return { id: null, accountId, to: '', cc: '', bcc: '', subject: prefix('Fwd', /^\s*fwd?:/i), body: `\n\n${head.join('\n')}\n\n${original}`, replyTo: null }
    }
    // Answering your own sent message goes to the people you wrote to.
    const to = mine(s.from) ? s.to : s.from
    const others = `${s.to}, ${s.cc}`
    const cc =
      mode === 'replyAll'
        ? (parseAddresses(others) ?? [])
            .filter((a) => a.address.toLowerCase() !== account.email.toLowerCase() && a.address.toLowerCase() !== addressOf(to).toLowerCase())
            .map((a) => (a.name ? `${a.name} <${a.address}>` : a.address))
            .join(', ')
        : ''
    const quoted = original
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n')
    return { id: null, accountId, to, cc, bcc: '', subject: prefix('Re', /^\s*re:/i), body: `\n\nOn ${date}, ${s.from} wrote:\n${quoted}`, replyTo: messageId }
  }
}
