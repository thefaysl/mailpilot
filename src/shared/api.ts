export const IPC = {
  getInfo: 'app:getInfo',
  listAccounts: 'accounts:list',
  checkAccounts: 'accounts:check',
  connectGmail: 'accounts:connectGmail',
  disconnectAccount: 'accounts:disconnect',
} as const

export interface AppInfo {
  appVersion: string
  electronVersion: string
  schemaVersion: number
  fts5: boolean
}

export type AccountStatus = 'connected' | 'auth_expired'

export interface AccountSummary {
  id: string
  provider: 'gmail'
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
  | 'failed'

export type ConnectResult =
  | { ok: true; account: AccountSummary }
  | { ok: false; error: ConnectError; /** Sanitized OAuth error code, e.g. `invalid_request`. */ detail?: string }

export interface MailpilotApi {
  getInfo(): Promise<AppInfo>
  listAccounts(): Promise<AccountSummary[]>
  /** Refreshes each account's token once to detect expired or revoked sign-ins. */
  checkAccounts(): Promise<AccountSummary[]>
  /** Opens Google sign-in in the system browser. A new call cancels a pending one. */
  connectGmail(): Promise<ConnectResult>
  disconnectAccount(id: string): Promise<void>
}
