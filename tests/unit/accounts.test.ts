import type Database from 'better-sqlite3'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Fetch } from '../../src/core/google/oauth'
import { AccountService, AuthExpiredError, type AccountDeps } from '../../src/main/accounts'
import { startLoopback } from '../../src/main/auth/loopback'
import { openDatabase } from '../../src/main/storage/db'
import { Vault, type Encryptor } from '../../src/main/vault'
import { SECRET_MARK, startFakeGoogle, type FakeGoogle } from './fake-google'

// Reversible but never plaintext on disk, so the leak checks below are meaningful.
const fakeEncryptor = (available = true): Encryptor => ({
  isAvailable: () => available,
  encrypt: (s) => Buffer.from(Buffer.from(s).toString('base64')).reverse(),
  decrypt: (b) => Buffer.from(Buffer.from(b).reverse().toString(), 'base64').toString(),
})

// The "system browser": follows Google's redirect to our loopback listener.
const browser = vi.fn(async (url: string) => {
  void fetch(url).catch(() => undefined)
})

let google: FakeGoogle
let dir: string
let db: Database.Database
let clock: number

function service(over: Partial<AccountDeps> = {}) {
  return new AccountService({
    db,
    vault: new Vault(join(dir, 'vault'), fakeEncryptor()),
    fetch: fetch as Fetch,
    endpoints: google.endpoints,
    clientId: 'test-client.apps.googleusercontent.com',
    clientSecret: 'test-client-secret',
    openBrowser: browser,
    loopbackTimeoutMs: 5_000,
    now: () => clock,
    ...over,
  })
}

beforeEach(async () => {
  google = await startFakeGoogle()
  dir = mkdtempSync(join(tmpdir(), 'mailpilot-acct-'))
  db = openDatabase(join(dir, 'mailpilot.db'))
  clock = Date.UTC(2026, 10, 14)
  browser.mockClear()
})

afterEach(async () => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
  await google.close()
})

describe('connectGmail', () => {
  it('connects through the loopback flow with state and a verified PKCE challenge', async () => {
    const res = await service().connectGmail()
    expect(res).toEqual({ ok: true, account: expect.objectContaining({ email: 'owner@example.com', status: 'connected' }) })

    const auth = google.authRequests[0]!
    expect(auth.get('code_challenge_method')).toBe('S256')
    expect(auth.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(auth.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth2\/callback$/)
    // The fake server only issues tokens if SHA-256(code_verifier) matches the challenge.
    expect(google.tokenRequests[0]!.get('code_verifier')).toBeTruthy()
    expect(google.tokenRequests[0]!.get('client_secret')).toBe('test-client-secret')
  })

  it('rejects a callback whose state does not match, without exchanging the code', async () => {
    google.mode = 'bad_state'
    expect(await service().connectGmail()).toEqual({ ok: false, error: 'failed', detail: 'state_mismatch' })
    expect(google.tokenRequests).toHaveLength(0)
    expect(service().list()).toEqual([])
  })

  it('fails when the PKCE verifier does not match the challenge the code was issued for', async () => {
    google.mode = 'wrong_challenge'
    expect(await service().connectGmail()).toEqual({ ok: false, error: 'failed', detail: 'invalid_grant' })
    expect(google.tokenRequests).toHaveLength(1)
    expect(service().list()).toEqual([])
  })

  it('reports a user denial', async () => {
    google.mode = 'deny'
    expect(await service().connectGmail()).toEqual({ ok: false, error: 'access_denied' })
  })

  it('times out when the browser never comes back', async () => {
    const res = await service({ openBrowser: async () => undefined, loopbackTimeoutMs: 50 }).connectGmail()
    expect(res).toEqual({ ok: false, error: 'timeout' })
  })

  it('a second connect cancels the pending one', async () => {
    const svc = service({ openBrowser: async () => undefined, loopbackTimeoutMs: 1_000 })
    const first = svc.connectGmail()
    await new Promise((r) => setTimeout(r, 20))
    const second = svc.connectGmail()
    expect(await first).toEqual({ ok: false, error: 'cancelled' })
    // Back-to-back starts: the earlier one must still be cancelled even if its listener was not up yet.
    const third = svc.connectGmail()
    const fourth = svc.connectGmail()
    expect(await second).toEqual({ ok: false, error: 'cancelled' })
    expect(await third).toEqual({ ok: false, error: 'cancelled' })
    const last = svc.connectGmail()
    expect(await fourth).toEqual({ ok: false, error: 'cancelled' })
    // Nothing is left listening when the test ends.
    expect(await last).toEqual({ ok: false, error: 'timeout' })
  })

  it('refuses to connect when secure storage is unavailable, before opening the browser', async () => {
    const svc = service({ vault: new Vault(join(dir, 'vault'), fakeEncryptor(false)) })
    expect(await svc.connectGmail()).toEqual({ ok: false, error: 'secure_storage_unavailable' })
    expect(browser).not.toHaveBeenCalled()
    expect(google.authRequests).toHaveLength(0)
  })

  it('without the client secret Google refuses the exchange, and the code is shown for diagnosis', async () => {
    expect(await service({ clientSecret: undefined }).connectGmail()).toEqual({ ok: false, error: 'failed', detail: 'invalid_request' })
    expect(service().list()).toEqual([])
  })

  it('rejects an ID token issued for another client', async () => {
    google.identity.aud = 'someone-else.apps.googleusercontent.com'
    expect(await service().connectGmail()).toEqual({ ok: false, error: 'failed', detail: 'bad_id_token' })
    expect(service().list()).toEqual([])
  })

  it('refuses when no client ID is configured', async () => {
    expect(await service({ clientId: undefined }).connectGmail()).toEqual({ ok: false, error: 'not_configured' })
    expect(browser).not.toHaveBeenCalled()
  })

  it('reconnecting the same Google account updates it instead of duplicating', async () => {
    const svc = service()
    await svc.connectGmail()
    google.identity.email = 'renamed@example.com'
    await svc.connectGmail()
    expect(svc.list()).toEqual([expect.objectContaining({ email: 'renamed@example.com', status: 'connected' })])
  })
})

describe('tokens', () => {
  async function connected() {
    const svc = service()
    const res = await svc.connectGmail()
    if (!res.ok) throw new Error(res.error)
    return { svc, id: res.account.id }
  }

  it('uses the stored access token until it nears expiry, then refreshes', async () => {
    const { svc, id } = await connected()
    const first = await svc.accessToken(id)
    expect(await svc.accessToken(id)).toBe(first)
    clock += 3600_000
    const refreshed = await svc.accessToken(id)
    expect(refreshed).not.toBe(first)
    expect(google.tokenRequests.at(-1)!.get('grant_type')).toBe('refresh_token')
  })

  it('a revoked refresh token marks the account auth_expired', async () => {
    const { svc, id } = await connected()
    google.revokeAll()
    clock += 3600_000
    await expect(svc.accessToken(id)).rejects.toBeInstanceOf(AuthExpiredError)
    expect(svc.list()[0]!.status).toBe('auth_expired')
    // No further network calls once expired.
    const calls = google.tokenRequests.length
    await expect(svc.accessToken(id)).rejects.toBeInstanceOf(AuthExpiredError)
    expect(google.tokenRequests).toHaveLength(calls)
  })

  it('check() marks revoked accounts but treats network failure as offline, not expired', async () => {
    const { id } = await connected()
    clock += 3600_000
    const offline = service({ fetch: () => Promise.reject(new Error('offline')) })
    expect((await offline.check())[0]!.status).toBe('connected')
    google.revokeAll()
    expect((await service().check()).find((a) => a.id === id)!.status).toBe('auth_expired')
  })

  it('disconnect revokes at Google, then removes the credential and the row', async () => {
    const { svc, id } = await connected()
    await svc.disconnect(id)
    expect([...google.revoked]).toEqual(google.refreshTokens)
    expect(svc.list()).toEqual([])
    expect(readdirSync(join(dir, 'vault'))).toEqual([])
  })

  it('disconnect still removes local data when Google is unreachable', async () => {
    const { id } = await connected()
    const offline = service({ fetch: () => Promise.reject(new Error('offline')) })
    await offline.disconnect(id)
    expect(offline.list()).toEqual([])
    expect(readdirSync(join(dir, 'vault'))).toEqual([])
  })
})

describe('no token leaks', () => {
  it('tokens never appear in the database files, the console, or the vault in plaintext', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m))
    const svc = service()
    const res = await svc.connectGmail()
    if (!res.ok) throw new Error(res.error)
    clock += 3600_000
    await svc.accessToken(res.account.id)
    google.mode = 'wrong_challenge'
    await svc.connectGmail()

    const logged = spies.flatMap((s) => s.mock.calls.flat().map(String)).join('\n')
    expect(logged).not.toContain(SECRET_MARK)
    spies.forEach((s) => s.mockRestore())

    // Read before checkpoint so the WAL still holds recent writes.
    for (const f of readdirSync(dir).filter((n) => n.startsWith('mailpilot.db'))) {
      expect(readFileSync(join(dir, f)).includes(SECRET_MARK), f).toBe(false)
    }
    const vaultFiles = readdirSync(join(dir, 'vault'))
    expect(vaultFiles).toHaveLength(1)
    expect(readFileSync(join(dir, 'vault', vaultFiles[0]!)).includes(SECRET_MARK)).toBe(false)
    const row = db.prepare('SELECT * FROM email_accounts').get() as Record<string, string>
    expect(JSON.stringify(row)).not.toContain(SECRET_MARK)
    expect(row.credential_ref).toBe(vaultFiles[0]!.replace('.bin', ''))
  })
})

describe('loopback', () => {
  it('ignores other paths and accepts only the callback', async () => {
    const lb = await startLoopback('s1', 2_000)
    const base = new URL(lb.redirectUri)
    expect((await fetch(new URL('/favicon.ico', base))).status).toBe(404)
    const page = await fetch(`${lb.redirectUri}?code=c1&state=s1`)
    expect(await page.text()).not.toContain('c1')
    expect(await lb.code).toBe('c1')
  })

  it('listens on 127.0.0.1 only', async () => {
    const lb = await startLoopback('s', 2_000)
    expect(new URL(lb.redirectUri).hostname).toBe('127.0.0.1')
    lb.close()
    await expect(lb.code).rejects.toMatchObject({ code: 'cancelled' })
  })
})
