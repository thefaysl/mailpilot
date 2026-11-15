import { useEffect, useRef, useState, type FormEvent } from 'react'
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

const input = 'mt-0.5 w-full rounded border border-neutral-300 px-1.5 py-1 dark:border-neutral-700 dark:bg-neutral-900'

export function Accounts({ onChange }: { onChange(accounts: AccountSummary[]): void }) {
  const [accounts, setAccounts] = useState<AccountSummary[] | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  // A second click restarts sign-in and cancels the first; only the latest attempt updates the UI.
  const attempt = useRef(0)
  const [oiForm, setOiForm] = useState(false)
  const [oiBusy, setOiBusy] = useState(false)
  const [oiNeedsCode, setOiNeedsCode] = useState(false)

  useEffect(() => {
    const api = window.mailpilot
    api.listAccounts().then((list) => {
      setAccounts(list)
      if (list.length) void api.checkAccounts().then(setAccounts, () => undefined)
    }, () => setMessage('Could not load accounts.'))
  }, [])

  useEffect(() => {
    if (accounts) onChange(accounts)
  }, [accounts, onChange])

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
    <div data-testid="accounts">
      {accounts === null ? (
        <p className="text-neutral-500">Loading…</p>
      ) : accounts.length === 0 ? (
        <p className="text-neutral-500">No accounts connected.</p>
      ) : (
        <ul className="space-y-2">
          {accounts.map((a) => (
            <li key={a.id} className="rounded px-1 py-1">
              <div className="truncate font-medium" title={a.email}>
                {a.email}
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span className="text-neutral-500">{PROVIDER_NAMES[a.provider]}</span>
                {a.status === 'auth_expired' && (
                  <span role="status" className="text-amber-600">
                    Sign-in expired
                  </span>
                )}
              </div>
              <div className="mt-1 flex gap-3 text-xs">
                {a.status === 'auth_expired' && a.provider === 'openinbox' && (
                  <button type="button" onClick={() => setOiForm(true)} className="text-blue-600 hover:underline focus-visible:outline-2">
                    Reconnect
                  </button>
                )}
                {a.status === 'auth_expired' && a.provider === 'gmail' && (
                  <button type="button" onClick={connect} disabled={connecting} className="text-blue-600 hover:underline focus-visible:outline-2 disabled:opacity-50">
                    Reconnect
                  </button>
                )}
                <button type="button" onClick={() => disconnect(a)} className="text-neutral-500 hover:underline focus-visible:outline-2">
                  Disconnect
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <button
        type="button"
        onClick={connect}
        className="mt-3 w-full rounded border border-neutral-300 px-2 py-1 hover:bg-neutral-100 focus-visible:outline-2 dark:border-neutral-700 dark:hover:bg-neutral-800"
      >
        {connecting ? 'Restart Gmail sign-in' : 'Connect Gmail'}
      </button>
      {connecting && <p className="mt-2 text-xs text-neutral-500">Finish signing in in your browser…</p>}
      {oiForm ? (
        <form onSubmit={connectOpenInbox} data-testid="openinbox-form" className="mt-3 space-y-2 text-xs">
          <label className="block">
            <span className="text-neutral-500">OpenInbox server</span>
            <input name="server" required defaultValue="mail.faysl.shop" autoComplete="off" spellCheck={false} className={input} />
          </label>
          <label className="block">
            <span className="text-neutral-500">Email (your OpenInbox login)</span>
            <input name="email" type="email" required autoComplete="off" spellCheck={false} className={input} />
          </label>
          <label className="block">
            <span className="text-neutral-500">Password</span>
            <input name="password" type="password" required autoComplete="off" className={input} />
          </label>
          {oiNeedsCode && (
            <label className="block">
              <span className="text-neutral-500">Two-factor code</span>
              <input name="code" required inputMode="numeric" autoComplete="one-time-code" autoFocus className={input} />
            </label>
          )}
          <p className="text-neutral-500">The password is used only to sign in; Harbor Mail keeps just the session, encrypted in your Keychain.</p>
          <div className="flex gap-2">
            <button type="submit" disabled={oiBusy} className="rounded border border-neutral-300 px-2 py-1 hover:bg-neutral-100 focus-visible:outline-2 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800">
              {oiBusy ? 'Signing in…' : 'Sign in'}
            </button>
            <button
              type="button"
              onClick={() => {
                setOiForm(false)
                setOiNeedsCode(false)
              }}
              className="px-2 py-1 text-neutral-500 hover:underline focus-visible:outline-2"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setOiForm(true)}
          className="mt-2 w-full rounded border border-neutral-300 px-2 py-1 hover:bg-neutral-100 focus-visible:outline-2 dark:border-neutral-700 dark:hover:bg-neutral-800"
        >
          Add OpenInbox account
        </button>
      )}
      {message && (
        <p role="alert" className="mt-2 text-xs text-red-600">
          {message}
        </p>
      )}
    </div>
  )
}
