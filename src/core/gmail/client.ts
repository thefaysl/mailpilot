// Gmail REST client. Response shapes are taken from the recorded fixtures in tests/fixtures/gmail.
// Portable: injected fetch and token source, no Node/DOM APIs.
import { z } from 'zod'
import type { Fetch } from '../google/oauth'

export const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me'

const Header = z.object({ name: z.string(), value: z.string() })

export interface GmailPart {
  partId?: string
  mimeType: string
  filename?: string
  headers?: { name: string; value: string }[]
  body?: { size: number; data?: string; attachmentId?: string }
  parts?: GmailPart[]
}
const Part: z.ZodType<GmailPart> = z.lazy(() =>
  z.object({
    partId: z.string().optional(),
    mimeType: z.string(),
    filename: z.string().optional(),
    headers: z.array(Header).optional(),
    body: z.object({ size: z.number(), data: z.string().optional(), attachmentId: z.string().optional() }).optional(),
    parts: z.array(Part).optional(),
  }),
)

const Ref = z.object({ id: z.string(), threadId: z.string() })

export const Message = z.object({
  id: z.string(),
  threadId: z.string(),
  labelIds: z.array(z.string()).default([]),
  snippet: z.string().default(''),
  payload: Part,
  sizeEstimate: z.number().optional(),
  historyId: z.string(),
  internalDate: z.string(),
})
export type GmailMessage = z.infer<typeof Message>

const Profile = z.object({ emailAddress: z.string(), historyId: z.string() })
const Labels = z.object({
  labels: z.array(z.object({ id: z.string(), name: z.string(), type: z.enum(['system', 'user']) })),
})
export type GmailLabel = z.infer<typeof Labels>['labels'][number]
/** What modify/trash/untrash return (recorded fixtures): the message's id and its labels after the change. */
const Changed = z.object({ id: z.string(), threadId: z.string(), labelIds: z.array(z.string()).default([]) })
export type GmailChanged = z.infer<typeof Changed>
const AttachmentBody = z.object({ size: z.number(), data: z.string() })
const MessageList = z.object({ messages: z.array(Ref).default([]), nextPageToken: z.string().optional() })
const History = z.object({
  history: z
    .array(
      z.object({
        id: z.string(),
        messages: z.array(Ref).optional(),
        messagesAdded: z.array(z.object({ message: Ref })).optional(),
        messagesDeleted: z.array(z.object({ message: Ref })).optional(),
        labelsAdded: z.array(z.object({ message: Ref })).optional(),
        labelsRemoved: z.array(z.object({ message: Ref })).optional(),
      }),
    )
    .default([]),
  historyId: z.string(),
  nextPageToken: z.string().optional(),
})
export type GmailHistoryPage = z.infer<typeof History>
const ErrorBody = z.object({
  error: z.object({ code: z.number(), errors: z.array(z.object({ reason: z.string() })).optional() }),
})

export type GmailErrorCode =
  | 'not_found'
  | 'unauthorized'
  | 'rate_limited'
  /** The token lacks a scope (e.g. a read-only grant asked to modify): the user must reconnect. */
  | 'insufficient_scope'
  | 'network'
  | 'bad_response'
  | `http_${number}`

/** Carries a short code only, never response bodies or tokens. */
export class GmailError extends Error {
  constructor(readonly code: GmailErrorCode) {
    super(`Gmail error: ${code}`)
  }
}

const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded'])

export class GmailClient {
  constructor(
    private readonly fetch: Fetch,
    private readonly token: () => Promise<string>,
    private readonly base = GMAIL_API,
  ) {}

  private get<S extends z.ZodType>(schema: S, path: string, params: [string, string][] = []): Promise<z.infer<S>> {
    return this.call('GET', schema, path, params)
  }

  private post<S extends z.ZodType>(schema: S, path: string, body?: unknown): Promise<z.infer<S>> {
    return this.call('POST', schema, path, [], body)
  }

  private async call<S extends z.ZodType>(method: 'GET' | 'POST', schema: S, path: string, params: [string, string][], body?: unknown): Promise<z.infer<S>> {
    const url = new URL(this.base + path)
    for (const [k, v] of params) url.searchParams.append(k, v)
    const headers: Record<string, string> = { authorization: `Bearer ${await this.token()}` }
    if (body !== undefined) headers['content-type'] = 'application/json'
    let res: Awaited<ReturnType<Fetch>>
    try {
      res = await this.fetch(url.href, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) })
    } catch {
      throw new GmailError('network')
    }
    const json: unknown = await res.json().catch(() => null)
    if (!res.ok) {
      const reason = ErrorBody.safeParse(json).data?.error.errors?.[0]?.reason ?? ''
      if (res.status === 404) throw new GmailError('not_found')
      if (res.status === 401) throw new GmailError('unauthorized')
      if (res.status === 429 || (res.status === 403 && RATE_LIMIT_REASONS.has(reason))) throw new GmailError('rate_limited')
      if (res.status === 403 && reason === 'insufficientPermissions') throw new GmailError('insufficient_scope')
      throw new GmailError(`http_${res.status}`)
    }
    const parsed = schema.safeParse(json)
    if (!parsed.success) throw new GmailError('bad_response')
    return parsed.data
  }

  /** Resolves once a token is in hand, without making a request: sign-in problems surface here. */
  async ready(): Promise<void> {
    await this.token()
  }

  profile() {
    return this.get(Profile, '/profile')
  }

  async labels(): Promise<GmailLabel[]> {
    return (await this.get(Labels, '/labels')).labels
  }

  listMessages(pageToken?: string, maxResults = 100) {
    const p: [string, string][] = [['maxResults', String(maxResults)]]
    if (pageToken) p.push(['pageToken', pageToken])
    return this.get(MessageList, '/messages', p)
  }

  metadata(id: string): Promise<GmailMessage> {
    return this.get(Message, `/messages/${encodeURIComponent(id)}`, [
      ['format', 'metadata'],
      ...['From', 'To', 'Cc', 'Subject', 'Date'].map((h): [string, string] => ['metadataHeaders', h]),
    ])
  }

  full(id: string): Promise<GmailMessage> {
    return this.get(Message, `/messages/${encodeURIComponent(id)}`, [['format', 'full']])
  }

  /** Throws GmailError('not_found') when startHistoryId is too old: the caller must resync. */
  history(startHistoryId: string, pageToken?: string): Promise<GmailHistoryPage> {
    const p: [string, string][] = [['startHistoryId', startHistoryId], ['maxResults', '500']]
    if (pageToken) p.push(['pageToken', pageToken])
    return this.get(History, '/history', p)
  }

  /** Adds/removes labels (read = remove UNREAD, star = add STARRED, archive = remove INBOX). */
  modify(id: string, add: string[], remove: string[]): Promise<GmailChanged> {
    return this.post(Changed, `/messages/${encodeURIComponent(id)}/modify`, { addLabelIds: add, removeLabelIds: remove })
  }

  trash(id: string): Promise<GmailChanged> {
    return this.post(Changed, `/messages/${encodeURIComponent(id)}/trash`)
  }

  untrash(id: string): Promise<GmailChanged> {
    return this.post(Changed, `/messages/${encodeURIComponent(id)}/untrash`)
  }

  /** The headers a reply needs to thread onto this message. */
  threading(id: string): Promise<GmailMessage> {
    return this.get(Message, `/messages/${encodeURIComponent(id)}`, [
      ['format', 'metadata'],
      ['metadataHeaders', 'Message-ID'],
      ['metadataHeaders', 'References'],
    ])
  }

  /** Sends an RFC 5322 message (base64url). Answers with the new message's id only when Gmail accepted it. */
  send(raw: string, threadId?: string): Promise<GmailChanged> {
    return this.post(Changed, '/messages/send', { raw, ...(threadId && { threadId }) })
  }

  /** `attachmentId` is the short-lived token from a `full` message fetched just before. */
  attachment(messageId: string, attachmentId: string) {
    return this.get(AttachmentBody, `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`)
  }
}
