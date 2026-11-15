import type Database from 'better-sqlite3'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Fetch } from '../../src/core/google/oauth'
import { OpenInboxClient } from '../../src/core/openinbox/client'
import { openInboxSession } from '../../src/core/openinbox/session'
import { AccountService } from '../../src/main/accounts'
import { MailService } from '../../src/main/mail'
import { getMessage, listMessages, queryMessages } from '../../src/main/mail-store'
import { openDatabase } from '../../src/main/storage/db'
import { Vault } from '../../src/main/vault'
import { FakeOpenInbox, RECORDED_MAILBOXES } from './fake-openinbox'

const PASSWORD = 'correct horse battery'
const MBX_A = RECORDED_MAILBOXES[0]!.id as number // owned by the first login in the sharing tests
const MBX_B = RECORDED_MAILBOXES[1]!.id as number
let oi: FakeOpenInbox
let dir: string
let db: Database.Database
let accounts: AccountService
let mail: MailService
const enc = {
  isAvailable: () => true,
  encrypt: (s: string) => Buffer.from(Buffer.from(s).toString('base64')).reverse(),
  decrypt: (b: Buffer) => Buffer.from(Buffer.from(b).reverse().toString(), 'base64').toString(),
}

async function connect(email = 'me@faysl.example') {
  const res = await accounts.connectOpenInbox({ server: 'mail.faysl.example', email, password: PASSWORD, code: '' })
  if (!res.ok) throw new Error(`connect failed: ${res.error}`)
  return res.account.id
}
const threadIds = (accountId: string) => listMessages(db, accountId, 'INBOX', 1000).map((m) => m.id)
const requests = (pathPrefix: string) => oi.requests.filter((r) => r.path.startsWith(pathPrefix)).length

beforeEach(() => {
  oi = new FakeOpenInbox()
  dir = mkdtempSync(join(tmpdir(), 'harbor-oisync-'))
  db = openDatabase(join(dir, 'mailpilot.db'))
  const vault = new Vault(join(dir, 'vault'), enc)
  accounts = new AccountService({
    db,
    vault,
    fetch: (async () => ({ ok: true, status: 200, json: async () => ({}) })) as unknown as Fetch,
    endpoints: { authUrl: 'https://g.example/a', tokenUrl: 'https://g.example/t', revokeUrl: 'https://g.example/r' },
    clientId: 'test-client',
    openBrowser: async () => undefined,
    httpFetch: oi.fetch,
  })
  mail = new MailService(db, accounts, (async () => ({ ok: false, status: 500, json: async () => ({}) })) as unknown as Fetch)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('OpenInbox sync through the app', () => {
  it('stores every thread across pages, each in the INBOX of its mailbox, newest first', async () => {
    const ids = Array.from({ length: 5 }, () => oi.addThread())
    const a = await connect()
    expect(await mail.syncAll()).toEqual([{ accountId: a, state: 'ok' }])
    expect(threadIds(a)).toEqual(ids.reverse().map(String))
    const one = getMessage(db, a, String(ids[0]))!.summary
    expect(one).toMatchObject({ unread: true, to: RECORDED_MAILBOXES[0]!.address })
  })

  it('stays inside the free-tier budget: an unchanged /sync means no thread lists are fetched', async () => {
    oi.addThread()
    await connect()
    await mail.syncAll()
    const lists = requests('/threads')
    await mail.syncAll()
    await mail.syncAll()
    expect(requests('/threads')).toBe(lists)
    expect(requests('/sync')).toBe(3)
  })

  it('a thread that got a newer message drops its cached body, which is read again on open', async () => {
    const id = oi.addThread()
    const a = await connect()
    await mail.syncAll()
    await mail.openMessage(a, String(id))
    expect(getMessage(db, a, String(id))!.bodyHtml).toContain(`Body ${id}.0`)
    const t = oi.threads.get(id)!
    t.messages.push({ ...t.messages[0]!, id: id * 10 + 1, html: '<p>a newer message</p>', text: 'a newer message', sentAt: 1_900_000_000_000 })
    oi.changeThread(id, { lastMessageAt: 1_900_000_000_000, messageCount: 2 })
    await mail.syncAll()
    expect(getMessage(db, a, String(id))!.bodyHtml).toBeNull()
    await mail.openMessage(a, String(id))
    expect(getMessage(db, a, String(id))!.bodyHtml).toContain('a newer message')
  })

  it('a removed thread leaves the cache; a changed API fails safely and keeps the old cache', async () => {
    const [keep, drop] = [oi.addThread(), oi.addThread()]
    const a = await connect()
    await mail.syncAll()
    oi.deleteThread(drop)
    await mail.syncAll()
    expect(threadIds(a)).toEqual([String(keep)])
    oi.addThread()
    oi.dropSummaryField = 'folder'
    expect(await mail.syncAll()).toEqual([{ accountId: a, state: 'error' }])
    expect(threadIds(a)).toEqual([String(keep)])
  })

  it.each([
    ['a mailbox counter missing from /sync', () => void (oi.omitState = RECORDED_MAILBOXES[0]!.id as number)],
    ['an unknown folder value', () => oi.changeThread([...oi.threads.keys()][0]!, { folder: 'outbox' })],
    ['a missing summary field', () => void (oi.dropSummaryField = 'starred')],
  ])('API change (%s): sync reports an error, keeps the old cache and cursor, and recovers once the API is back', async (_name, breakIt) => {
    const id = oi.addThread()
    const a = await connect()
    await mail.syncAll()
    const cursor = db.prepare('SELECT cursor FROM sync_states WHERE account_id = ?').get(a)
    oi.addThread()
    breakIt()
    expect(await mail.syncAll()).toEqual([{ accountId: a, state: 'error' }])
    expect(threadIds(a)).toEqual([String(id)])
    expect(db.prepare('SELECT cursor FROM sync_states WHERE account_id = ?').get(a)).toEqual(cursor)
    oi.omitState = null
    oi.dropSummaryField = null
    for (const t of oi.threads.values()) if (t.summary.folder === 'outbox') t.summary.folder = 'inbox'
    expect(await mail.syncAll()).toEqual([{ accountId: a, state: 'ok' }])
    expect(threadIds(a)).toHaveLength(2)
  })

  it('a mailbox visible to two of your logins is synced once, by the login connected first', async () => {
    oi.users.set('admin@faysl.example', { password: PASSWORD })
    oi.visible.set('admin@faysl.example', [MBX_A])
    oi.visible.set('me@faysl.example', [MBX_A, MBX_B])
    const shared = oi.addThread({}, MBX_A)
    const own = oi.addThread({}, MBX_B)
    const first = await connect('admin@faysl.example')
    const second = await connect('me@faysl.example')
    await mail.syncAll()
    expect(threadIds(first)).toEqual([String(shared)])
    expect(threadIds(second)).toEqual([String(own)])
    expect(queryMessages(db, { accountId: null, labelId: 'INBOX', unreadOnly: false, starredOnly: false }).filter((m) => m.id === String(shared))).toHaveLength(1)
    // Once the first login is gone, the second one picks the shared mailbox up.
    await accounts.disconnect(first)
    await mail.syncAll()
    expect(threadIds(second).sort()).toEqual([String(shared), String(own)].sort())
  })

  it('keeps the newest session cookies when the server rotates them, so the next sync still works', async () => {
    oi.addThread()
    const a = await connect()
    oi.rotateSessions = true
    expect(await mail.syncAll()).toEqual([{ accountId: a, state: 'ok' }])
    oi.addThread()
    expect(await mail.syncAll()).toEqual([{ accountId: a, state: 'ok' }])
    const saved = JSON.parse(enc.decrypt(readFileSync(join(dir, 'vault', readdirSync(join(dir, 'vault'))[0]!)))) as { cookies: { oi_session: string } }
    expect(oi.sessions.has(saved.cookies.oi_session)).toBe(true)
  })

  it('an ended session shows as sign-in expired (the password is not stored, so you sign in again)', async () => {
    oi.addThread()
    const a = await connect()
    await mail.syncAll()
    oi.sessions.clear()
    expect(await mail.syncAll()).toEqual([{ accountId: a, state: 'auth_expired' }])
    expect(accounts.list()[0]!.status).toBe('auth_expired')
  })

  it('actions go to OpenInbox with the CSRF header; the cache takes the thread state read back from the server', async () => {
    const id = oi.addThread()
    const a = await connect()
    await mail.syncAll()
    expect(await mail.act(a, String(id), 'star')).toMatchObject({ ok: true, message: { starred: true } })
    const post = oi.requests.find((r) => r.path === '/threads/actions')!
    expect(post.body).toEqual({ threadIds: [id], action: 'star' })
    expect(post.headers['x-csrf-token']).toBe(/oi_csrf=([^;]+)/.exec(post.headers.cookie!)![1])
    expect(await mail.act(a, String(id), 'untrash')).toMatchObject({ ok: true })
    expect(oi.requests.filter((r) => r.path === '/threads/actions').at(-1)!.body).toEqual({ threadIds: [id], action: 'inbox' })
  })

  it('opening a thread says it is OpenInbox mail', async () => {
    const id = oi.addThread()
    const a = await connect()
    await mail.syncAll()
    expect(await mail.openMessage(a, String(id))).toMatchObject({ ok: true, provider: 'openinbox', accountEmail: 'me@faysl.example' })
  })
})

describe('OpenInbox thread bodies', () => {
  async function session() {
    const c = new OpenInboxClient('https://mail.faysl.example', oi.fetch)
    await c.login('me@faysl.example', PASSWORD)
    return openInboxSession(c)
  }

  it('a multi-message thread becomes one document, each message under an escaped sender line', async () => {
    const id = oi.addThread({}, undefined, 3)
    oi.threads.get(id)!.messages[1]!.from = { name: 'Evil <script>alert(1)</script>', address: 'x@example.com' }
    const body = await (await session()).body(String(id))
    expect(body.html!.match(/<hr>/g)).toHaveLength(2)
    for (const i of [0, 1, 2]) expect(body.html).toContain(`Body ${id}.${i}`)
    expect(body.html).not.toContain('<script>')
    expect(body.html).toContain('&#60;script&#62;')
  })

  it('a deferred or truncated body is fetched in full', async () => {
    const id = oi.addThread()
    Object.assign(oi.threads.get(id)!.messages[0]!, { htmlDeferred: true })
    const body = await (await session()).body(String(id))
    expect(oi.requests.some((r) => r.path === `/messages/${id * 10}/body`)).toBe(true)
    expect(body.html).toContain(`Body ${id}.0`)
  })
})
