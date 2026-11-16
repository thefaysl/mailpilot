import { AnimatePresence, motion } from 'framer-motion'
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  AtSign,
  Inbox,
  Keyboard,
  Layers,
  Mail,
  MailOpen,
  Moon,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  PenSquare,
  RefreshCw,
  Search,
  Send,
  Star,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CommandPalette, type CommandItem } from '@/components/ui/command-palette'
import { GlassSurface } from '@/components/ui/liquid-glass'
import { cn } from '@/lib/utils'
import { ACCENTS, ACCOUNTS, MAIL, initials, when, type AccentId, type Account, type Mail as MailT } from './data'

type Theme = 'system' | 'light' | 'dark'
type Density = 'comfortable' | 'compact'
type View = { kind: 'all' } | { kind: 'account'; id: string; label?: string }

// ---------- appearance (theme, accent, glass, density), remembered in this browser ----------
function useStored<T extends string>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      return (localStorage.getItem(key) as T | null) ?? initial
    } catch {
      return initial
    }
  })
  const set = (next: T) => {
    setV(next)
    try {
      localStorage.setItem(key, next)
    } catch {
      // private window: keep it for this session only
    }
  }
  return [v, set]
}

function useAppearance() {
  const [theme, setTheme] = useStored<Theme>('hm.theme', 'system')
  const [accent, setAccent] = useStored<AccentId>('hm.accent', 'harbor')
  const [glass, setGlass] = useStored<'on' | 'off'>('hm.glass', 'on')
  const [density, setDensity] = useStored<Density>('hm.density', 'comfortable')
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => document.documentElement.classList.toggle('dark', theme === 'dark' || (theme === 'system' && mq.matches))
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme])
  useEffect(() => {
    const root = document.documentElement
    root.dataset.accent = accent
    root.dataset.glass = glass
    root.dataset.density = density
  }, [accent, glass, density])
  return { theme, setTheme, accent, setAccent, glass, setGlass, density, setDensity }
}

// ---------- small building blocks ----------
const accountOf = (id: string) => ACCOUNTS.find((a) => a.id === id)!
const Dot = ({ account, className }: { account: Account; className?: string }) => (
  <span aria-hidden className={cn('inline-block size-2 shrink-0 rounded-full', className)} style={{ background: `var(--hm-account-${account.color})` }} />
)

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; icon?: ReactNode }[]; onChange(v: T): void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-1 rounded-lg bg-panel p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className="flex h-7 items-center justify-center gap-1.5 rounded-md text-[13px] text-text-secondary transition-colors aria-checked:bg-surface aria-checked:font-medium aria-checked:text-text-primary aria-checked:shadow-sm dark:aria-checked:bg-white/15"
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  )
}

function ToolButton({ icon, label, shortcut, onClick, pressed, disabled }: { icon: ReactNode; label: string; shortcut?: string; onClick(): void; pressed?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      title={shortcut ? `${label} (${shortcut})` : label}
      className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-text-secondary transition-colors hover:bg-panel hover:text-text-primary disabled:opacity-50 aria-pressed:text-accent"
    >
      {icon}
      <span>{label}</span>
    </button>
  )
}

interface Toast {
  id: number
  text: string
}

// ---------- the app ----------
export function App() {
  const ap = useAppearance()
  const [mail, setMail] = useState<MailT[]>(MAIL)
  const [view, setView] = useState<View>({ kind: 'all' })
  const [accountFilter, setAccountFilter] = useState<string>('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [starredOnly, setStarredOnly] = useState(false)
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState<string | null>('m1')
  const [collapsed, setCollapsed] = useState(false)
  const [palette, setPalette] = useState(false)
  const [appearance, setAppearance] = useState(false)
  const [shortcuts, setShortcuts] = useState(false)
  const [compose, setCompose] = useState(false)
  const [waiting, setWaiting] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [toasts, setToasts] = useState<Toast[]>([])
  const searchRef = useRef<HTMLInputElement>(null)

  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t.slice(-2), { id, text }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3200)
  }, [])

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return mail
      .filter((m) => m.folder === 'inbox')
      .filter((m) => (view.kind === 'account' ? m.accountId === view.id : !accountFilter || m.accountId === accountFilter))
      .filter((m) => (!unreadOnly || m.unread) && (!starredOnly || m.starred))
      .filter((m) => !needle || `${m.from} ${m.subject} ${m.snippet}`.toLowerCase().includes(needle))
      .sort((a, b) => a.ago - b.ago)
  }, [mail, view, accountFilter, unreadOnly, starredOnly, q])
  const current = mail.find((m) => m.id === selected) ?? null
  const unified = view.kind === 'all'
  const expired = ACCOUNTS.filter((a) => a.status === 'auth_expired')

  /** Every change waits for the provider first, as the real app does; nothing changes on screen before that. */
  const act = useCallback(
    (m: MailT, change: Partial<MailT>, done: string) => {
      const provider = accountOf(m.accountId).provider
      setWaiting(provider)
      setTimeout(() => {
        setMail((all) => all.map((x) => (x.id === m.id ? { ...x, ...change } : x)))
        setWaiting(null)
        if (change.folder && change.folder !== 'inbox') {
          const i = list.findIndex((x) => x.id === m.id)
          setSelected(list[i + 1]?.id ?? list[i - 1]?.id ?? null)
        }
        toast(done)
      }, 450)
    },
    [list, toast],
  )

  const open = (m: MailT) => {
    setSelected(m.id)
    if (m.unread) setMail((all) => all.map((x) => (x.id === m.id ? { ...x, unread: false } : x)))
  }
  const sync = () => {
    setSyncing(true)
    setTimeout(() => {
      setSyncing(false)
      toast('All accounts are up to date')
    }, 900)
  }

  // Keyboard: j/k move, e archive, s star, # trash, u unread, c compose, / search, ⌘\ sidebar, ? shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable], [role=dialog]')) return
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') return void (e.preventDefault(), setCollapsed((c) => !c))
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const i = list.findIndex((m) => m.id === selected)
      if (e.key === 'j' || e.key === 'ArrowDown') return void (list[i + 1] && open(list[i + 1]!), e.preventDefault())
      if (e.key === 'k' || e.key === 'ArrowUp') return void (list[i - 1] && open(list[i - 1]!), e.preventDefault())
      if (e.key === '/') return void (e.preventDefault(), searchRef.current?.focus())
      if (e.key === 'c') return void setCompose(true)
      if (e.key === '?') return void setShortcuts(true)
      if (!current || waiting) return
      if (e.key === 'e') act(current, { folder: 'archive' }, 'Archived')
      else if (e.key === '#') act(current, { folder: 'trash' }, 'Moved to Trash')
      else if (e.key === 's') act(current, { starred: !current.starred }, current.starred ? 'Unstarred' : 'Starred')
      else if (e.key === 'u') act(current, { unread: !current.unread }, current.unread ? 'Marked read' : 'Marked unread')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const commands: CommandItem[] = [
    { id: 'all', group: 'Go to', title: 'All inboxes', subtitle: `${mail.filter((m) => m.unread && m.folder === 'inbox').length} unread`, icon: <Inbox className="size-4" />, onSelect: () => setView({ kind: 'all' }) },
    ...ACCOUNTS.map((a) => ({
      id: `go-${a.id}`,
      group: 'Go to',
      title: a.email,
      subtitle: a.provider + (a.status === 'auth_expired' ? ' · sign-in expired' : ''),
      icon: <Dot account={a} className="size-2.5" />,
      keywords: 'account mailbox',
      onSelect: () => setView({ kind: 'account', id: a.id }),
    })),
    { id: 'compose', group: 'Actions', title: 'New message', subtitle: 'Choose which account sends it', icon: <PenSquare className="size-4" />, shortcut: 'C', onSelect: () => setCompose(true) },
    { id: 'sync', group: 'Actions', title: 'Sync all accounts', icon: <RefreshCw className="size-4" />, onSelect: sync },
    ...(current
      ? [
          { id: 'archive', group: 'This message', title: 'Archive', subtitle: current.subject, icon: <Archive className="size-4" />, shortcut: 'E', onSelect: () => act(current, { folder: 'archive' }, 'Archived') },
          { id: 'star', group: 'This message', title: current.starred ? 'Unstar' : 'Star', subtitle: current.subject, icon: <Star className="size-4" />, shortcut: 'S', onSelect: () => act(current, { starred: !current.starred }, current.starred ? 'Unstarred' : 'Starred') },
        ]
      : []),
    { id: 'theme', group: 'Appearance', title: 'Appearance', subtitle: 'Theme, accent colour, glass, density', icon: <Palette className="size-4" />, keywords: 'colour color dark light', onSelect: () => setAppearance(true) },
    ...ACCENTS.map((x) => ({ id: `accent-${x.id}`, group: 'Appearance', title: `Accent: ${x.name}`, icon: <span className="size-3 rounded-full" style={{ background: x.swatch }} />, keywords: 'colour color theme', onSelect: () => ap.setAccent(x.id) })),
    { id: 'dark', group: 'Appearance', title: 'Dark theme', icon: <Moon className="size-4" />, onSelect: () => ap.setTheme('dark') },
    { id: 'light', group: 'Appearance', title: 'Light theme', icon: <Sun className="size-4" />, onSelect: () => ap.setTheme('light') },
    { id: 'keys', group: 'Help', title: 'Keyboard shortcuts', icon: <Keyboard className="size-4" />, shortcut: '?', onSelect: () => setShortcuts(true) },
  ]

  return (
    <div className="wallpaper h-full p-4 sm:p-8">
      {/* The app window (on macOS the system draws the frame; the sidebar shows the desktop through native vibrancy). */}
      <div className="mx-auto flex h-full max-w-[1400px] overflow-hidden rounded-[14px] border border-black/10 shadow-[0_30px_80px_-20px_rgb(0_0_0/45%)] dark:border-white/10">
        {/* ---------------- sidebar ---------------- */}
        <GlassSurface as="nav" edge={0} className={cn('flex shrink-0 flex-col border-r border-black/5 transition-[width] duration-200 dark:border-white/5', collapsed ? 'w-[64px]' : 'w-[248px]')}>
          <div className="flex h-[var(--bar-h)] items-center gap-2 px-3">
            <span aria-hidden className="flex gap-1.5 pl-1">
              <i className="size-3 rounded-full bg-[#ff5f57]" />
              <i className="size-3 rounded-full bg-[#febc2e]" />
              <i className="size-3 rounded-full bg-[#28c840]" />
            </span>
            <button type="button" onClick={() => setCollapsed((c) => !c)} title={collapsed ? 'Show sidebar (⌘\\)' : 'Hide sidebar (⌘\\)'} aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'} className="ml-auto grid size-7 place-items-center rounded-md text-text-secondary hover:bg-panel/70">
              {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
            </button>
          </div>

          <div className="px-3 pb-2">
            <button type="button" onClick={() => setCompose(true)} className="flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-accent text-[13px] font-semibold text-accent-foreground shadow-sm hover:opacity-90" title="New message (C)">
              <PenSquare className="size-4" />
              {!collapsed && 'New message'}
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {!collapsed && <p className="px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-text-muted">Mailboxes</p>}
            <SideItem active={unified} onClick={() => setView({ kind: 'all' })} icon={<Inbox className="size-4" />} label="All inboxes" count={mail.filter((m) => m.unread && m.folder === 'inbox').length} collapsed={collapsed} />
            {ACCOUNTS.map((a) => (
              <div key={a.id}>
                <SideItem
                  active={view.kind === 'account' && view.id === a.id && !view.label}
                  onClick={() => setView({ kind: 'account', id: a.id })}
                  icon={<span className="grid size-4 place-items-center"><Dot account={a} className="size-2.5" /></span>}
                  label={a.email}
                  warn={a.status === 'auth_expired'}
                  count={mail.filter((m) => m.accountId === a.id && m.unread && m.folder === 'inbox').length}
                  collapsed={collapsed}
                />
                {!collapsed && view.kind === 'account' && view.id === a.id && (
                  <div className="ml-7 border-l border-border/70 pl-1">
                    {['Sent', 'Archive', ...a.labels].map((l) => (
                      <SideItem key={l} small active={view.label === l} onClick={() => setView({ kind: 'account', id: a.id, label: l })} label={l} collapsed={false} />
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="space-y-1 border-t border-black/5 p-2 dark:border-white/5">
            <SideItem onClick={() => setPalette(true)} icon={<Search className="size-4" />} label="Search & commands" hint="⌘K" collapsed={collapsed} />
            <SideItem onClick={() => setAppearance(true)} icon={<Palette className="size-4" />} label="Appearance" collapsed={collapsed} />
          </div>
        </GlassSurface>

        {/* ---------------- message list ---------------- */}
        <section aria-label="Message list" className="relative flex w-[400px] shrink-0 flex-col border-r border-border bg-surface">
          <GlassSurface as="header" className="absolute inset-x-0 top-0 z-10 border-b border-black/5 dark:border-white/5">
            <div className="flex h-[var(--bar-h)] items-center gap-2 px-4">
              <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{unified ? 'All inboxes' : view.label ?? accountOf(view.id).email}</h1>
              <button type="button" onClick={sync} disabled={syncing} className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13px] text-text-secondary hover:bg-panel disabled:opacity-60" title="Sync all accounts">
                <RefreshCw className={cn('size-4', syncing && 'animate-spin')} />
                {syncing ? 'Syncing…' : 'Sync'}
              </button>
            </div>
            <div className="px-4 pb-2">
              <label className="relative block">
                <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-text-muted" />
                <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search mail" aria-label="Search mail" className="h-8 w-full rounded-lg border border-border bg-surface/80 pl-8 pr-8 text-[13px] outline-none focus:border-accent" />
                <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-border px-1 text-[10px] text-text-muted">/</kbd>
              </label>
            </div>
            <div className="flex items-center gap-2 px-4 pb-2.5">
              {unified && (
                <select value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)} aria-label="Account" className="h-8 min-w-0 flex-1 truncate rounded-lg border border-border bg-surface/80 px-2 text-[13px]">
                  <option value="">All accounts</option>
                  {ACCOUNTS.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.email}
                    </option>
                  ))}
                </select>
              )}
              <Toggle pressed={unreadOnly} onClick={() => setUnreadOnly((v) => !v)} label="Unread" />
              <Toggle pressed={starredOnly} onClick={() => setStarredOnly((v) => !v)} label="Starred" />
            </div>
          </GlassSurface>

          <div className="min-h-0 flex-1 overflow-y-auto pt-[calc(var(--bar-h)+86px)]">
            {expired.length > 0 && (
              <div role="status" className="mx-3 mt-3 flex items-start gap-2.5 rounded-xl border border-warning/30 bg-warning/10 px-3 py-2.5 text-[13px]">
                <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-warning">Sign-in expired</p>
                  <p className="truncate text-text-secondary">{expired.map((a) => a.email).join(', ')} is not syncing.</p>
                </div>
                <button type="button" onClick={() => toast('Opening Google sign-in in your browser…')} className="rounded-md px-2 py-1 text-[13px] font-semibold text-accent hover:bg-panel">
                  Reconnect
                </button>
              </div>
            )}
            {list.length === 0 ? (
              <div className="grid h-60 place-items-center px-8 text-center">
                <div>
                  <MailOpen aria-hidden className="mx-auto size-8 text-text-muted" />
                  <p className="mt-3 font-medium">{q || unreadOnly || starredOnly || accountFilter ? 'Nothing matches these filters' : "You're all caught up"}</p>
                  <p className="mt-1 text-[13px] text-text-muted">{q || unreadOnly || starredOnly || accountFilter ? 'Clear a filter to see more.' : 'New mail from your accounts will appear here.'}</p>
                </div>
              </div>
            ) : (
              <ul className="py-1.5">
                {list.map((m) => (
                  <Row key={m.id} m={m} active={m.id === selected} unified={unified} onOpen={() => open(m)} />
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* ---------------- reader ---------------- */}
        <main aria-label="Reading pane" className="relative flex min-w-0 flex-1 flex-col bg-surface">
          {current ? (
            <>
              <GlassSurface as="header" className="absolute inset-x-0 top-0 z-10 border-b border-black/5 dark:border-white/5">
                <div role="toolbar" aria-label="Message actions" className="flex h-[var(--bar-h)] items-center gap-1 px-4">
                  {current.folder === 'inbox' ? (
                    <ToolButton icon={<Archive className="size-4" />} label="Archive" shortcut="E" disabled={!!waiting} onClick={() => act(current, { folder: 'archive' }, 'Archived')} />
                  ) : (
                    <ToolButton icon={<ArchiveRestore className="size-4" />} label="Move to Inbox" disabled={!!waiting} onClick={() => act(current, { folder: 'inbox' }, 'Moved to Inbox')} />
                  )}
                  <ToolButton icon={<Trash2 className="size-4" />} label="Trash" shortcut="#" disabled={!!waiting} onClick={() => act(current, { folder: 'trash' }, 'Moved to Trash')} />
                  <ToolButton icon={current.unread ? <MailOpen className="size-4" /> : <Mail className="size-4" />} label={current.unread ? 'Mark read' : 'Mark unread'} shortcut="U" disabled={!!waiting} onClick={() => act(current, { unread: !current.unread }, current.unread ? 'Marked read' : 'Marked unread')} />
                  <ToolButton icon={<Star className={cn('size-4', current.starred && 'fill-current')} />} label={current.starred ? 'Starred' : 'Star'} shortcut="S" pressed={current.starred} disabled={!!waiting} onClick={() => act(current, { starred: !current.starred }, current.starred ? 'Unstarred' : 'Starred')} />
                  <span aria-live="polite" className="ml-auto text-[12px] text-text-muted">
                    {waiting && `Waiting for ${waiting}…`}
                  </span>
                </div>
              </GlassSurface>
              <article className="min-h-0 flex-1 overflow-y-auto px-8 pb-10 pt-[calc(var(--bar-h)+28px)]">
                <h2 className="text-[22px] font-semibold leading-tight tracking-[-0.01em]">{current.subject}</h2>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <span aria-hidden className="grid size-10 place-items-center rounded-full bg-accent/15 text-[13px] font-semibold text-accent">
                    {initials(current.from)}
                  </span>
                  <div className="min-w-[12rem] flex-1 text-[13px]">
                    <p className="truncate">
                      <span className="font-semibold">{current.from}</span> <span className="text-text-muted">&lt;{current.fromEmail}&gt;</span>
                    </p>
                    <p className="truncate text-text-muted">
                      to {accountOf(current.accountId).email} · {when(current.ago)} ago
                    </p>
                  </div>
                  <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border px-2.5 py-1 text-[12px] text-text-secondary">
                    <Dot account={accountOf(current.accountId)} />
                    {accountOf(current.accountId).email} ({accountOf(current.accountId).provider})
                  </span>
                </div>
                <div className="mt-6 max-w-[68ch] space-y-4 text-[14.5px] leading-relaxed">
                  {current.body.map((p, i) => (
                    <p key={i} className="whitespace-pre-line">
                      {p}
                    </p>
                  ))}
                </div>
                {current.attachments && (
                  <div className="mt-6 flex flex-wrap gap-2">
                    {current.attachments.map((f) => (
                      <span key={f} className="flex items-center gap-2 rounded-lg border border-border bg-panel px-3 py-2 text-[13px]">
                        <Paperclip aria-hidden className="size-4 text-text-muted" />
                        {f}
                      </span>
                    ))}
                  </div>
                )}
              </article>
            </>
          ) : (
            <div className="grid flex-1 place-items-center text-center">
              <div>
                <Layers aria-hidden className="mx-auto size-8 text-text-muted" />
                <p className="mt-3 font-medium">Select a message</p>
                <p className="mt-1 text-[13px] text-text-muted">
                  Press <kbd className="rounded border border-border px-1">J</kbd> / <kbd className="rounded border border-border px-1">K</kbd> to move, <kbd className="rounded border border-border px-1">⌘K</kbd> for everything else.
                </p>
              </div>
            </div>
          )}
        </main>
      </div>

      <CommandPalette items={commands} open={palette} onOpenChange={setPalette} showTrigger={false} placeholder="Search accounts, actions and settings" />
      <AppearancePanel open={appearance} onClose={() => setAppearance(false)} ap={ap} />
      <ShortcutsDialog open={shortcuts} onClose={() => setShortcuts(false)} />
      <ComposeDialog open={compose} onClose={() => setCompose(false)} toast={toast} />

      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex flex-col items-center gap-2">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div key={t.id} initial={{ opacity: 0, y: 12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8 }} className="rounded-full">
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

// ---------- pieces ----------
function SideItem({ active, onClick, icon, label, count, warn, hint, collapsed, small }: { active?: boolean; onClick(): void; icon?: ReactNode; label: string; count?: number; warn?: boolean; hint?: string; collapsed: boolean; small?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      title={collapsed ? label : undefined}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-lg px-2 text-left text-[13px] text-text-primary transition-colors hover:bg-black/5 aria-[current=page]:bg-accent/15 aria-[current=page]:font-medium aria-[current=page]:text-accent dark:hover:bg-white/5',
        small ? 'h-7 text-[12.5px] text-text-secondary' : 'h-8',
        collapsed && 'justify-center px-0',
      )}
    >
      {icon}
      {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
      {!collapsed && warn && <AlertTriangle aria-label="Sign-in expired" className="size-3.5 text-warning" />}
      {!collapsed && !!count && <span className="text-[12px] tabular-nums text-text-muted">{count}</span>}
      {!collapsed && hint && <kbd className="rounded border border-border px-1 text-[10px] text-text-muted">{hint}</kbd>}
    </button>
  )
}

function Toggle({ pressed, onClick, label }: { pressed: boolean; onClick(): void; label: string }) {
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick} className="h-8 rounded-lg border border-border px-2.5 text-[13px] text-text-secondary transition-colors hover:bg-panel aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:font-medium aria-pressed:text-accent">
      {label}
    </button>
  )
}

function Row({ m, active, unified, onOpen }: { m: MailT; active: boolean; unified: boolean; onOpen(): void }) {
  const a = accountOf(m.accountId)
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? 'true' : undefined}
        className="group relative mx-2 flex w-[calc(100%-16px)] gap-3 rounded-xl px-3 py-[var(--row-py)] text-left transition-colors hover:bg-panel aria-[current=true]:bg-accent/12"
      >
        <span aria-hidden className={cn('mt-0.5 grid size-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold', m.unread ? 'bg-accent text-accent-foreground' : 'bg-panel text-text-secondary')}>
          {initials(m.from)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={cn('min-w-0 flex-1 truncate text-[13.5px]', m.unread ? 'font-semibold' : 'text-text-primary')}>{m.from}</span>
            {m.starred && <Star aria-label="Starred" className="size-3 fill-current text-warning" />}
            <span className="shrink-0 text-[12px] tabular-nums text-text-muted">{when(m.ago)}</span>
          </span>
          <span className={cn('block truncate text-[13px]', m.unread ? 'font-medium' : 'text-text-secondary')}>{m.subject}</span>
          <span className="mt-0.5 flex items-center gap-2 text-[12px] text-text-muted">
            {unified && (
              <span className="flex max-w-32 shrink-0 items-center gap-1" title={a.email}>
                <Dot account={a} />
                <span className="truncate">{a.email.split('@')[0]}</span>
              </span>
            )}
            {m.attachments && <Paperclip aria-label="Has attachments" className="size-3 shrink-0" />}
            <span className="truncate">{m.snippet}</span>
          </span>
        </span>
      </button>
    </li>
  )
}

function Sheet({ open, onClose, title, children, wide }: { open: boolean; onClose(): void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [open, onClose])
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-40 grid place-items-center p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <div aria-hidden onClick={onClose} className="absolute inset-0 bg-black/25 backdrop-blur-[2px]" />
          <motion.div role="dialog" aria-modal="true" aria-label={title} initial={{ y: 14, scale: 0.98 }} animate={{ y: 0, scale: 1 }} exit={{ y: 8, scale: 0.98 }} className={cn('relative w-full', wide ? 'max-w-2xl' : 'max-w-md')}>
            <GlassSurface edge={20} className="overflow-hidden rounded-2xl">
              <div className="flex items-center justify-between border-b border-black/5 px-5 py-3.5 dark:border-white/5">
                <h2 className="text-[15px] font-semibold">{title}</h2>
                <button type="button" onClick={onClose} aria-label="Close" className="grid size-7 place-items-center rounded-md text-text-secondary hover:bg-panel">
                  <X className="size-4" />
                </button>
              </div>
              {children}
            </GlassSurface>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function AppearancePanel({ open, onClose, ap }: { open: boolean; onClose(): void; ap: ReturnType<typeof useAppearance> }) {
  return (
    <Sheet open={open} onClose={onClose} title="Appearance">
      <div className="space-y-5 px-5 py-5">
        <Field label="Theme">
          <Segmented<Theme>
            label="Theme"
            value={ap.theme}
            onChange={ap.setTheme}
            options={[
              { value: 'system', label: 'System' },
              { value: 'light', label: 'Light', icon: <Sun className="size-3.5" /> },
              { value: 'dark', label: 'Dark', icon: <Moon className="size-3.5" /> },
            ]}
          />
        </Field>
        <Field label="Accent colour" hint="Buttons, selection, links and focus rings. Every colour stays readable in light and dark.">
          <div role="radiogroup" aria-label="Accent colour" className="flex flex-wrap gap-2.5">
            {ACCENTS.map((x) => (
              <button key={x.id} type="button" role="radio" aria-checked={ap.accent === x.id} aria-label={x.name} title={x.name} onClick={() => ap.setAccent(x.id)} className="grid size-8 place-items-center rounded-full ring-offset-2 ring-offset-surface aria-checked:ring-2 aria-checked:ring-text-primary">
                <span className="size-6 rounded-full shadow-inner" style={{ background: x.swatch }} />
              </button>
            ))}
          </div>
        </Field>
        <Field label="Liquid glass" hint="Translucent sidebar and toolbars. Turn it off for solid surfaces (macOS Reduce transparency also does this).">
          <Segmented<'on' | 'off'> label="Liquid glass" value={ap.glass} onChange={ap.setGlass} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} />
        </Field>
        <Field label="Density">
          <Segmented<Density> label="Density" value={ap.density} onChange={ap.setDensity} options={[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]} />
        </Field>
      </div>
    </Sheet>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-[13px] font-medium">{label}</p>
      {children}
      {hint && <p className="mt-2 text-[12px] leading-snug text-text-muted">{hint}</p>}
    </div>
  )
}

const SHORTCUTS: [string, string][] = [
  ['J / K', 'Next / previous message'],
  ['E', 'Archive'],
  ['#', 'Move to Trash'],
  ['S', 'Star / unstar'],
  ['U', 'Mark read / unread'],
  ['C', 'New message'],
  ['/', 'Search mail'],
  ['⌘K', 'Search accounts, actions and settings'],
  ['⌘\\', 'Show / hide sidebar'],
  ['?', 'This list'],
]
function ShortcutsDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Keyboard shortcuts">
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 px-5 py-5 text-[13px]">
        {SHORTCUTS.map(([k, v]) => (
          <div key={k} className="contents">
            <dt>
              <kbd className="rounded-md border border-border bg-surface px-2 py-0.5 font-medium">{k}</kbd>
            </dt>
            <dd className="text-text-secondary">{v}</dd>
          </div>
        ))}
      </dl>
    </Sheet>
  )
}

type Outbox = 'draft' | 'queued' | 'sending' | 'sent'
function ComposeDialog({ open, onClose, toast }: { open: boolean; onClose(): void; toast(t: string): void }) {
  const [from, setFrom] = useState(ACCOUNTS[0]!.id)
  const [state, setState] = useState<Outbox>('draft')
  const sender = accountOf(from)
  const send = () => {
    setState('queued')
    setTimeout(() => setState('sending'), 350)
    // "Sent" only once the provider confirms; in the real app that is the provider's message id.
    setTimeout(() => {
      setState('sent')
      toast(`Sent from ${sender.email}`)
      setTimeout(() => {
        setState('draft')
        onClose()
      }, 500)
    }, 1300)
  }
  const fields = 'h-10 w-full border-b border-border bg-transparent text-[13.5px] outline-none placeholder:text-text-muted focus:border-accent'
  return (
    <Sheet open={open} onClose={onClose} title="New message" wide>
      <div className="px-5 pb-4 pt-2">
        <label className="flex items-center gap-3">
          <span className="w-16 text-[13px] text-text-muted">From</span>
          <span className="flex flex-1 items-center gap-2 border-b border-border">
            <Dot account={sender} />
            <select value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From account" className="h-10 flex-1 bg-transparent text-[13.5px] outline-none">
              {ACCOUNTS.filter((a) => a.status === 'connected').map((a) => (
                <option key={a.id} value={a.id}>
                  {a.email} · {a.provider}
                </option>
              ))}
            </select>
          </span>
        </label>
        <label className="flex items-center gap-3">
          <span className="w-16 text-[13px] text-text-muted">To</span>
          <input className={fields} placeholder="name@example.com" />
        </label>
        <label className="flex items-center gap-3">
          <span className="w-16 text-[13px] text-text-muted">Subject</span>
          <input className={fields} placeholder="Subject" />
        </label>
        <textarea className="mt-3 h-40 w-full resize-none bg-transparent text-[14px] leading-relaxed outline-none placeholder:text-text-muted" placeholder="Write your message…" />
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-2 rounded-lg border border-border bg-panel px-2.5 py-1.5 text-[12.5px]">
            <Paperclip aria-hidden className="size-3.5" /> agenda.pdf
          </span>
          <span aria-live="polite" className="ml-auto text-[12.5px] text-text-muted">
            {state === 'queued' ? 'Queued' : state === 'sending' ? `Sending with ${sender.provider}…` : state === 'sent' ? 'Sent' : 'Draft saved on this Mac'}
          </span>
          <button type="button" onClick={() => toast('Draft saved')} className="h-9 rounded-lg border border-border px-3 text-[13px] font-medium hover:bg-panel">
            Save draft
          </button>
          <button type="button" onClick={send} disabled={state !== 'draft'} className="flex h-9 items-center gap-2 rounded-lg bg-accent px-4 text-[13px] font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-60">
            <Send className="size-4" /> Send
          </button>
        </div>
        <p className="mt-3 flex items-center gap-1.5 text-[12px] text-text-muted">
          <AtSign aria-hidden className="size-3.5" />
          Sends from {sender.email} through {sender.provider}. It shows as sent only after {sender.provider} confirms.
        </p>
      </div>
    </Sheet>
  )
}
