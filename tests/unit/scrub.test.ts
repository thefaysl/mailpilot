import { describe, expect, it } from 'vitest'
import { redacted, scrub, scrubMessage } from '../../scripts/gmail-scrub.mjs'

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
