export const IPC = {
  getInfo: 'app:getInfo',
  listAccounts: 'accounts:list',
  checkAccounts: 'accounts:check',
  connectGmail: 'accounts:connectGmail',
  connectImap: 'accounts:connectImap',
  disconnectAccount: 'accounts:disconnect',
  syncMail: 'mail:sync',
  listLabels: 'mail:listLabels',
  listMessages: 'mail:listMessages',
  openMessage: 'mail:openMessage',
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

export type ProviderType = 'gmail' | 'imap'

/** IMAP account form. Always implicit TLS (e.g. port 993); there is no plaintext option. */
export interface ImapSettings {
  email: string
  host: string
  port: number
  /** Empty means the email address. */
  username: string
  password: string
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
  | 'failed'

export type ConnectResult =
  | { ok: true; account: AccountSummary }
  | { ok: false; error: ConnectError; /** Sanitized error code, e.g. `invalid_request` or `tls`. */ detail?: string }

export interface LabelSummary {
  id: string
  name: string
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
  | { ok: true; message: MessageSummary; accountEmail: string; bodyUrl: string | null; attachmentCount: number }
  | { ok: false; error: SyncState | 'not_found' }

export interface MailpilotApi {
  getInfo(): Promise<AppInfo>
  listAccounts(): Promise<AccountSummary[]>
  /** Refreshes each account's token once to detect expired or revoked sign-ins. */
  checkAccounts(): Promise<AccountSummary[]>
  /** Opens Google sign-in in the system browser. A new call cancels a pending one. */
  connectGmail(): Promise<ConnectResult>
  /** Verifies an IMAP login and saves the server and login to the vault. */
  connectImap(settings: ImapSettings): Promise<ConnectResult>
  disconnectAccount(id: string): Promise<void>
  /** Syncs every connected account; resolves when done. */
  syncMail(): Promise<SyncStatus[]>
  listLabels(accountId: string): Promise<LabelSummary[]>
  listMessages(accountId: string, labelId: string): Promise<MessageSummary[]>
  /** Fetches and sanitizes the body on first open (cached afterwards). */
  openMessage(accountId: string, messageId: string): Promise<OpenMessageResult>
}
