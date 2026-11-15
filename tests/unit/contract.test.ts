// The provider contract (src/core/provider.ts): one suite, run against every provider adapter. A provider passes when
// sync, bodies and actions behave the same from the app's point of view.
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { GmailClient } from '../../src/core/gmail/client'
import { gmailSession } from '../../src/core/gmail/session'
import { OpenInboxClient } from '../../src/core/openinbox/client'
import { openInboxSession } from '../../src/core/openinbox/session'
import { errorCode, type MailSession } from '../../src/core/provider'
import { applyLabels, getMessage, listMessages, mailStore } from '../../src/main/mail-store'
import { openDatabase } from '../../src/main/storage/db'
import { FakeGmail, metadataFixtures } from './fake-gmail'
import { FakeOpenInbox } from './fake-openinbox'

interface Harness {
  /** A fresh mailbox with at least two items; returns a session on it. */
  start(): Promise<MailSession>
  /** Adds one item on the provider side (as new mail would arrive); returns its id. */
  add(): string
  /** Removes an item on the provider side. */
  remove(id: string): void
  /** An id the provider has never had. */
  missing: string
  /** Makes every request fail at the network level, or as an expired sign-in. */
  offline(): void
  signOut(): void
}

const harnesses: [string, () => Harness][] = [
  [
    'Gmail',
    () => {
      const g = new FakeGmail()
      let n = 50
      return {
        start: async () => {
          const token = g.token // the token this session signed in with; signOut() makes the server reject it
          return gmailSession(new GmailClient(g.fetch, async () => token))
        },
        add: () => {
          const m = FakeGmail.clone(metadataFixtures[0]!, n++)
          g.add(m)
          return m.id
        },
        remove: (id) => g.remove(id),
        missing: 'ffffffffffffffff',
        offline: () => void (g.network = false),
        signOut: () => void (g.token = 'revoked'),
      }
    },
  ],
  [
    'OpenInbox',
    () => {
      const oi = new FakeOpenInbox()
      oi.addThread()
      oi.addThread()
      oi.addThread({}, undefined, 3) // a three-message thread
      return {
        start: async () => {
          const c = new OpenInboxClient('https://mail.faysl.example', oi.fetch)
          await c.login('me@faysl.example', 'correct horse battery')
          return openInboxSession(c)
        },
        add: () => String(oi.addThread()),
        remove: (id) => oi.deleteThread(Number(id)),
        missing: '999999999',
        offline: () => void (oi.network = false),
        signOut: () => oi.sessions.clear(),
      }
    },
  ],
]

let db: Database.Database
let accountId: string
const ids = () => listMessages(db, accountId, 'INBOX', 1000).map((m) => m.id)

beforeEach(() => {
  db = openDatabase(':memory:')
  accountId = randomUUID()
  db.prepare(`INSERT INTO email_accounts VALUES (?, 'gmail', 'sub', 'owner@example.com', 'connected', ?, '2026-11-15', '2026-11-15')`).run(
    accountId,
    randomUUID(),
  )
})

describe.each(harnesses)('provider contract: %s', (_name, make) => {
  it('first sync stores the inbox; syncing again with no changes changes nothing', async () => {
    const h = make()
    const s = await h.start()
    expect((await s.sync(mailStore(db, accountId))).kind).toBe('initial')
    const first = ids()
    expect(first.length).toBeGreaterThanOrEqual(2)
    for (const id of first) expect(getMessage(db, accountId, id)!.summary).toMatchObject({ subject: expect.any(String), date: expect.any(Number) })
    expect(await s.sync(mailStore(db, accountId))).toMatchObject({ kind: 'incremental', upserted: 0, deleted: 0 })
    expect(ids()).toEqual(first)
  })

  it('new mail arrives and removed mail disappears on the next sync', async () => {
    const h = make()
    const s = await h.start()
    await s.sync(mailStore(db, accountId))
    const added = h.add()
    const gone = ids()[0]!
    h.remove(gone)
    await s.sync(mailStore(db, accountId))
    expect(ids()).toContain(added)
    expect(ids()).not.toContain(gone)
  })

  it.each([
    ['star', 'STARRED', true],
    ['read', 'UNREAD', false],
    ['archive', 'INBOX', false],
    ['trash', 'TRASH', true],
  ] as const)('%s: the provider reports the changed labels', async (action, label, present) => {
    const h = make()
    const s = await h.start()
    await s.sync(mailStore(db, accountId))
    const id = ids()[0]!
    const labels = await s.act(id, action)
    expect(labels.includes(label)).toBe(present)
    applyLabels(db, accountId, id, labels)
    expect(ids().includes(id)).toBe(action !== 'archive' && action !== 'trash')
  })

  it('opposite actions undo each other (unstar, unread, untrash)', async () => {
    const h = make()
    const s = await h.start()
    await s.sync(mailStore(db, accountId))
    const id = ids()[0]!
    await s.act(id, 'star')
    expect(await s.act(id, 'unstar')).not.toContain('STARRED')
    await s.act(id, 'read')
    expect(await s.act(id, 'unread')).toContain('UNREAD')
    await s.act(id, 'trash')
    const back = await s.act(id, 'untrash')
    expect(back).not.toContain('TRASH')
    expect(back).toContain('INBOX')
  })

  it('a body comes back as html or text, with an attachment count', async () => {
    const h = make()
    const s = await h.start()
    await s.sync(mailStore(db, accountId))
    const body = await s.body(ids()[0]!)
    expect(body.html !== null || body.text !== null).toBe(true)
    expect(body.attachmentCount).toBeGreaterThanOrEqual(0)
  })

  it('errors use the shared codes: not_found, network, unauthorized', async () => {
    const h = make()
    const s = await h.start()
    await s.sync(mailStore(db, accountId))
    await expect(s.body(h.missing)).rejects.toSatisfy((e) => errorCode(e) === 'not_found')
    await expect(s.act(h.missing, 'star')).rejects.toSatisfy((e) => errorCode(e) === 'not_found')
    h.signOut()
    await expect(s.sync(mailStore(db, accountId))).rejects.toSatisfy((e) => errorCode(e) === 'unauthorized')
    h.offline()
    await expect(s.sync(mailStore(db, accountId))).rejects.toSatisfy((e) => errorCode(e) === 'network')
  })
})
