import { describe, expect, it } from 'vitest'
import { redacted, scrub, scrubMessage } from '../../scripts/gmail-scrub.mjs'
import * as oi from '../../scripts/openinbox-scrub.mjs'

const b64 = (s: string) => Buffer.from(s).toString('base64url')

describe('fixture scrubber', () => {
  it('replaces personal values and redacts fields it does not know, at every level', () => {
    const out = JSON.stringify(
      scrubMessage({
        id: '19a2b3c4d5e6f708',
        threadId: '19a2b3c4d5e6f708',
        labelIds: ['INBOX', 'Label_Private'],
        snippet: 'Secret snippet',
        newTopLevel: 'secret-top',
        payload: {
          partId: '',
          mimeType: 'multipart/alternative',
          filename: '',
          headers: [
            { name: 'From', value: 'Real Name <real@private.example>' },
            { name: 'Subject', value: 'Secret subject' },
            { name: 'X-Private', value: 'secret-header' },
          ],
          body: { size: 0 },
          newPartField: 'secret-part',
          parts: [{ partId: '0', mimeType: 'text/html', filename: 'secret-file.pdf', body: { size: 9, data: b64('<p>secret body</p>'), extra: 'secret-body-field' }, nested: 'secret-nested' }],
        },
      }),
    )
    expect(out).not.toMatch(/secret|private|Real Name/i)
    expect(out).toContain('Person 1 <person1@example.com>')
    expect([...redacted]).toEqual(expect.arrayContaining(['message.newTopLevel', 'part.newPartField', 'part.nested']))
  })

  it('keeps only known generic error messages', () => {
    const err = (message: string) => ({ error: { code: 404, message, errors: [{ message, domain: 'global', reason: 'notFound' }], status: 'NOT_FOUND' } })
    expect(JSON.stringify(scrub(err('Requested entity was not found.'), 'x'))).toContain('Requested entity was not found.')
    const out = JSON.stringify(scrub(err('Mailbox owner@private.example id 19a2b3c4 not found'), 'x'))
    expect(out).not.toMatch(/private|19a2b3c4/)
    expect(out).toContain('REDACTED')
  })
})

describe('OpenInbox fixture scrubber', () => {
  it('replaces addresses, names, subjects, bodies, file and label names; keeps enums; orders times and ids; redacts unknowns', () => {
    const thread = {
      thread: { id: 120097890412999, mailboxId: 120097890412792, subject: 'Secret plans', participants: [{ name: 'Real Person', address: 'real@private.example' }], lastMessageAt: 1794000000000, unreadCount: 1, starred: true, folder: 'inbox', labels: [7] },
      messages: [
        { id: 51, direction: 'in', status: 'received', from: { name: 'Real Person', address: 'real@private.example' }, to: [{ address: 'me@private.example' }], subject: 'Secret plans', text: 'secret body', html: '<p>secret body</p>', sentAt: 1794000000000, auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' }, messageId: '<secret@private.example>', attachments: [{ id: 9, filename: 'Secret Contract.pdf', size: 10, contentType: 'application/pdf' }], newField: 'secret-new' },
        { id: 50, direction: 'in', sentAt: 1793000000000, from: 'Plain <other@private.example>' },
      ],
    }
    const mailboxes = [{ id: 120097890412792, address: 'me@private.example', displayName: 'Secret Name', kind: 'personal', canSend: true, state: 42, labels: [{ id: 7, name: 'Secret Label', color: 'slate' }] }]
    const out = oi.resolve({ t: oi.scrub(thread), m: oi.scrub(mailboxes) }) as { t: { messages: { id: number; sentAt: number; auth: object }[]; thread: { folder: string } }; m: { kind: string; state: number }[] }
    const json = JSON.stringify(out)
    expect(json).not.toMatch(/secret|private|Real Person/i)
    expect(json).toContain('Person 1')
    expect(out.t.thread.folder).toBe('inbox')
    expect(out.m[0]).toMatchObject({ kind: 'personal', state: 42 })
    expect(out.t.messages[0]!.auth).toEqual({ spf: 'pass', dkim: 'pass', dmarc: 'pass' })
    expect(out.t.messages[0]!.sentAt > out.t.messages[1]!.sentAt).toBe(true)
    expect(out.t.messages[0]!.id > out.t.messages[1]!.id).toBe(true)
    expect([...oi.redacted]).toContain('response.messages[].newField')
  })
})
