// Account connection lifecycle. SQLite holds account rows with an opaque credential
// reference; tokens live only in the vault.
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import {
  authorizationUrl,
  exchangeCode,
  OAuthError,
  pkceChallenge,
  randomToken,
  refreshAccessToken,
  revokeToken,
  type Fetch,
  type OAuthEndpoints,
  type Tokens,
} from '../core/google/oauth'
import type { AccountSummary, ConnectError, ConnectResult } from '../shared/api'
import { startLoopback, type Loopback } from './auth/loopback'
import type { Vault } from './vault'

export interface AccountDeps {
  db: Database.Database
  vault: Vault
  fetch: Fetch
  endpoints: OAuthEndpoints
  clientId: string | undefined
  /** Desktop-client secret; required by Google's token endpoint, not confidential. */
  clientSecret?: string
  openBrowser(url: string): Promise<void>
  loopbackTimeoutMs?: number
  now?: () => number
}

export class AuthExpiredError extends Error {
  constructor() {
    super('Sign-in expired')
  }
}

interface Row {
  id: string
  email_address: string
  connection_status: 'connected' | 'auth_expired'
  credential_ref: string
}

const EXPIRY_SKEW_MS = 60_000
const PASSTHROUGH: ConnectError[] = ['cancelled', 'access_denied', 'timeout', 'network']

export class AccountService {
  private pending: Loopback | null = null
  private attempt = 0
  private readonly now: () => number

  constructor(private readonly d: AccountDeps) {
    this.now = d.now ?? Date.now
  }

  list(): AccountSummary[] {
    const rows = this.d.db
      .prepare('SELECT id, email_address, connection_status FROM email_accounts ORDER BY created_at')
      .all() as Row[]
    return rows.map((r) => ({ id: r.id, provider: 'gmail', email: r.email_address, status: r.connection_status }))
  }

  async connectGmail(): Promise<ConnectResult> {
    if (!this.d.clientId) return { ok: false, error: 'not_configured' }
    // Fail closed before any browser or network activity.
    if (!this.d.vault.available) return { ok: false, error: 'secure_storage_unavailable' }

    const mine = ++this.attempt
    this.pending?.close()
    const state = randomToken()
    const verifier = randomToken()
    let loopback: Loopback
    try {
      loopback = await startLoopback(state, this.d.loopbackTimeoutMs)
    } catch {
      return { ok: false, error: 'failed' }
    }
    // Superseded while the listener was starting: never open a browser for a cancelled attempt.
    if (mine !== this.attempt) {
      loopback.close()
      return { ok: false, error: 'cancelled' }
    }
    this.pending = loopback
    try {
      await this.d.openBrowser(
        authorizationUrl({
          endpoints: this.d.endpoints,
          clientId: this.d.clientId,
          redirectUri: loopback.redirectUri,
          state,
          codeChallenge: await pkceChallenge(verifier),
        }),
      )
      const code = await loopback.code
      const { tokens, identity } = await exchangeCode(
        this.d.fetch,
        this.d.endpoints,
        { clientId: this.d.clientId, clientSecret: this.d.clientSecret, code, codeVerifier: verifier, redirectUri: loopback.redirectUri },
        this.now(),
      )
      return { ok: true, account: this.save(identity.sub, identity.email, tokens) }
    } catch (e) {
      const code = e instanceof OAuthError ? e.code : ''
      if (PASSTHROUGH.includes(code as ConnectError)) return { ok: false, error: code as ConnectError }
      // OAuthError codes are sanitized ([a-z_] only), so they are safe to show for diagnosis.
      return code ? { ok: false, error: 'failed', detail: code } : { ok: false, error: 'failed' }
    } finally {
      loopback.close()
      if (this.pending === loopback) this.pending = null
    }
  }

  /** Reconnecting the same Google account updates its row instead of adding a duplicate. */
  private save(sub: string, email: string, tokens: Tokens): AccountSummary {
    const ts = new Date(this.now()).toISOString()
    const existing = this.d.db
      .prepare("SELECT id, credential_ref FROM email_accounts WHERE provider_type = 'gmail' AND provider_account_id = ?")
      .get(sub) as Pick<Row, 'id' | 'credential_ref'> | undefined
    const id = existing?.id ?? randomUUID()
    const ref = existing?.credential_ref ?? randomUUID()
    // Write the secret first: a crash between the two steps leaves an orphan file, never a row without a credential.
    this.d.vault.put(ref, JSON.stringify(tokens))
    this.d.db
      .prepare(
        `INSERT INTO email_accounts (id, provider_type, provider_account_id, email_address, connection_status, credential_ref, created_at, updated_at)
         VALUES (?, 'gmail', ?, ?, 'connected', ?, ?, ?)
         ON CONFLICT (provider_type, provider_account_id)
         DO UPDATE SET email_address = excluded.email_address, connection_status = 'connected', updated_at = excluded.updated_at`,
      )
      .run(id, sub, email, ref, ts, ts)
    return { id, provider: 'gmail', email, status: 'connected' }
  }

  private row(id: string): Row {
    const row = this.d.db
      .prepare('SELECT id, email_address, connection_status, credential_ref FROM email_accounts WHERE id = ?')
      .get(id) as Row | undefined
    if (!row) throw new Error('Unknown account')
    return row
  }

  private setStatus(id: string, status: Row['connection_status']): void {
    this.d.db
      .prepare('UPDATE email_accounts SET connection_status = ?, updated_at = ? WHERE id = ?')
      .run(status, new Date(this.now()).toISOString(), id)
  }

  /** Returns a valid access token, refreshing if needed. Revoked/expired grants mark the account auth_expired. */
  async accessToken(id: string): Promise<string> {
    const row = this.row(id)
    if (row.connection_status === 'auth_expired') throw new AuthExpiredError()
    const raw = this.d.vault.get(row.credential_ref)
    if (!raw) {
      this.setStatus(id, 'auth_expired')
      throw new AuthExpiredError()
    }
    const tokens = JSON.parse(raw) as Tokens
    if (tokens.expiresAt - EXPIRY_SKEW_MS > this.now()) return tokens.accessToken
    if (!this.d.clientId) throw new OAuthError('not_configured')
    try {
      const next = await refreshAccessToken(
        this.d.fetch,
        this.d.endpoints,
        { clientId: this.d.clientId, clientSecret: this.d.clientSecret, refreshToken: tokens.refreshToken },
        this.now(),
      )
      this.d.vault.put(row.credential_ref, JSON.stringify(next))
      return next.accessToken
    } catch (e) {
      if (e instanceof OAuthError && e.code === 'invalid_grant') {
        this.setStatus(id, 'auth_expired')
        throw new AuthExpiredError()
      }
      throw e
    }
  }

  /** Forgets the cached access token (e.g. after a 401) so the next accessToken() call refreshes. */
  invalidateAccessToken(id: string): void {
    const ref = this.row(id).credential_ref
    const raw = this.d.vault.get(ref)
    if (raw) this.d.vault.put(ref, JSON.stringify({ ...(JSON.parse(raw) as Tokens), expiresAt: 0 }))
  }

  /** Checks every connected account. Network failures leave the status unchanged (offline is not expired). */
  async check(): Promise<AccountSummary[]> {
    for (const a of this.list()) {
      if (a.status !== 'connected') continue
      await this.accessToken(a.id).catch(() => undefined)
    }
    return this.list()
  }

  /** Revokes at Google (best effort, e.g. offline), then deletes the credential and the account row. */
  async disconnect(id: string): Promise<void> {
    const row = this.row(id)
    const raw = this.d.vault.available ? this.d.vault.get(row.credential_ref) : null
    if (raw) {
      await revokeToken(this.d.fetch, this.d.endpoints, (JSON.parse(raw) as Tokens).refreshToken).catch(() => undefined)
    }
    this.d.vault.delete(row.credential_ref)
    this.d.db.prepare('DELETE FROM email_accounts WHERE id = ?').run(id)
  }
}
