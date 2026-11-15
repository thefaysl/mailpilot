// OpenInbox as a MailSession (the provider contract in ../provider.ts). Rows are threads (OpenInbox is thread-based).
// Shapes follow tests/fixtures/openinbox (recorded 2026-11-15): mailboxes, /sync states, thread summaries, a thread
// with its messages. Parts not yet seen live (multi-message threads, sent mail, attachments, deferred bodies) follow
// the owner's API notes and are schema-checked, so a mismatch fails as `bad_response` instead of showing wrong mail.
import { z } from 'zod'
import type { Body, Folder, MailSession, MessageRecord, ProviderAction, SyncResult, SyncStore } from '../provider'
import { OpenInboxError, type OpenInboxClient } from './client'

const Id = z.number().int().nonnegative() // up to ~1.2e14: exact in a double; stored as strings
const Person = z.object({ name: z.string().nullable().optional(), address: z.string() })
const Mailbox = z.object({
  id: Id,
  address: z.string(),
  canSend: z.boolean(),
  labels: z.array(z.object({ id: Id, name: z.string() })).default([]),
})
const Mailboxes = z.array(Mailbox)
const SyncStates = z.object({ states: z.record(z.string(), z.number()) })
/**
 * Folder values a thread can have (the owner's API notes list these views; `allmail`, `starred` and `assigned` are views,
 * not folders). An unknown value fails the sync as bad_response instead of silently dropping the thread from Inbox.
 */
const FolderName = z.enum(['inbox', 'archive', 'sent', 'drafts', 'spam', 'trash', 'snoozed', 'scheduled'])
const ThreadSummary = z.object({
  id: Id,
  mailboxId: Id,
  folder: FolderName,
  subject: z.string().nullable(),
  snippet: z.string().nullable(),
  participants: z.array(Person).default([]),
  unreadCount: z.number(),
  starred: z.boolean(),
  lastMessageAt: z.number(),
  lastSentAt: z.number().nullable(),
  labels: z.array(Id).default([]),
})
type ThreadSummary = z.infer<typeof ThreadSummary>
const ThreadPage = z.object({ threads: z.array(ThreadSummary), nextCursor: z.string().nullable() })
const Message = z.object({
  id: Id,
  from: Person.nullable(),
  sentAt: z.number().nullable(),
  text: z.string().nullable(),
  html: z.string().nullable(),
  htmlDeferred: z.boolean().default(false),
  truncated: z.boolean().default(false),
  attachments: z.array(z.unknown()).default([]),
})
const ThreadDetail = z.object({ thread: ThreadSummary, messages: z.array(Message) })
const FullBody = z.object({ text: z.string().nullable(), html: z.string().nullable() })

/** OpenInbox folder → the folder ids the app already uses (so All inboxes and the Trash/Spam rule work as for Gmail). */
// snoozed and scheduled threads are in no folder the app shows until OpenInbox moves them back.
const FOLDER: Partial<Record<z.infer<typeof FolderName>, string>> = { inbox: 'INBOX', archive: 'ARCHIVE', sent: 'SENT', drafts: 'DRAFT', spam: 'SPAM', trash: 'TRASH' }
const SYSTEM: Folder[] = [
  { id: 'INBOX', name: 'INBOX', type: 'system' },
  { id: 'STARRED', name: 'STARRED', type: 'system' },
  { id: 'SENT', name: 'SENT', type: 'system' },
  { id: 'ARCHIVE', name: 'ARCHIVE', type: 'system' },
  { id: 'DRAFT', name: 'DRAFT', type: 'system' },
  { id: 'SPAM', name: 'SPAM', type: 'system' },
  { id: 'TRASH', name: 'TRASH', type: 'system' },
]
/** Lists fetched per mailbox when its change counter moves. allmail + spam + trash covers every folder. */
const VIEWS = ['allmail', 'spam', 'trash'] as const
const ACTION: Record<ProviderAction, string> = { read: 'read', unread: 'unread', star: 'star', unstar: 'unstar', archive: 'archive', trash: 'trash', untrash: 'inbox' }
export const OPENINBOX_LIMIT = 300

const format = (p: { name?: string | null; address: string }) => (p.name ? `${p.name} <${p.address}>` : p.address)
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export function labelsOf(t: ThreadSummary): string[] {
  const out = new Set<string>()
  const folder = FOLDER[t.folder]
  if (folder) out.add(folder)
  if (t.unreadCount > 0) out.add('UNREAD')
  if (t.starred) out.add('STARRED')
  if (t.lastSentAt !== null) out.add('SENT')
  for (const l of t.labels) out.add(`label:${l}`)
  return [...out]
}

function toRecord(t: ThreadSummary, mailboxAddress: string): MessageRecord {
  const other = t.participants.find((p) => p.address.toLowerCase() !== mailboxAddress.toLowerCase()) ?? t.participants[0]
  return {
    id: String(t.id),
    threadId: String(t.id),
    labelIds: labelsOf(t),
    from: other ? format(other) : '',
    to: mailboxAddress, // which of your mailboxes it is in
    cc: '',
    subject: t.subject ?? '',
    snippet: t.snippet ?? '',
    date: t.lastMessageAt,
    unread: t.unreadCount > 0,
    starred: t.starred,
  }
}

export interface OpenInboxSyncOptions {
  /** Mailbox ids another connected login on the same server already syncs (one owner per mailbox: no duplicates). */
  exclude?: ReadonlySet<string>
  limit?: number
}

/**
 * Reads /sync first: if no synced mailbox's counter moved since the stored cursor, nothing else is fetched (the free
 * Cloudflare D1 tier has daily read limits). Otherwise refetches each mailbox's lists and replaces the cached window
 * in one transaction. The cursor is the per-mailbox counters, so it also records which mailboxes this login owns.
 */
export async function syncOpenInbox(client: OpenInboxClient, store: SyncStore, opts: OpenInboxSyncOptions = {}): Promise<SyncResult> {
  const limit = opts.limit ?? OPENINBOX_LIMIT
  const mailboxes = (await client.get('/mailboxes', Mailboxes)).filter((m) => !opts.exclude?.has(String(m.id)))
  const { states } = await client.get('/sync', SyncStates)
  // Every owned mailbox needs its counter: a missing one would be stored as unchanged and its new mail never fetched.
  if (mailboxes.some((m) => !Number.isInteger(states[String(m.id)]))) throw new OpenInboxError('bad_response')
  const cursor = JSON.stringify(Object.fromEntries(mailboxes.map((m) => [String(m.id), states[String(m.id)]])))
  const previous = store.cursor()
  if (previous === cursor) return { kind: 'incremental', upserted: 0, deleted: 0 }

  const records = new Map<string, MessageRecord>()
  for (const m of mailboxes) {
    for (const view of VIEWS) {
      let next: string | null = null
      let seen = 0
      do {
        const q: string = `/threads?mailbox=${m.id}&view=${view}${next ? `&cursor=${encodeURIComponent(next)}` : ''}`
        const page = await client.get(q, ThreadPage)
        for (const t of page.threads) if (!records.has(String(t.id))) records.set(String(t.id), toRecord(t, m.address))
        seen += page.threads.length
        next = page.nextCursor
      } while (next && seen < limit)
    }
  }
  const user = new Map<string, Folder>()
  for (const m of mailboxes) for (const l of m.labels) user.set(`label:${l.id}`, { id: `label:${l.id}`, name: l.name, type: 'user' })
  const upserts = [...records.values()]
  store.apply({ labels: [...SYSTEM, ...user.values()], upserts, deletes: [], cursor, keepOnly: upserts.map((r) => r.id) })
  return { kind: previous === null ? 'initial' : 'incremental', upserted: upserts.length, deleted: 0 }
}

/** A whole thread as one document: each message's (unsanitized) body under a small escaped header line. */
async function threadBody(client: OpenInboxClient, id: string): Promise<Body> {
  const { messages } = await client.get(`/threads/${encodeURIComponent(id)}`, ThreadDetail)
  const parts: { m: z.infer<typeof Message>; html: string | null; text: string | null }[] = []
  for (const m of messages) {
    const full = m.htmlDeferred || m.truncated ? await client.get(`/messages/${m.id}/body`, FullBody) : m
    parts.push({ m, html: full.html, text: full.text })
  }
  const attachmentCount = messages.reduce((n, m) => n + m.attachments.length, 0)
  if (parts.length === 1) return { html: parts[0]!.html, text: parts[0]!.text, attachmentCount }
  const when = (ms: number | null) => (ms === null ? '' : new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC')
  const head = (m: z.infer<typeof Message>) => `${m.from ? format(m.from) : ''} · ${when(m.sentAt)}`
  if (parts.every((p) => p.html === null)) {
    return { html: null, text: parts.map((p) => `${head(p.m)}\n\n${p.text ?? ''}`).join('\n\n────────\n\n'), attachmentCount }
  }
  const html = parts
    .map((p) => `<div><p><b>${esc(head(p.m))}</b></p>${p.html ?? `<pre>${esc(p.text ?? '')}</pre>`}</div>`)
    .join('<hr>')
  return { html, text: null, attachmentCount }
}

export function openInboxSession(client: OpenInboxClient, opts: OpenInboxSyncOptions = {}): MailSession {
  return {
    sync: (store) => syncOpenInbox(client, store, opts),
    body: (id) => threadBody(client, id),
    act: async (id, action) => {
      await client.post('/threads/actions', z.unknown(), { threadIds: [Number(id)], action: ACTION[action] })
      // The action's answer is not documented; read the thread back so the app shows the confirmed state.
      const { thread } = await client.get(`/threads/${encodeURIComponent(id)}`, ThreadDetail)
      return labelsOf(thread)
    },
  }
}
