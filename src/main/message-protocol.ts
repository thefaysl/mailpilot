// Serves sanitized message bodies at mailpilot-message://<accountId>/<messageId> into a sandboxed iframe.
// Its own origin and CSP: no scripts, no network (remote images, fonts, CSS), inline styles allowed.
import { MESSAGE_SCHEME } from '../shared/api'
import { escapeText } from './sanitize'

export const MESSAGE_CSP = [
  "default-src 'none'",
  'img-src data:',
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

export function messageUrl(accountId: string, messageId: string): string {
  return `${MESSAGE_SCHEME}://${accountId}/${messageId}`
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MESSAGE_ID = /^[0-9a-f]{1,32}$/

export function parseMessageUrl(raw: string): { accountId: string; messageId: string } | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  const messageId = url.pathname.slice(1)
  if (url.protocol !== `${MESSAGE_SCHEME}:` || !UUID.test(url.hostname) || !MESSAGE_ID.test(messageId) || url.search) return null
  return { accountId: url.hostname, messageId }
}

/** `html` must already be sanitized. Links open in the system browser via the window-open handler. */
export function messageDocument(html: string | null, text: string | null): string {
  const body = html ?? `<pre style="white-space:pre-wrap;font:inherit">${escapeText(text ?? '')}</pre>`
  return `<!doctype html><html><head><meta charset="utf-8"><base target="_blank">
<style>body{font:14px/1.45 -apple-system,system-ui,sans-serif;margin:16px;overflow-wrap:anywhere;color-scheme:light}img{max-width:100%;height:auto}</style>
</head><body>${body}</body></html>`
}

export function makeMessageHandler(lookup: (accountId: string, messageId: string) => { html: string | null; text: string | null } | null) {
  return (request: { url: string; method: string }): Response => {
    const ids = request.method === 'GET' ? parseMessageUrl(request.url) : null
    const found = ids && lookup(ids.accountId, ids.messageId)
    if (!found || (found.html === null && found.text === null)) return new Response('Not found', { status: 404 })
    return new Response(messageDocument(found.html, found.text), {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': MESSAGE_CSP,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  }
}
