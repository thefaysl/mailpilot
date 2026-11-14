import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { AccountSummary, ConnectError } from '../../shared/api'

const PROVIDER_NAMES = { gmail: 'Gmail', imap: 'IMAP' } as const

const CONNECT_ERRORS: Record<ConnectError, string> = {
  not_configured: 'Google sign-in is not configured in this build (missing client ID).',
  secure_storage_unavailable: 'Secure storage (Keychain) is unavailable, so the account was not connected.',
  cancelled: 'Sign-in was cancelled.',
  access_denied: 'Access was not granted in the browser.',
  timeout: 'Sign-in timed out. Try again.',
  network: 'Could not reach the mail server. Check your connection.',
  auth_failed: 'The server rejected the login. Check the username and password; with two-factor sign-in, use an app-specific password.',
  failed: 'Sign-in failed. Try again.',
}

export function Accounts({ onChange }: { onChange(accounts: AccountSummary[]): void }) {
  const [accounts, setAccounts] = useState<AccountSummary[] | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  // A second click restarts sign-in and cancels the first; only the latest attempt updates the UI.
  const attempt = useRef(0)
  const [imapForm, setImapForm] = useState(false)
  const [imapBusy, setImapBusy] = useState(false)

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

  async function connectImap(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const data = new FormData(form)
    setImapBusy(true)
    setMessage(null)
    try {
      const field = (k: string) => String(data.get(k) ?? '').trim()
      const res = await window.mailpilot.connectImap({
        email: field('email'),
        host: field('host'),
        port: Number(field('port')),
        username: field('username'),
        password: String(data.get('password') ?? ''),
      })
      if (res.ok) {
        form.reset()
        setImapForm(false)
        setAccounts(await window.mailpilot.listAccounts())
      } else setMessage(CONNECT_ERRORS[res.error] + (res.detail ? ` (${res.detail})` : ''))
    } catch {
      setMessage(CONNECT_ERRORS.failed)
    }
    setImapBusy(false)
  }

  async function disconnect(a: AccountSummary) {
    if (!window.confirm(`Disconnect ${a.email}? MailPilot will sign out of this account and remove its saved sign-in.`)) return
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
                {a.status === 'auth_expired' && a.provider === 'imap' && (
                  <button type="button" onClick={() => setImapForm(true)} className="text-blue-600 hover:underline focus-visible:outline-2">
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
      {imapForm ? (
        <form onSubmit={connectImap} data-testid="imap-form" className="mt-3 space-y-2 text-xs">
          <label className="block">
            <span className="text-neutral-500">Email address</span>
            <input name="email" type="email" required autoComplete="off" spellCheck={false} className="mt-0.5 w-full rounded border border-neutral-300 px-1.5 py-1 dark:border-neutral-700 dark:bg-neutral-900" />
          </label>
          <div className="flex gap-2">
            <label className="block flex-1">
              <span className="text-neutral-500">IMAP server</span>
              <input name="host" required placeholder="imap.zoho.com" autoComplete="off" spellCheck={false} className="mt-0.5 w-full rounded border border-neutral-300 px-1.5 py-1 dark:border-neutral-700 dark:bg-neutral-900" />
            </label>
            <label className="block w-16">
              <span className="text-neutral-500">Port</span>
              <input name="port" type="number" required min={1} max={65535} defaultValue={993} className="mt-0.5 w-full rounded border border-neutral-300 px-1.5 py-1 dark:border-neutral-700 dark:bg-neutral-900" />
            </label>
          </div>
          <label className="block">
            <span className="text-neutral-500">Username (if not the email address)</span>
            <input name="username" autoComplete="off" spellCheck={false} className="mt-0.5 w-full rounded border border-neutral-300 px-1.5 py-1 dark:border-neutral-700 dark:bg-neutral-900" />
          </label>
          <label className="block">
            <span className="text-neutral-500">Password</span>
            <input name="password" type="password" required autoComplete="off" className="mt-0.5 w-full rounded border border-neutral-300 px-1.5 py-1 dark:border-neutral-700 dark:bg-neutral-900" />
          </label>
          <p className="text-neutral-500">
            TLS only (usually port 993). Zoho: imap.zoho.com, or imappro.zoho.com for a custom domain; turn on IMAP access in Zoho Mail settings and
            use an app-specific password if two-factor sign-in is on.
          </p>
          <div className="flex gap-2">
            <button type="submit" disabled={imapBusy} className="rounded border border-neutral-300 px-2 py-1 hover:bg-neutral-100 focus-visible:outline-2 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800">
              {imapBusy ? 'Checking…' : 'Connect'}
            </button>
            <button type="button" onClick={() => setImapForm(false)} className="px-2 py-1 text-neutral-500 hover:underline focus-visible:outline-2">
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setImapForm(true)}
          className="mt-2 w-full rounded border border-neutral-300 px-2 py-1 hover:bg-neutral-100 focus-visible:outline-2 dark:border-neutral-700 dark:hover:bg-neutral-800"
        >
          Add IMAP account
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
