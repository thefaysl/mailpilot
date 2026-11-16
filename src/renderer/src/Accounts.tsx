import { useRef, useState, type FormEvent } from 'react'
import { Dot } from './ui/dot'
import { PROVIDER_NAMES, type AccountSummary, type ConnectError } from '../../shared/api'

const CONNECT_ERRORS: Record<ConnectError, string> = {
  not_configured: 'Google sign-in is not configured in this build (missing client ID).',
  secure_storage_unavailable: 'Secure storage (Keychain) is unavailable, so the account was not connected.',
  cancelled: 'Sign-in was cancelled.',
  access_denied: 'Access was not granted in the browser.',
  timeout: 'Sign-in timed out. Try again.',
  network: 'Could not reach the server. Check your connection.',
  auth_failed: 'OpenInbox rejected the email or password.',
  mfa_required: 'Enter the 6-digit code from your authenticator app (or a recovery code).',
  password_change_required: 'OpenInbox asks you to change your password first: sign in once in the OpenInbox web app, then try again.',
  rate_limited: 'Too many sign-in attempts. Wait a few minutes before trying again.',
  unsupported_server: 'That server is not a set-up OpenInbox 1.x, so Harbor Mail cannot use it.',
  failed: 'Sign-in failed. Try again.',
}

const input = 'mt-1 h-9 w-full rounded-lg border border-border bg-surface/80 px-2.5 text-[13px] outline-none focus:border-accent'
const button = 'h-9 rounded-lg border border-border px-3 text-[13px] font-medium hover:bg-panel disabled:opacity-50'
const link = 'rounded-md px-1.5 py-0.5 text-[12.5px] font-medium hover:bg-panel disabled:opacity-50'

interface Props {
  /** null while loading. App owns the list; this sheet reports every change back. */
  accounts: AccountSummary[] | null
  loadError: boolean
  onChange(accounts: AccountSummary[]): void
  /** An account's colour class. */
  dotOf(accountId: string): string
}

export function Accounts({ accounts, loadError, onChange: setAccounts, dotOf }: Props) {
  const [connecting, setConnecting] = useState(false)
  const [message, setMessage] = useState<string | null>(loadError ? 'Could not load accounts.' : null)
  // A second click restarts sign-in and cancels the first; only the latest attempt updates the UI.
  const attempt = useRef(0)
  const [oiForm, setOiForm] = useState(false)
  const [oiBusy, setOiBusy] = useState(false)
  const [oiNeedsCode, setOiNeedsCode] = useState(false)

  async function connect() {
    const mine = ++attempt.current
    setConnecting(true)
    setMessage(null)
    let error: string | null = null
    try {
      const res = await window.mailpilot.connectGmail()
      if (res.ok) setAccounts(await window.mailpilot.listAccounts())
      else if (res.error !== 'cancelled') error = CONNECT_ERRORS[res.error] + (res.detail ? ` (${res.detail})` : '')
    } catch {
      error = CONNECT_ERRORS.failed
    }
    if (mine !== attempt.current) return
    setMessage(error)
    setConnecting(false)
  }

  async function connectOpenInbox(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const data = new FormData(form)
    const field = (k: string) => String(data.get(k) ?? '')
    setOiBusy(true)
    setMessage(null)
    try {
      const res = await window.mailpilot.connectOpenInbox({
        server: field('server').trim(),
        email: field('email').trim(),
        password: field('password'),
        code: field('code').replace(/\s+/g, ''),
      })
      if (res.ok) {
        form.reset()
        setOiForm(false)
        setOiNeedsCode(false)
        setAccounts(await window.mailpilot.listAccounts())
      } else {
        if (res.error === 'mfa_required') setOiNeedsCode(true)
        setMessage(CONNECT_ERRORS[res.error] + (res.detail ? ` (${res.detail})` : ''))
      }
    } catch {
      setMessage(CONNECT_ERRORS.failed)
    }
    setOiBusy(false)
  }

  async function disconnect(a: AccountSummary) {
    if (!window.confirm(`Disconnect ${a.email}? Harbor Mail will sign out of this account and remove its saved sign-in.`)) return
    try {
      await window.mailpilot.disconnectAccount(a.id)
    } catch {
      setMessage('Could not disconnect the account.')
    }
    setAccounts(await window.mailpilot.listAccounts())
  }

  return (
    <div data-testid="accounts" className="space-y-4 px-5 py-5 text-[13px]">
      {accounts === null ? (
        <p className="text-text-muted">Loading…</p>
      ) : accounts.length === 0 ? (
        <p className="text-text-muted">No accounts connected.</p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface/60">
          {accounts.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-3 py-2.5">
              <Dot className={`size-2.5 ${dotOf(a.id)}`} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium" title={a.email}>
                  {a.email}
                </div>
                <div className="flex items-center gap-2 text-[12px]">
                  <span className="text-text-muted">{PROVIDER_NAMES[a.provider]}</span>
                  {a.status === 'auth_expired' && (
                    <span role="status" className="font-medium text-warning">
                      Sign-in expired
                    </span>
                  )}
                </div>
              </div>
              {a.status === 'auth_expired' && a.provider === 'openinbox' && (
                <button type="button" onClick={() => setOiForm(true)} className={`${link} text-accent`}>
                  Reconnect
                </button>
              )}
              {a.status === 'auth_expired' && a.provider === 'gmail' && (
                <button type="button" onClick={connect} disabled={connecting} className={`${link} text-accent`}>
                  Reconnect
                </button>
              )}
              <button type="button" onClick={() => disconnect(a)} className={`${link} text-text-secondary`}>
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={connect} className="h-9 rounded-lg bg-accent px-4 text-[13px] font-semibold text-accent-foreground hover:opacity-90">
          {connecting ? 'Restart Gmail sign-in' : 'Connect Gmail'}
        </button>
        {!oiForm && (
          <button type="button" onClick={() => setOiForm(true)} className={button}>
            Add OpenInbox account
          </button>
        )}
      </div>
      {connecting && <p className="text-text-muted">Finish signing in in your browser…</p>}
      {oiForm && (
        <form onSubmit={connectOpenInbox} data-testid="openinbox-form" className="space-y-3 rounded-xl border border-border bg-surface/60 p-4">
          <label className="block">
            <span className="text-text-secondary">OpenInbox server</span>
            <input name="server" required defaultValue="mail.faysl.shop" autoComplete="off" spellCheck={false} className={input} />
          </label>
          <label className="block">
            <span className="text-text-secondary">Email (your OpenInbox login)</span>
            <input name="email" type="email" required autoComplete="off" spellCheck={false} className={input} />
          </label>
          <label className="block">
            <span className="text-text-secondary">Password</span>
            <input name="password" type="password" required autoComplete="off" className={input} />
          </label>
          {oiNeedsCode && (
            <label className="block">
              <span className="text-text-secondary">Two-factor code</span>
              <input name="code" required inputMode="numeric" autoComplete="one-time-code" autoFocus className={input} />
            </label>
          )}
          <p className="text-[12px] text-text-muted">The password is used only to sign in; Harbor Mail keeps just the session, encrypted in your Keychain.</p>
          <div className="flex gap-2">
            <button type="submit" disabled={oiBusy} className="h-9 rounded-lg bg-accent px-4 text-[13px] font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-50">
              {oiBusy ? 'Signing in…' : 'Sign in'}
            </button>
            <button
              type="button"
              onClick={() => {
                setOiForm(false)
                setOiNeedsCode(false)
              }}
              className={button}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {message && (
        <p role="alert" className="text-[12.5px] text-danger">
          {message}
        </p>
      )}
    </div>
  )
}
