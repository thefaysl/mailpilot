// OpenInbox HTTPS JSON API client (the owner's faysl.shop mail; see docs/PLAN.md P3b). Portable: fetch is injected and
// cookies are kept in a jar this client owns, sent only to its own server. Every request that is not GET/HEAD needs
// the oi_csrf cookie AND an x-csrf-token header with the same value; no Origin header is sent.
// Shapes confirmed against the live server (OpenInbox 1.0.0, 2026-11-15): GET /auth/session sets oi_csrf and answers
// {setupComplete, instanceName, version, storageMode, remoteImages, user}; errors are {error: {code, message}}.
import { z } from 'zod'

export interface HttpResponse {
  ok: boolean
  status: number
  headers: { getSetCookie(): string[] }
  json(): Promise<unknown>
  /** Present on every real response; only file downloads use it. */
  arrayBuffer?(): Promise<ArrayBuffer>
}
export type HttpFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; redirect: 'manual' },
) => Promise<HttpResponse>

export type OpenInboxErrorCode =
  | 'unauthorized' // no or expired session: sign in again
  | 'mfa_required'
  | 'password_change_required' // must log in once in the OpenInbox web app
  | 'csrf'
  | 'rate_limited'
  | 'not_found'
  | 'network'
  | 'bad_response' // the answer did not match the expected shape (the internal API may have changed)
  | 'unsupported_server'
  | `http_${number}`

/** Carries a short code only, never response bodies, cookies or passwords. */
export class OpenInboxError extends Error {
  constructor(readonly code: OpenInboxErrorCode) {
    super(`OpenInbox error: ${code}`)
  }
}

const ErrorBody = z.object({ error: z.object({ code: z.string() }) })
export const Session = z.object({
  setupComplete: z.boolean(),
  version: z.string(),
  user: z.unknown().nullable(),
})
export type OpenInboxSession = z.infer<typeof Session>
const LoginResult = z.object({ ok: z.literal(true), mfaRequired: z.boolean(), mustChangePassword: z.boolean() })

/** Cookies this client keeps. Only these two matter; anything else the server sets is ignored. */
export interface OpenInboxCookies {
  oi_session?: string
  oi_csrf?: string
}
const KEPT = ['oi_session', 'oi_csrf'] as const

/** OpenInbox 1.x only: the API is internal and in beta, so an unknown major version is refused rather than guessed at. */
export const SUPPORTED_MAJOR = 1

/** `https://host` (no path) from what a person types; null if it is not a plain https origin. */
export function serverOrigin(input: string): string | null {
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null
  if (url.pathname !== '/' && url.pathname !== '/api' && url.pathname !== '/api/') return null
  return url.origin
}

export class OpenInboxClient {
  readonly cookies: OpenInboxCookies

  constructor(
    private readonly origin: string,
    private readonly fetch: HttpFetch,
    cookies: OpenInboxCookies = {},
  ) {
    this.cookies = { ...cookies }
  }

  private keep(res: HttpResponse) {
    for (const c of res.headers.getSetCookie()) {
      const pair = c.split(';', 1)[0]!
      const i = pair.indexOf('=')
      const name = pair.slice(0, i).trim()
      if (!(KEPT as readonly string[]).includes(name)) continue
      const value = pair.slice(i + 1).trim()
      // An empty value or Max-Age=0 is the server clearing the cookie (e.g. on logout).
      if (!value || /;\s*max-age=0\b/i.test(c)) delete this.cookies[name as keyof OpenInboxCookies]
      else this.cookies[name as keyof OpenInboxCookies] = value
    }
  }

  /** One request with the cookie jar and CSRF header; throws OpenInboxError for anything but a 2xx answer. */
  private async request(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, retried = false): Promise<HttpResponse> {
    const headers: Record<string, string> = { accept: 'application/json' }
    const jar = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`)
    if (jar.length) headers.cookie = jar.join('; ')
    if (method !== 'GET') {
      headers['x-csrf-token'] = this.cookies.oi_csrf ?? ''
      headers['content-type'] = 'application/json'
    }
    let res: HttpResponse
    try {
      // redirect: 'manual': never follow a redirect. A cross-origin 307/308 would resend the password or the session
      // cookies to another site; a 3xx answer is an error instead (http_3xx).
      res = await this.fetch(`${this.origin}/api${path}`, { method, headers, redirect: 'manual', ...(body !== undefined && { body: JSON.stringify(body) }) })
    } catch {
      throw new OpenInboxError('network')
    }
    this.keep(res)
    if (!res.ok) {
      const code = ErrorBody.safeParse(await res.json().catch(() => null)).data?.error.code ?? ''
      // A stale CSRF token: fetch a fresh one once and retry, as the OpenInbox web app does. (A csrf refusal means
      // the request was not carried out, so repeating it cannot do anything twice.)
      if (res.status === 403 && code === 'csrf' && !retried && method !== 'GET') {
        await this.session()
        return this.request(method, path, body, true)
      }
      if (res.status === 401) throw new OpenInboxError(code === 'mfa_required' ? 'mfa_required' : 'unauthorized')
      if (res.status === 403 && (code === 'password_change_required' || code === 'csrf')) throw new OpenInboxError(code)
      if (res.status === 429) throw new OpenInboxError('rate_limited')
      if (res.status === 404) throw new OpenInboxError('not_found')
      throw new OpenInboxError(`http_${res.status}`)
    }
    return res
  }

  private async call<S extends z.ZodType>(method: 'GET' | 'POST' | 'DELETE', path: string, schema: S, body?: unknown): Promise<z.infer<S>> {
    const res = await this.request(method, path, body)
    const parsed = schema.safeParse(await res.json().catch(() => null))
    if (!parsed.success) throw new OpenInboxError('bad_response')
    return parsed.data
  }

  /** A file download (attachments). */
  async bytes(path: string): Promise<Uint8Array> {
    const res = await this.request('GET', path)
    try {
      return new Uint8Array(await res.arrayBuffer!())
    } catch {
      throw new OpenInboxError('network') // the connection dropped mid-download
    }
  }

  delete(path: string) {
    return this.call('DELETE', path, z.unknown())
  }

  get<S extends z.ZodType>(path: string, schema: S) {
    return this.call('GET', path, schema)
  }

  post<S extends z.ZodType>(path: string, schema: S, body: unknown = {}) {
    return this.call('POST', path, schema, body)
  }

  /** Also refreshes the oi_csrf cookie. Refuses servers that are not a set-up OpenInbox 1.x. */
  async session(): Promise<OpenInboxSession> {
    const s = await this.call('GET', '/auth/session', Session)
    const major = Number(s.version.split('.')[0])
    if (!s.setupComplete || major !== SUPPORTED_MAJOR) throw new OpenInboxError('unsupported_server')
    return s
  }

  /**
   * Signs in. With 2FA on, pass the 6-digit (or recovery) code; without it, a 2FA account throws `mfa_required`
   * and the caller asks for the code and calls again.
   */
  async login(email: string, password: string, code?: string): Promise<void> {
    await this.session()
    const r = await this.post('/auth/login', LoginResult, { email, password })
    if (r.mustChangePassword) throw new OpenInboxError('password_change_required')
    if (r.mfaRequired) {
      if (!code) throw new OpenInboxError('mfa_required')
      await this.post('/auth/2fa', z.unknown(), { code })
    }
    if (!(await this.session()).user || !this.cookies.oi_session) throw new OpenInboxError('unauthorized')
  }
}
