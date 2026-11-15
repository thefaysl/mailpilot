import type Database from 'better-sqlite3'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Fetch } from '../../src/core/google/oauth'
import { OpenInboxClient, serverOrigin, type HttpFetch } from '../../src/core/openinbox/client'
import { AccountService, AuthExpiredError, type AccountDeps } from '../../src/main/accounts'
import { openDatabase } from '../../src/main/storage/db'
import { Vault } from '../../src/main/vault'
import type { ConnectResult, OpenInboxSettings } from '../../src/shared/api'
import { FakeOpenInbox } from './fake-openinbox'

const PASSWORD = 'correct horse battery'
let oi: FakeOpenInbox
let dir: string
let db: Database.Database
const googleCalls: string[] = []
const enc = {
  isAvailable: () => true,
  encrypt: (s: string) => Buffer.from(Buffer.from(s).toString('base64')).reverse(),
  decrypt: (b: Buffer) => Buffer.from(Buffer.from(b).reverse().toString(), 'base64').toString(),
}

function service(over: Partial<AccountDeps> = {}) {
  return new AccountService({
    db,
    vault: new Vault(join(dir, 'vault'), enc),
    fetch: (async (url: string) => {
      googleCalls.push(url)
      return { ok: true, status: 200, json: async () => ({}) }
    }) as unknown as Fetch,
    endpoints: { authUrl: 'https://g.example/a', tokenUrl: 'https://g.example/t', revokeUrl: 'https://g.example/r' },
    clientId: 'test-client',
    openBrowser: async () => undefined,
    httpFetch: oi.fetch,
    ...over,
  })
}
const settings = (over: Partial<OpenInboxSettings> = {}): OpenInboxSettings => ({
  server: 'mail.faysl.example',
  email: 'me@faysl.example',
  password: PASSWORD,
  code: '',
  ...over,
})
const idOf = (r: ConnectResult) => (r.ok ? r.account.id : '')
const rows = () => db.prepare('SELECT * FROM email_accounts').all() as Record<string, string>[]
const vaultJson = () => JSON.parse(enc.decrypt(readFileSync(join(dir, 'vault', readdirSync(join(dir, 'vault'))[0]!)))) as Record<string, unknown>

beforeEach(() => {
  oi = new FakeOpenInbox()
  dir = mkdtempSync(join(tmpdir(), 'harbor-oi-'))
  db = openDatabase(join(dir, 'mailpilot.db'))
  googleCalls.length = 0
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('serverOrigin', () => {
  it.each([
    ['mail.faysl.shop', 'https://mail.faysl.shop'],
    ['https://mail.faysl.shop', 'https://mail.faysl.shop'],
    ['https://mail.faysl.shop/api/', 'https://mail.faysl.shop'],
    ['  MAIL.faysl.shop  ', 'https://mail.faysl.shop'],
  ])('%s → %s', (input, origin) => expect(serverOrigin(input)).toBe(origin))

  it.each(['http://mail.faysl.shop', 'https://user:pw@mail.faysl.shop', 'https://mail.faysl.shop/other', 'https://mail.faysl.shop/?x=1', 'not a url', 'javascript:alert(1)'])(
    'refuses %s',
    (input) => expect(serverOrigin(input)).toBeNull(),
  )
})

describe('connectOpenInbox', () => {
  it('signs in and keeps only the session cookies, encrypted; the password is stored nowhere', async () => {
    const res = await service().connectOpenInbox(settings())
    expect(res).toMatchObject({ ok: true, account: { provider: 'openinbox', email: 'me@faysl.example', status: 'connected' } })
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ provider_type: 'openinbox', provider_account_id: 'me@faysl.example at https://mail.faysl.example' })
    const saved = vaultJson()
    expect(saved).toMatchObject({ origin: 'https://mail.faysl.example', email: 'me@faysl.example', cookies: { oi_session: expect.any(String), oi_csrf: expect.any(String) } })
    expect(JSON.stringify(saved)).not.toContain(PASSWORD)
    const files = [join(dir, 'mailpilot.db'), join(dir, 'vault', readdirSync(join(dir, 'vault'))[0]!)]
    for (const f of files) expect(readFileSync(f).includes(PASSWORD)).toBe(false)
  })

  it('every POST carries the CSRF cookie and the matching x-csrf-token header, and no Origin header is ever sent', async () => {
    await service().connectOpenInbox(settings())
    const posts = oi.requests.filter((r) => r.method === 'POST')
    expect(posts.map((r) => r.path)).toEqual(['/auth/login'])
    for (const r of posts) {
      const csrf = /oi_csrf=([^;]+)/.exec(r.headers.cookie ?? '')?.[1]
      expect(csrf).toBeTruthy()
      expect(r.headers['x-csrf-token']).toBe(csrf)
    }
    for (const r of oi.requests) expect(Object.keys(r.headers).map((h) => h.toLowerCase())).not.toContain('origin')
  })

  it('never follows a redirect: a cross-origin 307 cannot receive the password or the session cookies', async () => {
    const elsewhere: { body?: string; cookie?: string }[] = []
    // A fetch that behaves like the real one: it follows redirects unless told redirect: 'manual'.
    const redirecting: HttpFetch = async (url, init) => {
      if (new URL(url).pathname === '/api/auth/login') {
        if (init.redirect !== 'manual') {
          elsewhere.push({ body: init.body, cookie: init.headers.cookie })
          return { ok: true, status: 200, headers: { getSetCookie: () => [] }, json: async () => ({ ok: true, mfaRequired: false, mustChangePassword: false }) }
        }
        return { ok: false, status: 307, headers: { getSetCookie: () => [] }, json: async () => null }
      }
      return oi.fetch(url, init)
    }
    expect(await service({ httpFetch: redirecting }).connectOpenInbox(settings())).toEqual({ ok: false, error: 'failed', detail: 'http_307' })
    expect(elsewhere).toEqual([])
    expect(rows()).toHaveLength(0)
    for (const r of oi.requests) expect(r.headers).not.toHaveProperty('origin')
  })

  it('a wrong password is auth_failed and saves nothing', async () => {
    expect(await service().connectOpenInbox(settings({ password: 'wrong' }))).toEqual({ ok: false, error: 'auth_failed' })
    expect(rows()).toHaveLength(0)
  })

  it('2FA: without a code it asks for one; with the right code it connects; a wrong code is not accepted', async () => {
    oi.users.get('me@faysl.example')!.totp = '123456'
    const s = service()
    expect(await s.connectOpenInbox(settings())).toEqual({ ok: false, error: 'mfa_required' })
    expect(rows()).toHaveLength(0)
    expect((await s.connectOpenInbox(settings({ code: '000000' }))).ok).toBe(false)
    expect(rows()).toHaveLength(0)
    expect(await s.connectOpenInbox(settings({ code: '123456' }))).toMatchObject({ ok: true })
  })

  it('a forced password change is reported and nothing is saved', async () => {
    oi.users.get('me@faysl.example')!.mustChangePassword = true
    expect(await service().connectOpenInbox(settings())).toEqual({ ok: false, error: 'password_change_required' })
    expect(rows()).toHaveLength(0)
  })

  it('too many attempts: rate_limited', async () => {
    oi.failedLogins = oi.maxFailedLogins
    expect(await service().connectOpenInbox(settings())).toEqual({ ok: false, error: 'rate_limited' })
  })

  it('refuses a server that is not a set-up OpenInbox 1.x before sending the password', async () => {
    oi.version = '2.0.0'
    expect(await service().connectOpenInbox(settings())).toEqual({ ok: false, error: 'unsupported_server' })
    oi.version = '1.4.2'
    oi.setupComplete = false
    expect(await service().connectOpenInbox(settings())).toEqual({ ok: false, error: 'unsupported_server' })
    expect(oi.requests.some((r) => r.path === '/auth/login')).toBe(false)
  })

  it('refuses a non-https server address without contacting anything', async () => {
    expect(await service().connectOpenInbox(settings({ server: 'http://mail.faysl.example' }))).toEqual({ ok: false, error: 'failed', detail: 'server_url' })
    expect(oi.requests).toEqual([])
  })

  it('an unreachable server is a network error', async () => {
    oi.network = false
    expect(await service().connectOpenInbox(settings())).toEqual({ ok: false, error: 'network' })
  })

  it('fails closed without secure storage, before contacting the server', async () => {
    const s = service({ vault: new Vault(join(dir, 'vault'), { isAvailable: () => false, encrypt: () => Buffer.alloc(0), decrypt: () => '' }) })
    expect(await s.connectOpenInbox(settings())).toEqual({ ok: false, error: 'secure_storage_unavailable' })
    expect(oi.requests).toEqual([])
  })

  it('reconnecting the same login updates the row and its session instead of adding one', async () => {
    const s = service()
    const first = await s.connectOpenInbox(settings())
    const before = vaultJson().cookies
    s.markAuthExpired(idOf(first))
    const again = await s.connectOpenInbox(settings({ email: ' me@faysl.example ' }))
    expect(again).toMatchObject({ ok: true, account: { id: idOf(first), status: 'connected' } })
    expect(rows()).toHaveLength(1)
    expect(vaultJson().cookies).not.toEqual(before)
  })
})

describe('OpenInbox session use', () => {
  it('a stale CSRF token is refreshed once and the request retried', async () => {
    const s = service()
    const id = idOf(await s.connectOpenInbox(settings()))
    oi.rotateCsrf()
    await expect(s.openInboxClient(id).post('/auth/logout', (await import('zod')).z.unknown())).resolves.toBeDefined()
    expect(oi.requests.filter((r) => r.path === '/auth/logout').length).toBe(2) // 403 csrf, then the retry
  })

  it('an expired account or missing credential throws AuthExpiredError', async () => {
    const s = service()
    const id = idOf(await s.connectOpenInbox(settings()))
    s.markAuthExpired(id)
    expect(() => s.openInboxClient(id)).toThrow(AuthExpiredError)
  })

  it('disconnect signs out at OpenInbox (session ended there), never calls Google, and removes row and vault entry', async () => {
    const s = service()
    const id = idOf(await s.connectOpenInbox(settings()))
    const session = vaultJson().cookies as { oi_session: string }
    expect(oi.sessions.has(session.oi_session)).toBe(true)
    await s.check()
    await s.disconnect(id)
    expect(oi.sessions.has(session.oi_session)).toBe(false)
    expect(googleCalls).toEqual([])
    expect(rows()).toHaveLength(0)
    expect(readdirSync(join(dir, 'vault'))).toEqual([])
  })

  it('cookies from a response go only into this client, and a cleared cookie is dropped', async () => {
    const c = new OpenInboxClient('https://mail.faysl.example', oi.fetch)
    await c.login('me@faysl.example', PASSWORD)
    expect(c.cookies.oi_session).toBeTruthy()
    await c.post('/auth/logout', (await import('zod')).z.unknown())
    expect(c.cookies.oi_session).toBeUndefined()
  })
})
