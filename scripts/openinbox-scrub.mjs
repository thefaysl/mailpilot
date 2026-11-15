// Scrubbing for scripts/record-openinbox-fixtures.mjs, split out so tests/unit/scrub.test.ts can check it.
// Every personal value is replaced; fields the scrubber does not know become "REDACTED" and are listed in `redacted`.
// IDs and times become synthetic but keep their order; counts, flags and enum values (kind, folder, status, auth
// results, colours) are kept because the app's behaviour depends on them.

export const redacted = new Set()
const maps = new Map()
function stable(kind, value, make) {
  if (!maps.has(kind)) maps.set(kind, new Map())
  const m = maps.get(kind)
  if (!m.has(value)) m.set(value, make(m.size + 1))
  return m.get(value)
}

/** Times (ms epoch) and IDs are resolved after scrubbing, ranked so their order survives. */
const times = []
const ids = []
const time = (v) => (typeof v === 'number' ? (times.push(v), { __t: v }) : v)
const id = (v) => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v)) ? (ids.push(BigInt(v)), { __id: String(v), str: typeof v === 'string' }) : v)
export function resolve(json) {
  const t = [...new Set(times)].sort((a, b) => a - b)
  const tr = new Map(t.map((x, i) => [x, Date.UTC(2026, 9, 1) + i * 60_000]))
  const d = [...new Set(ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const dr = new Map(d.map((x, i) => [String(x), 100000 + i]))
  return JSON.parse(JSON.stringify(json), (_k, v) => {
    if (v && typeof v === 'object' && '__t' in v) return tr.get(v.__t)
    if (v && typeof v === 'object' && '__id' in v) return v.str ? String(dr.get(v.__id)) : dr.get(v.__id)
    // Objects keyed by id (e.g. /sync's states): rename `__id:<raw>` keys to the same synthetic ids.
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).some((k) => k.startsWith('__id:'))) {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k.startsWith('__id:') ? String(dr.get(k.slice(5))) : k, x]))
    }
    return v
  })
}

/** An object whose keys are ids, e.g. {"<mailboxId>": <state>}: keys map like ids, values are kept. */
const byId = (v) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).map(([k, x]) => (/^\d+$/.test(k) ? (ids.push(BigInt(k)), [`__id:${k}`, x]) : [k, x])))
    : v

const EMAIL = /[^\s<>"',;]+@[^\s<>"',;]+/g
const address = (v) => (typeof v === 'string' ? stable('addr', v.toLowerCase(), (n) => `person${n}@example.com`) : v)
const name = (v) => (typeof v === 'string' && v ? stable('name', v, (n) => `Person ${n}`) : v)
const text = (kind, label) => (v) => (typeof v === 'string' && v ? stable(kind, v, (n) => `${label} ${n}`) : v)
const KEEP_HEADERS = new Set(['content-type', 'mime-version', 'content-transfer-encoding', 'list-unsubscribe', 'auto-submitted', 'precedence'])

// field name → how to scrub it. Anything not listed (and not a number/boolean/null) becomes REDACTED.
const RULES = {
  // ids and references
  id: id, mailboxId: id, threadId: id, messageId: (v) => (typeof v === 'string' ? `<${stable('mid', v, (n) => `m${n}`)}@example.com>` : id(v)),
  labelId: id, uploadId: id, replyToMessageId: id, assignedTo: id, userId: id, labels: (v) => (Array.isArray(v) ? v.map((x) => (typeof x === 'object' ? walk(x, 'label') : id(x))) : v),
  // people
  address: address, from: (v) => person(v), to: (v) => people(v), cc: (v) => people(v), bcc: (v) => people(v), replyTo: (v) => people(v),
  participants: (v) => people(v), addresses: (v) => (Array.isArray(v) ? v.map((x) => walk(x, 'address')) : v),
  name: name, displayName: name, email: address, deliveredTo: (v) => (typeof v === 'string' ? v.replace(EMAIL, (m) => address(m)) : v),
  // content
  subject: text('subject', 'Subject'), snippet: text('snippet', 'Snippet'),
  text: text('body', 'Body'), html: (v) => (typeof v === 'string' && v ? `<p>${stable('body', v, (n) => `Body ${n}`)}</p>` : v),
  filename: (v) => (typeof v === 'string' ? `attachment-${stable('file', v, (n) => n)}${(v.match(/\.[A-Za-z0-9]{1,5}$/) ?? [''])[0]}` : v),
  headers: (v) => (Array.isArray(v) ? v.filter(([h]) => KEEP_HEADERS.has(String(h).toLowerCase())).map(([h, x]) => [h, String(h).toLowerCase() === 'list-unsubscribe' ? '<https://example.com/unsubscribe>' : x]) : v),
  // times
  lastMessageAt: time, lastSentAt: time, sentAt: time, snoozedUntil: time, receivedAt: time, createdAt: time, updatedAt: time, sendAt: time, at: time,
  // enums and settings kept as they are
  kind: keep, folder: keep, status: keep, direction: keep, color: keep, mimeType: keep, contentType: keep, spf: keep, dkim: keep, dmarc: keep,
  states: byId, unread: (v) => (v && typeof v === 'object' ? walk(v, 'unread') : v),
  version: keep, instanceName: () => 'OpenInbox', storageMode: keep, remoteImages: keep, nextCursor: (v) => (v ? 'CURSOR2' : v), role: keep, code: keep, message: keep,
  error: (v) => (v && typeof v === 'object' ? walk(v, 'error') : v),
}
function keep(v) {
  return v
}
const person = (v) => (v && typeof v === 'object' ? walk(v, 'person') : typeof v === 'string' ? v.replace(EMAIL, (m) => address(m)) : v)
const people = (v) => (Array.isArray(v) ? v.map(person) : person(v))

export function walk(v, path = '') {
  if (Array.isArray(v)) return v.map((x) => walk(x, path + '[]'))
  if (!v || typeof v !== 'object') return v
  const out = {}
  for (const [k, x] of Object.entries(v)) {
    if (k in RULES) out[k] = RULES[k](x)
    else if (x === null || typeof x === 'number' || typeof x === 'boolean') out[k] = x
    else if (typeof x === 'object') out[k] = walk(x, `${path}.${k}`)
    else {
      out[k] = 'REDACTED'
      redacted.add(`${path}.${k}`)
    }
  }
  return out
}

/** Scrubs one recorded response body, then `resolve()` turns times and IDs into ordered synthetic values. */
export const scrub = (body) => walk(body, 'response')
