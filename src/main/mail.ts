// Mail reading for connected accounts: sync, list, and open (body fetched + sanitized on first open).
import type Database from 'better-sqlite3'
import { GMAIL_API, GmailClient, GmailError } from '../core/gmail/client'
import { extractBody } from '../core/gmail/parse'
import { syncGmail } from '../core/gmail/sync'
import { OAuthError, type Fetch } from '../core/google/oauth'
import type { OpenMessageResult, SyncState, SyncStatus } from '../shared/api'
import { AuthExpiredError, type AccountService } from './accounts'
import { getMessage, gmailStore, saveBody } from './mail-store'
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
        .filter((a) => a.provider === 'gmail') // ponytail: IMAP sync lands later in P3a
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
      accountEmail: account.email,
      bodyUrl: bodyHtml !== null || bodyText ? messageUrl(accountId, messageId) : null,
      attachmentCount: attachmentCount ?? 0,
    }
  }
}
