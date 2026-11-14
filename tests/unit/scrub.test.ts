import { describe, expect, it } from 'vitest'
import { redacted, scrub, scrubMessage } from '../../scripts/gmail-scrub.mjs'
import * as imap from '../../scripts/imap-scrub.mjs'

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

describe('IMAP fixture scrubber', () => {
  it('replaces addresses, subjects, ids, file names and folder names; redacts unknown fields; keeps order of dates', () => {
    const msgs = [
      { uid: 41, flags: new Set(['\\Seen', 'PrivateTag']), internalDate: new Date('2026-05-02T10:00:00Z'), size: 10, bodyStructure: { type: 'multipart/mixed', parameters: { boundary: 'secret-boundary' }, childNodes: [{ part: '1', type: 'text/html', parameters: { charset: 'utf-8', 'x-odd': 'secret-param' } }, { part: '2', type: 'application/pdf', disposition: 'attachment', dispositionParameters: { filename: 'Secret Contract.pdf' }, md5: 'secret-md5', id: '<secret@cid>' }] }, envelope: { date: new Date('2026-05-02T09:59:00Z'), subject: 'Secret subject', from: [{ name: 'Real Name', address: 'real@private.example' }], to: [{ address: 'owner@private.example' }], messageId: '<secret@private.example>', extra: 'secret-env' }, newField: 'secret-new' },
      { uid: 40, internalDate: new Date('2026-05-01T10:00:00Z') },
    ]
    const box = { path: 'Secret Folder/Sub', name: 'Sub', parentPath: 'Secret Folder', parent: ['Secret Folder'], delimiter: '/', flags: new Set(), uidValidity: 7n, mailboxId: 'secret-mbx', oddField: 'secret-odd' }
    const out = imap.resolveDates({ msgs: msgs.map(imap.scrubMessage), boxes: [box, { path: 'Sent Messages', specialUse: '\\Sent' }].map(imap.scrubMailbox) }) as { msgs: { internalDate: string; flags: string[] }[] }
    const json = JSON.stringify(out)
    expect(json).not.toMatch(/secret|private|Real Name/i)
    expect(json).toContain('Person 1')
    expect(json).toContain('Sent Messages')
    expect(out.msgs[0]!.flags).toContain('\\Seen')
    expect(out.msgs[0]!.internalDate > out.msgs[1]!.internalDate).toBe(true)
    expect([...imap.redacted]).toEqual(expect.arrayContaining(['message.newField', 'envelope.extra', 'parameters.x-odd', 'bodyStructure.md5', 'mailbox.oddField']))
  })
})
