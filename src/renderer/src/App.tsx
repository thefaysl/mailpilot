import { useEffect, useState } from 'react'
import type { AppInfo } from '../../shared/api'

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    window.mailpilot.getInfo().then(setInfo, () => setError(true))
  }, [])

  return (
    <div className="grid h-screen grid-cols-[220px_360px_1fr] bg-white text-sm text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100">
      <nav aria-label="Accounts and folders" className="border-r border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-950">
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">Accounts</h2>
        <p className="text-neutral-500">No accounts connected.</p>
      </nav>

      <section aria-label="Message list" className="border-r border-neutral-200 p-3 dark:border-neutral-800">
        <p className="text-neutral-500">No messages.</p>
      </section>

      <main aria-label="Reading pane" className="p-6">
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
      </main>
    </div>
  )
}
