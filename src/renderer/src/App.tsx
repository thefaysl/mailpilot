import { useCallback, useEffect, useRef, useState } from 'react'
import {
  visibleIn,
  type AccountSummary,
  type ActionResult,
  type AppInfo,
  type LabelSummary,
  type MessageAction,
  type MessageQuery,
  type MessageSummary,
  type OpenMessageResult,
  type SyncState,
  type SyncStatus,
} from '../../shared/api'
import { Accounts } from './Accounts'
import { Reader } from './Reader'

const SYNC_EVERY_MS = 5 * 60_000

const SYNC_TEXT: Record<Exclude<SyncState, 'ok'>, string> = {
  offline: 'Offline. Showing saved mail.',
  auth_expired: 'Sign-in expired. Reconnect the account to sync.',
  rate_limited: 'The mail server asked us to slow down. Will retry shortly.',
  error: 'Sync failed. Showing saved mail.',
}

// The provider did not confirm, so the message is shown as it was. "Not confirmed" rather than "not changed": a
// request that dropped mid-flight may still have reached it; the next sync shows the real state.
const ACTION_ERRORS: Record<Extract<ActionResult, { ok: false }>['error'], string> = {
  needs_permission: 'Harbor Mail needs permission to change mail: click "Connect Gmail" and sign in to this account again.',
  not_found: 'This message no longer exists on the server.',
  offline: 'Offline. The change was not confirmed.',
  auth_expired: 'Sign-in expired. The change was not confirmed.',
  rate_limited: 'The mail server asked us to slow down. The change was not confirmed; try again in a moment.',
  error: 'The mail server did not confirm the change.',
  ok: 'The mail server did not confirm the change.',
}

// One colour per account, in connection order. Literal class names so Tailwind generates them (no inline styles: CSP).
const ACCOUNT_DOTS = ['bg-blue-500', 'bg-pink-500', 'bg-emerald-500', 'bg-amber-500', 'bg-violet-500', 'bg-cyan-500', 'bg-red-500', 'bg-lime-600', 'bg-fuchsia-500', 'bg-teal-600']

const navButton =
  'flex w-full items-center gap-2 truncate rounded px-2 py-0.5 text-left hover:bg-neutral-200 focus-visible:outline-2 aria-[current=page]:bg-neutral-200 aria-[current=page]:font-medium dark:hover:bg-neutral-800 dark:aria-[current=page]:bg-neutral-800'
const toggle =
  'rounded border border-neutral-300 px-2 py-0.5 text-xs hover:bg-neutral-100 focus-visible:outline-2 aria-pressed:border-blue-600 aria-pressed:bg-blue-50 aria-pressed:text-blue-700 dark:border-neutral-700 dark:hover:bg-neutral-800 dark:aria-pressed:bg-blue-950 dark:aria-pressed:text-blue-200'

function sender(from: string): string {
  return /^"?([^"<]+?)"?\s*</.exec(from)?.[1] ?? from
}

function shortDate(ms: number): string {
  const d = new Date(ms)
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

const keyOf = (m: { accountId: string; id: string }) => `${m.accountId}/${m.id}`

function Dot({ className }: { className: string }) {
  return <span aria-hidden="true" className={`inline-block size-2 shrink-0 rounded-full ${className}`} />
}

/** `accountId: null` is the unified inbox. */
interface View {
  accountId: string | null
  labelId: string
}

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [error, setError] = useState(false)
  const [accounts, setAccounts] = useState<AccountSummary[]>([])
  const [view, setView] = useState<View>({ accountId: null, labelId: 'INBOX' })
  const [accountFilter, setAccountFilter] = useState<string | null>(null)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [starredOnly, setStarredOnly] = useState(false)
  const [labels, setLabels] = useState<LabelSummary[]>([])
  const [messages, setMessages] = useState<MessageSummary[] | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [statuses, setStatuses] = useState<SyncStatus[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [opened, setOpened] = useState<OpenMessageResult | null>(null)
  const [acting, setActing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  // Bumped on every selection; an open or action that finishes after the user moved on must not touch the UI.
  const selection = useRef(0)
  // Bumped on every list load; only the latest load may fill the list (views and filters change while loads run).
  const loads = useRef(0)

  const unified = view.accountId === null
  const dotOf = (accountId: string) => ACCOUNT_DOTS[Math.max(0, accounts.findIndex((a) => a.id === accountId)) % ACCOUNT_DOTS.length]!
  const emailOf = (accountId: string) => accounts.find((a) => a.id === accountId)?.email ?? ''
  const query: MessageQuery = { accountId: view.accountId ?? accountFilter, labelId: view.labelId, unreadOnly, starredOnly }

  useEffect(() => {
    window.mailpilot.getInfo().then(setInfo, () => setError(true))
  }, [])

  // A disconnected account can't stay selected, filtered or open in the reader.
  useEffect(() => {
    const known = (id: string) => accounts.some((a) => a.id === id)
    if (view.accountId && !known(view.accountId)) setView({ accountId: null, labelId: 'INBOX' })
    if (accountFilter && !known(accountFilter)) setAccountFilter(null)
    if (selected && !known(selected.split('/')[0]!)) {
      selection.current++ // drop any open or action still in flight for it
      setSelected(null)
      setOpened(null)
    }
  }, [accounts, view.accountId, accountFilter, selected])

  const { accountId: qAccount, labelId: qLabel } = query
  const reload = useCallback(async () => {
    const mine = ++loads.current
    if (accounts.length === 0) return setMessages([])
    const api = window.mailpilot
    const [nextLabels, nextMessages] = await Promise.all([
      view.accountId ? api.listLabels(view.accountId) : Promise.resolve([]),
      api.listMessages({ accountId: qAccount, labelId: qLabel, unreadOnly, starredOnly }),
    ])
    if (mine !== loads.current) return // a newer view, filter or refresh was asked for meanwhile
    setLabels(nextLabels)
    setMessages(nextMessages)
  }, [accounts.length, view.accountId, qAccount, qLabel, unreadOnly, starredOnly])

  const sync = useCallback(async () => {
    setSyncing(true)
    try {
      setStatuses(await window.mailpilot.syncMail())
    } catch {
      setStatuses(accounts.map((a) => ({ accountId: a.id, state: 'error' })))
    }
    setSyncing(false)
    await reload()
  }, [accounts, reload])

  useEffect(() => {
    void reload()
  }, [reload])

  const accountIds = accounts.map((a) => a.id).join(',')
  useEffect(() => {
    if (!accountIds) return
    void sync()
    const t = setInterval(() => void sync(), SYNC_EVERY_MS)
    return () => clearInterval(t)
    // Sync when the set of accounts changes and on a timer, not on every view change (sync is not a dependency).
  }, [accountIds])

  function show(next: View) {
    if (next.accountId === view.accountId && next.labelId === view.labelId) return
    setView(next)
    setMessages(null) // the reload effect fills it for the new view
  }

  /** Sends an action and applies the provider's answer. Nothing in the UI changes before that answer arrives. */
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
    } else if (!visibleIn(res.labels, view.labelId)) {
      selection.current++
      setSelected(null) // archived or trashed out of the current label
      setOpened(null)
    }
  }

  async function open(m: MessageSummary) {
    const mine = ++selection.current
    setSelected(keyOf(m))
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
    // Opening marks the message read, like Gmail. If the provider does not confirm, it simply stays unread (bold).
    if (res.ok && res.message.unread) void send(res.message, 'read')
  }

  const problems = statuses.filter((s) => s.state !== 'ok' && accounts.some((a) => a.id === s.accountId))
  const filtered = unreadOnly || starredOnly || (unified && accountFilter !== null)
  const title = unified ? 'All inboxes' : (accounts.find((a) => a.id === view.accountId)?.email ?? '')

  return (
    <div className="grid h-screen grid-cols-[240px_380px_1fr] bg-white text-sm text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100">
      <nav aria-label="Mailboxes and accounts" className="overflow-y-auto border-r border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-950">
        {accounts.length > 0 && (
          <>
            <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-neutral-500">Mailboxes</h2>
            <ul data-testid="mailboxes" className="mb-5 space-y-0.5">
              <li>
                <button type="button" onClick={() => show({ accountId: null, labelId: 'INBOX' })} aria-current={unified ? 'page' : undefined} className={navButton}>
                  All inboxes
                </button>
              </li>
              {accounts.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    onClick={() => show({ accountId: a.id, labelId: 'INBOX' })}
                    aria-current={view.accountId === a.id && view.labelId === 'INBOX' ? 'page' : undefined}
                    title={a.email}
                    className={navButton}
                  >
                    <Dot className={dotOf(a.id)} />
                    <span className="truncate">{a.email}</span>
                  </button>
                  {view.accountId === a.id && labels.length > 0 && (
                    <ul data-testid="labels" aria-label={`Labels of ${a.email}`} className="ml-4 mt-0.5">
                      {labels.map((l) => (
                        <li key={l.id}>
                          <button
                            type="button"
                            onClick={() => show({ accountId: a.id, labelId: l.id })}
                            aria-current={l.id === view.labelId ? 'page' : undefined}
                            className={navButton}
                          >
                            {l.name}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">Accounts</h2>
        <Accounts onChange={setAccounts} />
      </nav>

      <section aria-label="Message list" className="flex min-h-0 flex-col border-r border-neutral-200 dark:border-neutral-800">
        <div className="flex items-center justify-between gap-2 border-b border-neutral-200 px-3 py-2 dark:border-neutral-800">
          <h1 data-testid="list-title" className="truncate text-sm font-medium">
            {accounts.length ? title : 'No account'}
          </h1>
          {accounts.length > 0 && (
            <button type="button" onClick={() => void sync()} disabled={syncing} className="shrink-0 text-xs text-blue-600 hover:underline focus-visible:outline-2 disabled:text-neutral-400">
              {syncing ? 'Syncing…' : 'Sync'}
            </button>
          )}
        </div>
        {accounts.length > 0 && (
          <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2 border-b border-neutral-200 px-3 py-2 dark:border-neutral-800">
            {unified && accounts.length > 1 && (
              <select
                aria-label="Account"
                data-testid="account-filter"
                value={accountFilter ?? ''}
                onChange={(e) => {
                  setAccountFilter(e.target.value || null)
                  setMessages(null)
                }}
                className="max-w-44 truncate rounded border border-neutral-300 bg-white px-1.5 py-0.5 text-xs dark:border-neutral-700 dark:bg-neutral-900"
              >
                <option value="">All accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.email}
                  </option>
                ))}
              </select>
            )}
            <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly((v) => !v)} className={toggle}>
              Unread
            </button>
            <button type="button" aria-pressed={starredOnly} onClick={() => setStarredOnly((v) => !v)} className={toggle}>
              Starred
            </button>
          </div>
        )}
        {problems.length > 0 && (
          <ul role="status" data-testid="sync-problems" className="border-b border-amber-200 bg-amber-50 px-3 py-1 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
            {problems.map((p) => (
              <li key={p.accountId} className="truncate">
                {accounts.length > 1 && <span className="font-medium">{emailOf(p.accountId)}: </span>}
                {SYNC_TEXT[p.state as Exclude<SyncState, 'ok'>]}
              </li>
            ))}
          </ul>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {accounts.length === 0 ? (
            <p className="p-3 text-neutral-500">No messages.</p>
          ) : messages === null || (syncing && messages.length === 0 && !filtered) ? (
            <p className="p-3 text-neutral-500">Loading messages…</p>
          ) : messages.length === 0 ? (
            <p className="p-3 text-neutral-500">{filtered ? 'No messages match these filters.' : unified ? 'No messages in your inboxes.' : 'No messages in this label.'}</p>
          ) : (
            <ul data-testid="messages">
              {messages.map((m) => (
                <li key={keyOf(m)}>
                  <button
                    type="button"
                    onClick={() => void open(m)}
                    aria-current={keyOf(m) === selected ? 'true' : undefined}
                    className="block w-full border-b border-neutral-100 px-3 py-2 text-left hover:bg-neutral-50 focus-visible:outline-2 aria-[current=true]:bg-blue-50 dark:border-neutral-800 dark:hover:bg-neutral-800 dark:aria-[current=true]:bg-blue-950"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className={`truncate ${m.unread ? 'font-semibold' : ''}`}>{sender(m.from) || '(no sender)'}</span>
                      <span className="shrink-0 text-xs text-neutral-500">{shortDate(m.date)}</span>
                    </div>
                    <div className={`truncate ${m.unread ? 'font-medium' : 'text-neutral-700 dark:text-neutral-300'}`}>{m.subject || '(no subject)'}</div>
                    <div className="flex items-center gap-2 text-xs text-neutral-500">
                      {unified && accounts.length > 1 && (
                        <span data-testid="account-badge" title={emailOf(m.accountId)} className="flex max-w-36 shrink-0 items-center gap-1">
                          <Dot className={dotOf(m.accountId)} />
                          <span className="truncate">{emailOf(m.accountId).split('@')[0]}</span>
                        </span>
                      )}
                      <span className="truncate">{m.snippet}</span>
                    </div>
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
