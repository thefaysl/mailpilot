import { useCallback, useEffect, useRef, useState } from 'react'
import { visibleIn, type ActionResult, type AccountSummary, type AppInfo, type LabelSummary, type MessageAction, type MessageSummary, type OpenMessageResult, type SyncState } from '../../shared/api'
import { Accounts } from './Accounts'
import { Reader } from './Reader'

const SYNC_EVERY_MS = 5 * 60_000

const SYNC_TEXT: Record<Exclude<SyncState, 'ok'>, string> = {
  offline: 'Offline. Showing saved mail.',
  auth_expired: 'Sign-in expired. Reconnect the account to sync.',
  rate_limited: 'Gmail asked us to slow down. Will retry shortly.',
  error: 'Sync failed. Showing saved mail.',
}

// Gmail did not confirm, so the message is shown as it was. "Not confirmed" rather than "not changed": a request
// that dropped mid-flight may still have reached Gmail; the next sync shows the real state.
const ACTION_ERRORS: Record<Extract<ActionResult, { ok: false }>['error'], string> = {
  needs_permission: 'MailPilot needs permission to change mail: click "Connect Gmail" and sign in to this account again.',
  not_found: 'This message no longer exists in Gmail.',
  offline: 'Offline. The change was not confirmed.',
  auth_expired: 'Sign-in expired. The change was not confirmed.',
  rate_limited: 'Gmail asked us to slow down. The change was not confirmed; try again in a moment.',
  error: 'Gmail did not confirm the change.',
  ok: 'Gmail did not confirm the change.',
}

function sender(from: string): string {
  return /^"?([^"<]+?)"?\s*</.exec(from)?.[1] ?? from
}

function shortDate(ms: number): string {
  const d = new Date(ms)
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [error, setError] = useState(false)
  const [accounts, setAccounts] = useState<AccountSummary[]>([])
  const account = accounts[0] ?? null // ponytail: first account only; P3 adds the unified inbox
  const [labels, setLabels] = useState<LabelSummary[]>([])
  const [labelId, setLabelId] = useState('INBOX')
  const [messages, setMessages] = useState<MessageSummary[] | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncState, setSyncState] = useState<SyncState>('ok')
  const [selected, setSelected] = useState<string | null>(null)
  const [opened, setOpened] = useState<OpenMessageResult | null>(null)
  const [acting, setActing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  // Bumped on every selection; an open or action that finishes after the user moved on must not touch the UI.
  const selection = useRef(0)

  useEffect(() => {
    window.mailpilot.getInfo().then(setInfo, () => setError(true))
  }, [])

  const reload = useCallback(async () => {
    if (!account) return
    const api = window.mailpilot
    setLabels(await api.listLabels(account.id))
    setMessages(await api.listMessages(account.id, labelId))
  }, [account, labelId])

  const sync = useCallback(async () => {
    if (!account) return
    setSyncing(true)
    try {
      const statuses = await window.mailpilot.syncMail()
      setSyncState(statuses.find((s) => s.accountId === account.id)?.state ?? 'ok')
    } catch {
      setSyncState('error')
    }
    setSyncing(false)
    await reload()
  }, [account, reload])

  useEffect(() => {
    void reload()
  }, [reload])

  const accountId = account?.id
  useEffect(() => {
    if (!accountId) return
    void sync()
    const t = setInterval(() => void sync(), SYNC_EVERY_MS)
    return () => clearInterval(t)
    // Sync on account change and on a timer, not on every label switch (sync is intentionally not a dependency).
  }, [accountId])

  /** Sends an action and applies Gmail's answer. Nothing in the UI changes before that answer arrives. */
  async function send(m: MessageSummary, action: MessageAction): Promise<ActionResult> {
    let res: ActionResult
    try {
      res = await window.mailpilot.messageAction(m.accountId, m.id, action)
    } catch {
      res = { ok: false, error: 'error' }
    }
    if (res.ok) {
      const { message, labels } = res
      // Only update the reader if it still shows this message (the user may have moved on meanwhile).
      setOpened((prev) => (prev?.ok && prev.message.id === m.id && prev.message.accountId === m.accountId ? { ...prev, message, labels } : prev))
      await reload()
    }
    return res
  }

  async function act(action: MessageAction) {
    if (!opened?.ok) return
    const m = opened.message
    const mine = selection.current
    setActing(true)
    setActionError(null)
    const res = await send(m, action)
    if (mine !== selection.current) return // the reader shows another message now
    setActing(false)
    if (!res.ok) {
      setActionError(ACTION_ERRORS[res.error])
      if (res.error === 'not_found') await reload()
    } else if (!visibleIn(res.labels, labelId)) {
      selection.current++
      setSelected(null) // archived or trashed out of the current label
      setOpened(null)
    }
  }

  async function open(m: MessageSummary) {
    const mine = ++selection.current
    setSelected(m.id)
    setOpened(null)
    setActing(false)
    setActionError(null)
    let res: OpenMessageResult
    try {
      res = await window.mailpilot.openMessage(m.accountId, m.id)
    } catch {
      res = { ok: false, error: 'error' }
    }
    if (mine !== selection.current) return // a newer selection won
    setOpened(res)
    // Opening marks the message read, like Gmail. If Gmail does not confirm, it simply stays unread (bold).
    if (res.ok && res.message.unread) void send(res.message, 'read')
  }

  return (
    <div className="grid h-screen grid-cols-[220px_360px_1fr] bg-white text-sm text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100">
      <nav aria-label="Accounts and folders" className="overflow-y-auto border-r border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-950">
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">Accounts</h2>
        <Accounts onChange={setAccounts} />
        {account && labels.length > 0 && (
          <>
            <h2 className="mb-1 mt-5 text-xs font-semibold uppercase tracking-wide text-neutral-500">Labels</h2>
            <ul data-testid="labels">
              {labels.map((l) => (
                <li key={l.id}>
                  <button
                    type="button"
                    onClick={() => setLabelId(l.id)}
                    aria-current={l.id === labelId ? 'page' : undefined}
                    className="w-full truncate rounded px-2 py-0.5 text-left hover:bg-neutral-200 focus-visible:outline-2 aria-[current=page]:bg-neutral-200 aria-[current=page]:font-medium dark:hover:bg-neutral-800 dark:aria-[current=page]:bg-neutral-800"
                  >
                    {l.name}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </nav>

      <section aria-label="Message list" className="flex min-h-0 flex-col border-r border-neutral-200 dark:border-neutral-800">
        <div className="flex items-center justify-between border-b border-neutral-200 px-3 py-2 dark:border-neutral-800">
          <span className="truncate text-xs text-neutral-500">{account ? account.email : 'No account'}</span>
          {account && (
            <button type="button" onClick={() => void sync()} disabled={syncing} className="text-xs text-blue-600 hover:underline focus-visible:outline-2 disabled:text-neutral-400">
              {syncing ? 'Syncing…' : 'Sync'}
            </button>
          )}
        </div>
        {syncState !== 'ok' && (
          <p role="status" className="border-b border-amber-200 bg-amber-50 px-3 py-1 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
            {SYNC_TEXT[syncState]}
          </p>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!account ? (
            <p className="p-3 text-neutral-500">No messages.</p>
          ) : messages === null || (syncing && messages.length === 0) ? (
            <p className="p-3 text-neutral-500">Loading messages…</p>
          ) : messages.length === 0 ? (
            <p className="p-3 text-neutral-500">No messages in this label.</p>
          ) : (
            <ul data-testid="messages">
              {messages.map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => void open(m)}
                    aria-current={m.id === selected ? 'true' : undefined}
                    className="block w-full border-b border-neutral-100 px-3 py-2 text-left hover:bg-neutral-50 focus-visible:outline-2 aria-[current=true]:bg-blue-50 dark:border-neutral-800 dark:hover:bg-neutral-800 dark:aria-[current=true]:bg-blue-950"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className={`truncate ${m.unread ? 'font-semibold' : ''}`}>{sender(m.from) || '(no sender)'}</span>
                      <span className="shrink-0 text-xs text-neutral-500">{shortDate(m.date)}</span>
                    </div>
                    <div className={`truncate ${m.unread ? 'font-medium' : 'text-neutral-700 dark:text-neutral-300'}`}>{m.subject || '(no subject)'}</div>
                    <div className="truncate text-xs text-neutral-500">{m.snippet}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <main aria-label="Reading pane" className="flex min-h-0 flex-col">
        {selected ? (
          <Reader result={opened} onAction={(a) => void act(a)} acting={acting} actionError={actionError} />
        ) : (
          <div className="p-6">
            <p className="text-neutral-500">Select a message to read it.</p>
            <dl data-testid="app-info" className="mt-8 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-neutral-500">
              {error && <dd role="alert" className="col-span-2 text-red-600">Could not reach the app backend.</dd>}
              {info && (
                <>
                  <dt>Version</dt>
                  <dd>{info.appVersion}</dd>
                  <dt>Schema</dt>
                  <dd data-testid="schema-version">v{info.schemaVersion}</dd>
                  <dt>Search index</dt>
                  <dd data-testid="fts5">{info.fts5 ? 'FTS5 available' : 'FTS5 missing'}</dd>
                </>
              )}
            </dl>
          </div>
        )}
      </main>
    </div>
  )
}
