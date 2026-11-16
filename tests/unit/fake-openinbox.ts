// In-process fake of the OpenInbox API, following the live server's rules (checked 2026-11-15, OpenInbox 1.0.0):
// GET /auth/session sets oi_csrf; every non-GET needs the oi_csrf cookie and a matching x-csrf-token header (else
// 403 csrf); errors are {error: {code, message}}; a wrong or missing session is 401 unauthorized.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HttpFetch, HttpResponse } from '../../src/core/openinbox/client'

const DIR = join(__dirname, '../fixtures/openinbox')
export const oiFixture = <T = unknown>(name: string): { status: number; body: T } => JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8'))

type Json = Record<string, unknown>
/** A recorded (scrubbed) thread summary and message, used as templates for scripted mail. */
const T_SUMMARY = oiFixture<{ threads: Json[] }>('login2.threads.inbox').body.threads[0]!
const T_MESSAGE = oiFixture<{ messages: Json[] }>('login2.thread.1').body.messages[0]!
export const RECORDED_MAILBOXES = oiFixture<Json[]>('login2.mailboxes').body

export interface FakeThread {
  summary: Json
  messages: Json[]
}

interface User {
  password: string
  totp?: string
  mustChangePassword?: boolean
}

export class FakeOpenInbox {
  version = '1.0.0'
  setupComplete = true
  users = new Map<string, User>([['me@faysl.example', { password: 'correct horse battery' }]])
  /** Mailboxes (from the recording) and which login sees which: by default every login sees all of them. */
  mailboxes: Json[] = structuredClone(RECORDED_MAILBOXES)
  visible = new Map<string, number[]>()
  states = new Map<number, number>()
  threads = new Map<number, FakeThread>()
  /** Issue a fresh session token on every authenticated request (old one stops working): tests that cookies are kept. */
  rotateSessions = false
  /** Page size for thread lists, small so paging is exercised. */
  pageSize = 2
  /** Drop a field from thread summaries, as an API change would. */
  dropSummaryField: string | null = null
  /** Leave a mailbox's counter out of /sync, as an API change might. */
  omitState: number | null = null
  private nextId = 200000
  /** session token → user email; `pending` sessions are waiting for a 2FA code. */
  sessions = new Map<string, { email: string; pending: boolean }>()
  csrf = new Set<string>()
  failedLogins = 0
  maxFailedLogins = 5
  network = true
  /** Drafts saved through POST /drafts (the body as sent), by id; `status` moves to sent/failed on /send. */
  drafts = new Map<number, { input: Json; threadId: number; status: string }>()
  /** What POST /drafts/:id/send answers: 'sent', or 'failed' when no mail provider takes the message. */
  sendStatus = 'sent'
  /** Carry the request out, then drop the connection before the answer arrives (return true for that path). */
  dropAfter: ((path: string) => boolean) | null = null
  /** Attachment bytes by id. */
  files = new Map<number, Uint8Array>()
  /** Every request, for assertions: method, path and the headers sent. */
  requests: { method: string; path: string; headers: Record<string, string>; body?: unknown }[] = []
  private n = 0

  private bump(mailboxId: number) {
    this.states.set(mailboxId, (this.states.get(mailboxId) ?? 0) + 1)
  }

  /** Adds a thread to a mailbox (default: the first) built from the recorded one; returns its id. */
  addThread(over: Json = {}, mailboxId = this.mailboxes[0]!.id as number, messages = 1): number {
    const id = this.nextId++
    const at = 1_790_812_860_000 + id * 1000
    const summary = { ...structuredClone(T_SUMMARY), id, mailboxId, subject: `Thread ${id}`, snippet: `Snippet ${id}`, lastMessageAt: at, unreadCount: 1, messageCount: messages, ...over }
    const msgs = Array.from({ length: messages }, (_, i) => ({ ...structuredClone(T_MESSAGE), id: id * 10 + i, sentAt: at - (messages - 1 - i) * 60_000, html: `<p>Body ${id}.${i}</p>`, text: `Body ${id}.${i}` }))
    this.threads.set(id, { summary, messages: msgs })
    this.bump(mailboxId)
    return id
  }

  /** Changes a thread on the server side, as another device would. */
  changeThread(id: number, over: Json) {
    const t = this.threads.get(id)!
    Object.assign(t.summary, over)
    this.bump(t.summary.mailboxId as number)
  }

  deleteThread(id: number) {
    const t = this.threads.get(id)!
    this.threads.delete(id)
    this.bump(t.summary.mailboxId as number)
  }

  private visibleTo(email: string): Json[] {
    const ids = this.visible.get(email)
    return this.mailboxes.filter((m) => !ids || ids.includes(m.id as number))
  }

  /** The server forgets every CSRF token (as after a deploy): the next POST gets 403 csrf. */
  rotateCsrf() {
    this.csrf.clear()
  }

  private token(prefix: string) {
    return `${prefix}${++this.n}x${Math.random().toString(36).slice(2, 10)}`
  }

  /** Adds an attachment to a thread's last message; returns its id. `stored: false` = the server did not keep the file. */
  addAttachment(threadId: number, filename: string, bytes = new TextEncoder().encode('file bytes'), stored = true): number {
    const id = this.nextId++
    const m = this.threads.get(threadId)!.messages.at(-1)!
    m.attachments = [...((m.attachments as Json[] | undefined) ?? []), { id, filename, contentType: 'application/pdf', size: bytes.length, inline: false, contentId: null, stored }]
    this.files.set(id, bytes)
    return id
  }

  fetch: HttpFetch = async (raw, init) => {
    const res = await this.handle(raw, init)
    if (this.dropAfter?.(new URL(raw).pathname.replace(/^\/api/, ''))) throw new TypeError('fetch failed')
    return res
  }

  private handle: HttpFetch = async (raw, init) => {
    if (!this.network) throw new TypeError('fetch failed')
    const url = new URL(raw)
    const path = url.pathname.replace(/^\/api/, '')
    const body: unknown = init.body ? JSON.parse(init.body) : undefined
    this.requests.push({ method: init.method, path, headers: init.headers, body })
    const cookies = Object.fromEntries(
      (init.headers.cookie ?? '').split(';').filter(Boolean).map((c) => {
        const i = c.indexOf('=')
        return [c.slice(0, i).trim(), c.slice(i + 1).trim()]
      }),
    ) as Record<string, string>
    const set: string[] = []
    const reply = (status: number, json: unknown): HttpResponse => ({
      ok: status < 400,
      status,
      headers: { getSetCookie: () => set },
      json: async () => structuredClone(json),
    })
    const error = (status: number, code: string) => reply(status, { error: { code, message: 'fake' } })
    const reply200 = (json: unknown) => reply(200, json)
    const session = cookies.oi_session ? this.sessions.get(cookies.oi_session) : undefined

    if (init.method !== 'GET') {
      const header = init.headers['x-csrf-token']
      if (!cookies.oi_csrf || header !== cookies.oi_csrf || !this.csrf.has(header)) return error(403, 'csrf')
    }

    if (path === '/auth/session' && init.method === 'GET') {
      if (!cookies.oi_csrf || !this.csrf.has(cookies.oi_csrf)) {
        const t = this.token('csrf')
        this.csrf.add(t)
        set.push(`oi_csrf=${t}; Max-Age=31536000; Path=/; Secure; SameSite=Strict`)
      }
      const user = session && !session.pending ? { email: session.email } : null
      return reply(200, { setupComplete: this.setupComplete, instanceName: 'OpenInbox', version: this.version, storageMode: 'r2', remoteImages: 'block', user })
    }
    if (path === '/auth/login') {
      if (this.failedLogins >= this.maxFailedLogins) return error(429, 'rate_limited')
      const b = body as { email: string; password: string }
      const user = this.users.get(b.email)
      if (!user || user.password !== b.password) {
        this.failedLogins++
        return error(401, 'invalid_credentials')
      }
      const t = this.token('sess')
      this.sessions.set(t, { email: b.email, pending: !!user.totp })
      set.push(`oi_session=${t}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Strict`)
      return reply(200, { ok: true, mfaRequired: !!user.totp, mustChangePassword: !!user.mustChangePassword })
    }
    if (path === '/auth/2fa') {
      if (!session) return error(401, 'unauthorized')
      if ((body as { code: string }).code !== this.users.get(session.email)?.totp) return error(400, 'invalid_code')
      session.pending = false
      return reply(200, { ok: true })
    }
    if (path === '/auth/logout') {
      if (cookies.oi_session) this.sessions.delete(cookies.oi_session)
      set.push('oi_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict')
      return reply(200, { ok: true })
    }
    if (!session) return error(401, 'unauthorized')
    if (session.pending) return error(401, 'mfa_required')
    if (this.rotateSessions) {
      this.sessions.delete(cookies.oi_session!)
      const t = this.token('sess')
      this.sessions.set(t, session)
      set.push(`oi_session=${t}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Strict`)
    }
    const mine = this.visibleTo(session.email)
    const mineIds = new Set(mine.map((m) => m.id as number))
    const summary = (t: FakeThread) => {
      const s = structuredClone(t.summary)
      if (this.dropSummaryField) delete s[this.dropSummaryField]
      return s
    }
    if (path === '/mailboxes') return reply(200, mine.map((m) => ({ ...m, state: this.states.get(m.id as number) ?? 0 })))
    if (path === '/sync') {
      const listed = mine.filter((m) => m.id !== this.omitState)
      return reply(200, { states: Object.fromEntries(listed.map((m) => [String(m.id), this.states.get(m.id as number) ?? 0])) })
    }
    if (path === '/threads' && init.method === 'GET') {
      const mbx = url.searchParams.get('mailbox')
      const view = url.searchParams.get('view')
      const inView = (f: string) => (view === 'spam' ? f === 'spam' : view === 'trash' ? f === 'trash' : view === 'allmail' ? f !== 'spam' && f !== 'trash' : f === view)
      const all = [...this.threads.values()]
        .filter((t) => mineIds.has(t.summary.mailboxId as number) && (!mbx || mbx === 'all' || String(t.summary.mailboxId) === mbx) && inView(t.summary.folder as string))
        .sort((a, b) => (b.summary.lastMessageAt as number) - (a.summary.lastMessageAt as number))
      const start = Number(url.searchParams.get('cursor') ?? 0)
      const page = all.slice(start, start + this.pageSize)
      return reply(200, { threads: page.map(summary), nextCursor: start + this.pageSize < all.length ? String(start + this.pageSize) : null })
    }
    const thread = /^\/threads\/(\d+)$/.exec(path)
    if (thread && init.method === 'GET') {
      const t = this.threads.get(Number(thread[1]))
      if (!t || !mineIds.has(t.summary.mailboxId as number)) return error(404, 'not_found')
      return reply(200, { thread: summary(t), messages: t.messages.map((m) => ({ ...m, ...(m.htmlDeferred ? { html: null } : {}) })), notes: [], canSend: true })
    }
    const bodyPath = /^\/messages\/(\d+)\/body$/.exec(path)
    if (bodyPath) {
      const m = [...this.threads.values()].flatMap((t) => t.messages).find((x) => x.id === Number(bodyPath[1]))
      return m ? reply(200, { text: m.text, html: m.html, headers: [] }) : error(404, 'not_found')
    }
    if (path === '/drafts' && init.method === 'POST') {
      const b = body as Json
      const box = mine.find((m) => m.id === b.mailboxId)
      if (!box) return error(404, 'not_found')
      if (!box.canSend) return error(403, 'forbidden')
      if (b.from !== box.address) return error(400, 'bad_from')
      const reply = b.replyToMessageId as number | null
      const parent = reply === null ? undefined : [...this.threads.values()].find((t) => t.messages.some((m) => m.id === reply))
      if (reply !== null && !parent) return error(404, 'not_found')
      const id = this.nextId++
      const threadId = parent ? (parent.summary.id as number) : this.nextId++
      this.drafts.set(id, { input: b, threadId, status: 'draft' })
      return reply200({ id, threadId, attachments: [] })
    }
    const draft = /^\/drafts\/(\d+)(\/send)?$/.exec(path)
    if (draft) {
      const d = this.drafts.get(Number(draft[1]))
      if (!d || d.status !== 'draft') return error(404, 'not_found')
      if (init.method === 'DELETE') {
        this.drafts.delete(Number(draft[1]))
        return reply200({ ok: true })
      }
      if (!draft[2]) return error(404, 'not_found')
      const to = [d.input.to, d.input.cc, d.input.bcc].flat() as unknown[]
      if (!to.length) return error(400, 'bad_request')
      d.status = this.sendStatus
      this.bump(d.input.mailboxId as number)
      return reply200(this.sendStatus === 'failed' ? { status: 'failed', error: 'No provider accepted it' } : { status: this.sendStatus })
    }
    const file = /^\/attachments\/(\d+)$/.exec(path)
    if (file) {
      const bytes = this.files.get(Number(file[1]))
      if (!bytes) return error(404, 'not_found')
      return { ok: true, status: 200, headers: { getSetCookie: () => set }, json: async () => null, arrayBuffer: async () => bytes.slice().buffer }
    }
    if (path === '/threads/actions') {
      const b = body as unknown as { threadIds: number[]; action: string }
      for (const id of b.threadIds) {
        const t = this.threads.get(id)
        if (!t || !mineIds.has(t.summary.mailboxId as number)) return error(404, 'not_found')
        const s = t.summary
        if (b.action === 'read') s.unreadCount = 0
        else if (b.action === 'unread') s.unreadCount = 1
        else if (b.action === 'star') s.starred = true
        else if (b.action === 'unstar') s.starred = false
        else if (b.action === 'archive') s.folder = 'archive'
        else if (b.action === 'trash') s.folder = 'trash'
        else if (b.action === 'inbox') s.folder = 'inbox'
        else return error(400, 'bad_action')
        this.bump(s.mailboxId as number)
      }
      return reply(200, { ok: true })
    }
    return error(404, 'not_found')
  }
}
