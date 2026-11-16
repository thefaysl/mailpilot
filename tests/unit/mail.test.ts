import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Fetch } from '../../src/core/google/oauth'
import { AuthExpiredError, type AccountService } from '../../src/main/accounts'
import { MailService } from '../../src/main/mail'
import { getMessage } from '../../src/main/mail-store'
import { openDatabase } from '../../src/main/storage/db'
import { fullFixtures, FakeGmail } from './fake-gmail'

let db: Database.Database
let g: FakeGmail
let accountId: string
let status: 'connected' | 'auth_expired'
let invalidations: number
let tokenError: Error | null

// Stand-in for AccountService: the token comes from the fake, and refresh is simulated by invalidate().
const accounts = {
  list: () => [{ id: accountId, provider: 'gmail', email: 'owner@example.com', status }],
  accessToken: async () => {
    if (tokenError) throw tokenError
    return invalidations > 0 ? g.token : 'stale-token-from-cache'
  },
  invalidateAccessToken: () => void invalidations++,
} as unknown as AccountService

const service = (fetch: Fetch = g.fetch) => new MailService(db, accounts, fetch)

beforeEach(() => {
  db = openDatabase(':memory:')
  g = new FakeGmail()
  accountId = randomUUID()
  status = 'connected'
  invalidations = 1 // token valid by default
  tokenError = null
  db.prepare(
    `INSERT INTO email_accounts VALUES (?, 'gmail', 'sub', 'owner@example.com', 'connected', ?, '2026-11-14', '2026-11-14')`,
  ).run(accountId, randomUUID())
})

describe('MailService.syncAll', () => {
  it('syncs and reports ok', async () => {
    expect(await service().syncAll()).toEqual([{ accountId, state: 'ok' }])
    expect((db.prepare('SELECT count(*) AS n FROM email_messages').get() as { n: number }).n).toBe(5)
  })

  it('on 401 refreshes the token once and retries', async () => {
    invalidations = 0
    expect(await service().syncAll()).toEqual([{ accountId, state: 'ok' }])
    expect(invalidations).toBe(1)
  })

  it.each([
    ['offline', () => void (g.network = false)],
    ['rate_limited', () => void (g.failWith = () => ({ status: 429 }))],
    ['error', () => void (g.failWith = () => ({ status: 500 }))],
    ['auth_expired', () => void (tokenError = new AuthExpiredError())],
  ])('reports %s and keeps going', async (state, setup) => {
    setup()
    expect(await service().syncAll()).toEqual([{ accountId, state }])
  })

  it('does not call Gmail for an account whose sign-in already expired', async () => {
    status = 'auth_expired'
    expect(await service().syncAll()).toEqual([{ accountId, state: 'auth_expired' }])
    expect(g.calls).toEqual([])
  })

  it('concurrent sync requests for one account share a single run', async () => {
    const s = service()
    await Promise.all([s.syncAll(), s.syncAll()])
    expect(g.calls.filter((c) => c.startsWith('/profile'))).toHaveLength(1)
  })
})

describe('MailService.openMessage', () => {
  beforeEach(async () => {
    await service().syncAll()
    g.calls = []
  })

  it('fetches the full message once, stores the sanitized body, then serves from cache', async () => {
    const res = await service().openMessage(accountId, '18f0000000000001')
    expect(res).toMatchObject({ ok: true, accountEmail: 'owner@example.com', attachments: [] })
    expect(res.ok && res.bodyUrl).toBe(`mailpilot-message://${accountId}/18f0000000000001`)
    expect(getMessage(db, accountId, '18f0000000000001')!.bodyHtml).toMatch(/^<p>Body \d+<\/p>$/)
    await service().openMessage(accountId, '18f0000000000001')
    expect(g.calls.filter((c) => c.includes('format=full'))).toHaveLength(1)
  })

  it('lists attachments with the body; only listed ones can be downloaded', async () => {
    const withFiles = fullFixtures[3]! // recorded message with five attachments
    g.add(withFiles)
    await service().syncAll()
    const res = await service().openMessage(accountId, withFiles.id)
    expect(res.ok && res.attachments.map((a) => [a.id, a.filename])).toEqual([1, 2, 3, 4, 5].map((n) => [String(n), `attachment-${n}.png`]))
    const file = await service().attachment(accountId, withFiles.id, '1')
    expect(Buffer.from(file.data).toString()).toBe('png bytes 1')
    g.calls = []
    await expect(service().attachment(accountId, withFiles.id, '0.1')).rejects.toMatchObject({ code: 'not_found' }) // a body part, not an attachment
    await expect(service().attachment(accountId, '18f0000000000001', '1')).rejects.toMatchObject({ code: 'not_found' })
    expect(g.calls).toEqual([]) // refused locally: Gmail was not asked
  })

  it('a body cached before attachments were listed (only a count) is read once more', async () => {
    const withFiles = fullFixtures[3]!
    g.add(withFiles)
    await service().syncAll()
    db.prepare(`UPDATE email_messages SET body_html = '<p>old</p>', attachment_count = 5 WHERE provider_message_id = ?`).run(withFiles.id)
    g.calls = []
    const res = await service().openMessage(accountId, withFiles.id)
    expect(res.ok && res.attachments).toHaveLength(5)
    await service().openMessage(accountId, withFiles.id)
    expect(g.calls.filter((c) => c.includes('format=full'))).toHaveLength(1)
  })

  it('stores bodies sanitized, never raw', async () => {
    const m = g.messages.get('18f0000000000002')!
    const html = Buffer.from('<p>ok</p><script>alert(1)</script><img src="https://t.example/p.gif">').toString('base64url')
    const fetch: Fetch = async (url, init) => {
      const res = await g.fetch(url, init)
      if (!url.includes('format=full')) return res
      return { ...res, json: async () => ({ ...m, payload: { mimeType: 'text/html', body: { size: 1, data: html } } }) }
    }
    await service(fetch).openMessage(accountId, '18f0000000000002')
    expect(getMessage(db, accountId, '18f0000000000002')!.bodyHtml).toBe('<p>ok</p>')
  })

  it('reports not_found for unknown ids and other accounts, offline when the body cannot be fetched', async () => {
    expect(await service().openMessage(accountId, 'ffff')).toEqual({ ok: false, error: 'not_found' })
    expect(await service().openMessage(randomUUID(), '18f0000000000001')).toEqual({ ok: false, error: 'not_found' })
    g.network = false
    expect(await service().openMessage(accountId, '18f0000000000003')).toEqual({ ok: false, error: 'offline' })
  })
})
