import { useEffect, useRef, useState } from 'react'
import type { AccountSummary, ConnectError } from '../../shared/api'

const CONNECT_ERRORS: Record<ConnectError, string> = {
  not_configured: 'Google sign-in is not configured in this build (missing client ID).',
  secure_storage_unavailable: 'Secure storage (Keychain) is unavailable, so the account was not connected.',
  cancelled: 'Sign-in was cancelled.',
  access_denied: 'Access was not granted in the browser.',
  timeout: 'Sign-in timed out. Try again.',
  network: 'Could not reach Google. Check your connection.',
  failed: 'Sign-in failed. Try again.',
}

export function Accounts({ onChange }: { onChange(accounts: AccountSummary[]): void }) {
  const [accounts, setAccounts] = useState<AccountSummary[] | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  // A second click restarts sign-in and cancels the first; only the latest attempt updates the UI.
  const attempt = useRef(0)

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
                <span className="text-neutral-500">Gmail</span>
                {a.status === 'auth_expired' && (
                  <span role="status" className="text-amber-600">
                    Sign-in expired
                  </span>
                )}
              </div>
              <div className="mt-1 flex gap-3 text-xs">
                {a.status === 'auth_expired' && (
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
      {message && (
        <p role="alert" className="mt-2 text-xs text-red-600">
          {message}
        </p>
      )}
    </div>
  )
}
