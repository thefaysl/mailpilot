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
    const msg = /^\/messages\/([^/]+)$/.exec(path)
    if (msg) {
      const m = this.messages.get(decodeURIComponent(msg[1]!))
      if (!m) return NOT_FOUND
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
    else out = this.respond(path, url.searchParams)
    const body = structuredClone(out.body)
    return { ok: out.status < 400, status: out.status, json: async () => body }
  }
}
