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

export type SyncState = 'ok' | 'offline' | 'auth_expired' | 'rate_limited' | 'error'

export interface SyncStatus {
  accountId: string
  state: SyncState
}

export type OpenMessageResult =
  | { ok: true; message: MessageSummary; labels: string[]; accountEmail: string; provider: ProviderType; bodyUrl: string | null; attachmentCount: number }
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
}
