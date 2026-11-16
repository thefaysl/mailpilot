// OpenInbox sending: a draft, then its send (shapes from the OpenInbox source: routes/compose.ts, services/send.ts).
import { beforeEach, describe, expect, it } from 'vitest'
import { SendError, type OutgoingMessage } from '../../src/core/compose'
import { OpenInboxClient } from '../../src/core/openinbox/client'
import { openInboxSession } from '../../src/core/openinbox/session'
import { FakeOpenInbox } from './fake-openinbox'

let oi: FakeOpenInbox
const mail: OutgoingMessage = { to: [{ name: 'Ann', address: 'ann@example.com' }], cc: [], bcc: [], subject: 'Hello', text: 'One <b>\n\nTwo & three' }
const session = async (email = 'person2@example.com') => {
  const c = new OpenInboxClient('https://mail.faysl.example', oi.fetch)
  await c.login('me@faysl.example', 'correct horse battery')
  return openInboxSession(c, { email })
}

beforeEach(() => {
  oi = new FakeOpenInbox()
})

describe('OpenInbox send', () => {
  it('saves a draft from the mailbox with the account address, then sends it; both requests carry the CSRF token', async () => {
    const s = await session()
    const box = oi.mailboxes.find((m) => m.address === 'person2@example.com')!
    await s.send(mail)
    const [draft] = [...oi.drafts.values()]
    expect(draft!.status).toBe('sent')
    expect(draft!.input).toEqual({
      mailboxId: box.id,
      from: 'person2@example.com',
      to: [{ name: 'Ann', address: 'ann@example.com' }],
      cc: [],
      bcc: [],
      subject: 'Hello',
      html: '<div>One &#60;b&#62;</div><div><br></div><div>Two &#38; three</div>', // the text, escaped: never markup
      text: 'One <b>\n\nTwo & three',
      replyToMessageId: null,
    })
    const posts = oi.requests.filter((r) => r.path.startsWith('/drafts'))
    expect(posts.map((r) => r.method)).toEqual(['POST', 'POST'])
    for (const r of posts) expect(r.headers['x-csrf-token']).toBeTruthy()
  })

  it('a reply goes from the mailbox the thread is in, answering its latest received message', async () => {
    const box = oi.mailboxes[0]!
    const thread = oi.addThread({}, box.id as number, 3)
    const s = await session('someone-else@example.com')
    await s.send({ ...mail, replyTo: String(thread) })
    const [draft] = [...oi.drafts.values()]
    expect(draft!.input).toMatchObject({ mailboxId: box.id, from: box.address, replyToMessageId: thread * 10 + 2 })
    expect(draft!.threadId).toBe(thread)
  })

  it('"failed" from the server (no mail provider took it) is a refusal; nothing went out', async () => {
    oi.sendStatus = 'failed'
    const s = await session()
    await expect(s.send(mail)).rejects.toSatisfy((e) => e instanceof SendError && !e.maybeSent && e.code === 'delivery_failed')
  })

  it.each(['sending', 'scheduled', 'something-new'])('an unexpected status %j is not a confirmed send and not a refusal', async (status) => {
    oi.sendStatus = status
    const s = await session()
    await expect(s.send(mail)).rejects.toSatisfy((e) => e instanceof SendError && e.maybeSent && e.code === 'bad_response')
  })

  it('offline before the draft exists is a refusal (nothing could have been sent)', async () => {
    const s = await session()
    oi.network = false
    await expect(s.send(mail)).rejects.toSatisfy((e) => e instanceof SendError && !e.maybeSent && e.code === 'network')
    expect(oi.drafts.size).toBe(0)
  })

  it('a send the server refuses removes the draft it just saved, so a retry leaves no copies', async () => {
    const s = await session()
    await expect(s.send({ ...mail, to: [] })).rejects.toSatisfy((e) => e instanceof SendError && !e.maybeSent && e.code === 'http_400')
    expect(oi.drafts.size).toBe(0)
    expect(oi.requests.at(-1)).toMatchObject({ method: 'DELETE' })
  })

  it('an attachment the server did not keep is not_found, and one of another thread cannot be fetched through this one', async () => {
    const [a, b] = [oi.addThread(), oi.addThread()]
    const lost = oi.addAttachment(a, 'lost.pdf', undefined, false)
    const other = oi.addAttachment(b, 'other.pdf')
    const s = await session()
    await expect(s.attachment(String(a), String(lost))).rejects.toMatchObject({ code: 'not_found' })
    await expect(s.attachment(String(a), String(other))).rejects.toMatchObject({ code: 'not_found' })
    expect(oi.requests.some((r) => r.path.startsWith('/attachments/'))).toBe(false)
  })
})
