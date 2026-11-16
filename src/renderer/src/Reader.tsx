import { Archive, ArchiveRestore, Download, Forward, LoaderCircle, Mail, MailOpen, Paperclip, Reply, ReplyAll, Star, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { PROVIDER_NAMES, type AttachmentSummary, type MessageAction, type OpenMessageResult, type ReplyMode, type SaveAttachmentResult } from '../../shared/api'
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

const SAVE_ERRORS: Record<Extract<SaveAttachmentResult, { ok: false }>['error'], string> = {
  not_found: 'This attachment is no longer available on the server.',
  offline: 'Offline. The attachment was not downloaded.',
  auth_expired: 'Sign-in expired. Reconnect the account to download attachments.',
  rate_limited: 'The mail server asked us to slow down. Try again in a moment.',
  save_failed: 'The file could not be saved to your Downloads folder.',
  error: 'The attachment could not be downloaded.',
  ok: 'The attachment could not be downloaded.',
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

interface Props {
  result: OpenMessageResult | null
  onAction(action: MessageAction): void
  onReply(mode: ReplyMode): void
  /** An action is waiting for the provider's answer; buttons stay disabled and nothing changes until it arrives. */
  acting: boolean
  actionError: string | null
  /** The account's colour class. */
  dot: string
  toast(text: string): void
}

export function Reader({ result, onAction, onReply, acting, actionError, dot, toast }: Props) {
  const [saving, setSaving] = useState<string | null>(null)
  const bar = (children?: ReactNode) => (
    <GlassSurface as="header" className="drag absolute inset-x-0 top-0 z-10 border-b border-black/5 dark:border-white/5">
      {/* @container: buttons drop their labels (keeping icon and tooltip) when the pane is narrow. */}
      <div role="toolbar" aria-label="Message actions" className="@container flex h-[var(--bar-h)] items-center gap-0.5 px-3">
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
          <div aria-label="Loading message…" role="status" className="animate-pulse space-y-4 px-8 pt-[calc(var(--bar-h)+28px)]">
            <div className="h-6 w-2/3 rounded-md bg-panel" />
            <div className="flex items-center gap-3">
              <div className="size-10 rounded-full bg-panel" />
              <div className="h-4 w-1/3 rounded-md bg-panel" />
            </div>
            <div className="h-3 w-full rounded-md bg-panel" />
            <div className="h-3 w-5/6 rounded-md bg-panel" />
          </div>
        )}
      </>
    )
  const m = result.message
  const inTrash = result.labels.includes('TRASH')
  const provider = PROVIDER_NAMES[result.provider] ?? 'Gmail'
  const tool = 'flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-text-secondary transition-colors hover:bg-panel hover:text-text-primary disabled:opacity-50 aria-pressed:text-accent'
  /** How long a label survives as the pane narrows: `always` (primary actions), `mid`, or only when wide. */
  type Keep = 'always' | 'mid' | 'wide'
  const text = (label: string, keep: Keep = 'wide') => <span className={keep === 'always' ? undefined : keep === 'mid' ? 'hidden @xl:inline' : 'hidden @3xl:inline'}>{label}</span>
  const action = (a: MessageAction, icon: ReactNode, label: string, opts: { shortcut?: string; title?: string; pressed?: boolean; keep?: Keep } = {}) => (
    <button type="button" data-testid={`action-${a}`} onClick={() => onAction(a)} disabled={acting} aria-pressed={opts.pressed} aria-label={opts.title ?? label} title={`${opts.title ?? label}${opts.shortcut ? ` (${opts.shortcut})` : ''}`} className={tool}>
      {icon}
      {text(label, opts.keep)}
    </button>
  )
  const reply = (mode: ReplyMode, icon: ReactNode, label: string, shortcut: string, keep?: Keep) => (
    <button type="button" data-testid={`reply-${mode}`} onClick={() => onReply(mode)} aria-label={label} title={`${label} (${shortcut})`} className={tool}>
      {icon}
      {text(label, keep)}
    </button>
  )

  async function save(a: AttachmentSummary) {
    setSaving(a.id)
    let res: SaveAttachmentResult
    try {
      res = await window.mailpilot.saveAttachment(m.accountId, m.id, a.id)
    } catch {
      res = { ok: false, error: 'error' }
    }
    setSaving(null)
    toast(res.ok ? `Saved “${res.name}” to Downloads › Harbor Mail` : SAVE_ERRORS[res.error])
  }

  return (
    <article data-testid="reader" className="flex min-h-0 flex-1 flex-col">
      {bar(
        <>
          {reply('reply', <Reply className="size-4" />, 'Reply', 'R', 'always')}
          {reply('replyAll', <ReplyAll className="size-4" />, 'Reply all', 'A')}
          {reply('forward', <Forward className="size-4" />, 'Forward', 'F', 'mid')}
          <span aria-hidden className="mx-1.5 h-5 w-px shrink-0 bg-border" />
          {inTrash
            ? action('untrash', <ArchiveRestore className="size-4" />, 'Restore', { keep: 'always' })
            : result.labels.includes('INBOX') && action('archive', <Archive className="size-4" />, 'Archive', { shortcut: 'E', keep: 'always' })}
          {!inTrash && action('trash', <Trash2 className="size-4" />, 'Trash', { shortcut: '#', keep: 'mid' })}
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
        {result.attachments.length > 0 && (
          <ul data-testid="attachments" aria-label="Attachments" className="mt-4 flex flex-wrap gap-2">
            {result.attachments.map((a) => (
              <li key={a.id}>
                {/* The name is the sender's: shown as text only. The file is saved under a safe name and never opened. */}
                <button
                  type="button"
                  onClick={() => void save(a)}
                  disabled={saving !== null}
                  title={`Save “${a.filename}” to Downloads`}
                  className="group flex max-w-72 items-center gap-2 rounded-lg border border-border bg-panel/60 px-3 py-2 text-left text-[13px] hover:bg-panel disabled:opacity-60"
                >
                  <Paperclip aria-hidden className="size-4 shrink-0 text-text-muted" />
                  <span className="min-w-0 flex-1 truncate">{a.filename}</span>
                  <span className="shrink-0 text-[12px] text-text-muted">{size(a.size)}</span>
                  {saving === a.id ? <LoaderCircle aria-label="Downloading" className="size-4 shrink-0 animate-spin text-text-muted" /> : <Download aria-hidden className="size-4 shrink-0 text-text-muted group-hover:text-accent" />}
                </button>
              </li>
            ))}
          </ul>
        )}
      </header>
      {result.bodyUrl ? (
        // In dark mode the (white) message sits on the dark surface as a sheet of paper instead of filling the pane.
        <div className="flex min-h-0 flex-1 border-t border-border dark:border-t-0 dark:px-6 dark:pb-6">
          {/* No allow-scripts, no allow-same-origin: the body cannot run code or reach the app. */}
          {/* Popups are allowed only so links reach the main window-open handler (https/mailto → system browser). */}
          <iframe
            data-testid="message-body"
            title="Message body"
            src={result.bodyUrl}
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            className="min-h-0 w-full flex-1 bg-white dark:rounded-xl"
          />
        </div>
      ) : (
        <p className="px-8 text-text-muted">This message has no text.</p>
      )}
    </article>
  )
}
