// Pure security policy. No `electron` import so it is unit-testable in plain Node.
import type { z } from 'zod'

export function secureWebPreferences(preload: string) {
  return {
    preload,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
  } as const
}

// Production CSP. Dev relaxes it in electron.vite.config.ts for Vite HMR only.
export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  // Only sanitized message bodies, served by main under their own CSP (message-protocol.ts).
  'frame-src mailpilot-message:',
  "object-src 'none'",
].join('; ')

const EXTERNAL_PROTOCOLS = new Set(['https:', 'mailto:'])

export function isSafeExternalUrl(raw: string): boolean {
  try {
    return EXTERNAL_PROTOCOLS.has(new URL(raw).protocol)
  } catch {
    return false
  }
}

/** The renderer may only ever be our own entry page. */
export function isAppUrl(raw: string, appEntryUrl: string): boolean {
  try {
    const url = new URL(raw)
    const entry = new URL(appEntryUrl)
    // origin is "null" for every file: URL, so compare protocol and host explicitly.
    return url.protocol === entry.protocol && url.host === entry.host && url.pathname === entry.pathname
  } catch {
    return false
  }
}

/**
 * Wraps an IPC handler: rejects calls from frames other than our app page and
 * payloads that fail the schema. Errors carry the channel name only, never the payload.
 */
export function makeHandler<S extends z.ZodType, R>(
  channel: string,
  schema: S,
  appEntryUrl: () => string,
  fn: (input: z.infer<S>) => R,
) {
  return (event: { senderFrame: { url: string } | null }, raw: unknown): R => {
    if (!event.senderFrame || !isAppUrl(event.senderFrame.url, appEntryUrl())) {
      throw new Error(`IPC ${channel}: untrusted sender`)
    }
    const parsed = schema.safeParse(raw)
    if (!parsed.success) throw new Error(`IPC ${channel}: invalid payload`)
    return fn(parsed.data)
  }
}
