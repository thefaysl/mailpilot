// Minimal local stand-in for Google's OAuth endpoints. Verifies PKCE like the real server.
import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { OAuthEndpoints } from '../../src/core/google/oauth'

export const SECRET_MARK = 'SECRETTOKEN'

const b64url = (b: Buffer) => b.toString('base64url')
const jwt = (claims: object) => `${b64url(Buffer.from('{"alg":"none"}'))}.${b64url(Buffer.from(JSON.stringify(claims)))}.sig`

export interface FakeGoogle {
  endpoints: OAuthEndpoints
  /** How /auth answers: normal redirect, tampered state, user denial, or a code bound to the wrong PKCE challenge. */
  mode: 'ok' | 'bad_state' | 'deny' | 'wrong_challenge'
  /** Like real Google, the token endpoint requires this Desktop-client secret. */
  secret: string
  identity: { sub: string; email: string; iss?: string; aud?: string; exp?: number }
  authRequests: URLSearchParams[]
  tokenRequests: URLSearchParams[]
  revoked: Set<string>
  /** Every refresh token issued, so tests can revoke them all. */
  refreshTokens: string[]
  revokeAll(): void
  close(): Promise<void>
}

export async function startFakeGoogle(): Promise<FakeGoogle> {
  const codes = new Map<string, { challenge: string; redirectUri: string }>()
  let n = 0
  const issue = (kind: string) => `${kind}-${SECRET_MARK}-${++n}`

  const fake = {
    mode: 'ok',
    secret: 'test-client-secret',
    identity: { sub: 'google-sub-1', email: 'owner@example.com' },
    authRequests: [],
    tokenRequests: [],
    revoked: new Set<string>(),
    refreshTokens: [],
  } as unknown as FakeGoogle
  fake.revokeAll = () => fake.refreshTokens.forEach((t) => fake.revoked.add(t))

  const json = (res: import('node:http').ServerResponse, status: number, body: object) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/auth') {
      const q = url.searchParams
      fake.authRequests.push(q)
      const redirect = new URL(q.get('redirect_uri')!)
      if (fake.mode === 'deny') {
        redirect.search = new URLSearchParams({ error: 'access_denied', state: q.get('state')! }).toString()
      } else {
        const code = issue('code')
        const challenge = fake.mode === 'wrong_challenge' ? 'not-the-real-challenge' : q.get('code_challenge')!
        codes.set(code, { challenge, redirectUri: q.get('redirect_uri')! })
        const state = fake.mode === 'bad_state' ? 'forged-state' : q.get('state')!
        redirect.search = new URLSearchParams({ code, state }).toString()
      }
      res.writeHead(302, { location: redirect.href }).end()
      return
    }
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const form = new URLSearchParams(body)
      if (url.pathname === '/token') {
        fake.tokenRequests.push(form)
        if (form.get('client_secret') !== fake.secret) return json(res, 400, { error: 'invalid_request' })
        if (form.get('grant_type') === 'authorization_code') {
          const c = codes.get(form.get('code') ?? '')
          codes.delete(form.get('code') ?? '')
          const verifierHash = b64url(createHash('sha256').update(form.get('code_verifier') ?? '').digest())
          if (!c || c.challenge !== verifierHash || c.redirectUri !== form.get('redirect_uri')) {
            return json(res, 400, { error: 'invalid_grant' })
          }
          const refresh = issue('refresh')
          fake.refreshTokens.push(refresh)
          return json(res, 200, {
            access_token: issue('access'),
            refresh_token: refresh,
            expires_in: 3600,
            id_token: jwt({
              iss: 'https://accounts.google.com',
              aud: form.get('client_id'),
              exp: Math.floor(Date.now() / 1000) + 3600,
              ...fake.identity,
            }),
          })
        }
        if (form.get('grant_type') === 'refresh_token') {
          if (fake.revoked.has(form.get('refresh_token') ?? '')) return json(res, 400, { error: 'invalid_grant' })
          return json(res, 200, { access_token: issue('access'), expires_in: 3600 })
        }
        return json(res, 400, { error: 'unsupported_grant_type' })
      }
      if (url.pathname === '/revoke') {
        fake.revoked.add(form.get('token') ?? '')
        return json(res, 200, {})
      }
      res.writeHead(404).end()
    })
  })

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  fake.endpoints = { authUrl: `${base}/auth`, tokenUrl: `${base}/token`, revokeUrl: `${base}/revoke` }
  fake.close = () => new Promise((r) => server.close(() => r()))
  return fake
}
