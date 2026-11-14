// Scrubbing for scripts/record-gmail-fixtures.mjs, split out so tests/unit/scrub.test.ts can check it.
// Every personal value is replaced; unknown fields become "REDACTED" and are listed in `redacted`.
const SYSTEM_LABELS = /^(INBOX|SPAM|TRASH|UNREAD|STARRED|IMPORTANT|SENT|DRAFT|CHAT|CATEGORY_[A-Z]+|YELLOW_STAR)$/
const KEEP_HEADERS = new Set(['from', 'to', 'cc', 'bcc', 'reply-to', 'subject', 'date', 'message-id', 'in-reply-to',
  'references', 'mime-version', 'content-type', 'content-transfer-encoding', 'content-disposition', 'content-id', 'list-unsubscribe'])
// Error messages kept verbatim only when known to be generic; anything else could carry account details.
const GENERIC_ERRORS = new Set(['Requested entity was not found.'])
export const maps = new Map()
export const redacted = new Set()
function stable(kind, value, make) {
  if (!maps.has(kind)) maps.set(kind, new Map())
  const m = maps.get(kind)
  if (!m.has(value)) m.set(value, make(m.size + 1))
  return m.get(value)
}
const hexId = (v) => stable('id', v, (n) => (0x18f0000000000000n + BigInt(n)).toString(16))
const label = (v) => (SYSTEM_LABELS.test(v) ? v : stable('label', v, (n) => `Label_${n}`))
export const historyIds = []
const histId = (v) => { historyIds.push(BigInt(v)); return { __hist: v } } // resolved after recording, order-preserving
export const internalDates = []
const idate = (v) => { internalDates.push(BigInt(v)); return { __idate: v } } // same: keeps newest-first order
const person = (v) => stable('person', v.toLowerCase(), (n) => `Person ${n} <person${n}@example.com>`)
const addrList = (v) => v.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((a) => (a.trim() ? person(a.trim()) : a)).join(', ')
const encodedWord = (orig, plain) => (/=\?[^?]+\?[BbQq]\?/.test(orig) ? `=?UTF-8?B?${Buffer.from(plain).toString('base64')}?=` : plain)
const b64url = (s) => Buffer.from(s).toString('base64url')

function scrubHeader({ name, value }) {
  const n = name.toLowerCase()
  if (!KEEP_HEADERS.has(n)) return null
  let v
  if (['from', 'to', 'cc', 'bcc', 'reply-to'].includes(n)) v = encodedWord(value, addrList(value))
  else if (n === 'subject') v = encodedWord(value, stable('subject', value, (k) => `Subject ${k}`))
  else if (n === 'date') v = stable('date', value, (k) => new Date(Date.UTC(2026, 9, 1, 8, k)).toUTCString().replace('GMT', '+0000'))
  else if (['message-id', 'in-reply-to', 'references'].includes(n)) v = value.replace(/<[^>]*>/g, (m) => `<${stable('msgid', m, (k) => `m${k}`)}@example.com>`)
  else if (n === 'content-type') v = value.split(';').filter((p, i) => i === 0 || /^\s*charset=/i.test(p)).join(';') + (/boundary=/i.test(value) ? '; boundary="b"' : '')
  else if (n === 'content-disposition') v = value.split(';')[0] + (/filename/i.test(value) ? '; filename="attachment.bin"' : '')
  else if (n === 'content-id') v = `<${stable('cid', value, (k) => `cid${k}`)}@example.com>`
  else if (n === 'list-unsubscribe') v = '<https://example.com/unsubscribe>'
  else v = value // mime-version, content-transfer-encoding
  return { name, value: v }
}

// Built from an allow-list: a field Gmail adds later becomes REDACTED instead of passing through.
function scrubPart(p) {
  const out = {}
  for (const [k, v] of Object.entries(p)) {
    if (k === 'partId' || k === 'mimeType') out[k] = v
    else if (k === 'headers') out[k] = v.map(scrubHeader).filter(Boolean)
    else if (k === 'filename') out[k] = v ? `attachment-${stable('file', v, (n) => n)}${(v.match(/\.[A-Za-z0-9]{1,5}$/) ?? [''])[0]}` : v
    else if (k === 'body') {
      out.body = { size: v.size }
      if (v.attachmentId) out.body.attachmentId = stable('att', v.attachmentId, (n) => `ATT${n}`)
      if (v.data !== undefined) {
        const n = stable('body', v.data, (x) => x)
        const text = p.mimeType === 'text/html' ? `<p>Body ${n}</p>` : `Body ${n}`
        out.body.data = p.filename ? b64url('attachment-bytes') : b64url(text)
        out.body.size = Buffer.byteLength(p.filename ? 'attachment-bytes' : text)
      }
    } else if (k === 'parts') out[k] = v.map(scrubPart)
    else { out[k] = 'REDACTED'; redacted.add(`part.${k}`) }
  }
  return out
}

export function scrubMessage(m) {
  const out = {}
  for (const [k, v] of Object.entries(m)) {
    if (k === 'id' || k === 'threadId') out[k] = hexId(v)
    else if (k === 'labelIds') out[k] = v.map(label)
    else if (k === 'snippet') out[k] = stable('snippet', v, (n) => `Snippet ${n}`)
    else if (k === 'historyId') out[k] = histId(v)
    else if (k === 'internalDate') out[k] = idate(v)
    else if (k === 'sizeEstimate') out[k] = v
    else if (k === 'payload') out[k] = scrubPart(v)
    else { out[k] = 'REDACTED'; redacted.add(`message.${k}`) }
  }
  return out
}

// Generic walker for list/history/label/profile responses.
export function scrub(v, path) {
  if (Array.isArray(v)) return v.map((x) => scrub(x, path + '[]'))
  if (v && typeof v === 'object') {
    if (path.endsWith('.message') || path.endsWith('messages[]')) return scrubMessage(v)
    const out = {}
    for (const [k, x] of Object.entries(v)) {
      const p = `${path}.${k}`
      if (k === 'id' && path.endsWith('history[]')) out[k] = histId(x)
      else if (k === 'id' && path.startsWith('labels')) out[k] = label(x)
      else if (k === 'name' && path.startsWith('labels')) out[k] = SYSTEM_LABELS.test(v.id) ? x : `Label ${label(v.id).slice(6)}`
      else if (k === 'id' || k === 'threadId') out[k] = hexId(x)
      else if (k === 'historyId') out[k] = histId(x)
      else if (k === 'labelIds') out[k] = x.map(label)
      else if (k === 'emailAddress') out[k] = 'owner@example.com'
      else if (k === 'nextPageToken') out[k] = 'PAGE2'
      else if (k === 'message' && typeof x === 'string') out[k] = GENERIC_ERRORS.has(x) ? x : 'REDACTED'
      else if (typeof x === 'string' && !['type', 'messageListVisibility', 'labelListVisibility', 'status', 'reason', 'domain', 'textColor', 'backgroundColor'].includes(k)) {
        out[k] = 'REDACTED'
        redacted.add(p)
      } else out[k] = scrub(x, p)
    }
    return out
  }
  return v
}

