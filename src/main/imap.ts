// IMAP connections (main process only: needs raw TLS sockets). Any provider; the owner tests with Zoho Mail
// (zoho.com/mail/help/imap-access.html, checked 2026-11-14: imap.zoho.com or imappro.zoho.com, 993, SSL).
// Always implicit TLS with certificate validation; there is no plaintext or STARTTLS option, so nothing can
// silently downgrade. imapflow's logger is off: it would log traffic.
import { ImapFlow } from 'imapflow'
import type { ConnectionOptions } from 'node:tls'

export interface ImapEndpoint {
  host: string
  port: number
  /** Extra TLS options. Tests pass their own CA here; certificate checks always stay on. */
  tls?: Pick<ConnectionOptions, 'ca' | 'servername'>
}

export interface ImapCredential {
  username: string
  password: string
}

export type ImapErrorCode = 'auth_failed' | 'network' | 'tls' | 'failed'

export class ImapError extends Error {
  constructor(readonly code: ImapErrorCode) {
    super(`IMAP ${code}`)
  }
}

const NETWORK = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'NoConnection', 'ConnectionTimeout', 'GreetingTimeout'])

/** Maps imapflow/socket errors to short codes. Never carries server text, which may echo credentials. */
export function imapErrorOf(e: unknown): ImapError {
  if (e instanceof ImapError) return e
  const err = e as { authenticationFailed?: boolean; code?: string; serverResponseCode?: string }
  if (err?.authenticationFailed || err?.serverResponseCode === 'AUTHENTICATIONFAILED') return new ImapError('auth_failed')
  if (err?.code && NETWORK.has(err.code)) return new ImapError('network')
  if (err?.code && /CERT|SELF_SIGNED|TLS|SSL/i.test(err.code)) return new ImapError('tls')
  return new ImapError('failed')
}

export function imapClient(ep: ImapEndpoint, cred: ImapCredential): ImapFlow {
  return new ImapFlow({
    host: ep.host,
    port: ep.port,
    secure: true,
    tls: { ...ep.tls, rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    auth: { user: cred.username, pass: cred.password },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
  })
}

/** Opens a session, mapping failures to ImapError. Caller must `logout()` it. */
export async function connectImap(ep: ImapEndpoint, cred: ImapCredential): Promise<ImapFlow> {
  const client = imapClient(ep, cred)
  client.on('error', () => undefined) // socket errors after connect surface on the next command instead
  try {
    await client.connect()
    return client
  } catch (e) {
    client.close()
    throw imapErrorOf(e)
  }
}

/** Logs in once to prove the settings work, then logs out. */
export async function verifyImapLogin(ep: ImapEndpoint, cred: ImapCredential): Promise<void> {
  const client = await connectImap(ep, cred)
  await client.logout().catch(() => undefined)
}
