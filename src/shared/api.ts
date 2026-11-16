export const IPC = {
  getInfo: 'app:getInfo',
  listAccounts: 'accounts:list',
  checkAccounts: 'accounts:check',
  connectGmail: 'accounts:connectGmail',
  connectOpenInbox: 'accounts:connectOpenInbox',
  disconnectAccount: 'accounts:disconnect',
  syncMail: 'mail:sync',
  listLabels: 'mail:listLabels',
  listMessages: 'mail:listMessages',
  openMessage: 'mail:openMessage',
  messageAction: 'mail:messageAction',
  unreadCounts: 'mail:unreadCounts',
  saveAttachment: 'mail:saveAttachment',
  listOutbox: 'outbox:list',
  saveDraft: 'outbox:save',
  sendDraft: 'outbox:send',
  deleteDraft: 'outbox:delete',
  replyDraft: 'outbox:reply',
} as const

/** Custom scheme that serves sanitized message bodies into a sandboxed iframe. */
export const MESSAGE_SCHEME = 'mailpilot-message'

export interface AppInfo {
  appVersion: string
  electronVersion: string
  schemaVersion: number
  fts5: boolean
}

export type AccountStatus = 'connected' | 'auth_expired'

export type ProviderType = 'gmail' | 'openinbox'
export const PROVIDER_NAMES: Record<ProviderType, string> = { gmail: 'Gmail', openinbox: 'OpenInbox' }

/** OpenInbox sign-in form. The password is used once to sign in and never stored. */
export interface OpenInboxSettings {
  /** e.g. `mail.faysl.shop` or `https://mail.faysl.shop`; https only. */
  server: string
  email: string
  password: string
  /** 6-digit 2FA or recovery code; empty when not needed. */
  code: string
}

export interface AccountSummary {
  id: string
  provider: ProviderType
  email: string
  status: AccountStatus
}

/** Short codes only; the renderer maps them to text. Never carries tokens or provider bodies. */
export type ConnectError =
  | 'not_configured'
  | 'secure_storage_unavailable'
  | 'cancelled'
  | 'access_denied'
  | 'timeout'
  | 'network'
  | 'auth_failed'
  | 'mfa_required'
  | 'password_change_required'
  | 'rate_limited'
  | 'unsupported_server'
  | 'failed'

export type ConnectResult =
  | { ok: true; account: AccountSummary }
  | { ok: false; error: ConnectError; /** Sanitized OAuth error code, e.g. `invalid_request`. */ detail?: string }

export interface LabelSummary {
  id: string
  name: string
}

/** What the message list shows. `accountId: null` means every account: the unified inbox. */
export interface MessageQuery {
  accountId: string | null
  labelId: string
  unreadOnly: boolean
  starredOnly: boolean
}

export interface MessageSummary {
  accountId: string
  id: string
  from: string
  to: string
  cc: string
  subject: string
  snippet: string
  /** Epoch ms. */
  date: number
  unread: boolean
  starred: boolean
}

/** `filename` is the sender's name for the file: show it as text only. */
export interface AttachmentSummary {
  id: string
  filename: string
  mimeType: string
  size: number
}

export type SyncState = 'ok' | 'offline' | 'auth_expired' | 'rate_limited' | 'error'

export interface SyncStatus {
  accountId: string
  state: SyncState
}

export type OpenMessageResult =
  | { ok: true; message: MessageSummary; labels: string[]; accountEmail: string; provider: ProviderType; bodyUrl: string | null; attachments: AttachmentSummary[] }
  | { ok: false; error: SyncState | 'not_found' }

/**
 * Whether a message with these labels belongs in a label view. Like Gmail's own UI, Trash and Spam hide a message from
 * every other label: Gmail keeps the message's other labels (possibly INBOX) when it is trashed.
 * `listMessages` in main applies the same rule in SQL.
 */
export function visibleIn(labels: string[], labelId: string): boolean {
  const hidden = labelId !== 'TRASH' && labelId !== 'SPAM' && labels.some((l) => l === 'TRASH' || l === 'SPAM')
  return labels.includes(labelId) && !hidden
}

export const MESSAGE_ACTIONS = ['read', 'unread', 'star', 'unstar', 'archive', 'trash', 'untrash'] as const
export type MessageAction = (typeof MESSAGE_ACTIONS)[number]

/** `ok: true` only after Gmail confirmed the change; `message` and `labels` are Gmail's answer, not a guess. */
export type ActionResult =
  | { ok: true; message: MessageSummary; labels: string[] }
  | { ok: false; error: SyncState | 'not_found' | 'needs_permission' }

export type OutboxState = 'draft' | 'queued' | 'sending' | 'sent' | 'failed' | 'unknown'

/** What the compose window saves. To/Cc/Bcc are the text as typed; they are checked when the message is sent. */
export interface DraftInput {
  /** null = a new draft. */
  id: string | null
  /** The account it is sent from. */
  accountId: string | null
  to: string
  cc: string
  bcc: string
  subject: string
  body: string
  /** The message (same account) this answers; null for a new or forwarded message. */
  replyTo: string | null
}

export interface OutboxItem extends DraftInput {
  id: string
  /**
   * `sent` only after the provider returned an id. `failed`: the provider refused it, nothing went out. `unknown`: it
   * may have been delivered (the connection dropped or the app quit mid-send); check Sent before sending again.
   */
  state: OutboxState
  /** A short code for failed/unknown (e.g. unauthorized, rate_limited, network, interrupted). */
  error: string | null
  updatedAt: number
}

export type SendOutcome =
  | { ok: true; item: OutboxItem }
  /** Nothing was queued: the message has to be fixed first (or is already being sent). */
  | { ok: false; error: 'not_found' | 'busy' | 'no_account' | 'bad_recipients' | 'no_recipients' }

export const REPLY_MODES = ['reply', 'replyAll', 'forward'] as const
export type ReplyMode = (typeof REPLY_MODES)[number]

export type SaveAttachmentResult = { ok: true; name: string } | { ok: false; error: SyncState | 'not_found' | 'save_failed' }

export interface MailpilotApi {
  getInfo(): Promise<AppInfo>
  listAccounts(): Promise<AccountSummary[]>
  /** Refreshes each account's token once to detect expired or revoked sign-ins. */
  checkAccounts(): Promise<AccountSummary[]>
  /** Opens Google sign-in in the system browser. A new call cancels a pending one. */
  connectGmail(): Promise<ConnectResult>
  /** Signs in to an OpenInbox server; answers `mfa_required` when a 2FA code is needed. */
  connectOpenInbox(settings: OpenInboxSettings): Promise<ConnectResult>
  disconnectAccount(id: string): Promise<void>
  /** Syncs every connected account; resolves when done. */
  syncMail(): Promise<SyncStatus[]>
  listLabels(accountId: string): Promise<LabelSummary[]>
  /** Newest first across the chosen account, or across all accounts when `accountId` is null. */
  listMessages(query: MessageQuery): Promise<MessageSummary[]>
  /** Fetches and sanitizes the body on first open (cached afterwards). */
  openMessage(accountId: string, messageId: string): Promise<OpenMessageResult>
  /** Changes a message at Gmail; the local copy changes only after Gmail confirms. */
  messageAction(accountId: string, messageId: string, action: MessageAction): Promise<ActionResult>
  /** Unread messages in each account's Inbox. */
  unreadCounts(): Promise<{ accountId: string; unread: number }[]>
  /** Downloads one attachment into Downloads/Harbor Mail under a safe name and shows it in Finder. Never opens it. */
  saveAttachment(accountId: string, messageId: string, attachmentId: string): Promise<SaveAttachmentResult>
  /** Drafts and messages not confirmed sent, newest first. */
  listOutbox(): Promise<OutboxItem[]>
  /** Creates or updates a draft; null if it can no longer be edited (it is being sent or was sent). */
  saveDraft(draft: DraftInput): Promise<OutboxItem | null>
  /** Sends a saved draft and resolves with its final state: `sent` only once the provider confirmed it. */
  sendDraft(id: string): Promise<SendOutcome>
  deleteDraft(id: string): Promise<boolean>
  /** A prefilled (unsaved) reply or forward of a message. */
  replyDraft(accountId: string, messageId: string, mode: ReplyMode): Promise<DraftInput | null>
}
