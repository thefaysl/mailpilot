// Mail for every connected account through the provider contract (src/core/provider.ts): sync, open (body fetched
// and sanitized on first open) and actions. No provider-specific code paths beyond choosing the session.
import type Database from 'better-sqlite3'
import { GMAIL_API, GmailClient } from '../core/gmail/client'
import { gmailSession } from '../core/gmail/session'
import type { Fetch } from '../core/google/oauth'
import { openInboxSession } from '../core/openinbox/session'
import type { OutgoingMessage } from '../core/compose'
import { errorCode, type AttachmentData, type MailSession } from '../core/provider'
import type { AccountSummary, ActionResult, MessageAction, OpenMessageResult, SyncState, SyncStatus } from '../shared/api'
import { AuthExpiredError, type AccountService } from './accounts'
import { applyLabels, deleteMessage, getMessage, mailStore, saveBody } from './mail-store'
import { messageUrl } from './message-protocol'
import { sanitizeEmailHtml } from './sanitize'

/** The attachment asked for is not one the message is known to have. */
export class NotListedError extends Error {
  readonly code = 'not_found'
}

export function syncStateOf(e: unknown): SyncState {
  if (e instanceof AuthExpiredError) return 'auth_expired'
  const code = errorCode(e)
  if (code === 'network') return 'offline'
  if (code === 'rate_limited') return 'rate_limited'
  if (code === 'unauthorized') return 'auth_expired'
  return 'error'
}

export class MailService {
  private running = new Map<string, Promise<SyncStatus>>()
  /** Per-message action queue: one request at a time per message, so answers (and cache writes) arrive in order. */
  private acting = new Map<string, Promise<ActionResult>>()

  constructor(
    private readonly db: Database.Database,
    private readonly accounts: AccountService,
    private readonly fetch: Fetch,
    private readonly apiBase = GMAIL_API,
  ) {}

  private client(accountId: string) {
    return new GmailClient(this.fetch, () => this.accounts.accessToken(accountId), this.apiBase)
  }

  /** Runs `fn`; on a 401, drops the cached access token and retries once with a refreshed one. */
  private async withAuthRetry<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (e) {
      if (errorCode(e) !== 'unauthorized') throw e
      this.accounts.invalidateAccessToken(accountId)
      return fn()
    }
  }

  /**
   * OpenInbox mailboxes already owned by a connected login on the same server that was connected earlier: one login
   * syncs each mailbox, so a mailbox visible to two of your logins shows once. Ownership is the earlier login's cursor.
   */
  private claimedBefore(accountId: string): Set<string> {
    const originOf = (id: string) =>
      ((this.db.prepare('SELECT provider_account_id AS p FROM email_accounts WHERE id = ?').get(id) as { p: string } | undefined)?.p ?? '')
        .split(' at ')
        .pop()
    const logins = this.accounts.list().filter((a) => a.provider === 'openinbox')
    const origin = originOf(accountId)
    const claimed = new Set<string>()
    for (const a of logins.slice(0, logins.findIndex((a) => a.id === accountId))) {
      if (a.status !== 'connected' || originOf(a.id) !== origin) continue
      for (const k of Object.keys(JSON.parse(mailStore(this.db, a.id).cursor() ?? '{}') as object)) claimed.add(k)
    }
    return claimed
  }

  /** Runs `fn` with the account's provider session (the provider contract), with each provider's auth handling. */
  private async withSession<T>(accountId: string, fn: (s: MailSession) => Promise<T>): Promise<T> {
    const account = this.accounts.list().find((a) => a.id === accountId)
    if (account?.provider !== 'openinbox') return this.withAuthRetry(accountId, () => fn(gmailSession(this.client(accountId), account?.email)))
    const client = this.accounts.openInboxClient(accountId)
    try {
      return await fn(openInboxSession(client, { exclude: this.claimedBefore(accountId), email: account.email }))
    } catch (e) {
      // OpenInbox sessions cannot be refreshed without the password, which is never stored: sign in again.
      if (errorCode(e) === 'unauthorized') this.accounts.markAuthExpired(accountId)
      throw e
    } finally {
      // The server extends the session while it is used; keep the newest cookies (the account may be gone meanwhile).
      try {
        this.accounts.saveOpenInboxCookies(accountId, client.cookies)
      } catch {
        // disconnected while syncing: nothing to save
      }
    }
  }

  private syncOne(accountId: string): Promise<SyncStatus> {
    const existing = this.running.get(accountId)
    if (existing) return existing // a sync for this account is already in flight; share it
    const run = this.withSession(accountId, (s) => s.sync(mailStore(this.db, accountId)))
      .then((): SyncStatus => ({ accountId, state: 'ok' }))
      .catch((e: unknown): SyncStatus => ({ accountId, state: syncStateOf(e) }))
      .finally(() => this.running.delete(accountId))
    this.running.set(accountId, run)
    return run
  }

  /**
   * Gmail accounts sync in parallel. OpenInbox logins sync one after another in connection order, so the first login
   * that can see a shared mailbox owns it before the next one looks. One failing account never stops the others.
   */
  async syncAll(): Promise<SyncStatus[]> {
    const list = this.accounts.list()
    const one = (a: (typeof list)[number]) =>
      a.status === 'auth_expired' ? Promise.resolve<SyncStatus>({ accountId: a.id, state: 'auth_expired' }) : this.syncOne(a.id)
    const openInbox: SyncStatus[] = []
    const inOrder = (async () => {
      for (const a of list.filter((a) => a.provider === 'openinbox')) openInbox.push(await one(a))
    })()
    const [gmail] = await Promise.all([Promise.all(list.filter((a) => a.provider !== 'openinbox').map(one)), inOrder])
    const all = [...gmail, ...openInbox]
    return list.map((a) => all.find((s) => s.accountId === a.id)!)
  }

  async openMessage(accountId: string, messageId: string): Promise<OpenMessageResult> {
    const account = this.accounts.list().find((a) => a.id === accountId)
    const cached = account && getMessage(this.db, accountId, messageId)
    if (!account || !cached) return { ok: false, error: 'not_found' }
    let { bodyHtml, bodyText, attachments } = cached
    // A body cached before attachments were listed (schema v3) knows only how many it has: read it once more.
    const unlisted = (cached.attachmentCount ?? 0) > 0 && attachments.length === 0
    if ((bodyHtml === null && bodyText === null) || unlisted) {
      try {
        const body = await this.withSession(accountId, (s) => s.body(messageId))
        bodyHtml = body.html === null ? null : sanitizeEmailHtml(body.html).html
        bodyText = body.text
        attachments = body.attachments
        saveBody(this.db, accountId, messageId, bodyHtml, bodyText ?? (bodyHtml === null ? '' : null), attachments)
      } catch (e) {
        if (unlisted && (bodyHtml !== null || bodyText !== null)) return this.opened(account, cached, bodyHtml, bodyText) // show what is saved
        if (errorCode(e) === 'not_found') return { ok: false, error: 'not_found' }
        return { ok: false, error: syncStateOf(e) }
      }
    }
    return this.opened(account, { ...cached, attachments }, bodyHtml, bodyText)
  }

  private opened(
    account: AccountSummary,
    cached: NonNullable<ReturnType<typeof getMessage>>,
    bodyHtml: string | null,
    bodyText: string | null,
  ): OpenMessageResult {
    return {
      ok: true,
      message: cached.summary,
      labels: cached.labels,
      accountEmail: account.email,
      provider: account.provider,
      bodyUrl: bodyHtml !== null || bodyText ? messageUrl(account.id, cached.summary.id) : null,
      attachments: cached.attachments,
    }
  }

  /** Sends through the account's provider (the outbox decides what the outcome means). Rejects with a SendError. */
  send(accountId: string, message: OutgoingMessage): Promise<{ id: string }> {
    return this.withSession(accountId, (s) => s.send(message))
  }

  /** Downloads one attachment of a cached message; only ids listed for that message are accepted. */
  async attachment(accountId: string, messageId: string, attachmentId: string): Promise<AttachmentData> {
    if (!getMessage(this.db, accountId, messageId)?.attachments.some((a) => a.id === attachmentId)) throw new NotListedError()
    return this.withSession(accountId, (s) => s.attachment(messageId, attachmentId))
  }

  /**
   * Changes the message at the provider first; the cache is updated only from the provider's answer. Actions on the same message are
   * sent one after another (e.g. mark-read on open, then a quick Star), so the last answer is always the newest state.
   */
  act(accountId: string, messageId: string, action: MessageAction): Promise<ActionResult> {
    const key = `${accountId}/${messageId}`
    // A predecessor that threw unexpectedly must not block later actions; its caller already got the rejection.
    const prev = this.acting.get(key)?.catch(() => undefined) ?? Promise.resolve()
    const run = prev.then(() => this.actNow(accountId, messageId, action))
    this.acting.set(key, run)
    const done = () => {
      if (this.acting.get(key) === run) this.acting.delete(key)
    }
    run.then(done, done) // handles rejection too, so cleanup never creates an unhandled rejected promise
    return run
  }

  private async actNow(accountId: string, messageId: string, action: MessageAction): Promise<ActionResult> {
    if (!this.accounts.list().some((a) => a.id === accountId) || !getMessage(this.db, accountId, messageId)) {
      return { ok: false, error: 'not_found' }
    }
    try {
      const labels = await this.withSession(accountId, (s) => s.act(messageId, action))
      const now = applyLabels(this.db, accountId, messageId, labels) && getMessage(this.db, accountId, messageId)
      // The provider applied the change but the local copy vanished meanwhile (a sync removed it): nothing left to show.
      if (!now) return { ok: false, error: 'not_found' }
      return { ok: true, message: now.summary, labels: now.labels }
    } catch (e) {
      if (errorCode(e) === 'not_found') {
        deleteMessage(this.db, accountId, messageId) // gone at the provider: drop the stale copy
        return { ok: false, error: 'not_found' }
      }
      if (errorCode(e) === 'insufficient_scope') return { ok: false, error: 'needs_permission' }
      return { ok: false, error: syncStateOf(e) }
    }
  }
}
