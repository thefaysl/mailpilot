// In-process fake of the Gmail endpoints MailPilot uses, built from the recorded (scrubbed) fixtures.
// Keeps a mutable mailbox plus a history log so sync scenarios can be scripted.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { GmailMessage } from '../../src/core/gmail/client'
import type { Fetch } from '../../src/core/google/oauth'

const DIR = join(__dirname, '../fixtures/gmail')
export const fixture = <T = unknown>(name: string): { status: number; body: T } =>
  JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8'))

export const metadataFixtures = [1, 2, 3, 4, 5].map((i) => fixture<GmailMessage>(`messages.get.metadata.${i}`).body)
export const fullFixtures = [1, 2, 3, 4].map((i) => fixture<GmailMessage>(`messages.get.full.${i}`).body)
const NOT_FOUND = fixture('messages.get.missing')
const EXPIRED = fixture('history.list.expired')
const INSUFFICIENT_SCOPE = fixture('messages.modify.insufficient_scope')

type HistoryKind = 'messagesAdded' | 'messagesDeleted' | 'labelsAdded' | 'labelsRemoved'

export class FakeGmail {
  messages = new Map<string, GmailMessage>()
  labels = fixture<{ labels: unknown[] }>('labels.list').body.labels
  historyId = 100270
  /** History older than this is "expired" (Gmail answers 404 notFound). */
  minHistoryId = 100000
  history: { id: number; kind: HistoryKind; message: { id: string; threadId: string } }[] = []
  calls: string[] = []
  /** Inject a failure: called before each request; return a status (and optional reason) to fail it. */
  failWith: ((path: string) => { status: number; reason?: string } | null) | null = null
  network = true
  token = 'access-1'
  /** false = a gmail.readonly grant: every change is refused like the recorded 403. */
  canModify = true
  /** Request bodies of POSTs, in order. */
  posts: { path: string; body: unknown }[] = []
  /** Messages accepted by /messages/send: the decoded RFC 5322 text and the thread asked for. */
  sent: { id: string; raw: string; threadId?: string }[] = []
  /** Carry the request out, then drop the connection before the answer arrives (return true for that path). */
  dropAfter: ((path: string) => boolean) | null = null
  /** Bytes behind attachment tokens (the full.4 fixture names ATT1…ATT5). */
  attachmentData = new Map<string, string>([['ATT1', Buffer.from('png bytes 1').toString('base64url')]])

  constructor(seed: GmailMessage[] = metadataFixtures) {
    for (const m of seed) this.messages.set(m.id, structuredClone(m))
  }

  /** A copy of a fixture message under a new id, newest first by internalDate. */
  static clone(base: GmailMessage, n: number): GmailMessage {
    const id = (0x18f1000000000000n + BigInt(n)).toString(16)
    return { ...structuredClone(base), id, threadId: id, internalDate: String(1_790_000_000_000 + n * 1000) }
  }

  private log(kind: HistoryKind, m: GmailMessage) {
    this.historyId += 10
    this.history.push({ id: this.historyId, kind, message: { id: m.id, threadId: m.threadId } })
  }

  add(m: GmailMessage) {
    this.messages.set(m.id, structuredClone(m))
    this.log('messagesAdded', m)
  }

  remove(id: string) {
    const m = this.messages.get(id)!
    this.messages.delete(id)
    this.log('messagesDeleted', m)
  }

  relabel(id: string, add: string[], removeLabels: string[]) {
    const m = this.messages.get(id)!
    m.labelIds = [...m.labelIds.filter((l) => !removeLabels.includes(l)), ...add]
    if (add.length) this.log('labelsAdded', m)
    if (removeLabels.length) this.log('labelsRemoved', m)
  }

  private ordered(): GmailMessage[] {
    return [...this.messages.values()].sort((a, b) => Number(b.internalDate) - Number(a.internalDate))
  }

  /** POST /messages/{id}/modify | trash | untrash. Answers like Gmail: id, threadId and the labels afterwards. */
  private write(path: string, body: unknown): { status: number; body: unknown } | null {
    if (path === '/messages/send') {
      if (!this.canModify) return INSUFFICIENT_SCOPE
      const b = body as { raw: string; threadId?: string }
      const id = (0x18f2000000000000n + BigInt(this.sent.length)).toString(16)
      this.sent.push({ id, raw: Buffer.from(b.raw, 'base64url').toString('utf8'), ...(b.threadId && { threadId: b.threadId }) })
      return { status: 200, body: { id, threadId: b.threadId ?? id, labelIds: ['SENT'] } }
    }
    const w = /^\/messages\/([^/]+)\/(modify|trash|untrash)$/.exec(path)
    if (!w) return null
    if (!this.canModify) return INSUFFICIENT_SCOPE
    const m = this.messages.get(decodeURIComponent(w[1]!))
    if (!m) return NOT_FOUND
    const b = (body ?? {}) as { addLabelIds?: string[]; removeLabelIds?: string[] }
    const [add, remove] =
      w[2] === 'trash' ? [['TRASH'], []] : w[2] === 'untrash' ? [[], ['TRASH']] : [b.addLabelIds ?? [], b.removeLabelIds ?? []]
    this.relabel(m.id, add.filter((l) => !m.labelIds.includes(l)), remove.filter((l) => m.labelIds.includes(l)))
    return { status: 200, body: { id: m.id, threadId: m.threadId, labelIds: m.labelIds } }
  }

  private respond(path: string, q: URLSearchParams): { status: number; body: unknown } {
    if (path === '/profile') return { status: 200, body: { emailAddress: 'owner@example.com', historyId: String(this.historyId) } }
    if (path === '/labels') return { status: 200, body: { labels: this.labels } }
    if (path === '/messages') {
      const all = this.ordered()
      const start = Number(q.get('pageToken') ?? 0)
      const size = Number(q.get('maxResults') ?? 100)
      const page = all.slice(start, start + size)
      const next = start + size < all.length ? String(start + size) : undefined
      return { status: 200, body: { messages: page.map((m) => ({ id: m.id, threadId: m.threadId })), ...(next && { nextPageToken: next }) } }
    }
    const att = /^\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(path)
    if (att) {
      const data = this.messages.has(decodeURIComponent(att[1]!)) ? this.attachmentData.get(decodeURIComponent(att[2]!)) : undefined
      return data === undefined ? NOT_FOUND : { status: 200, body: { size: Buffer.from(data, 'base64url').length, data } }
    }
    const msg = /^\/messages\/([^/]+)$/.exec(path)
    if (msg) {
      const m = this.messages.get(decodeURIComponent(msg[1]!))
      if (!m) return NOT_FOUND
      if (q.getAll('metadataHeaders').includes('Message-ID')) {
        // What a reply needs. The References value carries an injection attempt: only <ids> may survive.
        const headers = [
          { name: 'Message-ID', value: `<${m.id}@mail.example>` },
          { name: 'References', value: `<root@mail.example>\r\nBcc: thief@evil.example` },
        ]
        return { status: 200, body: { ...m, payload: { ...m.payload, headers } } }
      }
      if (q.get('format') === 'full') {
        const full = fullFixtures.find((f) => f.id === m.id) ?? fullFixtures[0]!
        return { status: 200, body: { ...m, payload: full.payload } }
      }
      return { status: 200, body: m }
    }
    if (path === '/history') {
      const start = Number(q.get('startHistoryId'))
      if (start < this.minHistoryId) return EXPIRED
      const recs = this.history.filter((h) => h.id > start)
      return {
        status: 200,
        body: {
          history: recs.map((h) => ({ id: String(h.id), messages: [h.message], [h.kind]: [{ message: h.message }] })),
          historyId: String(this.historyId),
        },
      }
    }
    return { status: 404, body: NOT_FOUND.body }
  }

  fetch: Fetch = async (raw, init) => {
    if (!this.network) throw new TypeError('fetch failed')
    const url = new URL(raw)
    const path = url.pathname.replace(/^\/gmail\/v1\/users\/me/, '')
    this.calls.push(`${path}?${url.searchParams}`)
    let out: { status: number; body: unknown }
    const fail = this.failWith?.(path)
    if (init.headers.authorization !== `Bearer ${this.token}`) out = { status: 401, body: { error: { code: 401 } } }
    else if (fail) out = { status: fail.status, body: { error: { code: fail.status, errors: [{ reason: fail.reason ?? 'backendError' }] } } }
    else if (init.method === 'POST') {
      const body: unknown = init.body ? JSON.parse(init.body) : undefined
      this.posts.push({ path, body })
      out = this.write(path, body) ?? NOT_FOUND
    } else out = this.respond(path, url.searchParams)
    if (this.dropAfter?.(path)) throw new TypeError('fetch failed')
    const body = structuredClone(out.body)
    return { ok: out.status < 400, status: out.status, json: async () => body }
  }
}
