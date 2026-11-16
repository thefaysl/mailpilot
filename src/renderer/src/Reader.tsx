import { Archive, ArchiveRestore, Mail, MailOpen, Paperclip, Star, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { PROVIDER_NAMES, type MessageAction, type OpenMessageResult } from '../../shared/api'
import { Dot, initials } from './ui/dot'
import { GlassSurface } from './ui/liquid-glass'

const OPEN_ERRORS: Record<Extract<OpenMessageResult, { ok: false }>['error'], string> = {
  not_found: 'This message no longer exists.',
  offline: 'You are offline. This message has not been downloaded yet.',
  auth_expired: 'Sign-in expired. Reconnect the account to load this message.',
  rate_limited: 'The mail server asked us to slow down. Try again in a moment.',
  error: 'Could not load this message.',
  ok: 'Could not load this message.',
}

interface Props {
  result: OpenMessageResult | null
  onAction(action: MessageAction): void
  /** An action is waiting for the provider's answer; buttons stay disabled and nothing changes until it arrives. */
  acting: boolean
  actionError: string | null
  /** The account's colour class. */
  dot: string
}

export function Reader({ result, onAction, acting, actionError, dot }: Props) {
  const bar = (children?: ReactNode) => (
    <GlassSurface as="header" className="drag absolute inset-x-0 top-0 z-10 border-b border-black/5 dark:border-white/5">
      <div role="toolbar" aria-label="Message actions" className="flex h-[var(--bar-h)] items-center gap-1 px-4">
        {children}
      </div>
    </GlassSurface>
  )
  if (!result || !result.ok)
    return (
      <>
        {bar()}
        {result ? (
          <p role="alert" className="px-8 pt-[calc(var(--bar-h)+28px)] text-danger">
            {OPEN_ERRORS[result.error]}
          </p>
        ) : (
          <p className="px-8 pt-[calc(var(--bar-h)+28px)] text-text-muted">Loading message…</p>
        )}
      </>
    )
  const m = result.message
  const inTrash = result.labels.includes('TRASH')
  const provider = PROVIDER_NAMES[result.provider] ?? 'Gmail'
  const action = (a: MessageAction, icon: ReactNode, label: string, opts: { shortcut?: string; title?: string; pressed?: boolean } = {}) => (
    <button
      type="button"
      data-testid={`action-${a}`}
      onClick={() => onAction(a)}
      disabled={acting}
      aria-pressed={opts.pressed}
      title={`${opts.title ?? label}${opts.shortcut ? ` (${opts.shortcut})` : ''}`}
      className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-text-secondary transition-colors hover:bg-panel hover:text-text-primary disabled:opacity-50 aria-pressed:text-accent"
    >
      {icon}
      <span>{label}</span>
    </button>
  )
  return (
    <article data-testid="reader" className="flex min-h-0 flex-1 flex-col">
      {bar(
        <>
          {inTrash
            ? action('untrash', <ArchiveRestore className="size-4" />, 'Restore')
            : result.labels.includes('INBOX') && action('archive', <Archive className="size-4" />, 'Archive', { shortcut: 'E' })}
          {!inTrash && action('trash', <Trash2 className="size-4" />, 'Trash', { shortcut: '#' })}
          {m.unread ? action('read', <MailOpen className="size-4" />, 'Mark read', { shortcut: 'U' }) : action('unread', <Mail className="size-4" />, 'Mark unread', { shortcut: 'U' })}
          {m.starred
            ? action('unstar', <Star className="size-4 fill-current" />, 'Star', { shortcut: 'S', title: 'Unstar', pressed: true })
            : action('star', <Star className="size-4" />, 'Star', { shortcut: 'S', pressed: false })}
          <span aria-live="polite" className="ml-auto truncate pl-2 text-[12px] text-text-muted">
            {acting && `Waiting for ${provider}…`}
          </span>
        </>,
      )}
      <header data-selectable className="px-8 pb-4 pt-[calc(var(--bar-h)+24px)]">
        {actionError && (
          <p role="alert" data-testid="action-error" className="mb-4 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[13px] text-danger">
            {actionError}
          </p>
        )}
        <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.01em]">{m.subject || '(no subject)'}</h1>
        <div className="mt-4 flex flex-wrap items-start gap-3 text-[13px]">
          <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-accent/15 font-semibold text-accent">
            {initials(m.from.replace(/<.*>/, ''))}
          </span>
          <dl className="grid min-w-[14rem] flex-1 grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            <dt className="sr-only">From</dt>
            <dd data-testid="reader-from" className="col-span-2 truncate font-semibold">
              {m.from}
            </dd>
            <dt className="text-text-muted">To</dt>
            <dd className="truncate text-text-secondary">{m.to}</dd>
            {m.cc && (
              <>
                <dt className="text-text-muted">Cc</dt>
                <dd className="truncate text-text-secondary">{m.cc}</dd>
              </>
            )}
            <dt className="text-text-muted">Date</dt>
            <dd className="text-text-secondary">{new Date(m.date).toLocaleString()}</dd>
          </dl>
          <span title="The account this message is in" className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border px-2.5 py-1 text-[12px] text-text-secondary">
            <Dot className={dot} />
            <span data-testid="reader-account">
              {result.accountEmail} ({provider})
            </span>
          </span>
        </div>
        {result.attachmentCount > 0 && (
          <p className="mt-4 flex items-center gap-2 text-[12.5px] text-text-muted">
            <Paperclip aria-hidden className="size-3.5" />
            {result.attachmentCount} {result.attachmentCount === 1 ? 'attachment' : 'attachments'} (download comes later)
          </p>
        )}
      </header>
      {result.bodyUrl ? (
        // No allow-scripts, no allow-same-origin: the body cannot run code or reach the app.
        // Popups are allowed only so links reach the main window-open handler (https/mailto → system browser).
        <iframe
          data-testid="message-body"
          title="Message body"
          src={result.bodyUrl}
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          className="min-h-0 w-full flex-1 border-t border-border bg-white"
        />
      ) : (
        <p className="px-8 text-text-muted">This message has no text.</p>
      )}
    </article>
  )
}
