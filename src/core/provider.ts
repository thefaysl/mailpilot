// The provider contract (P3b): every mail account type implements MailSession, so the app's sync, reading and actions
// have no provider-specific code paths. Extracted from two real shapes: Gmail (messages with labels, history IDs) and
// OpenInbox (threads in folders, a /sync change counter). Portable: no Node, Electron or DOM.

import type { OutgoingMessage } from './compose'

/** One row in the message list: a Gmail message or an OpenInbox thread. */
export interface MessageRecord {
  id: string
  threadId: string
  /** Gmail label ids or the equivalent folder ids (INBOX, SENT, ARCHIVE, SPAM, TRASH, STARRED, UNREAD, …). */
  labelIds: string[]
  from: string
  to: string
  cc: string
  subject: string
  snippet: string
  /** Epoch ms the provider received (or last updated) it; never the sender-controlled Date header. */
  date: number
  unread: boolean
  starred: boolean
}

export interface Folder {
  id: string
  name: string
  type: 'system' | 'user'
}

export interface Changes {
  labels: Folder[]
  upserts: MessageRecord[]
  deletes: string[]
  cursor: string
  /** Drop this account's cached messages first (expired-history resync), in the same transaction. */
  replace?: boolean
  /** The provider sent a complete window: drop this account's cached items not listed here, in the same transaction. */
  keepOnly?: string[]
}

export interface SyncStore {
  cursor(): string | null
  /** Must apply all changes and the cursor atomically. Upserts are idempotent by id. */
  apply(changes: Changes): void
}

export interface SyncResult {
  kind: 'initial' | 'incremental' | 'resync'
  upserted: number
  deleted: number
}

/** A file attached to a message. `id` is stable for the message: a Gmail part id or an OpenInbox attachment id. */
export interface AttachmentInfo {
  id: string
  /** As the sender named it: untrusted. The app derives a safe file name before writing anything. */
  filename: string
  mimeType: string
  size: number
}

/** Raw (unsanitized) body. The app sanitizes it before storing or showing it. */
export interface Body {
  html: string | null
  text: string | null
  attachments: AttachmentInfo[]
}

export interface AttachmentData {
  filename: string
  mimeType: string
  data: Uint8Array
}

export type ProviderAction = 'read' | 'unread' | 'star' | 'unstar' | 'archive' | 'trash' | 'untrash'

export interface MailSession {
  sync(store: SyncStore): Promise<SyncResult>
  body(id: string): Promise<Body>
  /** Changes the item at the provider; resolves with its labels as the provider reports them afterwards. */
  act(id: string, action: ProviderAction): Promise<string[]>
  /** Downloads one attachment of an item, on demand. */
  attachment(id: string, attachmentId: string): Promise<AttachmentData>
  /**
   * Sends a message from this account. Resolves with the provider's id for it only once the provider accepted it.
   * Rejects with a SendError (../compose) that says whether the message may have gone out anyway.
   */
  send(message: OutgoingMessage): Promise<{ id: string }>
}

/**
 * Provider errors (GmailError, OpenInboxError) carry a short `code`. Shared codes: not_found, unauthorized,
 * rate_limited, network, bad_response; Gmail also has insufficient_scope.
 */
export function errorCode(e: unknown): string | undefined {
  return e instanceof Error && 'code' in e && typeof (e as { code: unknown }).code === 'string' ? (e as { code: string }).code : undefined
}
