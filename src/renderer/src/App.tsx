import { AnimatePresence, motion } from 'framer-motion'
import { AlertTriangle, Archive, FileText, Inbox, Keyboard, Layers, MailOpen, Monitor, Moon, Palette, PanelLeftClose, PanelLeftOpen, PenSquare, RefreshCw, Reply, Search, Star, Sun, Tag, Trash2, Users } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  visibleIn,
  PROVIDER_NAMES,
  type AccountSummary,
  type ActionResult,
  type AppInfo,
  type DraftInput,
  type LabelSummary,
  type MessageAction,
  type MessageQuery,
  type MessageSummary,
  type OpenMessageResult,
  type OutboxItem,
  type ReplyMode,
  type SyncState,
  type SyncStatus,
} from '../../shared/api'
import { Accounts } from './Accounts'
import { ACCENTS, useAppearance } from './appearance'
import { Compose, isEditable, problemText } from './Compose'
import { Reader } from './Reader'
import { AppearanceSheet, ShortcutsSheet } from './Settings'
import { cn } from './ui/cn'
import { CommandPalette, type CommandItem } from './ui/command-palette'
import { Dot, initials } from './ui/dot'
import { GlassSurface } from './ui/liquid-glass'
import { Sheet } from './ui/sheet'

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

/** Shown once the provider confirmed. */
const ACTION_DONE: Record<MessageAction, string> = {
  archive: 'Archived',
  trash: 'Moved to Trash',
  untrash: 'Restored from Trash',
  read: 'Marked read',
  unread: 'Marked unread',
  star: 'Starred',
  unstar: 'Unstarred',
}

// One brand colour per account, in connection order. Literal class names so Tailwind generates them.
const ACCOUNT_DOTS = ['bg-account-1', 'bg-account-2', 'bg-account-3', 'bg-account-4', 'bg-account-5', 'bg-account-6', 'bg-account-7', 'bg-account-8', 'bg-account-9', 'bg-account-10']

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

/** `accountId: null` is the unified inbox. */
interface View {
  accountId: string | null
  labelId: string
}

interface Toast {
  id: number
  text: string
}

type Panel = 'accounts' | 'appearance' | 'shortcuts' | 'drafts' | null

export function App() {
  const ap = useAppearance()
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [error, setError] = useState(false)
  const [accounts, setAccounts] = useState<AccountSummary[] | null>(null)
  const [accountsError, setAccountsError] = useState(false)
  const [view, setView] = useState<View>({ accountId: null, labelId: 'INBOX' })
  const [accountFilter, setAccountFilter] = useState<string | null>(null)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [starredOnly, setStarredOnly] = useState(false)
  const [labels, setLabels] = useState<LabelSummary[]>([])
  const [messages, setMessages] = useState<MessageSummary[] | null>(null)
  const [listError, setListError] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [statuses, setStatuses] = useState<SyncStatus[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [opened, setOpened] = useState<OpenMessageResult | null>(null)
  const [acting, setActing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [palette, setPalette] = useState(false)
  const [panel, setPanel] = useState<Panel>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  /** The compose sheet: a new message, a reply/forward, or a saved draft being edited. */
  const [compose, setCompose] = useState<DraftInput | OutboxItem | null>(null)
  const [outbox, setOutbox] = useState<OutboxItem[]>([])
  const [unread, setUnread] = useState<Record<string, number>>({})
  // Bumped on every selection; an open or action that finishes after the user moved on must not touch the UI.
  const selection = useRef(0)
  // Bumped on every list load; only the latest load may fill the list (views and filters change while loads run).
  const loads = useRef(0)

  const all = accounts ?? []
  const unified = view.accountId === null
  const dotOf = (accountId: string) => ACCOUNT_DOTS[Math.max(0, all.findIndex((a) => a.id === accountId)) % ACCOUNT_DOTS.length]!
  const emailOf = (accountId: string) => all.find((a) => a.id === accountId)?.email ?? ''
  const query: MessageQuery = { accountId: view.accountId ?? accountFilter, labelId: view.labelId, unreadOnly, starredOnly }
  const closePanel = useCallback(() => setPanel(null), [])

  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t.slice(-2), { id, text }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3200)
  }, [])

  const refreshOutbox = useCallback(() => {
    window.mailpilot.listOutbox().then(setOutbox, () => undefined)
  }, [])

  useEffect(() => {
    const api = window.mailpilot
    refreshOutbox()
    api.getInfo().then(setInfo, () => setError(true))
    api.listAccounts().then(
      (list) => {
        setAccounts(list)
        if (list.length) void api.checkAccounts().then(setAccounts, () => undefined)
      },
      () => {
        setAccounts([])
        setAccountsError(true)
      },
    )
  }, [refreshOutbox])

  // A disconnected account can't stay selected, filtered or open in the reader.
  useEffect(() => {
    const known = (id: string) => all.some((a) => a.id === id)
    if (view.accountId && !known(view.accountId)) setView({ accountId: null, labelId: 'INBOX' })
    if (accountFilter && !known(accountFilter)) setAccountFilter(null)
    if (selected && !known(selected.split('/')[0]!)) {
      selection.current++ // drop any open or action still in flight for it
      setSelected(null)
      setOpened(null)
    }
  }, [all, view.accountId, accountFilter, selected])

  const { accountId: qAccount, labelId: qLabel } = query
  const reload = useCallback(async () => {
    const mine = ++loads.current
    if (all.length === 0) return setMessages([])
    const api = window.mailpilot
    let next: [LabelSummary[], MessageSummary[]] | null = null
    try {
      next = await Promise.all([
        view.accountId ? api.listLabels(view.accountId) : Promise.resolve([]),
        api.listMessages({ accountId: qAccount, labelId: qLabel, unreadOnly, starredOnly }),
      ])
    } catch {
      // shown in the list; the next sync or view change tries again
    }
    if (mine !== loads.current) return // a newer view, filter or refresh was asked for meanwhile
    api.unreadCounts().then((rows) => setUnread(Object.fromEntries(rows.map((r) => [r.accountId, r.unread]))), () => undefined)
    setListError(next === null)
    if (next) setLabels(next[0])
    setMessages(next?.[1] ?? [])
  }, [all.length, view.accountId, qAccount, qLabel, unreadOnly, starredOnly])

  const sync = useCallback(async () => {
    setSyncing(true)
    try {
      setStatuses(await window.mailpilot.syncMail())
    } catch {
      setStatuses(all.map((a) => ({ accountId: a.id, state: 'error' })))
    }
    setSyncing(false)
    await reload()
  }, [all, reload])

  useEffect(() => {
    void reload()
  }, [reload])

  // The timer must sync and reload the view shown when it fires, not the one shown when it was set.
  const latestSync = useRef(sync)
  latestSync.current = sync
  const accountIds = all.map((a) => a.id).join(',')
  useEffect(() => {
    if (!accountIds) return
    void latestSync.current()
    const t = setInterval(() => void latestSync.current(), SYNC_EVERY_MS)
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
    if (!opened?.ok || acting) return
    const m = opened.message
    const mine = selection.current
    setActing(true)
    setActionError(null)
    const res = await send(m, action)
    if (res.ok) toast(ACTION_DONE[action])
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

  function newMessage() {
    setCompose({ id: null, accountId: view.accountId ?? accountFilter, to: '', cc: '', bcc: '', subject: '', body: '', replyTo: null })
  }

  async function reply(mode: ReplyMode) {
    if (!opened?.ok) return
    const draft = await window.mailpilot.replyDraft(opened.message.accountId, opened.message.id, mode).catch(() => null)
    if (draft) setCompose(draft)
    else toast('Could not start a reply to this message.')
  }

  // Keep the selected row in view when moving with the keyboard.
  useEffect(() => {
    document.querySelector('[data-testid=messages] [aria-current=true]')?.scrollIntoView({ block: 'nearest' })
  }, [selected])

  // Keyboard: j/k move, c compose, r/a/f reply, e archive, # trash, s star, u read/unread, ? shortcuts, ⌘\ sidebar
  // (⌘K lives in the palette).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable], [role=dialog]') || panel || palette || compose) return
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') return void (e.preventDefault(), setCollapsed((c) => !c))
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const list = messages ?? []
      const i = list.findIndex((m) => keyOf(m) === selected)
      const step = (d: number) => {
        const next = list[i === -1 ? 0 : i + d]
        if (next) void open(next)
        e.preventDefault()
      }
      if (e.key === 'j' || e.key === 'ArrowDown') return step(1)
      if (e.key === 'k' || e.key === 'ArrowUp') return step(-1)
      if (e.key === '?') return setPanel('shortcuts')
      if (e.key === 'c') return void (e.preventDefault(), newMessage())
      if (!opened?.ok) return
      if (e.key === 'r' || e.key === 'a' || e.key === 'f') return void (e.preventDefault(), void reply(e.key === 'r' ? 'reply' : e.key === 'a' ? 'replyAll' : 'forward'))
      if (acting) return
      const { message: m, labels: l } = opened
      if (e.key === 'e' && l.includes('INBOX') && !l.includes('TRASH')) void act('archive')
      else if (e.key === '#' && !l.includes('TRASH')) void act('trash')
      else if (e.key === 's') void act(m.starred ? 'unstar' : 'star')
      else if (e.key === 'u') void act(m.unread ? 'read' : 'unread')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const problems = statuses.filter((s) => s.state !== 'ok' && all.some((a) => a.id === s.accountId))
  const expired = problems.some((p) => p.state === 'auth_expired')
  const filtered = unreadOnly || starredOnly || (unified && accountFilter !== null)
  const viewLabel = labels.find((l) => l.id === view.labelId)
  const title = unified ? 'All inboxes' : view.labelId === 'INBOX' || !viewLabel ? emailOf(view.accountId!) : viewLabel.name

  const current = opened?.ok ? opened : null
  const totalUnread = all.reduce((n, a) => n + (unread[a.id] ?? 0), 0)
  const unsent = outbox.filter((o) => o.state === 'failed' || o.state === 'unknown').length
  const commands: CommandItem[] = [
    ...(all.length ? [{ id: 'compose', group: 'Actions', title: 'New message', subtitle: 'Choose which account sends it', icon: <PenSquare className="size-4" />, shortcut: 'C', keywords: 'compose write email', onSelect: newMessage }] : []),
    ...(outbox.length ? [{ id: 'drafts', group: 'Go to', title: 'Drafts', subtitle: `${outbox.length} saved on this Mac`, icon: <FileText className="size-4" />, keywords: 'outbox unsent', onSelect: () => setPanel('drafts') }] : []),
    { id: 'all', group: 'Go to', title: 'All inboxes', icon: <Inbox className="size-4" />, onSelect: () => show({ accountId: null, labelId: 'INBOX' }) },
    ...all.map((a) => ({
      id: `go-${a.id}`,
      group: 'Go to',
      title: a.email,
      subtitle: PROVIDER_NAMES[a.provider] + (a.status === 'auth_expired' ? ' · sign-in expired' : ''),
      icon: <Dot className={cn('size-2.5', dotOf(a.id))} />,
      keywords: 'account mailbox',
      onSelect: () => show({ accountId: a.id, labelId: 'INBOX' }),
    })),
    ...(all.length ? [{ id: 'sync', group: 'Actions', title: 'Sync all accounts', icon: <RefreshCw className="size-4" />, onSelect: () => void sync() }] : []),
    { id: 'accounts', group: 'Actions', title: 'Accounts', subtitle: 'Connect, reconnect or disconnect', icon: <Users className="size-4" />, keywords: 'gmail openinbox sign in', onSelect: () => setPanel('accounts') },
    ...(current ? [{ id: 'reply', group: 'This message', title: 'Reply', subtitle: current.message.subject, icon: <Reply className="size-4" />, shortcut: 'R', onSelect: () => void reply('reply') }] : []),
    ...(current && !acting
      ? [
          ...(current.labels.includes('INBOX') && !current.labels.includes('TRASH')
            ? [{ id: 'archive', group: 'This message', title: 'Archive', subtitle: current.message.subject, icon: <Archive className="size-4" />, shortcut: 'E', onSelect: () => void act('archive') }]
            : []),
          ...(!current.labels.includes('TRASH') ? [{ id: 'trash', group: 'This message', title: 'Move to Trash', subtitle: current.message.subject, icon: <Trash2 className="size-4" />, shortcut: '#', onSelect: () => void act('trash') }] : []),
          {
            id: 'star',
            group: 'This message',
            title: current.message.starred ? 'Unstar' : 'Star',
            subtitle: current.message.subject,
            icon: <Star className="size-4" />,
            shortcut: 'S',
            onSelect: () => void act(current.message.starred ? 'unstar' : 'star'),
          },
        ]
      : []),
    { id: 'appearance', group: 'Appearance', title: 'Appearance', subtitle: 'Theme, accent colour, glass, density', icon: <Palette className="size-4" />, keywords: 'colour color dark light settings', onSelect: () => setPanel('appearance') },
    ...ACCENTS.map((x) => ({ id: `accent-${x.id}`, group: 'Appearance', title: `Accent: ${x.name}`, icon: <span className={cn('size-3 rounded-full', x.swatch)} />, keywords: 'colour color theme', onSelect: () => ap.set('accent', x.id) })),
    { id: 'system', group: 'Appearance', title: 'Theme: System', icon: <Monitor className="size-4" />, onSelect: () => ap.set('theme', 'system') },
    { id: 'light', group: 'Appearance', title: 'Theme: Light', icon: <Sun className="size-4" />, onSelect: () => ap.set('theme', 'light') },
    { id: 'dark', group: 'Appearance', title: 'Theme: Dark', icon: <Moon className="size-4" />, onSelect: () => ap.set('theme', 'dark') },
    { id: 'keys', group: 'Help', title: 'Keyboard shortcuts', icon: <Keyboard className="size-4" />, shortcut: '?', onSelect: () => setPanel('shortcuts') },
  ]

  return (
    <div className="flex h-screen text-[13px] text-text-primary">
      {/* ---------------- sidebar: macOS vibrancy shows through (see styles.css) ---------------- */}
      <nav aria-label="Mailboxes and accounts" className={cn('sidebar-material flex shrink-0 flex-col border-r border-black/5 transition-[width] duration-200 dark:border-white/5', collapsed ? 'w-[76px]' : 'w-[248px]')}>
        {/* Title-bar strip: the traffic lights sit at its left. */}
        <div className="drag flex h-[var(--bar-h)] shrink-0 items-center justify-end px-3">
          {!collapsed && (
            <button type="button" onClick={() => setCollapsed(true)} title="Hide sidebar (⌘\)" aria-label="Hide sidebar" className="grid size-7 place-items-center rounded-md text-text-secondary hover:bg-black/5 dark:hover:bg-white/10">
              <PanelLeftClose className="size-4" />
            </button>
          )}
        </div>

        {all.length > 0 && (
          <div className="px-3 pb-2">
            <button type="button" onClick={newMessage} title="New message (C)" aria-label="New message" className="flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-accent text-[13px] font-semibold text-accent-foreground shadow-sm hover:opacity-90">
              <PenSquare aria-hidden className="size-4" />
              {!collapsed && 'New message'}
            </button>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {all.length > 0 && (
            <>
              {!collapsed && <h2 className="px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wider text-text-muted">Mailboxes</h2>}
              <ul data-testid="mailboxes" className="space-y-0.5">
                <li>
                  <SideItem active={unified} onClick={() => show({ accountId: null, labelId: 'INBOX' })} icon={<Inbox className="size-4" />} label="All inboxes" count={totalUnread} collapsed={collapsed} />
                </li>
                {all.map((a) => (
                  <li key={a.id}>
                    <SideItem
                      active={view.accountId === a.id && view.labelId === 'INBOX'}
                      onClick={() => show({ accountId: a.id, labelId: 'INBOX' })}
                      icon={
                        <span className="grid size-4 place-items-center">
                          <Dot className={cn('size-2.5', dotOf(a.id))} />
                        </span>
                      }
                      label={a.email}
                      warn={a.status === 'auth_expired'}
                      count={unread[a.id]}
                      collapsed={collapsed}
                    />
                    {!collapsed && view.accountId === a.id && labels.length > 0 && (
                      <ul data-testid="labels" aria-label={`Labels of ${a.email}`} className="ml-7 mt-0.5 border-l border-border/70 pl-1">
                        {labels.map((l) => (
                          <li key={l.id}>
                            <SideItem small active={l.id === view.labelId} onClick={() => show({ accountId: a.id, labelId: l.id })} icon={<Tag aria-hidden className="size-3.5 opacity-60" />} label={l.name} collapsed={false} />
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        <div className="space-y-0.5 border-t border-black/5 p-2 dark:border-white/5">
          {outbox.length > 0 && (
            <SideItem onClick={() => setPanel('drafts')} icon={<FileText className="size-4" />} label="Drafts" warn={unsent > 0} warnLabel="Some messages were not sent" count={outbox.length} collapsed={collapsed} />
          )}
          <SideItem onClick={() => setPanel('accounts')} icon={<Users className="size-4" />} label="Accounts" warn={all.some((a) => a.status === 'auth_expired')} collapsed={collapsed} />
          <SideItem onClick={() => setPalette(true)} icon={<Search className="size-4" />} label="Go to & commands" hint="⌘K" collapsed={collapsed} />
          <SideItem onClick={() => setPanel('appearance')} icon={<Palette className="size-4" />} label="Appearance" collapsed={collapsed} />
        </div>
      </nav>

      {/* ---------------- message list ---------------- */}
      <section aria-label="Message list" className="relative flex w-[380px] shrink-0 flex-col border-r border-border bg-surface">
        <GlassSurface as="header" className="drag absolute inset-x-0 top-0 z-10 border-b border-black/5 dark:border-white/5">
          <div className="flex h-[var(--bar-h)] items-center gap-2 px-4">
            {collapsed && (
              <button type="button" onClick={() => setCollapsed(false)} title="Show sidebar (⌘\)" aria-label="Show sidebar" className="grid size-7 place-items-center rounded-md text-text-secondary hover:bg-panel">
                <PanelLeftOpen className="size-4" />
              </button>
            )}
            <h1 data-testid="list-title" className="min-w-0 flex-1 truncate text-[15px] font-semibold">
              {all.length ? title : 'No account'}
            </h1>
            {all.length > 0 && (
              <button type="button" onClick={() => void sync()} disabled={syncing} title="Sync all accounts" className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[13px] text-text-secondary hover:bg-panel disabled:opacity-60">
                <RefreshCw aria-hidden className={cn('size-4', syncing && 'animate-spin')} />
                {syncing ? 'Syncing…' : 'Sync'}
              </button>
            )}
          </div>
          {all.length > 0 && (
            <div role="group" aria-label="Filters" className="flex items-center gap-2 px-4 pb-2.5">
              {unified && all.length > 1 && (
                <select
                  aria-label="Account"
                  data-testid="account-filter"
                  value={accountFilter ?? ''}
                  onChange={(e) => {
                    setAccountFilter(e.target.value || null)
                    setMessages(null)
                  }}
                  className="h-8 min-w-0 flex-1 truncate rounded-lg border border-border bg-surface/80 px-2 text-[13px]"
                >
                  <option value="">All accounts</option>
                  {all.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.email}
                    </option>
                  ))}
                </select>
              )}
              <Toggle pressed={unreadOnly} onClick={() => setUnreadOnly((v) => !v)} label="Unread" />
              <Toggle pressed={starredOnly} onClick={() => setStarredOnly((v) => !v)} label="Starred" />
            </div>
          )}
        </GlassSurface>

        <div className={cn('min-h-0 flex-1 overflow-y-auto', all.length ? 'pt-[calc(var(--bar-h)+44px)]' : 'pt-[var(--bar-h)]')}>
          {problems.length > 0 && (
            <div className="mx-3 mt-3 flex items-start gap-2.5 rounded-xl border border-warning/30 bg-warning/10 px-3 py-2.5">
              <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
              <div className="min-w-0 flex-1 text-[12.5px] leading-snug text-text-secondary">
                {/* One line when several accounts have a problem; the per-account lines open on click. */}
                <details open={problems.length === 1} className="group">
                  <summary className={cn('cursor-pointer list-none font-medium text-text-primary marker:hidden', problems.length === 1 && 'hidden')}>
                    {problems.length} accounts are not syncing <span className="font-normal text-text-muted group-open:hidden">· Show</span>
                  </summary>
                  <ul role="status" data-testid="sync-problems" className="space-y-1 group-open:mt-1">
                    {problems.map((p) => (
                      <li key={p.accountId}>
                        {all.length > 1 && <span className="font-medium text-text-primary">{emailOf(p.accountId)}: </span>}
                        {SYNC_TEXT[p.state as Exclude<SyncState, 'ok'>]}
                      </li>
                    ))}
                  </ul>
                </details>
                {expired && (
                  <button type="button" onClick={() => setPanel('accounts')} className="-ml-1.5 mt-1 rounded-md px-1.5 py-0.5 text-[13px] font-semibold text-accent hover:bg-panel">
                    Reconnect…
                  </button>
                )}
              </div>
            </div>
          )}
          {accounts === null ? (
            <Empty title="Loading…" />
          ) : all.length === 0 ? (
            <Empty
              icon={<Users className="size-8" />}
              title="No accounts yet"
              text="Connect Gmail or your OpenInbox domain mail to see it here."
              action={
                <button type="button" onClick={() => setPanel('accounts')} className="mt-4 h-9 rounded-lg bg-accent px-4 font-semibold text-accent-foreground hover:opacity-90">
                  Connect an account
                </button>
              }
            />
          ) : listError ? (
            <Empty icon={<AlertTriangle className="size-8" />} title="Could not load messages." text="Harbor Mail will try again on the next sync." />
          ) : messages === null || (syncing && messages.length === 0 && !filtered) ? (
            <ul aria-label="Loading messages…" role="status" className="animate-pulse py-1.5">
              {[72, 56, 64, 48, 60].map((w) => (
                <li key={w} className="mx-2 flex gap-3 px-3 py-[var(--row-py)]">
                  <span className="mt-0.5 size-8 shrink-0 rounded-full bg-panel" />
                  <span className="flex-1 space-y-2 py-1">
                    <span className={cn('block h-3 rounded bg-panel', w > 60 ? 'w-2/5' : 'w-1/3')} />
                    <span className={cn('block h-3 rounded bg-panel', w > 55 ? 'w-4/5' : 'w-3/5')} />
                  </span>
                </li>
              ))}
            </ul>
          ) : messages.length === 0 ? (
            <Empty
              icon={<MailOpen className="size-8" />}
              title={filtered ? 'No messages match these filters.' : unified ? 'No messages in your inboxes.' : 'No messages in this label.'}
              text={filtered ? 'Clear a filter to see more.' : 'New mail from your accounts will appear here.'}
            />
          ) : (
            <ul data-testid="messages" className="py-1.5">
              {messages.map((m) => (
                <li key={keyOf(m)}>
                  <button
                    type="button"
                    onClick={() => void open(m)}
                    aria-current={keyOf(m) === selected ? 'true' : undefined}
                    className="mx-2 flex w-[calc(100%-16px)] gap-3 rounded-xl px-3 py-[var(--row-py)] text-left transition-colors hover:bg-panel aria-[current=true]:bg-accent/12"
                  >
                    <span aria-hidden className={cn('mt-0.5 grid size-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold', m.unread ? 'bg-accent text-accent-foreground' : 'bg-panel text-text-secondary')}>
                      {initials(sender(m.from))}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className={cn('min-w-0 flex-1 truncate text-[13.5px]', m.unread && 'font-semibold')}>{sender(m.from) || '(no sender)'}</span>
                        {m.starred && <Star aria-label="Starred" className="size-3 shrink-0 fill-current text-warning" />}
                        <span className="shrink-0 text-[12px] tabular-nums text-text-muted">{shortDate(m.date)}</span>
                      </span>
                      <span data-testid="row-subject" className={cn('block truncate', m.unread ? 'font-medium' : 'text-text-secondary')}>
                        {m.subject || '(no subject)'}
                      </span>
                      <span className="mt-0.5 flex items-center gap-2 text-[12px] text-text-muted">
                        {unified && all.length > 1 && (
                          <span data-testid="account-badge" title={emailOf(m.accountId)} className="flex max-w-32 shrink-0 items-center gap-1">
                            <Dot className={dotOf(m.accountId)} />
                            <span className="truncate">{emailOf(m.accountId).split('@')[0]}</span>
                          </span>
                        )}
                        <span className="truncate">{m.snippet}</span>
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* ---------------- reader ---------------- */}
      <main aria-label="Reading pane" className="relative flex min-w-0 flex-1 flex-col bg-surface">
        {selected ? (
          <Reader result={opened} onAction={(a) => void act(a)} onReply={(mode) => void reply(mode)} acting={acting} actionError={actionError} dot={opened?.ok ? dotOf(opened.message.accountId) : ''} toast={toast} />
        ) : (
          <>
            <div aria-hidden className="drag absolute inset-x-0 top-0 h-[var(--bar-h)]" />
            <div className="grid flex-1 place-items-center p-6 text-center">
              <div>
                <Layers aria-hidden className="mx-auto size-8 text-text-muted" />
                <p className="mt-3 font-medium">Select a message to read it.</p>
                <p className="mt-1 text-text-muted">
                  <kbd className="rounded border border-border px-1">J</kbd> / <kbd className="rounded border border-border px-1">K</kbd> to move, <kbd className="rounded border border-border px-1">⌘K</kbd> for everything else.
                </p>
                <dl data-testid="app-info" className="mx-auto mt-8 grid w-fit grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-left text-[12px] text-text-muted">
                  {error && (
                    <dd role="alert" className="col-span-2 text-danger">
                      Could not reach the app backend.
                    </dd>
                  )}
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
            </div>
          </>
        )}
      </main>

      <CommandPalette items={commands} open={palette} onOpenChange={setPalette} showTrigger={false} placeholder="Go to an account, run an action or change a setting" />
      <Sheet open={panel === 'accounts'} onClose={closePanel} title="Accounts">
        <Accounts accounts={accounts} loadError={accountsError} onChange={setAccounts} dotOf={dotOf} />
      </Sheet>
      <Sheet open={panel === 'drafts'} onClose={closePanel} title="Drafts">
        <ul data-testid="drafts" className="divide-y divide-border px-2 py-2 text-[13px]">
          {outbox.length === 0 && <li className="px-3 py-6 text-center text-text-muted">No drafts.</li>}
          {outbox.map((o) => {
            const problem = problemText(o, PROVIDER_NAMES[all.find((a) => a.id === o.accountId)?.provider ?? 'gmail'])
            return (
              <li key={o.id} className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!isEditable(o)}
                  onClick={() => {
                    setPanel(null)
                    setCompose(o)
                  }}
                  className="min-w-0 flex-1 rounded-lg px-3 py-2 text-left hover:bg-panel disabled:opacity-60"
                >
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium">{o.subject || '(no subject)'}</span>
                    {o.state === 'failed' && <span className="shrink-0 rounded-full bg-danger/10 px-2 py-0.5 text-[11px] font-semibold text-danger">Not sent</span>}
                    {o.state === 'unknown' && <span className="shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-[11px] font-semibold text-warning">Not confirmed</span>}
                    {(o.state === 'queued' || o.state === 'sending') && <span className="shrink-0 text-[11px] text-text-muted">Sending…</span>}
                  </span>
                  <span className="block truncate text-[12px] text-text-muted">
                    {o.to ? `To ${o.to}` : 'No recipient yet'}
                    {o.accountId ? ` · from ${emailOf(o.accountId)}` : ''}
                  </span>
                  {problem && <span className="mt-0.5 block text-[12px] leading-snug text-text-secondary">{problem}</span>}
                </button>
                <button
                  type="button"
                  disabled={!isEditable(o)}
                  aria-label={`Delete draft ${o.subject || '(no subject)'}`}
                  title="Delete"
                  onClick={() => {
                    if (o.state !== 'draft' && !window.confirm('Delete this message? It was not confirmed as sent.')) return
                    void window.mailpilot.deleteDraft(o.id).then(refreshOutbox, refreshOutbox)
                  }}
                  className="grid size-8 shrink-0 place-items-center rounded-lg text-text-secondary hover:bg-panel disabled:opacity-40"
                >
                  <Trash2 className="size-4" />
                </button>
              </li>
            )
          })}
        </ul>
      </Sheet>
      <Compose
        initial={compose}
        accounts={all}
        dotOf={dotOf}
        onClose={() => {
          setCompose(null)
          setTimeout(refreshOutbox, 300) // after the closing form's last save
        }}
        onChange={refreshOutbox}
        onSent={(item) => {
          setCompose(null)
          toast(`Sent from ${item.accountId ? emailOf(item.accountId) : 'your account'}`)
          refreshOutbox()
          void sync() // shows it in Sent and on its thread
        }}
      />
      <AppearanceSheet open={panel === 'appearance'} onClose={closePanel} ap={ap} />
      <ShortcutsSheet open={panel === 'shortcuts'} onClose={closePanel} />

      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex flex-col items-center gap-2">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div key={t.id} initial={{ opacity: 0, y: 12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8 }}>
              <GlassSurface edge={12} className="rounded-full px-4 py-2 text-[13px] font-medium">
                {t.text}
              </GlassSurface>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  )
}

function SideItem({ active, onClick, icon, label, warn, warnLabel = 'Sign-in expired', count, hint, collapsed, small }: { active?: boolean; onClick(): void; icon?: ReactNode; label: string; warn?: boolean; warnLabel?: string; count?: number; hint?: string; collapsed: boolean; small?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      aria-label={collapsed ? label : undefined}
      title={collapsed ? label : label.length > 26 ? label : undefined}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-lg px-2 text-left text-text-primary transition-colors hover:bg-black/5 aria-[current=page]:bg-accent/15 aria-[current=page]:font-medium aria-[current=page]:text-accent dark:hover:bg-white/5',
        small ? 'h-7 text-[12.5px] text-text-secondary' : 'h-8',
        collapsed && 'justify-center px-0',
      )}
    >
      {icon}
      {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
      {!collapsed && warn && <AlertTriangle aria-label={warnLabel} className="size-3.5 shrink-0 text-warning" />}
      {!collapsed && !!count && (
        <span className="shrink-0 text-[12px] tabular-nums text-text-muted">
          {count}
        </span>
      )}
      {!collapsed && hint && <kbd className="rounded border border-border px-1 text-[10px] text-text-muted">{hint}</kbd>}
    </button>
  )
}

function Toggle({ pressed, onClick, label }: { pressed: boolean; onClick(): void; label: string }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className="h-8 shrink-0 rounded-lg border border-border px-2.5 text-[13px] text-text-secondary transition-colors hover:bg-panel aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:font-medium aria-pressed:text-accent"
    >
      {label}
    </button>
  )
}

function Empty({ icon, title, text, action }: { icon?: ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="grid h-60 place-items-center px-8 text-center">
      <div>
        {icon && <div className="mx-auto w-fit text-text-muted">{icon}</div>}
        <p className={cn('font-medium', icon ? 'mt-3' : 'text-text-muted')}>{title}</p>
        {text && <p className="mt-1 text-text-muted">{text}</p>}
        {action}
      </div>
    </div>
  )
}
