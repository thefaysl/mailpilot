import { describe, expect, it } from 'vitest'
import {
  authorizationUrl,
  GOOGLE_ENDPOINTS,
  idTokenClaims,
  OAuthError,
  pkceChallenge,
  randomToken,
  refreshAccessToken,
  type Fetch,
} from '../../src/core/google/oauth'

describe('PKCE', () => {
  it('matches the RFC 7636 appendix B test vector', async () => {
    expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })
  it('generates unique url-safe verifiers within the 43..128 length range', () => {
    const a = randomToken()
    expect(a).toMatch(/^[A-Za-z0-9_-]{43,128}$/)
    expect(randomToken()).not.toBe(a)
  })
})

describe('authorizationUrl', () => {
  it('requests code + S256 PKCE + offline access, and never includes a client secret', () => {
    const url = new URL(
      authorizationUrl({
        endpoints: GOOGLE_ENDPOINTS,
        clientId: 'cid',
        redirectUri: 'http://127.0.0.1:5000/oauth2/callback',
        state: 'st',
        codeChallenge: 'ch',
      }),
    )
    const q = url.searchParams
    expect(url.origin + url.pathname).toBe(GOOGLE_ENDPOINTS.authUrl)
    expect(Object.fromEntries(q)).toMatchObject({
      client_id: 'cid',
      response_type: 'code',
      state: 'st',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
      access_type: 'offline',
    })
    expect(q.get('scope')!.split(' ')).toEqual(['openid', 'email', 'https://www.googleapis.com/auth/gmail.modify'])
    // Account chooser every time, so more Gmail accounts can be added; consent so each one returns a refresh token.
    expect(q.get('prompt')).toBe('select_account consent')
    expect(q.has('client_secret')).toBe(false)
  })
})

describe('idTokenClaims', () => {
  const NOW = 1_800_000_000_000
  const valid = { iss: 'https://accounts.google.com', aud: 'cid', exp: NOW / 1000 + 60, sub: '1', email: 'zoë@example.com' }
  const tok = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`

  it('reads sub and email (including non-ASCII) from a valid token', () => {
    expect(idTokenClaims(tok(valid), 'cid', NOW)).toEqual({ sub: '1', email: 'zoë@example.com' })
    expect(idTokenClaims(tok({ ...valid, iss: 'accounts.google.com' }), 'cid', NOW).sub).toBe('1')
  })
  it.each([
    ['empty', ''],
    ['no payload', 'onlyone'],
    ['not base64 JSON', 'a.!!!.b'],
    ['missing email', tok({ ...valid, email: undefined })],
    ['foreign issuer', tok({ ...valid, iss: 'https://evil.example' })],
    ['other audience', tok({ ...valid, aud: 'someone-else' })],
    ['expired', tok({ ...valid, exp: NOW / 1000 - 1 })],
  ])('rejects %s', (_name, t) => {
    expect(() => idTokenClaims(t, 'cid', NOW)).toThrow(OAuthError)
  })
})

describe('token endpoint errors', () => {
  const reply = (status: number, body: unknown): Fetch => async () => ({ ok: status < 400, status, json: async () => body })
  const call = (f: Fetch) => refreshAccessToken(f, GOOGLE_ENDPOINTS, { clientId: 'c', refreshToken: 'r' })

  it('surfaces the OAuth error code', async () => {
    await expect(call(reply(400, { error: 'invalid_grant' }))).rejects.toMatchObject({ code: 'invalid_grant' })
  })
  it('never copies arbitrary response text into the error', async () => {
    const err = await call(reply(400, { error: 'leak ya29.SECRET <script>' })).catch((e: OAuthError) => e)
    expect(err).toMatchObject({ code: 'http_400' })
    expect(String(err)).not.toContain('SECRET')
  })
  it('maps transport failures to network', async () => {
    await expect(call(() => Promise.reject(new Error('ECONNREFUSED')))).rejects.toMatchObject({ code: 'network' })
  })
  it('rejects malformed success bodies', async () => {
    await expect(call(reply(200, { access_token: 5 }))).rejects.toMatchObject({ code: 'bad_token_response' })
  })
  it('keeps the old refresh token when Google does not rotate it', async () => {
    const t = await refreshAccessToken(reply(200, { access_token: 'a', expires_in: 10 }), GOOGLE_ENDPOINTS, { clientId: 'c', refreshToken: 'r' }, 0)
    expect(t).toEqual({ accessToken: 'a', refreshToken: 'r', expiresAt: 10_000 })
  })
})
