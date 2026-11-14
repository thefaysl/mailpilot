// Google OAuth for an installed (public) client: PKCE S256. Google's token endpoint still requires the
// Desktop client's secret (verified 2026-11-14: "client_secret is missing"), which Google treats as non-confidential.
// Portable: HTTP goes through an injected fetch; only Web-standard globals are used.
import { z } from 'zod'

export interface OAuthEndpoints {
  authUrl: string
  tokenUrl: string
  revokeUrl: string
}

export const GOOGLE_ENDPOINTS: OAuthEndpoints = {
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  revokeUrl: 'https://oauth2.googleapis.com/revoke',
}

// gmail.modify (P4a): read plus label changes and trash, and also drafts and send for P4b, so one consent covers
// both. It does not allow permanent deletion. Accounts connected with gmail.readonly must reconnect to change mail.
export const GMAIL_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/gmail.modify']

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{
  ok: boolean
  status: number
  json(): Promise<unknown>
}>

/** Carries a short machine code only (e.g. `invalid_grant`), never response bodies or tokens. */
export class OAuthError extends Error {
  constructor(readonly code: string) {
    super(`OAuth error: ${code}`)
  }
}

export interface Tokens {
  accessToken: string
  refreshToken: string
  /** Epoch milliseconds. */
  expiresAt: number
}

export interface GoogleIdentity {
  sub: string
  email: string
}

function base64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function randomToken(byteLength = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(byteLength)))
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64url(new Uint8Array(digest))
}

export function authorizationUrl(p: {
  endpoints: OAuthEndpoints
  clientId: string
  redirectUri: string
  state: string
  codeChallenge: string
  scopes?: string[]
}): string {
  const url = new URL(p.endpoints.authUrl)
  url.search = new URLSearchParams({
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    response_type: 'code',
    scope: (p.scopes ?? GMAIL_SCOPES).join(' '),
    state: p.state,
    code_challenge: p.codeChallenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    // select_account: always show Google's account chooser, so a second (or seventh) Gmail account can be added.
    // consent: forces a refresh token on every consent, including reconnects.
    prompt: 'select_account consent',
  }).toString()
  return url.href
}

const TokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
  id_token: z.string().optional(),
})

const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com']
const IdClaims = z.object({
  iss: z.string(),
  aud: z.string(),
  exp: z.number(),
  sub: z.string().min(1),
  email: z.string().min(3),
})

async function postForm(fetch: Fetch, url: string, form: Record<string, string>): Promise<unknown> {
  let res: Awaited<ReturnType<Fetch>>
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    })
  } catch {
    throw new OAuthError('network')
  }
  const body: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    const code = z.object({ error: z.string().regex(/^[a-z_]{1,64}$/) }).safeParse(body)
    throw new OAuthError(code.success ? code.data.error : `http_${res.status}`)
  }
  return body
}

/**
 * Validates an ID token received directly from Google's token endpoint over TLS.
 * OpenID Connect Core 3.1.3.7 lets that case skip the signature check (step 6), but issuer,
 * audience and expiry (steps 2, 3, 9) are still checked here.
 */
export function idTokenClaims(idToken: string, clientId: string, now = Date.now()): GoogleIdentity {
  const part = idToken.split('.')[1]
  if (!part) throw new OAuthError('bad_id_token')
  let claims: z.infer<typeof IdClaims>
  try {
    const bin = atob(part.replace(/-/g, '+').replace(/_/g, '/'))
    claims = IdClaims.parse(JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))))
  } catch {
    throw new OAuthError('bad_id_token')
  }
  if (!GOOGLE_ISSUERS.includes(claims.iss) || claims.aud !== clientId || claims.exp * 1000 <= now) {
    throw new OAuthError('bad_id_token')
  }
  return { sub: claims.sub, email: claims.email }
}

export async function exchangeCode(
  fetch: Fetch,
  endpoints: OAuthEndpoints,
  p: { clientId: string; clientSecret?: string; code: string; codeVerifier: string; redirectUri: string },
  now = Date.now(),
): Promise<{ tokens: Tokens; identity: GoogleIdentity }> {
  const parsed = TokenResponse.safeParse(
    await postForm(fetch, endpoints.tokenUrl, {
      grant_type: 'authorization_code',
      client_id: p.clientId,
      ...(p.clientSecret ? { client_secret: p.clientSecret } : {}),
      code: p.code,
      code_verifier: p.codeVerifier,
      redirect_uri: p.redirectUri,
    }),
  )
  if (!parsed.success) throw new OAuthError('bad_token_response')
  const t = parsed.data
  if (!t.refresh_token) throw new OAuthError('no_refresh_token')
  if (!t.id_token) throw new OAuthError('bad_id_token')
  return {
    tokens: { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: now + t.expires_in * 1000 },
    identity: idTokenClaims(t.id_token, p.clientId, now),
  }
}

export async function refreshAccessToken(
  fetch: Fetch,
  endpoints: OAuthEndpoints,
  p: { clientId: string; clientSecret?: string; refreshToken: string },
  now = Date.now(),
): Promise<Tokens> {
  const parsed = TokenResponse.safeParse(
    await postForm(fetch, endpoints.tokenUrl, {
      grant_type: 'refresh_token',
      client_id: p.clientId,
      ...(p.clientSecret ? { client_secret: p.clientSecret } : {}),
      refresh_token: p.refreshToken,
    }),
  )
  if (!parsed.success) throw new OAuthError('bad_token_response')
  return {
    accessToken: parsed.data.access_token,
    // Google may rotate the refresh token; keep the old one if it does not.
    refreshToken: parsed.data.refresh_token ?? p.refreshToken,
    expiresAt: now + parsed.data.expires_in * 1000,
  }
}

export async function revokeToken(fetch: Fetch, endpoints: OAuthEndpoints, token: string): Promise<void> {
  await postForm(fetch, endpoints.revokeUrl, { token })
}
