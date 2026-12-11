import { describe, expect, it } from 'vitest'
import { SendError, buildMime, formatAddress, messageIds, parseAddresses, refused } from '../../src/core/compose'

const me = { name: '', address: 'owner@example.com' }
const base = { from: me, to: [{ name: '', address: 'a@example.com' }], cc: [], bcc: [], subject: 'Hi', text: 'Hello' }
const headersOf = (raw: string) => raw.split('\r\n\r\n')[0]!.split(/\r\n(?![ \t])/) // unfolded header lines
const bodyOf = (raw: string) => Buffer.from(raw.split('\r\n\r\n')[1]!.replace(/\r\n/g, ''), 'base64').toString('utf8')
const decodeWords = (h: string) =>
  h.replace(/\r\n /g, '').replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b: string) => Buffer.from(b, 'base64').toString('utf8'))

describe('recipients', () => {
  it('parses plain, named and quoted entries separated by commas, semicolons or new lines', () => {
    expect(parseAddresses('a@example.com, Ann Lee <ann@example.com>; "Lee, Ann" <ann2@example.com>\nb@example.org')).toEqual([
      { name: '', address: 'a@example.com' },
      { name: 'Ann Lee', address: 'ann@example.com' },
      { name: 'Lee, Ann', address: 'ann2@example.com' },
      { name: '', address: 'b@example.org' },
    ])
    expect(parseAddresses('  ,, ')).toEqual([])
    expect(parseAddresses('A@Example.com, a@example.com')).toHaveLength(1) // the same address once
  })

  it.each([
    'not an address',
    'a@b', // no dotted domain
    'a@example.com, broken@',
    'a b@example.com',
    'a@exa mple.com',
    'a@example.com\r\nBcc: thief@evil.example', // a header injection attempt is not an address
    'Name\u0007 <a@example.com>', // control character in the name
    '<a@example.com> trailing',
    'ü@example.com', // non-ASCII local part: refused, not guessed at
  ])('refuses %j instead of guessing', (input) => {
    expect(parseAddresses(input)).toBeNull()
  })
})

describe('buildMime', () => {
  it('writes a plain UTF-8 message whose body round-trips, with CRLF line ends', () => {
    const raw = buildMime({ ...base, text: 'Line one\nLine two — ü\r\nLine three' })
    expect(headersOf(raw)).toEqual([
      'From: owner@example.com',
      'To: a@example.com',
      'Subject: Hi',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
    ])
    expect(bodyOf(raw)).toBe('Line one\r\nLine two — ü\r\nLine three')
    expect(raw.split('\r\n').every((l) => l.length <= 78)).toBe(true)
    expect(raw.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/) // no bare CR or LF anywhere
  })

  it('a subject or name with CR/LF cannot add a header', () => {
    const raw = buildMime({
      ...base,
      subject: 'Hello\r\nBcc: thief@evil.example\nX-Injected: 1',
      to: [{ name: 'Ann\r\nBcc: thief@evil.example', address: 'ann@example.com' }],
    })
    const names = headersOf(raw).map((h) => h.split(':')[0])
    expect(names).toEqual(['From', 'To', 'Subject', 'MIME-Version', 'Content-Type', 'Content-Transfer-Encoding'])
    expect(headersOf(raw).find((h) => h.startsWith('Subject:'))).toBe('Subject: Hello  Bcc: thief@evil.example X-Injected: 1')
  })

  it('refuses an address that is not one (defence in depth: the outbox already parsed them)', () => {
    expect(() => buildMime({ ...base, to: [{ name: '', address: 'a@example.com\r\nBcc: x@evil.example' }] })).toThrow(SendError)
  })

  it('encodes non-ASCII subjects and names as RFC 2047 words of at most 75 characters', () => {
    const subject = 'Größe und Maße für die Bestellung — bitte prüfen, vielen Dank für die schnelle Antwort 🙂🙂🙂'
    const raw = buildMime({ ...base, subject, to: [{ name: 'Jürgen Müller', address: 'j@example.com' }] })
    const line = headersOf(raw).find((h) => h.startsWith('Subject:'))!
    expect(decodeWords(line)).toBe(`Subject: ${subject}`)
    for (const word of line.match(/=\?UTF-8\?B\?[^?]+\?=/g)!) expect(word.length).toBeLessThanOrEqual(75)
    expect(decodeWords(headersOf(raw).find((h) => h.startsWith('To:'))!)).toBe('To: Jürgen Müller <j@example.com>')
  })

  it('quotes names with special characters', () => {
    expect(formatAddress({ name: 'Lee, Ann "A"', address: 'ann@example.com' })).toBe('"Lee, Ann \\"A\\"" <ann@example.com>')
    expect(formatAddress({ name: 'Ann Lee', address: 'ann@example.com' })).toBe('Ann Lee <ann@example.com>')
  })

  it('a reply carries In-Reply-To and References built only from well-formed message ids', () => {
    const raw = buildMime({ ...base, inReplyTo: '<parent@mail.example>', references: '<root@mail.example>\r\nBcc: thief@evil.example <second@mail.example>' })
    const h = headersOf(raw)
    expect(h).toContain('In-Reply-To: <parent@mail.example>')
    expect(h.find((x) => x.startsWith('References:'))!.replace(/\r\n /g, ' ')).toBe('References: <root@mail.example> <second@mail.example> <parent@mail.example>')
    expect(h.some((x) => x.startsWith('Bcc'))).toBe(false)
    expect(messageIds('garbage <ok@x> <bad id@x> <ü@x>')).toEqual(['<ok@x>'])
  })

  it('Bcc recipients are in the message given to the provider (Gmail removes the header when it sends)', () => {
    expect(headersOf(buildMime({ ...base, bcc: [{ name: '', address: 'hidden@example.com' }] }))).toContain('Bcc: hidden@example.com')
  })
})

describe('refused', () => {
  it('only a 4xx-type answer proves nothing was sent', () => {
    for (const code of ['unauthorized', 'rate_limited', 'insufficient_scope', 'not_found', 'csrf', 'http_400', 'http_413']) expect(refused(code)).toBe(true)
    for (const code of ['network', 'bad_response', 'http_500', 'http_503', 'error', undefined]) expect(refused(code)).toBe(false)
  })
})
