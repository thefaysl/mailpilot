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
import type { AccountSummary, ConnectError, ConnectResult, ImapSettings, ProviderType } from '../shared/api'
import { startLoopback, type Loopback } from './auth/loopback'
import { imapErrorOf, verifyImapLogin, type ImapCredential, type ImapEndpoint } from './imap'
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
  /** Extra TLS options for IMAP; tests trust their fake server's certificate here. */
  imapTls?: ImapEndpoint['tls']
}

export class AuthExpiredError extends Error {
  constructor() {
    super('Sign-in expired')
  }
}

interface Row {
  id: string
  provider_type: ProviderType
  email_address: string
  connection_status: 'connected' | 'auth_expired'
  credential_ref: string
}

interface SavedImap extends ImapCredential {
  host: string
  port: number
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
      .prepare('SELECT id, provider_type, email_address, connection_status FROM email_accounts ORDER BY created_at')
      .all() as Row[]
    return rows.map((r) => ({ id: r.id, provider: r.provider_type, email: r.email_address, status: r.connection_status }))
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
      return { ok: true, account: this.save('gmail', identity.sub, identity.email, JSON.stringify(tokens)) }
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

  /**
   * Connects an IMAP account. The login is verified before anything is saved; server, username and password go
   * to the vault only, never to SQLite, logs or the renderer.
   */
  async connectImap(s: ImapSettings): Promise<ConnectResult> {
    if (!this.d.vault.available) return { ok: false, error: 'secure_storage_unavailable' }
    try {
      const saved: SavedImap = { host: s.host.toLowerCase(), port: s.port, username: s.username || s.email, password: s.password }
      await verifyImapLogin(this.endpoint(saved), saved)
      const id = `${saved.username.toLowerCase()}@${saved.host}:${saved.port}`
      return { ok: true, account: this.save('imap', id, s.email, JSON.stringify(saved)) }
    } catch (e) {
      const { code } = imapErrorOf(e)
      if (code === 'auth_failed' || code === 'network') return { ok: false, error: code }
      return { ok: false, error: 'failed', detail: code }
    }
  }

  /** Reconnecting the same account updates its row instead of adding a duplicate. */
  private save(provider: ProviderType, providerAccountId: string, email: string, secret: string): AccountSummary {
    const ts = new Date(this.now()).toISOString()
    const existing = this.d.db
      .prepare('SELECT id, credential_ref FROM email_accounts WHERE provider_type = ? AND provider_account_id = ?')
      .get(provider, providerAccountId) as Pick<Row, 'id' | 'credential_ref'> | undefined
    const id = existing?.id ?? randomUUID()
    const ref = existing?.credential_ref ?? randomUUID()
    // Write the secret first: a crash between the two steps leaves an orphan file, never a row without a credential.
    this.d.vault.put(ref, secret)
    this.d.db
      .prepare(
        `INSERT INTO email_accounts (id, provider_type, provider_account_id, email_address, connection_status, credential_ref, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'connected', ?, ?, ?)
         ON CONFLICT (provider_type, provider_account_id)
         DO UPDATE SET email_address = excluded.email_address, connection_status = 'connected', updated_at = excluded.updated_at`,
      )
      .run(id, provider, providerAccountId, email, ref, ts, ts)
    return { id, provider, email, status: 'connected' }
  }

  private row(id: string): Row {
    const row = this.d.db
      .prepare('SELECT id, provider_type, email_address, connection_status, credential_ref FROM email_accounts WHERE id = ?')
      .get(id) as Row | undefined
    if (!row) throw new Error('Unknown account')
    return row
  }

  private setStatus(id: string, status: Row['connection_status']): void {
    this.d.db
      .prepare('UPDATE email_accounts SET connection_status = ?, updated_at = ? WHERE id = ?')
      .run(status, new Date(this.now()).toISOString(), id)
  }

  private endpoint(s: SavedImap): ImapEndpoint {
    return { host: s.host, port: s.port, tls: this.d.imapTls }
  }

  /** IMAP: server and login. A missing credential or an expired account throws AuthExpiredError. */
  imapLogin(id: string): { endpoint: ImapEndpoint; credential: ImapCredential } {
    const row = this.row(id)
    if (row.provider_type !== 'imap') throw new Error('Not an IMAP account')
    const raw = row.connection_status === 'connected' ? this.d.vault.get(row.credential_ref) : null
    if (!raw) {
      this.setStatus(id, 'auth_expired')
      throw new AuthExpiredError()
    }
    const s = JSON.parse(raw) as SavedImap
    return { endpoint: this.endpoint(s), credential: { username: s.username, password: s.password } }
  }

  /** The provider rejected the saved login (e.g. the app-specific password was revoked). */
  markAuthExpired(id: string): void {
    this.setStatus(id, 'auth_expired')
  }

  /** Returns a valid access token, refreshing if needed. Revoked/expired grants mark the account auth_expired. */
  async accessToken(id: string): Promise<string> {
    const row = this.row(id)
    if (row.provider_type !== 'gmail') throw new Error('Not a Gmail account')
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
      if (a.status !== 'connected' || a.provider !== 'gmail') continue // IMAP logins are checked by sync
      await this.accessToken(a.id).catch(() => undefined)
    }
    return this.list()
  }

  /** Gmail: revokes at Google (best effort, e.g. offline), then deletes the credential and the account row. */
  async disconnect(id: string): Promise<void> {
    const row = this.row(id)
    const raw = row.provider_type === 'gmail' && this.d.vault.available ? this.d.vault.get(row.credential_ref) : null
    if (raw) {
      await revokeToken(this.d.fetch, this.d.endpoints, (JSON.parse(raw) as Tokens).refreshToken).catch(() => undefined)
    }
    this.d.vault.delete(row.credential_ref)
    this.d.db.prepare('DELETE FROM email_accounts WHERE id = ?').run(id)
  }
}
