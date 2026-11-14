import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { GmailClient } from '../../src/core/gmail/client'
import type { Fetch } from '../../src/core/google/oauth'
import { AuthExpiredError, type AccountService } from '../../src/main/accounts'
import { MailService } from '../../src/main/mail'
import { getMessage, listMessages } from '../../src/main/mail-store'
import { openDatabase } from '../../src/main/storage/db'
import { visibleIn } from '../../src/shared/api'
import { FakeGmail } from './fake-gmail'

const ID = '18f0000000000002' // unread, in INBOX, not starred (recorded fixture)
let db: Database.Database
let g: FakeGmail
let accountId: string
let invalidations: number
let tokenError: Error | null
let listError: Error | null = null

const accounts = {
  list: () => {
    if (listError) {
      const e = listError
      listError = null // throws once
      throw e
    }
    return [{ id: accountId, provider: 'gmail', email: 'owner@example.com', status: 'connected' }]
  },
  accessToken: async () => {
    if (tokenError) throw tokenError
    return invalidations > 0 ? g.token : 'stale-token-from-cache'
  },
  invalidateAccessToken: () => void invalidations++,
} as unknown as AccountService

const service = (fetch: Fetch = g.fetch) => new MailService(db, accounts, fetch)
const cached = () => getMessage(db, accountId, ID)!

beforeEach(async () => {
  db = openDatabase(':memory:')
  g = new FakeGmail()
  accountId = randomUUID()
  invalidations = 1
  tokenError = null
  listError = null
  db.prepare(`INSERT INTO email_accounts VALUES (?, 'gmail', 'sub', 'owner@example.com', 'connected', ?, '2026-11-14', '2026-11-14')`).run(
    accountId,
    randomUUID(),
  )
  await service().syncAll()
})

describe('GmailClient writes', () => {
  const client = () => new GmailClient(g.fetch, async () => g.token)

  it('modify/trash/untrash are POSTs with a JSON body and return the labels after the change', async () => {
    expect(await client().modify(ID, ['STARRED'], ['UNREAD'])).toEqual({ id: ID, threadId: expect.any(String), labelIds: expect.arrayContaining(['STARRED', 'INBOX']) })
    expect(g.posts.at(-1)).toEqual({ path: `/messages/${ID}/modify`, body: { addLabelIds: ['STARRED'], removeLabelIds: ['UNREAD'] } })
    expect((await client().trash(ID)).labelIds).toContain('TRASH')
    expect((await client().untrash(ID)).labelIds).not.toContain('TRASH')
    expect(g.posts.map((p) => p.path)).toEqual([`/messages/${ID}/modify`, `/messages/${ID}/trash`, `/messages/${ID}/untrash`])
  })

  it('a read-only grant (recorded 403 insufficientPermissions) maps to insufficient_scope', async () => {
    g.canModify = false
    await expect(client().modify(ID, ['STARRED'], [])).rejects.toMatchObject({ code: 'insufficient_scope' })
  })
})

describe('MailService.act', () => {
  it.each([
    ['star', { starred: true }, 'STARRED', true],
    ['read', { unread: false }, 'UNREAD', false],
    ['archive', {}, 'INBOX', false],
    ['trash', {}, 'TRASH', true],
  ] as const)('%s: applies the labels Gmail returns', async (action, flags, label, member) => {
    const res = await service().act(accountId, ID, action)
    expect(res).toMatchObject({ ok: true, message: { id: ID, ...flags } })
    expect(res.ok && res.labels.includes(label)).toBe(member)
    expect(cached().labels.includes(label)).toBe(member)
    // Trash keeps INBOX as a label (Gmail keeps existing labels) but must still leave the Inbox view.
    expect(listMessages(db, accountId, 'INBOX').some((m) => m.id === ID)).toBe(action !== 'archive' && action !== 'trash')
    expect(listMessages(db, accountId, 'TRASH').some((m) => m.id === ID)).toBe(action === 'trash')
  })

  it.each([
    ['unstar', 'star', { starred: false }, 'STARRED', false],
    ['unread', 'read', { unread: true }, 'UNREAD', true],
    ['untrash', 'trash', {}, 'TRASH', false],
  ] as const)('%s (after %s): applies the labels Gmail returns', async (action, first, flags, label, member) => {
    await service().act(accountId, ID, first)
    const res = await service().act(accountId, ID, action)
    expect(res).toMatchObject({ ok: true, message: { id: ID, ...flags } })
    expect(res.ok && res.labels).toEqual(cached().labels)
    expect(cached().labels.includes(label)).toBe(member)
    expect(cached().summary).toMatchObject(flags)
    expect(listMessages(db, accountId, 'INBOX').some((m) => m.id === ID)).toBe(true)
  })

  it('two actions on one message are sent one after another, so the last answer is the newest state', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let first = true
    const slowFirst: Fetch = async (url, init) => {
      if (init.method === 'POST' && first) {
        first = false
        await gate // the first request is slow; without ordering, its stale answer would land last
      }
      return g.fetch(url, init)
    }
    const s = service(slowFirst)
    const star = s.act(accountId, ID, 'star')
    const unstar = s.act(accountId, ID, 'unstar')
    await new Promise((r) => setTimeout(r, 20))
    expect(g.posts).toHaveLength(0) // the second request waits for the first answer
    release()
    expect(await star).toMatchObject({ ok: true, message: { starred: true } })
    expect(await unstar).toMatchObject({ ok: true, message: { starred: false } })
    expect(g.posts.map((p) => p.body)).toEqual([{ addLabelIds: ['STARRED'], removeLabelIds: [] }, { addLabelIds: [], removeLabelIds: ['STARRED'] }])
    expect(cached().summary.starred).toBe(false)
  })

  it('a failed action does not block the next one on the same message', async () => {
    let n = 0
    g.failWith = (p) => (p.endsWith('/modify') && ++n === 1 ? { status: 500 } : null)
    const s = service()
    const failed = s.act(accountId, ID, 'star')
    const next = s.act(accountId, ID, 'star')
    expect(await failed).toEqual({ ok: false, error: 'error' })
    expect(await next).toMatchObject({ ok: true, message: { starred: true } })
  })

  it('an unexpected throw rejects that call only; the next action on the message still runs', async () => {
    const s = service()
    listError = new Error('db locked')
    const broken = s.act(accountId, ID, 'star')
    const next = s.act(accountId, ID, 'star') // queued behind the call that is about to throw
    await expect(broken).rejects.toThrow('db locked')
    expect(await next).toMatchObject({ ok: true, message: { starred: true } })
  })

  it('the cached copy vanishing while Gmail answers is reported as not_found, without throwing or re-creating it', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const slow: Fetch = async (url, init) => {
      if (init.method === 'POST') await gate
      return g.fetch(url, init)
    }
    const pending = service(slow).act(accountId, ID, 'star')
    await new Promise((r) => setTimeout(r, 20))
    db.prepare('DELETE FROM email_messages WHERE account_id = ? AND provider_message_id = ?').run(accountId, ID)
    release()
    expect(await pending).toEqual({ ok: false, error: 'not_found' })
    expect(getMessage(db, accountId, ID)).toBeUndefined()
    expect((db.prepare('SELECT count(*) AS n FROM message_folder_memberships WHERE provider_message_id = ?').get(ID) as { n: number }).n).toBe(0)
  })

  it('changes nothing locally while Gmail has not answered', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const slow: Fetch = async (url, init) => {
      if (init.method === 'POST') await gate
      return g.fetch(url, init)
    }
    const pending = service(slow).act(accountId, ID, 'star')
    await new Promise((r) => setTimeout(r, 20))
    expect(cached().summary.starred).toBe(false)
    expect(cached().labels).not.toContain('STARRED')
    release()
    expect(await pending).toMatchObject({ ok: true })
    expect(cached().summary.starred).toBe(true)
  })

  it.each([
    ['offline', () => void (g.network = false)],
    ['rate_limited', () => void (g.failWith = (p) => (p.endsWith('/modify') ? { status: 429 } : null))],
    ['error', () => void (g.failWith = (p) => (p.endsWith('/modify') ? { status: 500 } : null))],
    ['auth_expired', () => void (tokenError = new AuthExpiredError())],
  ])('%s: reports it and leaves the cached message as it was', async (state, setup) => {
    const before = cached()
    setup()
    expect(await service().act(accountId, ID, 'archive')).toEqual({ ok: false, error: state })
    expect(cached()).toEqual(before)
  })

  it('a read-only grant asks for permission and changes nothing', async () => {
    g.canModify = false
    const before = cached()
    expect(await service().act(accountId, ID, 'star')).toEqual({ ok: false, error: 'needs_permission' })
    expect(cached()).toEqual(before)
  })

  it('a message deleted at Gmail is reported and dropped from the cache', async () => {
    g.messages.delete(ID)
    expect(await service().act(accountId, ID, 'star')).toEqual({ ok: false, error: 'not_found' })
    expect(getMessage(db, accountId, ID)).toBeUndefined()
  })

  it('unknown account or message: not_found without calling Gmail', async () => {
    expect(await service().act(randomUUID(), ID, 'star')).toEqual({ ok: false, error: 'not_found' })
    expect(await service().act(accountId, 'ffff', 'star')).toEqual({ ok: false, error: 'not_found' })
    expect(g.posts).toEqual([])
  })

  it('on 401 refreshes the token once and retries', async () => {
    invalidations = 0
    expect(await service().act(accountId, ID, 'star')).toMatchObject({ ok: true })
    expect(invalidations).toBe(1)
    expect(g.posts).toHaveLength(1) // the 401 attempt is rejected before Gmail records it as a change
  })

  it('trash then restore returns the message to its labels; the next sync agrees with the cache', async () => {
    await service().act(accountId, ID, 'trash')
    expect(await service().act(accountId, ID, 'untrash')).toMatchObject({ ok: true })
    const after = cached().labels
    await service().syncAll()
    expect(cached().labels).toEqual(after)
    expect(after).toContain('INBOX')
  })
})

describe('visibleIn (mirrors the listMessages SQL rule)', () => {
  it.each([
    [['INBOX'], 'INBOX', true],
    [['INBOX', 'TRASH'], 'INBOX', false],
    [['INBOX', 'TRASH'], 'TRASH', true],
    [['Label_1', 'SPAM'], 'Label_1', false],
    [['SPAM'], 'SPAM', true],
    [['STARRED'], 'INBOX', false],
  ])('%j in %s → %s', (labels, labelId, visible) => {
    expect(visibleIn(labels, labelId)).toBe(visible)
  })
})
