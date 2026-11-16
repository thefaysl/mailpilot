// Outgoing mail (P4b): recipients, the RFC 5322 text Gmail is given, and how a send can end. Portable: no Node,
// Electron or DOM. Everything a person types and every header copied from a received message is treated as hostile:
// nothing here can add a header line (CR/LF) to a message.

export interface Address {
  /** Display name; may be empty. */
  name: string
  address: string
}

/** What a session is asked to send. The From address is the session's own account. */
export interface OutgoingMessage {
  to: Address[]
  cc: Address[]
  bcc: Address[]
  subject: string
  text: string
  /** The list item (Gmail message id or OpenInbox thread id) this answers, so the provider threads the reply. */
  replyTo?: string
}

/**
 * A send that did not end in "sent". `maybeSent: false` means the provider refused the request, so nothing went out
 * and sending again is safe. `maybeSent: true` means the request may have reached the provider (connection dropped,
 * server error, unreadable answer): the message may be delivered, so the app must say "unknown", never "failed".
 */
export class SendError extends Error {
  constructor(
    readonly code: string,
    readonly maybeSent: boolean,
  ) {
    super(`Send error: ${code}`)
  }
}

const REFUSALS = new Set(['not_found', 'unauthorized', 'rate_limited', 'insufficient_scope', 'csrf', 'mfa_required', 'password_change_required'])
/** True when a provider error code proves the request was refused (a 4xx answer), so nothing was sent. */
export function refused(code: string | undefined): boolean {
  return code !== undefined && (REFUSALS.has(code) || /^http_4\d\d$/.test(code))
}

// ASCII addr-spec with a dotted domain. Deliberately strict: no quoted local parts, comments, IP literals or
// non-ASCII (SMTPUTF8 is not assumed); anything else is rejected rather than guessed at.
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/

export function isAddress(s: string): boolean {
  return s.length <= 254 && ADDRESS.test(s)
}

/**
 * Parses what a person types in To/Cc/Bcc: `a@b.c, Ann Lee <ann@b.c>; "Lee, Ann" <ann@b.c>`. Returns null when any
 * entry is not a valid address (the caller shows an error; nothing is sent to a guessed address).
 */
export function parseAddresses(input: string): Address[] | null {
  const parts: string[] = []
  let cur = ''
  let quoted = false
  let angle = false
  for (const ch of input) {
    if (ch === '"') quoted = !quoted
    else if (!quoted && ch === '<') angle = true
    else if (!quoted && ch === '>') angle = false
    if (!quoted && !angle && (ch === ',' || ch === ';' || ch === '\n')) {
      parts.push(cur)
      cur = ''
    } else cur += ch
  }
  parts.push(cur)
  const out: Address[] = []
  for (const raw of parts) {
    const p = raw.trim()
    if (!p) continue
    const m = /^(.*)<([^<>]*)>$/.exec(p)
    const address = (m ? m[2]! : p).trim()
    const name = m ? m[1]!.trim().replace(/^"(.*)"$/, '$1').trim() : ''
    if (!isAddress(address) || CONTROL.test(name) || name.length > 200) return null
    if (!out.some((a) => a.address.toLowerCase() === address.toLowerCase())) out.push({ name, address })
  }
  return out
}

const utf8 = new TextEncoder()
const base64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
/** base64url without padding, as the Gmail API wants `raw`. */
export const base64Url = (s: string) => base64(utf8.encode(s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** Header text with every control character (CR and LF included) turned into a space: it cannot start a new header. */
const oneLine = (s: string) => s.replace(new RegExp(CONTROL.source, 'g'), ' ').trim()

/** RFC 2047 encoded-words (UTF-8, base64), each at most 75 characters, never splitting a character. */
function encodedWords(s: string): string {
  const words: string[] = []
  let chunk = ''
  for (const ch of s) {
    if (utf8.encode(chunk + ch).length > 45) {
      words.push(chunk)
      chunk = ''
    }
    chunk += ch
  }
  if (chunk) words.push(chunk)
  return words.map((w) => `=?UTF-8?B?${base64(utf8.encode(w))}?=`).join('\r\n ')
}

const ASCII = /^[ -~]*$/
const unstructured = (s: string) => (ASCII.test(s) ? s : encodedWords(s))

export function formatAddress(a: Address): string {
  const name = oneLine(a.name)
  if (!name) return a.address
  if (!ASCII.test(name)) return `${encodedWords(name)} <${a.address}>`
  return `${/^[A-Za-z0-9 !#$%&'*+/=?^_`{|}~-]*$/.test(name) ? name : `"${name.replace(/[\\"]/g, '\\$&')}"`} <${a.address}>`
}

/** Only well-formed `<id@host>` tokens survive: these come from a received message's headers (untrusted). */
export function messageIds(header: string): string[] {
  return (header.match(/<[^\s<>]+>/g) ?? []).filter((id) => ASCII.test(id) && id.length <= 998)
}

export interface MimeInput extends Omit<OutgoingMessage, 'replyTo'> {
  from: Address
  /** Message-ID of the message being answered, and its References, exactly as its headers gave them. */
  inReplyTo?: string
  references?: string
}

/** A text/plain; charset=UTF-8 message, base64 body, CRLF line ends. The provider adds Date and Message-ID. */
export function buildMime(m: MimeInput): string {
  for (const a of [m.from, ...m.to, ...m.cc, ...m.bcc]) if (!isAddress(a.address)) throw new SendError('bad_address', false)
  const list = (as: Address[]) => as.map(formatAddress).join(',\r\n ')
  const headers = [`From: ${formatAddress(m.from)}`]
  if (m.to.length) headers.push(`To: ${list(m.to)}`)
  if (m.cc.length) headers.push(`Cc: ${list(m.cc)}`)
  if (m.bcc.length) headers.push(`Bcc: ${list(m.bcc)}`)
  headers.push(`Subject: ${unstructured(oneLine(m.subject))}`)
  const parent = messageIds(m.inReplyTo ?? '')[0]
  if (parent) {
    const refs = [...messageIds(m.references ?? '').filter((r) => r !== parent).slice(-20), parent]
    headers.push(`In-Reply-To: ${parent}`, `References: ${refs.join('\r\n ')}`)
  }
  headers.push('MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64')
  const body = base64(utf8.encode(m.text.replace(/\r\n?|\n/g, '\r\n')))
  return `${headers.join('\r\n')}\r\n\r\n${body.match(/.{1,76}/g)?.join('\r\n') ?? ''}\r\n`
}
