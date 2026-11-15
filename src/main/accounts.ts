// Account connection lifecycle. SQLite holds account rows with an opaque credential
// reference; tokens live only in the vault.
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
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
import { OpenInboxClient, OpenInboxError, serverOrigin, type HttpFetch, type OpenInboxCookies } from '../core/openinbox/client'
import type { AccountSummary, ConnectError, ConnectResult, OpenInboxSettings, ProviderType } from '../shared/api'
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
  /** For OpenInbox: like `fetch`, but the response also exposes Set-Cookie headers. */
  httpFetch?: HttpFetch
  now?: () => number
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

/** What the vault keeps for an OpenInbox account: the server and its session cookies. Never the password. */
interface SavedOpenInbox {
  origin: string
  email: string
  cookies: OpenInboxCookies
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
   * Signs in to an OpenInbox server (the owner's domain mail). Only the session cookies are saved, encrypted in the
   * vault; the password is used for this one login and never stored. A 2FA account first answers `mfa_required`;
   * the form then asks for the code and calls again with it.
   */
  async connectOpenInbox(s: OpenInboxSettings): Promise<ConnectResult> {
    const origin = serverOrigin(s.server)
    if (!origin) return { ok: false, error: 'failed', detail: 'server_url' }
    if (!this.d.vault.available) return { ok: false, error: 'secure_storage_unavailable' }
    if (!this.d.httpFetch) return { ok: false, error: 'not_configured' }
    const client = new OpenInboxClient(origin, this.d.httpFetch)
    try {
      await client.login(s.email.trim(), s.password, s.code || undefined)
    } catch (e) {
      const code = e instanceof OpenInboxError ? e.code : 'failed'
      if (code === 'unauthorized') return { ok: false, error: 'auth_failed' }
      if (code === 'mfa_required' || code === 'password_change_required' || code === 'rate_limited' || code === 'unsupported_server' || code === 'network') {
        return { ok: false, error: code }
      }
      return { ok: false, error: 'failed', detail: code.replace(/[^a-z0-9_]/g, '') }
    }
    const email = s.email.trim()
    const saved: SavedOpenInbox = { origin, email, cookies: client.cookies }
    // The login is sent as typed (the server decides case rules); the account key is lowercased so a reconnect matches.
    return { ok: true, account: this.save('openinbox', `${email.toLowerCase()} at ${origin}`, email, JSON.stringify(saved)) }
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

  /**
   * An OpenInbox client carrying the account's saved session. Call `saveOpenInboxCookies` after using it, since the
   * server extends the session as it is used. A missing credential or an expired account throws AuthExpiredError.
   */
  openInboxClient(id: string): OpenInboxClient {
    const row = this.row(id)
    if (row.provider_type !== 'openinbox' || !this.d.httpFetch) throw new Error('Not an OpenInbox account')
    const raw = row.connection_status === 'connected' ? this.d.vault.get(row.credential_ref) : null
    if (!raw) {
      this.setStatus(id, 'auth_expired')
      throw new AuthExpiredError()
    }
    const s = JSON.parse(raw) as SavedOpenInbox
    return new OpenInboxClient(s.origin, this.d.httpFetch, s.cookies)
  }

  saveOpenInboxCookies(id: string, cookies: OpenInboxCookies): void {
    const row = this.row(id)
    const raw = this.d.vault.get(row.credential_ref)
    if (raw) this.d.vault.put(row.credential_ref, JSON.stringify({ ...(JSON.parse(raw) as SavedOpenInbox), cookies }))
  }

  /** The provider rejected the saved sign-in (e.g. the OpenInbox session ended). */
  markAuthExpired(id: string): void {
    this.setStatus(id, 'auth_expired')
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
      if (a.status !== 'connected' || a.provider !== 'gmail') continue // OpenInbox sessions are checked by sync
      await this.accessToken(a.id).catch(() => undefined)
    }
    return this.list()
  }

  /**
   * Signs out at the provider (best effort, e.g. offline): revokes the Google grant, or ends the OpenInbox session.
   * Then deletes the credential and the account row.
   */
  async disconnect(id: string): Promise<void> {
    const row = this.row(id)
    const raw = this.d.vault.available ? this.d.vault.get(row.credential_ref) : null
    if (raw && row.provider_type === 'gmail') {
      await revokeToken(this.d.fetch, this.d.endpoints, (JSON.parse(raw) as Tokens).refreshToken).catch(() => undefined)
    }
    if (raw && row.provider_type === 'openinbox' && this.d.httpFetch) {
      const s = JSON.parse(raw) as SavedOpenInbox
      await new OpenInboxClient(s.origin, this.d.httpFetch, s.cookies).post('/auth/logout', z.unknown()).catch(() => undefined)
    }
    this.d.vault.delete(row.credential_ref)
    this.d.db.prepare('DELETE FROM email_accounts WHERE id = ?').run(id)
  }
}
