// One-shot OAuth redirect receiver on the loopback interface (RFC 8252 §7.3).
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { OAuthError } from '../../core/google/oauth'

const CALLBACK_PATH = '/oauth2/callback'

// Static page: never reflects query parameters back to the browser.
const DONE_PAGE = `<!doctype html><meta charset="utf-8"><title>Harbor Mail</title>
<p style="font:16px system-ui;margin:3em">You can close this tab and return to Harbor Mail.</p>`

export interface Loopback {
  redirectUri: string
  /** Resolves with the authorization code, or rejects with an OAuthError. */
  code: Promise<string>
  close(): void
}

export async function startLoopback(expectedState: string, timeoutMs = 5 * 60_000): Promise<Loopback> {
  let settle!: (err: OAuthError | null, code?: string) => void
  const code = new Promise<string>((resolve, reject) => {
    settle = (err, c) => (err ? reject(err) : resolve(c!))
  })
  // Callers that abandon an attempt never await `code`; its rejection must not be unhandled.
  code.catch(() => undefined)

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method !== 'GET' || url.pathname !== CALLBACK_PATH) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(DONE_PAGE)
    const q = url.searchParams
    if (q.get('state') !== expectedState) finish(new OAuthError('state_mismatch'))
    else if (q.get('error')) finish(new OAuthError(/^[a-z_]{1,64}$/.test(q.get('error')!) ? q.get('error')! : 'provider_error'))
    else if (!q.get('code')) finish(new OAuthError('no_code'))
    else finish(null, q.get('code')!)
  })

  let done = false
  const timer = setTimeout(() => finish(new OAuthError('timeout')), timeoutMs)
  function finish(err: OAuthError | null, c?: string) {
    if (done) return
    done = true
    clearTimeout(timer)
    server.close()
    server.closeAllConnections()
    settle(err, c)
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
  } catch {
    finish(new OAuthError('loopback_failed'))
    throw new OAuthError('loopback_failed')
  }
  const { port } = server.address() as AddressInfo
  return {
    redirectUri: `http://127.0.0.1:${port}${CALLBACK_PATH}`,
    code,
    close: () => finish(new OAuthError('cancelled')),
  }
}
