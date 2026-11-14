import { describe, expect, it } from 'vitest'
import { GmailClient, GmailError, Message } from '../../src/core/gmail/client'
import { extractBody, toRecord } from '../../src/core/gmail/parse'
import { FakeGmail, fixture, fullFixtures, metadataFixtures } from './fake-gmail'

const client = (g: FakeGmail) => new GmailClient(g.fetch, async () => g.token)

describe('recorded fixtures', () => {
  it('every recorded message (metadata and full) parses with the app schema', () => {
    for (const m of [...metadataFixtures, ...fullFixtures]) expect(Message.safeParse(m).success).toBe(true)
  })

  it('maps metadata to a record: headers, labels, flags, receive time', () => {
    expect(toRecord(metadataFixtures[0]!)).toEqual({
      id: '18f0000000000001',
      threadId: '18f0000000000001',
      labelIds: ['CATEGORY_PROMOTIONS', 'UNREAD', 'INBOX'],
      from: 'Person 1 <person1@example.com>',
      to: 'Person 2 <person2@example.com>',
      cc: '',
      subject: 'Subject 1',
      snippet: 'Snippet 1',
      date: 1790813100000,
      unread: true,
      starred: false,
    })
  })

  it('extracts html + text from multipart/alternative', () => {
    const b = extractBody(fullFixtures[0]!)
    expect(b.html).toMatch(/^<p>Body \d+<\/p>$/)
    expect(b.text).toMatch(/^Body \d+$/)
    expect(b.attachments).toEqual([])
  })

  it('handles multipart/related with nested alternative and inline attachments', () => {
    const b = extractBody(fullFixtures[3]!)
    expect(b.html).toMatch(/^<p>Body \d+<\/p>$/)
    expect(b.attachments).toHaveLength(5)
    expect(b.attachments[0]).toMatchObject({ mimeType: 'image/png', filename: 'attachment-1.png' })
  })

  it('decodes the declared charset', () => {
    const latin1 = btoa(String.fromCharCode(0x63, 0x61, 0x66, 0xe9)).replace(/=+$/, '') // "café" in ISO-8859-1
    const m = Message.parse({
      ...metadataFixtures[0],
      payload: { mimeType: 'text/plain', headers: [{ name: 'Content-Type', value: 'text/plain; charset=ISO-8859-1' }], body: { size: 4, data: latin1 } },
    })
    expect(extractBody(m).text).toBe('café')
  })
})

describe('GmailClient errors', () => {
  it('maps the recorded 404 to not_found (expired history and missing message)', async () => {
    const g = new FakeGmail()
    g.minHistoryId = 999999
    await expect(client(g).history('100000')).rejects.toMatchObject({ code: 'not_found' })
    await expect(client(g).metadata('0000000000000000')).rejects.toMatchObject({ code: 'not_found' })
    expect(fixture('history.list.expired').status).toBe(404)
  })

  it.each([
    [429, undefined, 'rate_limited'],
    [403, 'rateLimitExceeded', 'rate_limited'],
    [403, 'userRateLimitExceeded', 'rate_limited'],
    [403, 'insufficientPermissions', 'insufficient_scope'],
    [403, 'forbidden', 'http_403'],
    [500, undefined, 'http_500'],
  ])('HTTP %i %s → %s', async (status, reason, code) => {
    const g = new FakeGmail()
    g.failWith = () => ({ status, reason })
    await expect(client(g).profile()).rejects.toMatchObject({ code })
  })

  it('maps 401, transport failure and malformed bodies', async () => {
    const g = new FakeGmail()
    await expect(new GmailClient(g.fetch, async () => 'stale').profile()).rejects.toMatchObject({ code: 'unauthorized' })
    g.network = false
    await expect(client(g).profile()).rejects.toMatchObject({ code: 'network' })
    const bad = new GmailClient(async () => ({ ok: true, status: 200, json: async () => ({ labels: 'nope' }) }), async () => 't')
    await expect(bad.labels()).rejects.toBeInstanceOf(GmailError)
  })

  it('never puts the access token in an error', async () => {
    const g = new FakeGmail()
    g.failWith = () => ({ status: 500 })
    const err = await client(g).profile().catch((e: Error) => e)
    expect(String(err)).not.toContain(g.token)
  })
})
