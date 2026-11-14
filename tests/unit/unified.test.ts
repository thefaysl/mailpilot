import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { GmailClient } from '../../src/core/gmail/client'
import { syncGmail } from '../../src/core/gmail/sync'
import type { Fetch } from '../../src/core/google/oauth'
import type { AccountService } from '../../src/main/accounts'
import { MailService } from '../../src/main/mail'
import { applyLabels, gmailStore, queryMessages } from '../../src/main/mail-store'
import { openDatabase } from '../../src/main/storage/db'
import type { MessageQuery } from '../../src/shared/api'
import { FakeGmail, metadataFixtures } from './fake-gmail'

let db: Database.Database

function addAccount(): string {
  const id = randomUUID()
  db.prepare(`INSERT INTO email_accounts VALUES (?, 'gmail', ?, ?, 'connected', ?, '2026-11-14', '2026-11-14')`).run(
    id,
    randomUUID(),
    `${id.slice(0, 4)}@example.com`,
    randomUUID(),
  )
  return id
}

/** A mailbox whose messages arrive at the given clone numbers (clone n is dated base + n seconds). */
const mailbox = (...ns: number[]) => new FakeGmail(ns.map((n) => FakeGmail.clone(metadataFixtures[0]!, n)))
const sync = (g: FakeGmail, accountId: string) => syncGmail(new GmailClient(g.fetch, async () => g.token), gmailStore(db, accountId))
const q = (over: Partial<MessageQuery> = {}): MessageQuery => ({ accountId: null, labelId: 'INBOX', unreadOnly: false, starredOnly: false, ...over })

beforeEach(() => {
  db = openDatabase(':memory:')
})

describe('unified inbox (queryMessages with accountId null)', () => {
  it('merges every account newest first, and each row keeps its own account', async () => {
    const [a, b, c] = [addAccount(), addAccount(), addAccount()]
    await sync(mailbox(1, 4, 7), a)
    await sync(mailbox(2, 5, 8), b)
    await sync(mailbox(3, 6, 9), c)
    const rows = queryMessages(db, q())
    expect(rows.map((r) => r.date)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => 1_790_000_000_000 + n * 1000))
    expect(rows.map((r) => r.accountId)).toEqual([c, b, a, c, b, a, c, b, a])
  })

  it('the same Gmail message id in two accounts is two messages, one per account', async () => {
    const [a, b] = [addAccount(), addAccount()]
    await sync(new FakeGmail(), a)
    await sync(new FakeGmail(), b)
    const rows = queryMessages(db, q())
    expect(rows).toHaveLength(10)
    const one = rows.filter((r) => r.id === '18f0000000000001')
    expect(one.map((r) => r.accountId).sort()).toEqual([a, b].sort())
  })

  it('filters by account, unread and starred, alone and together', async () => {
    const [a, b] = [addAccount(), addAccount()]
    await sync(mailbox(1, 2, 3), a)
    await sync(mailbox(4, 5, 6), b)
    const id = (n: number) => (0x18f1000000000000n + BigInt(n)).toString(16)
    applyLabels(db, a, id(1), ['INBOX', 'STARRED']) // read + starred
    applyLabels(db, b, id(5), ['INBOX', 'UNREAD', 'STARRED']) // unread + starred
    applyLabels(db, b, id(6), ['INBOX']) // read
    expect(queryMessages(db, q({ accountId: a })).every((r) => r.accountId === a)).toBe(true)
    expect(queryMessages(db, q({ accountId: a }))).toHaveLength(3)
    expect(queryMessages(db, q({ starredOnly: true })).map((r) => r.id)).toEqual([id(5), id(1)])
    expect(queryMessages(db, q({ unreadOnly: true })).every((r) => r.unread)).toBe(true)
    expect(queryMessages(db, q({ unreadOnly: true })).map((r) => r.id)).not.toContain(id(6))
    expect(queryMessages(db, q({ unreadOnly: true, starredOnly: true })).map((r) => [r.accountId, r.id])).toEqual([[b, id(5)]])
    expect(queryMessages(db, q({ accountId: a, unreadOnly: true, starredOnly: true }))).toEqual([])
  })

  it('applies the Trash/Spam rule across accounts', async () => {
    const [a, b] = [addAccount(), addAccount()]
    await sync(mailbox(1), a)
    await sync(mailbox(2), b)
    applyLabels(db, b, (0x18f1000000000000n + 2n).toString(16), ['INBOX', 'TRASH'])
    expect(queryMessages(db, q()).map((r) => r.accountId)).toEqual([a])
    expect(queryMessages(db, q({ labelId: 'TRASH' })).map((r) => r.accountId)).toEqual([b])
  })

  it('a disconnected account leaves the unified inbox with its mail', async () => {
    const [a, b] = [addAccount(), addAccount()]
    await sync(mailbox(1), a)
    await sync(mailbox(2), b)
    db.prepare('DELETE FROM email_accounts WHERE id = ?').run(a)
    expect(queryMessages(db, q()).map((r) => r.accountId)).toEqual([b])
  })
})

describe('syncing many accounts', () => {
  it('each account syncs on its own: one failing account never stops the others', async () => {
    const ids = [addAccount(), addAccount(), addAccount()]
    const fakes = ids.map((_, i) => {
      const g = mailbox(i + 1)
      g.token = `token-${i}`
      return g
    })
    fakes[1]!.network = false // the middle account is unreachable
    const accounts = {
      list: () => ids.map((id) => ({ id, provider: 'gmail', email: `${id}@example.com`, status: 'connected' })),
      accessToken: async (id: string) => `token-${ids.indexOf(id)}`,
      invalidateAccessToken: () => undefined,
    } as unknown as AccountService
    // One fetch for the whole app: route each request to the fake that owns its token.
    const route: Fetch = (url, init) => fakes.find((g) => init.headers.authorization === `Bearer ${g.token}`)!.fetch(url, init)
    const statuses = await new MailService(db, accounts, route).syncAll()
    expect(statuses).toEqual([
      { accountId: ids[0], state: 'ok' },
      { accountId: ids[1], state: 'offline' },
      { accountId: ids[2], state: 'ok' },
    ])
    expect(queryMessages(db, q()).map((r) => r.accountId).sort()).toEqual([ids[0], ids[2]].sort())
  })
})
