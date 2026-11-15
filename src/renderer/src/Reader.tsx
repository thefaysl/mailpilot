import { PROVIDER_NAMES, type MessageAction, type OpenMessageResult } from '../../shared/api'

const OPEN_ERRORS: Record<Extract<OpenMessageResult, { ok: false }>['error'], string> = {
  not_found: 'This message no longer exists.',
  offline: 'You are offline. This message has not been downloaded yet.',
  auth_expired: 'Sign-in expired. Reconnect the account to load this message.',
  rate_limited: 'The mail server asked us to slow down. Try again in a moment.',
  error: 'Could not load this message.',
  ok: 'Could not load this message.',
}

const btn =
  'rounded border border-neutral-300 px-2 py-0.5 text-xs hover:bg-neutral-100 focus-visible:outline-2 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800'

interface Props {
  result: OpenMessageResult | null
  onAction(action: MessageAction): void
  /** An action is waiting for the provider's answer; buttons stay disabled and nothing changes until it arrives. */
  acting: boolean
  actionError: string | null
}

export function Reader({ result, onAction, acting, actionError }: Props) {
  if (!result) return <p className="p-6 text-neutral-500">Loading message…</p>
  if (!result.ok)
    return (
      <p role="alert" className="p-6 text-red-600">
        {OPEN_ERRORS[result.error]}
      </p>
    )
  const m = result.message
  const inTrash = result.labels.includes('TRASH')
  const action = (a: MessageAction, label: string, extra: Record<string, string> = {}) => (
    <button type="button" data-testid={`action-${a}`} onClick={() => onAction(a)} disabled={acting} className={btn} {...extra}>
      {label}
    </button>
  )
  return (
    <article data-testid="reader" className="flex min-h-0 flex-1 flex-col">
      <div role="toolbar" aria-label="Message actions" className="flex flex-wrap items-center gap-2 border-b border-neutral-200 px-6 py-2 dark:border-neutral-800">
        {inTrash ? action('untrash', 'Restore') : result.labels.includes('INBOX') && action('archive', 'Archive')}
        {!inTrash && action('trash', 'Trash')}
        {m.unread ? action('read', 'Mark read') : action('unread', 'Mark unread')}
        {m.starred ? action('unstar', 'Unstar', { 'aria-pressed': 'true' }) : action('star', 'Star', { 'aria-pressed': 'false' })}
        {acting && <span className="text-xs text-neutral-500">Waiting for {PROVIDER_NAMES[result.provider] ?? 'the mail server'}…</span>}
        {actionError && (
          <span role="alert" data-testid="action-error" className="text-xs text-red-600">
            {actionError}
          </span>
        )}
      </div>
      <header className="border-b border-neutral-200 px-6 py-4 dark:border-neutral-800">
        <h1 className="text-lg font-semibold">{m.subject || '(no subject)'}</h1>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          <dt className="text-neutral-500">From</dt>
          <dd data-testid="reader-from">{m.from}</dd>
          <dt className="text-neutral-500">To</dt>
          <dd>{m.to}</dd>
          {m.cc && (
            <>
              <dt className="text-neutral-500">Cc</dt>
              <dd>{m.cc}</dd>
            </>
          )}
          <dt className="text-neutral-500">Date</dt>
          <dd>{new Date(m.date).toLocaleString()}</dd>
          <dt className="text-neutral-500">Account</dt>
          <dd data-testid="reader-account">{result.accountEmail} ({PROVIDER_NAMES[result.provider] ?? 'Gmail'})</dd>
          {result.attachmentCount > 0 && (
            <>
              <dt className="text-neutral-500">Attachments</dt>
              <dd>{result.attachmentCount} (download comes later)</dd>
            </>
          )}
        </dl>
      </header>
      {result.bodyUrl ? (
        // No allow-scripts, no allow-same-origin: the body cannot run code or reach the app.
        // Popups are allowed only so links reach the main window-open handler (https/mailto → system browser).
        <iframe
          data-testid="message-body"
          title="Message body"
          src={result.bodyUrl}
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          className="min-h-0 w-full flex-1 bg-white"
        />
      ) : (
        <p className="p-6 text-neutral-500">This message has no text.</p>
      )}
    </article>
  )
}
