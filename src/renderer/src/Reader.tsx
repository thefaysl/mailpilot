import type { OpenMessageResult } from '../../shared/api'

const OPEN_ERRORS: Record<Extract<OpenMessageResult, { ok: false }>['error'], string> = {
  not_found: 'This message no longer exists.',
  offline: 'You are offline. This message has not been downloaded yet.',
  auth_expired: 'Sign-in expired. Reconnect the account to load this message.',
  rate_limited: 'Gmail asked us to slow down. Try again in a moment.',
  error: 'Could not load this message.',
  ok: 'Could not load this message.',
}

export function Reader({ result }: { result: OpenMessageResult | null }) {
  if (!result) return <p className="p-6 text-neutral-500">Loading message…</p>
  if (!result.ok)
    return (
      <p role="alert" className="p-6 text-red-600">
        {OPEN_ERRORS[result.error]}
      </p>
    )
  const m = result.message
  return (
    <article data-testid="reader" className="flex min-h-0 flex-1 flex-col">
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
          <dd data-testid="reader-account">{result.accountEmail} (Gmail)</dd>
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
