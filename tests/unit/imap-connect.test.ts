import type Database from 'better-sqlite3'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Fetch } from '../../src/core/google/oauth'
import { AccountService, AuthExpiredError, type AccountDeps } from '../../src/main/accounts'
import type { ConnectResult, ImapSettings } from '../../src/shared/api'
import { openDatabase } from '../../src/main/storage/db'
import { Vault } from '../../src/main/vault'
import { FakeImap, TEST_CA } from './fake-imap'

const PASSWORD = 'abcd-efgh-ijkl-mnop'
let imap: FakeImap
let port: number
let dir: string
let db: Database.Database
const googleCalls: string[] = []

function service(over: Partial<AccountDeps> = {}) {
  return new AccountService({
    db,
    vault: new Vault(join(dir, 'vault'), {
      isAvailable: () => true,
      encrypt: (s) => Buffer.from(Buffer.from(s).toString('base64')).reverse(),
      decrypt: (b) => Buffer.from(Buffer.from(b).reverse().toString(), 'base64').toString(),
    }),
    fetch: (async (url: string) => {
      googleCalls.push(url)
      return { ok: true, status: 200, json: async () => ({}) }
    }) as unknown as Fetch,
    endpoints: { authUrl: 'https://g.example/a', tokenUrl: 'https://g.example/t', revokeUrl: 'https://g.example/r' },
    clientId: 'test-client',
    openBrowser: async () => undefined,
    imapTls: { ca: TEST_CA, servername: 'localhost' },
    ...over,
  })
}

beforeEach(async () => {
  imap = new FakeImap()
  imap.users = new Map([['owner@zoho.example', PASSWORD]])
  port = await imap.listen()
  dir = mkdtempSync(join(tmpdir(), 'mailpilot-imap-'))
  db = openDatabase(join(dir, 'mailpilot.db'))
  googleCalls.length = 0
})

afterEach(async () => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
  await imap.close()
})

const rows = () => db.prepare('SELECT * FROM email_accounts').all() as Record<string, string>[]

const settings = (over: Partial<ImapSettings> = {}): ImapSettings => ({
  email: 'owner@zoho.example',
  host: '127.0.0.1',
  port,
  username: '',
  password: PASSWORD,
  ...over,
})
const idOf = (r: ConnectResult) => (r.ok ? r.account.id : '')

describe('connectImap', () => {
  it('verifies the login over TLS, then saves the account; server, username and password are only in the encrypted vault', async () => {
    const res = await service().connectImap(settings())
    expect(res).toMatchObject({ ok: true, account: { provider: 'imap', email: 'owner@zoho.example', status: 'connected' } })
    expect(imap.commands).toContain('LOGIN')
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ provider_type: 'imap', provider_account_id: `owner@zoho.example@127.0.0.1:${port}` })
    const files = readdirSync(join(dir, 'vault'))
    expect(files).toHaveLength(1)
    for (const f of [join(dir, 'mailpilot.db'), join(dir, 'vault', files[0]!)]) {
      expect(readFileSync(f).includes(PASSWORD)).toBe(false)
    }
    expect(service().imapLogin(idOf(res))).toEqual({
      endpoint: { host: '127.0.0.1', port, tls: { ca: TEST_CA, servername: 'localhost' } },
      credential: { username: 'owner@zoho.example', password: PASSWORD },
    })
  })

  it('uses a separate username when given', async () => {
    imap.users = new Map([['owner', PASSWORD]])
    const res = await service().connectImap(settings({ username: 'owner' }))
    expect(service().imapLogin(idOf(res)).credential.username).toBe('owner')
  })

  it('a rejected password saves nothing and says auth_failed', async () => {
    expect(await service().connectImap(settings({ password: 'wrong' }))).toEqual({ ok: false, error: 'auth_failed' })
    expect(rows()).toHaveLength(0)
  })

  it('refuses a server whose certificate is not trusted (no fallback to plaintext or unverified TLS)', async () => {
    const res = await service({ imapTls: undefined }).connectImap(settings())
    expect(res).toEqual({ ok: false, error: 'failed', detail: 'tls' })
    expect(imap.commands).not.toContain('LOGIN')
    expect(rows()).toHaveLength(0)
  })

  it('an unreachable server is a network error', async () => {
    const srv = createServer()
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
    const closed = (srv.address() as { port: number }).port
    await new Promise((r) => srv.close(r))
    expect(await service().connectImap(settings({ port: closed }))).toEqual({ ok: false, error: 'network' })
  })

  it('fails closed without secure storage, before contacting the server', async () => {
    const s = service({ vault: new Vault(join(dir, 'vault'), { isAvailable: () => false, encrypt: () => Buffer.alloc(0), decrypt: () => '' }) })
    expect(await s.connectImap(settings())).toEqual({ ok: false, error: 'secure_storage_unavailable' })
    expect(imap.commands).toEqual([])
  })

  it('reconnecting the same login updates the row and its credential instead of adding one', async () => {
    const s = service()
    const first = await s.connectImap(settings())
    s.markAuthExpired(idOf(first))
    imap.users = new Map([['owner@zoho.example', 'new-pass-0000']])
    const again = await s.connectImap(settings({ password: 'new-pass-0000' }))
    expect(again).toMatchObject({ ok: true, account: { id: idOf(first), status: 'connected' } })
    expect(rows()).toHaveLength(1)
    expect(s.imapLogin(idOf(again)).credential.password).toBe('new-pass-0000')
  })
})

describe('IMAP accounts alongside Gmail code paths', () => {
  it('an expired account or a missing credential throws AuthExpiredError', async () => {
    const s = service()
    const id = idOf(await s.connectImap(settings()))
    s.markAuthExpired(id)
    expect(() => s.imapLogin(id)).toThrow(AuthExpiredError)
    expect(s.list()[0]!.status).toBe('auth_expired')
  })

  it('check() and disconnect() never send an IMAP login to Google', async () => {
    const s = service()
    const id = idOf(await s.connectImap(settings()))
    await s.check()
    await s.disconnect(id)
    expect(googleCalls).toEqual([])
    expect(rows()).toHaveLength(0)
    expect(readdirSync(join(dir, 'vault'))).toEqual([])
    await expect(s.accessToken(id)).rejects.toThrow()
  })
})
