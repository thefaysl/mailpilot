import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { GmailClient } from '../../src/core/gmail/client'
import { syncGmail } from '../../src/core/gmail/sync'
import { gmailStore, listLabels, listMessages } from '../../src/main/mail-store'
import { openDatabase } from '../../src/main/storage/db'
import { FakeGmail, metadataFixtures } from './fake-gmail'

let db: Database.Database

function addAccount(): string {
  const id = randomUUID()
  db.prepare(
    `INSERT INTO email_accounts VALUES (?, 'gmail', ?, 'owner@example.com', 'connected', ?, '2026-11-14', '2026-11-14')`,
  ).run(id, randomUUID(), randomUUID())
  return id
}

const count = (accountId: string) =>
  (db.prepare('SELECT count(*) AS n FROM email_messages WHERE account_id = ?').get(accountId) as { n: number }).n
const cursor = (accountId: string) => gmailStore(db, accountId).cursor()
const run = (g: FakeGmail, accountId: string, limit?: number) =>
  syncGmail(new GmailClient(g.fetch, async () => g.token), gmailStore(db, accountId), limit)

beforeEach(() => {
  db = openDatabase(':memory:')
})

describe('initial sync', () => {
  it('stores messages, labels and memberships, and records the cursor taken before download', async () => {
    const g = new FakeGmail()
    const a = addAccount()
    expect(await run(g, a)).toEqual({ kind: 'initial', upserted: 5, deleted: 0 })
    expect(count(a)).toBe(5)
    expect(cursor(a)).toBe('100270')
    expect(listMessages(db, a, 'INBOX').map((m) => m.id)).toEqual(['18f0000000000001', '18f0000000000002', '18f0000000000003', '18f0000000000004', '18f0000000000005'])
    expect(listLabels(db, a).slice(0, 2)).toEqual([{ id: 'INBOX', name: 'Inbox' }, { id: 'STARRED', name: 'Starred' }])
    expect(g.calls[0]).toMatch(/^\/profile/)
  })

  it('a change during the download is not lost: the cursor predates it, so the next sync applies it', async () => {
    const g = new FakeGmail()
    const a = addAccount()
    let changed = false
    g.failWith = (p) => {
      if (p.startsWith('/messages/18f') && !changed) {
        changed = true
        g.add(FakeGmail.clone(metadataFixtures[0]!, 7)) // arrives mid-download, after the message list was taken
        g.relabel('18f0000000000005', ['STARRED'], [])
      }
      return null
    }
    await run(g, a)
    expect(cursor(a)).toBe('100270')
    expect(count(a)).toBe(5)
    g.failWith = null
    expect(await run(g, a)).toMatchObject({ kind: 'incremental' })
    expect(count(a)).toBe(6)
    expect(listMessages(db, a, 'STARRED').map((m) => m.id)).toContain('18f0000000000005')
  })

  it('is bounded: only the newest N messages, across pages', async () => {
    const g = new FakeGmail(Array.from({ length: 700 }, (_, i) => FakeGmail.clone(metadataFixtures[0]!, i)))
    const a = addAccount()
    await run(g, a, 300)
    expect(count(a)).toBe(300)
    const newest = (db.prepare('SELECT max(received_at) AS t FROM email_messages').get() as { t: number }).t
    expect(newest).toBe(1_790_000_000_000 + 699 * 1000)
  })

  it('a failure part-way stores nothing; the retry stores each message exactly once', async () => {
    const g = new FakeGmail()
    const a = addAccount()
    let n = 0
    g.failWith = (p) => (p.startsWith('/messages/') && ++n === 3 ? { status: 429 } : null)
    await expect(run(g, a)).rejects.toMatchObject({ code: 'rate_limited' })
    expect(count(a)).toBe(0)
    expect(cursor(a)).toBeNull()
    g.failWith = null
    await run(g, a)
    await run(g, a)
    expect(count(a)).toBe(5)
  })
})

describe('incremental sync', () => {
  async function synced() {
    const g = new FakeGmail()
    const a = addAccount()
    await run(g, a)
    return { g, a }
  }

  it('restart with no changes is a no-op (no duplicates, cursor kept)', async () => {
    const { g, a } = await synced()
    expect(await run(g, a)).toEqual({ kind: 'incremental', upserted: 0, deleted: 0 })
    expect(count(a)).toBe(5)
    expect(cursor(a)).toBe('100270')
  })

  it('applies additions, label changes and deletions, and advances the cursor', async () => {
    const { g, a } = await synced()
    g.add(FakeGmail.clone(metadataFixtures[0]!, 1))
    g.relabel('18f0000000000002', ['STARRED'], ['UNREAD'])
    g.remove('18f0000000000003')
    g.relabel('18f0000000000005', [], ['INBOX']) // archived
    g.calls = []
    expect(await run(g, a)).toMatchObject({ kind: 'incremental', deleted: 1 })
    expect(g.calls.some((c) => c.startsWith('/messages/18f0000000000003'))).toBe(false) // deleted: not refetched
    expect(listMessages(db, a, 'INBOX').some((m) => m.id === '18f0000000000005')).toBe(false)
    expect(count(a)).toBe(5)
    const two = listMessages(db, a, 'INBOX').find((m) => m.id === '18f0000000000002')!
    expect(two).toMatchObject({ unread: false, starred: true })
    expect(listMessages(db, a, 'STARRED').map((m) => m.id)).toEqual(['18f0000000000002'])
    expect(listMessages(db, a, 'INBOX').some((m) => m.id === '18f0000000000003')).toBe(false)
    expect(cursor(a)).toBe(String(g.historyId))
  })

  it('a message changed then deleted before we fetch it is removed, not an error', async () => {
    const { g, a } = await synced()
    g.relabel('18f0000000000004', ['STARRED'], [])
    g.messages.delete('18f0000000000004') // gone without a history delete record yet
    await run(g, a)
    expect(listMessages(db, a, 'INBOX').some((m) => m.id === '18f0000000000004')).toBe(false)
  })

  it('a failure during incremental sync keeps the old data and cursor', async () => {
    const { g, a } = await synced()
    g.add(FakeGmail.clone(metadataFixtures[0]!, 2))
    g.failWith = (p) => (p.startsWith('/messages/') ? { status: 500 } : null)
    await expect(run(g, a)).rejects.toMatchObject({ code: 'http_500' })
    expect(count(a)).toBe(5)
    expect(cursor(a)).toBe('100270')
    g.failWith = null
    await run(g, a)
    expect(count(a)).toBe(6)
  })

  it('expired history triggers a controlled resync of this account only', async () => {
    const { g, a } = await synced()
    const other = addAccount()
    await run(new FakeGmail(), other)
    g.messages.delete('18f0000000000005') // vanished while history was unavailable
    g.minHistoryId = 999999
    expect(await run(g, a)).toEqual({ kind: 'resync', upserted: 4, deleted: 0 })
    expect(count(a)).toBe(4)
    expect(cursor(a)).toBe(String(g.historyId))
    expect(count(other)).toBe(5)
  })

  it('a resync that fails keeps the old cache and cursor', async () => {
    const { g, a } = await synced()
    g.minHistoryId = 999999
    g.failWith = (p) => (p.startsWith('/messages/') ? { status: 500 } : null)
    await expect(run(g, a)).rejects.toMatchObject({ code: 'http_500' })
    expect(count(a)).toBe(5)
    expect(cursor(a)).toBe('100270')
    expect((db.prepare('SELECT count(*) AS n FROM message_folder_memberships WHERE account_id = ?').get(a) as { n: number }).n).toBeGreaterThan(0)
  })
})

describe('account scoping', () => {
  it('the same Gmail message id in two accounts is two rows, and disconnect cascades only one', async () => {
    const a = addAccount()
    const b = addAccount()
    await run(new FakeGmail(), a)
    await run(new FakeGmail(), b)
    expect(count(a)).toBe(5)
    expect(count(b)).toBe(5)
    db.prepare('DELETE FROM email_accounts WHERE id = ?').run(a)
    expect(count(a)).toBe(0)
    expect((db.prepare('SELECT count(*) AS n FROM message_folder_memberships WHERE account_id = ?').get(a) as { n: number }).n).toBe(0)
    expect(count(b)).toBe(5)
  })
})
