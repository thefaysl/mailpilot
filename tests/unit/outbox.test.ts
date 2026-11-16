// The outbox state machine (docs/PLAN.md P4b): draft → queued → sending → sent | failed | unknown.
// "sent" needs the provider's id; a dropped connection is "unknown", never "sent" and never "failed".
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { SendError, type OutgoingMessage } from '../../src/core/compose'
import { GmailClient } from '../../src/core/gmail/client'
import { gmailSession } from '../../src/core/gmail/session'
import { AuthExpiredError } from '../../src/main/accounts'
import { OutboxService, htmlToText } from '../../src/main/outbox'
import { saveBody } from '../../src/main/mail-store'
import { MIGRATIONS, migrate, openDatabase } from '../../src/main/storage/db'
import type { AccountSummary, DraftInput } from '../../src/shared/api'
import Sqlite from 'better-sqlite3'
import { FakeGmail } from './fake-gmail'

let db: Database.Database
let accountId: string
let list: AccountSummary[]
let calls: OutgoingMessage[]
/** What the provider does with the next send; replaced per test. */
let deliver: (m: OutgoingMessage) => Promise<{ id: string }>

const addAccount = (email = 'owner@example.com') => {
  const id = randomUUID()
  db.prepare(`INSERT INTO email_accounts VALUES (?, 'gmail', ?, ?, 'connected', ?, '2026-11-16', '2026-11-16')`).run(id, randomUUID(), email, randomUUID())
  list.push({ id, provider: 'gmail', email, status: 'connected' })
  return id
}
const outbox = () =>
  new OutboxService(db, { list: () => list }, (_a, m) => {
    calls.push(m)
    return deliver(m)
  })
const draft = (over: Partial<DraftInput> = {}): DraftInput => ({ id: null, accountId, to: 'a@example.com', cc: '', bcc: '', subject: 'Hello', body: 'Text', replyTo: null, ...over })
const stateOf = (id: string) => (db.prepare('SELECT state, provider_message_id AS pid, error FROM outbox WHERE id = ?').get(id) as { state: string; pid: string | null; error: string | null })
const deferred = <T>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)))
  return { promise, resolve, reject }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  db = openDatabase(':memory:')
  list = []
  calls = []
  accountId = addAccount()
  deliver = async () => ({ id: 'provider-1' })
})

describe('drafts', () => {
  it('are saved, updated in place and listed newest first', () => {
    const o = outbox()
    const a = o.save(draft({ subject: 'First' }))!
    const b = o.save(draft({ subject: 'Second' }))!
    expect(o.save({ ...draft(), id: a.id, subject: 'First, edited', to: 'not yet valid' })).toMatchObject({ id: a.id, subject: 'First, edited', state: 'draft', to: 'not yet valid' })
    expect(o.list().map((d) => d.id).sort()).toEqual([a.id, b.id].sort())
    expect(o.delete(b.id)).toBe(true)
    expect(o.list()).toHaveLength(1)
  })

  it('survive a later migration, and upgrading a v3 database keeps accounts and mail', () => {
    const old = new Sqlite(':memory:')
    old.pragma('foreign_keys = ON')
    migrate(old, MIGRATIONS.slice(0, 3))
    const id = randomUUID()
    old.prepare(`INSERT INTO email_accounts VALUES (?, 'gmail', 'sub', 'owner@example.com', 'connected', ?, '2026-11-14', '2026-11-14')`).run(id, randomUUID())
    old.prepare(`INSERT INTO email_messages VALUES (?, 'aa01', 'aa01', 'f', 't', '', 's', 'sn', 1, 0, 0, '<p>x</p>', NULL, 2)`).run(id)
    expect(migrate(old)).toBe(MIGRATIONS.length)
    expect(old.prepare('SELECT count(*) AS n FROM email_messages').get()).toEqual({ n: 1 })
    list = [{ id, provider: 'gmail', email: 'owner@example.com', status: 'connected' }]
    const o = new OutboxService(old, { list: () => list }, async () => ({ id: 'x' }))
    const saved = o.save({ ...draft(), accountId: id, subject: 'Kept' })!
    migrate(old, [...MIGRATIONS, { version: MIGRATIONS.length + 1, sql: 'ALTER TABLE outbox ADD COLUMN later TEXT' }])
    expect(o.get(saved.id)).toMatchObject({ subject: 'Kept', state: 'draft', body: 'Text' })
  })

  it('a draft outlives its account: disconnecting keeps the text and it cannot be sent until a From is chosen', async () => {
    const o = outbox()
    const d = o.save(draft())!
    db.prepare('DELETE FROM email_accounts WHERE id = ?').run(accountId)
    list = []
    expect(o.get(d.id)).toMatchObject({ accountId: null, body: 'Text' })
    expect(await o.send(d.id)).toEqual({ ok: false, error: 'no_account' })
    expect(calls).toHaveLength(0)
  })
})

describe('sending', () => {
  it('is "sending" until the provider answers, and "sent" only with the id it returned', async () => {
    const o = outbox()
    const d = o.save(draft())!
    const answer = deferred<{ id: string }>()
    deliver = () => answer.promise
    let outcome: unknown = null
    const sending = o.send(d.id).then((r) => (outcome = r))
    await tick()
    expect(stateOf(d.id)).toEqual({ state: 'sending', pid: null, error: null }) // on disk, before the answer
    expect(outcome).toBeNull() // the caller has been told nothing yet
    answer.resolve({ id: 'gmail-id-9' })
    await sending
    expect(outcome).toMatchObject({ ok: true, item: { state: 'sent' } })
    expect(stateOf(d.id)).toEqual({ state: 'sent', pid: 'gmail-id-9', error: null })
    expect(o.list()).toEqual([]) // no longer a draft
  })

  it('the database itself refuses "sent" without a provider id', () => {
    const d = outbox().save(draft())!
    expect(() => db.prepare(`UPDATE outbox SET state = 'sent' WHERE id = ?`).run(d.id)).toThrow(/CHECK/)
  })

  it('an answer without an id is not "sent"', async () => {
    const o = outbox()
    const d = o.save(draft())!
    deliver = async () => ({ id: '' })
    expect(await o.send(d.id)).toMatchObject({ ok: true, item: { state: 'unknown', error: 'bad_response' } })
  })

  it.each([
    ['a refusal (4xx)', new SendError('rate_limited', false), 'failed', 'rate_limited'],
    ['a connection dropped mid-send', new SendError('network', true), 'unknown', 'network'],
    ['a server error', new SendError('http_503', true), 'unknown', 'http_503'],
    ['a sign-in that could not be refreshed (no request made)', new AuthExpiredError(), 'failed', 'unauthorized'],
    ['an unexpected error', new Error('boom'), 'unknown', 'error'],
  ])('%s ends as %s', async (_name, error, state, code) => {
    const o = outbox()
    const d = o.save(draft())!
    deliver = async () => {
      throw error
    }
    expect(await o.send(d.id)).toMatchObject({ ok: true, item: { state, error: code } })
    expect(stateOf(d.id)).toMatchObject({ state, pid: null })
    expect(o.list().map((x) => x.id)).toEqual([d.id]) // still there to act on
  })

  it('a failed message can be sent again; an unknown one is only sent again when asked', async () => {
    const o = outbox()
    const d = o.save(draft())!
    deliver = async () => {
      throw new SendError('network', true)
    }
    await o.send(d.id)
    expect(calls).toHaveLength(1)
    await tick()
    expect(calls).toHaveLength(1) // nothing retries by itself
    deliver = async () => ({ id: 'second-try' })
    expect(await o.send(d.id)).toMatchObject({ ok: true, item: { state: 'sent' } })
    expect(calls).toHaveLength(2)
  })

  it('a second Send while the first is in flight is refused; the provider is asked once', async () => {
    const o = outbox()
    const d = o.save(draft())!
    const answer = deferred<{ id: string }>()
    deliver = () => answer.promise
    const first = o.send(d.id)
    await tick()
    expect(await o.send(d.id)).toEqual({ ok: false, error: 'busy' })
    expect(o.save({ ...draft(), id: d.id, subject: 'changed mid-send' })).toBeNull()
    expect(o.delete(d.id)).toBe(false)
    answer.resolve({ id: 'p1' })
    await first
    expect(calls).toHaveLength(1)
    expect(calls[0]!.subject).toBe('Hello')
  })

  it('one account sends one message at a time, in order; another account does not wait', async () => {
    const o = outbox()
    const other = addAccount('second@example.com')
    const [a, b, c] = [o.save(draft({ subject: 'A' }))!, o.save(draft({ subject: 'B' }))!, o.save(draft({ subject: 'C', accountId: other }))!]
    const gates = new Map<string, ReturnType<typeof deferred<{ id: string }>>>()
    deliver = (m) => {
      const g = deferred<{ id: string }>()
      gates.set(m.subject, g)
      return g.promise
    }
    const all = [o.send(a.id), o.send(b.id), o.send(c.id)]
    await tick()
    expect([stateOf(a.id).state, stateOf(b.id).state, stateOf(c.id).state]).toEqual(['sending', 'queued', 'sending'])
    gates.get('A')!.reject(new SendError('http_400', false)) // a failure does not block the next one
    await tick()
    expect(stateOf(b.id).state).toBe('sending')
    gates.get('B')!.resolve({ id: 'b1' })
    gates.get('C')!.resolve({ id: 'c1' })
    expect((await Promise.all(all)).map((r) => r.ok && r.item.state)).toEqual(['failed', 'sent', 'sent'])
  })

  it.each([
    ['an entry that is not an address', { to: 'a@example.com, nope' }, 'bad_recipients'],
    ['a header injection attempt', { cc: 'a@example.com\r\nBcc: thief@evil.example' }, 'bad_recipients'],
    ['no recipient at all', { to: ' ' }, 'no_recipients'],
  ])('%s is refused before anything is queued', async (_name, over, error) => {
    const o = outbox()
    const d = o.save(draft(over))!
    expect(await o.send(d.id)).toEqual({ ok: false, error })
    expect(stateOf(d.id).state).toBe('draft')
    expect(calls).toHaveLength(0)
  })

  it('Bcc-only is allowed, and recipients reach the provider parsed', async () => {
    const o = outbox()
    const d = o.save(draft({ to: '', bcc: 'Ann Lee <ann@example.com>', replyTo: 'abc123' }))!
    expect(await o.send(d.id)).toMatchObject({ ok: true, item: { state: 'sent' } })
    expect(calls[0]).toEqual({ to: [], cc: [], bcc: [{ name: 'Ann Lee', address: 'ann@example.com' }], subject: 'Hello', text: 'Text', replyTo: 'abc123' })
  })
})

describe('after a restart', () => {
  it('a message that was mid-send is "unknown" (it may have gone out); one still waiting is "failed"; neither is resent', async () => {
    const o = outbox()
    const [a, b] = [o.save(draft())!, o.save(draft())!]
    db.prepare(`UPDATE outbox SET state = 'sending' WHERE id = ?`).run(a.id)
    db.prepare(`UPDATE outbox SET state = 'queued' WHERE id = ?`).run(b.id)
    const restarted = outbox()
    restarted.recover()
    await tick()
    expect(stateOf(a.id)).toMatchObject({ state: 'unknown', error: 'interrupted' })
    expect(stateOf(b.id)).toMatchObject({ state: 'failed', error: 'interrupted' })
    expect(calls).toHaveLength(0)
  })

  it('old sent records are pruned; drafts never are', () => {
    const o = outbox()
    const d = o.save(draft())!
    const old = o.save(draft())!
    db.prepare(`UPDATE outbox SET state = 'sent', provider_message_id = 'p', updated_at = '2026-01-01T00:00:00.000Z' WHERE id = ?`).run(old.id)
    db.prepare(`UPDATE outbox SET updated_at = '2026-01-01T00:00:00.000Z' WHERE id = ?`).run(d.id)
    o.recover()
    expect(o.get(old.id)).toBeNull()
    expect(o.get(d.id)).not.toBeNull()
  })
})

describe('through the Gmail adapter', () => {
  const session = (g: FakeGmail) => gmailSession(new GmailClient(g.fetch, async () => g.token), 'owner@example.com')
  const viaGmail = (g: FakeGmail) => new OutboxService(db, { list: () => list }, (_a, m) => session(g).send(m))

  it('Gmail returns an id → sent, and Gmail has the message', async () => {
    const g = new FakeGmail()
    const o = viaGmail(g)
    const d = o.save(draft({ subject: 'Grüße', body: 'Hallo' }))!
    expect(await o.send(d.id)).toMatchObject({ ok: true, item: { state: 'sent' } })
    expect(stateOf(d.id).pid).toBe(g.sent[0]!.id)
    expect(g.sent[0]!.raw).toContain('From: owner@example.com')
  })

  it('the connection drops after Gmail took the message → unknown, never sent, never failed', async () => {
    const g = new FakeGmail()
    g.dropAfter = (p) => p === '/messages/send'
    const o = viaGmail(g)
    const d = o.save(draft())!
    expect(await o.send(d.id)).toMatchObject({ ok: true, item: { state: 'unknown', error: 'network' } })
    expect(g.sent).toHaveLength(1) // it really went out: saying "failed" would invite a duplicate
  })

  it('an expired sign-in (the token cannot be had) → failed, not unknown: no request was made', async () => {
    const g = new FakeGmail()
    const expired = gmailSession(new GmailClient(g.fetch, async () => Promise.reject(new AuthExpiredError())), 'owner@example.com')
    const o = new OutboxService(db, { list: () => list }, (_a, m) => expired.send(m))
    const d = o.save(draft())!
    expect(await o.send(d.id)).toMatchObject({ ok: true, item: { state: 'failed', error: 'unauthorized' } })
    expect(g.calls).toEqual([])
  })

  it('a read-only grant → failed with insufficient_scope, nothing sent', async () => {
    const g = new FakeGmail()
    g.canModify = false
    const o = viaGmail(g)
    const d = o.save(draft())!
    expect(await o.send(d.id)).toMatchObject({ ok: true, item: { state: 'failed', error: 'insufficient_scope' } })
    expect(g.sent).toHaveLength(0)
  })

  it('a reply threads onto the original and hostile References cannot add a header', async () => {
    const g = new FakeGmail()
    const parent = [...g.messages.values()][0]!
    const o = viaGmail(g)
    const d = o.save(draft({ replyTo: parent.id }))!
    await o.send(d.id)
    const { raw, threadId } = g.sent[0]!
    expect(threadId).toBe(parent.threadId)
    expect(raw).toContain(`In-Reply-To: <${parent.id}@mail.example>`)
    expect(raw).toContain(`References: <root@mail.example>\r\n <${parent.id}@mail.example>`)
    expect(raw.split('\r\n\r\n')[0]).not.toMatch(/^Bcc:/m) // the fake's References header tried to inject one
  })
})

describe('reply and forward drafts', () => {
  const seed = (from: string, to: string, cc = '') => {
    db.prepare(`INSERT INTO email_messages VALUES (?, 'aa01', 'aa01', ?, ?, ?, 'Plans', 'sn', ?, 0, 0, NULL, NULL, NULL)`).run(accountId, from, to, cc, Date.UTC(2026, 10, 14))
    saveBody(db, accountId, 'aa01', '<p>First line</p><p>A &amp; B &lt;ok&gt;<br>third</p>', null, [])
  }

  it('reply goes to the sender, quotes the text and remembers what it answers', async () => {
    seed('Ann Lee <ann@example.com>', 'owner@example.com')
    const r = (await outbox().reply(accountId, 'aa01', 'reply'))!
    expect(r).toMatchObject({ id: null, accountId, to: 'Ann Lee <ann@example.com>', cc: '', subject: 'Re: Plans', replyTo: 'aa01' })
    expect(r.body).toContain('Ann Lee <ann@example.com> wrote:\n> First line\n> A & B <ok>\n> third')
  })

  it('reply all adds the other recipients but not yourself or the sender twice', async () => {
    seed('Ann Lee <ann@example.com>', 'Owner <owner@example.com>, bob@example.com', 'Cy <cy@example.com>, ann@example.com')
    const r = (await outbox().reply(accountId, 'aa01', 'replyAll'))!
    expect(r.cc).toBe('bob@example.com, Cy <cy@example.com>')
  })

  it('answering your own sent message goes to the people you wrote to; Re: is not doubled', async () => {
    seed('owner@example.com', 'bob@example.com')
    db.prepare(`UPDATE email_messages SET subject = 'RE: Plans'`).run()
    expect(await outbox().reply(accountId, 'aa01', 'reply')).toMatchObject({ to: 'bob@example.com', subject: 'RE: Plans' })
  })

  it('forward has no recipients, a header block and no thread link', async () => {
    seed('Ann Lee <ann@example.com>', 'owner@example.com')
    const r = (await outbox().reply(accountId, 'aa01', 'forward'))!
    expect(r).toMatchObject({ to: '', subject: 'Fwd: Plans', replyTo: null })
    expect(r.body).toContain('---------- Forwarded message ----------\nFrom: Ann Lee <ann@example.com>')
    expect(r.body).toContain('First line')
  })

  it('htmlToText keeps line breaks and decodes entities without keeping tags', () => {
    expect(htmlToText('<div>one</div><div>two &amp; <b>three</b></div><script>x()</script>')).toBe('one\ntwo & three')
  })
})
