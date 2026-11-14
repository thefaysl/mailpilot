// Scrubbing for scripts/record-imap-fixtures.mjs, split out so tests/unit/scrub.test.ts can check it.
// Input is imapflow's parsed objects. Personal values are replaced, unknown fields become "REDACTED" and are
// listed in `redacted`. UIDs, UIDVALIDITY and counts are kept: they are server counters, not personal data.

export const redacted = new Set()
const maps = new Map()
function stable(kind, value, make) {
  if (!maps.has(kind)) maps.set(kind, new Map())
  const m = maps.get(kind)
  if (!m.has(value)) m.set(value, make(m.size + 1))
  return m.get(value)
}
function unknown(where, k) {
  redacted.add(`${where}.${k}`)
  return 'REDACTED'
}
const num = (v) => (typeof v === 'bigint' ? v.toString() : v)

/** Dates become synthetic but keep their order (resolved by `resolveDates` once everything is scrubbed). */
const dates = []
const date = (v) => {
  if (v == null) return v
  const t = new Date(v).getTime()
  dates.push(t)
  return { __date: t }
}
export function resolveDates(json) {
  const sorted = [...new Set(dates)].sort((a, b) => a - b)
  const rank = new Map(sorted.map((t, i) => [t, new Date(Date.UTC(2026, 9, 1) + i * 60_000).toISOString()]))
  return JSON.parse(JSON.stringify(json), (_k, v) => (v && typeof v === 'object' && '__date' in v ? rank.get(v.__date) : v))
}

const person = (a) => {
  const n = stable('person', String(a.address ?? a.name ?? '').toLowerCase(), (k) => k)
  return { name: `Person ${n}`, address: `person${n}@example.com` }
}
const SYSTEM_FLAG = /^\\(Seen|Answered|Flagged|Deleted|Draft|Recent)$/
const flags = (set) => [...(set ?? [])].map((f) => (SYSTEM_FLAG.test(f) || /^\$[A-Za-z]+$/.test(f) ? f : stable('keyword', f, (k) => `Keyword${k}`)))

export function scrubEnvelope(e) {
  if (!e) return e
  const out = {}
  for (const [k, v] of Object.entries(e)) {
    if (['from', 'sender', 'replyTo', 'to', 'cc', 'bcc'].includes(k)) out[k] = (v ?? []).map(person)
    else if (k === 'subject') out[k] = v == null ? v : stable('subject', v, (n) => `Subject ${n}`)
    else if (k === 'messageId' || k === 'inReplyTo') out[k] = v == null ? v : `<${stable('msgid', v, (n) => `m${n}`)}@example.com>`
    else if (k === 'date') out[k] = date(v)
    else out[k] = unknown('envelope', k)
  }
  return out
}

const KEEP_PARAMS = new Set(['charset', 'format', 'delsp', 'type', 'reply-type', 'method'])
function params(p, where) {
  if (!p) return p
  const out = {}
  for (const [k, v] of Object.entries(p)) {
    const key = k.toLowerCase()
    if (KEEP_PARAMS.has(key)) out[k] = v
    else if (key === 'boundary') out[k] = 'b'
    else if (key === 'name' || key === 'filename') out[k] = `attachment-${stable('file', v, (n) => n)}${(String(v).match(/\.[A-Za-z0-9]{1,5}$/) ?? [''])[0]}`
    else out[k] = unknown(where, k)
  }
  return out
}

export function scrubBodyStructure(b) {
  const out = {}
  for (const [k, v] of Object.entries(b)) {
    if (['part', 'type', 'encoding', 'size', 'lineCount', 'disposition', 'language'].includes(k)) out[k] = v
    else if (k === 'parameters') out[k] = params(v, 'parameters')
    else if (k === 'dispositionParameters') out[k] = params(v, 'dispositionParameters')
    else if (k === 'id') out[k] = v == null ? v : `<${stable('cid', v, (n) => `cid${n}`)}@example.com>`
    else if (k === 'childNodes') out[k] = v.map(scrubBodyStructure)
    else if (k === 'envelope') out[k] = scrubEnvelope(v)
    else out[k] = unknown('bodyStructure', k) // md5, location, description and anything new
  }
  return out
}

export function scrubMessage(m) {
  const out = {}
  for (const [k, v] of Object.entries(m)) {
    if (['seq', 'uid', 'size'].includes(k)) out[k] = v
    else if (k === 'modseq') out[k] = num(v)
    else if (k === 'flags') out[k] = flags(v)
    else if (k === 'internalDate') out[k] = date(v)
    else if (k === 'envelope') out[k] = scrubEnvelope(v)
    else if (k === 'bodyStructure') out[k] = scrubBodyStructure(v)
    else if (k === 'id' || k === 'emailId' || k === 'threadId') out[k] = stable(k, v, (n) => `${k}${n}`)
    else out[k] = unknown('message', k)
  }
  return out
}

/** Mailbox names: INBOX and special-use folders keep their (server-standard) names; others become "Folder N". */
export function scrubMailbox(mb) {
  const keepName = mb.path?.toUpperCase() === 'INBOX' || !!mb.specialUse
  const path = keepName ? mb.path : stable('folder', mb.path, (n) => `Folder ${n}`)
  const out = {}
  for (const [k, v] of Object.entries(mb)) {
    if (k === 'path' || k === 'pathAsListed') out[k] = path
    else if (k === 'name') out[k] = keepName ? v : path
    else if (k === 'parentPath') out[k] = v ? stable('folder', v, (n) => `Folder ${n}`) : v
    else if (k === 'parent') out[k] = (v ?? []).map((p) => stable('folderPart', p, (n) => `Part ${n}`))
    else if (['delimiter', 'specialUse', 'listed', 'subscribed', 'readOnly', 'exists', 'uidNext', 'messages', 'unseen', 'recent'].includes(k)) out[k] = v
    else if (k === 'uidValidity' || k === 'highestModseq') out[k] = num(v)
    else if (k === 'flags' || k === 'permanentFlags') out[k] = flags(v)
    else if (k === 'specialUseSource' || k === 'mailboxId') out[k] = k === 'mailboxId' ? stable('mailboxId', v, (n) => `mbx${n}`) : v
    else if (k === 'status') out[k] = Object.fromEntries(Object.entries(v).map(([sk, sv]) => [sk, sk === 'path' ? path : num(sv)]))
    else out[k] = unknown('mailbox', k)
  }
  return out
}
