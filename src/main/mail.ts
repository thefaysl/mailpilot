// Mail reading for connected accounts: sync, list, and open (body fetched + sanitized on first open).
import type Database from 'better-sqlite3'
import { GMAIL_API, GmailClient, GmailError } from '../core/gmail/client'
import { performAction } from '../core/gmail/actions'
import { extractBody } from '../core/gmail/parse'
import { syncGmail } from '../core/gmail/sync'
import { OAuthError, type Fetch } from '../core/google/oauth'
import type { ActionResult, MessageAction, OpenMessageResult, SyncState, SyncStatus } from '../shared/api'
import { AuthExpiredError, type AccountService } from './accounts'
import { applyLabels, deleteMessage, getMessage, gmailStore, saveBody } from './mail-store'
import { messageUrl } from './message-protocol'
import { sanitizeEmailHtml } from './sanitize'

export function syncStateOf(e: unknown): SyncState {
  if (e instanceof AuthExpiredError) return 'auth_expired'
  if ((e instanceof GmailError || e instanceof OAuthError) && e.code === 'network') return 'offline'
  if (e instanceof GmailError && e.code === 'rate_limited') return 'rate_limited'
  if (e instanceof GmailError && e.code === 'unauthorized') return 'auth_expired'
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
      if (!(e instanceof GmailError && e.code === 'unauthorized')) throw e
      this.accounts.invalidateAccessToken(accountId)
      return fn()
    }
  }

  private syncOne(accountId: string): Promise<SyncStatus> {
    const existing = this.running.get(accountId)
    if (existing) return existing // a sync for this account is already in flight; share it
    const run = this.withAuthRetry(accountId, () => syncGmail(this.client(accountId), gmailStore(this.db, accountId)))
      .then((): SyncStatus => ({ accountId, state: 'ok' }))
      .catch((e: unknown): SyncStatus => ({ accountId, state: syncStateOf(e) }))
      .finally(() => this.running.delete(accountId))
    this.running.set(accountId, run)
    return run
  }

  async syncAll(): Promise<SyncStatus[]> {
    return Promise.all(
      this.accounts
        .list()
        .map((a) => (a.status === 'auth_expired' ? Promise.resolve<SyncStatus>({ accountId: a.id, state: 'auth_expired' }) : this.syncOne(a.id))),
    )
  }

  async openMessage(accountId: string, messageId: string): Promise<OpenMessageResult> {
    const account = this.accounts.list().find((a) => a.id === accountId)
    const cached = account && getMessage(this.db, accountId, messageId)
    if (!account || !cached) return { ok: false, error: 'not_found' }
    let { bodyHtml, bodyText, attachmentCount } = cached
    if (bodyHtml === null && bodyText === null) {
      try {
        const body = extractBody(await this.withAuthRetry(accountId, () => this.client(accountId).full(messageId)))
        bodyHtml = body.html === null ? null : sanitizeEmailHtml(body.html).html
        bodyText = body.text
        attachmentCount = body.attachments.length
        saveBody(this.db, accountId, messageId, bodyHtml, bodyText ?? (bodyHtml === null ? '' : null), attachmentCount)
      } catch (e) {
        if (e instanceof GmailError && e.code === 'not_found') return { ok: false, error: 'not_found' }
        return { ok: false, error: syncStateOf(e) }
      }
    }
    return {
      ok: true,
      message: cached.summary,
      labels: cached.labels,
      accountEmail: account.email,
      bodyUrl: bodyHtml !== null || bodyText ? messageUrl(accountId, messageId) : null,
      attachmentCount: attachmentCount ?? 0,
    }
  }

  /**
   * Changes the message at Gmail first; the cache is updated only from Gmail's answer. Actions on the same message are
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
      const changed = await this.withAuthRetry(accountId, () => performAction(this.client(accountId), messageId, action))
      const now = applyLabels(this.db, accountId, messageId, changed.labelIds) && getMessage(this.db, accountId, messageId)
      // Gmail applied the change but the local copy vanished meanwhile (a sync removed it): nothing left to show.
      if (!now) return { ok: false, error: 'not_found' }
      return { ok: true, message: now.summary, labels: now.labels }
    } catch (e) {
      if (e instanceof GmailError && e.code === 'not_found') {
        deleteMessage(this.db, accountId, messageId) // gone at Gmail: drop the stale copy
        return { ok: false, error: 'not_found' }
      }
      if (e instanceof GmailError && e.code === 'insufficient_scope') return { ok: false, error: 'needs_permission' }
      return { ok: false, error: syncStateOf(e) }
    }
  }
}
