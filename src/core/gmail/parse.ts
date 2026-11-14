// Gmail message → app records. Shapes follow tests/fixtures/gmail (multipart/alternative, multipart/related
// with inline attachments, per-part charset). Gmail returns header values already decoded (no RFC 2047 words).
import type { GmailMessage, GmailPart } from './client'

export interface MessageRecord {
  id: string
  threadId: string
  labelIds: string[]
  from: string
  to: string
  cc: string
  subject: string
  snippet: string
  /** Epoch ms from Gmail's internalDate (receive time), not the sender-controlled Date header. */
  date: number
  unread: boolean
  starred: boolean
}

export interface MessageBody {
  html: string | null
  text: string | null
  attachments: { filename: string; mimeType: string; size: number }[]
}

function header(part: GmailPart, name: string): string {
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

function decode(data: string, contentType: string): string {
  const bin = atob(data.replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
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
      out.attachments.push({ filename: p.filename || 'attachment', mimeType: p.mimeType, size: p.body?.size ?? 0 })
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
