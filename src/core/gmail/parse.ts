// Gmail message → app records. Shapes follow tests/fixtures/gmail (multipart/alternative, multipart/related
// with inline attachments, per-part charset). Gmail returns header values already decoded (no RFC 2047 words).
import type { AttachmentInfo, MessageRecord } from '../provider'
import type { GmailMessage, GmailPart } from './client'

export type { MessageRecord }

export interface MessageBody {
  html: string | null
  text: string | null
  attachments: AttachmentInfo[]
}

export function header(part: GmailPart, name: string): string {
  const n = name.toLowerCase()
  return part.headers?.find((h) => h.name.toLowerCase() === n)?.value ?? ''
}

export function toRecord(m: GmailMessage): MessageRecord {
  const date = Number(m.internalDate)
  return {
    id: m.id,
    threadId: m.threadId,
    labelIds: m.labelIds,
    from: header(m.payload, 'From'),
    to: header(m.payload, 'To'),
    cc: header(m.payload, 'Cc'),
    subject: header(m.payload, 'Subject'),
    snippet: m.snippet,
    date: Number.isFinite(date) ? date : 0,
    unread: m.labelIds.includes('UNREAD'),
    starred: m.labelIds.includes('STARRED'),
  }
}

/** Gmail's base64url → bytes. */
export function bytesOf(data: string): Uint8Array {
  return Uint8Array.from(atob(data.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
}

function decode(data: string, contentType: string): string {
  const bytes = bytesOf(data)
  const charset = /charset="?([^";\s]+)/i.exec(contentType)?.[1] ?? 'utf-8'
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes) // unknown charset label
  }
}

function isAttachment(p: GmailPart): boolean {
  return Boolean(p.filename) || /^\s*attachment/i.test(header(p, 'Content-Disposition'))
}

/** Picks the first HTML and first plain-text body parts outside attachments; lists attachments. */
export function extractBody(m: GmailMessage): MessageBody {
  const out: MessageBody = { html: null, text: null, attachments: [] }
  const walk = (p: GmailPart) => {
    if (isAttachment(p)) {
      // The part id is stable for a message; Gmail's attachmentId token changes between requests.
      out.attachments.push({ id: p.partId ?? '', filename: p.filename || 'attachment', mimeType: p.mimeType, size: p.body?.size ?? 0 })
      return
    }
    if (p.body?.data !== undefined) {
      const ct = header(p, 'Content-Type') || p.mimeType
      if (p.mimeType === 'text/html' && out.html === null) out.html = decode(p.body.data, ct)
      else if (p.mimeType === 'text/plain' && out.text === null) out.text = decode(p.body.data, ct)
    }
    p.parts?.forEach(walk)
  }
  walk(m.payload)
  return out
}

/** The attachment part with this part id, if the message has one. */
export function findAttachment(m: GmailMessage, partId: string): GmailPart | null {
  let found: GmailPart | null = null
  const walk = (p: GmailPart) => {
    if (isAttachment(p) && p.partId === partId) found = p
    else if (!isAttachment(p)) p.parts?.forEach(walk)
  }
  if (partId) walk(m.payload)
  return found
}
