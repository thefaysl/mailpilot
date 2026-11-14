import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { CSP, isAppUrl, isSafeExternalUrl, makeHandler, secureWebPreferences } from '../../src/main/security'

const ENTRY = 'file:///Applications/MailPilot.app/Contents/Resources/app.asar/out/renderer/index.html'

describe('secureWebPreferences', () => {
  it('locks down the renderer', () => {
    expect(secureWebPreferences('/p.js')).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
    })
  })
})

describe('CSP', () => {
  it('has no unsafe sources and blocks objects, frames and forms', () => {
    expect(CSP).not.toMatch(/unsafe-(inline|eval)/)
    for (const d of ["default-src 'none'", "script-src 'self'", "object-src 'none'", 'frame-src mailpilot-message:', "form-action 'none'"]) {
      expect(CSP).toContain(d)
    }
  })
})

describe('isSafeExternalUrl', () => {
  it.each(['https://example.com', 'mailto:a@b.c'])('allows %s', (u) => expect(isSafeExternalUrl(u)).toBe(true))
  it.each(['http://example.com', 'javascript:alert(1)', 'file:///etc/passwd', 'smb://host/share', 'not a url', ''])(
    'blocks %s',
    (u) => expect(isSafeExternalUrl(u)).toBe(false),
  )
})

describe('isAppUrl', () => {
  it('accepts only the exact entry page', () => {
    expect(isAppUrl(ENTRY, ENTRY)).toBe(true)
    expect(isAppUrl(ENTRY + '#x', ENTRY)).toBe(true)
    expect(isAppUrl('file:///etc/passwd', ENTRY)).toBe(false)
    expect(isAppUrl('https://evil.example/index.html', ENTRY)).toBe(false)
    expect(isAppUrl('garbage', ENTRY)).toBe(false)
    // Same path on another host or scheme: file: origins are all "null", so origin alone would pass these.
    expect(isAppUrl(ENTRY.replace('file:///', 'file://evil.example/'), ENTRY)).toBe(false)
    expect(isAppUrl(ENTRY.replace('file:', 'blob:'), ENTRY)).toBe(false)
    expect(isAppUrl('http://localhost:5173/index.html', 'http://localhost:5174/index.html')).toBe(false)
  })
})

describe('makeHandler', () => {
  const handler = makeHandler('test:echo', z.object({ n: z.number() }), () => ENTRY, (i) => i.n * 2)
  const fromApp = { senderFrame: { url: ENTRY } }

  it('runs for a valid payload from the app page', () => {
    expect(handler(fromApp, { n: 2 })).toBe(4)
  })
  it.each([undefined, null, 'x', { n: '2' }, { n: Infinity }, [1]])('rejects invalid payload %j', (p) => {
    expect(() => handler(fromApp, p)).toThrow('IPC test:echo: invalid payload')
  })
  it('getInfo-style z.undefined() schema rejects any payload', () => {
    const noArgs = makeHandler('app:getInfo', z.undefined(), () => ENTRY, () => 'ok')
    expect(noArgs(fromApp, undefined)).toBe('ok')
    expect(() => noArgs(fromApp, { evil: true })).toThrow('invalid payload')
  })
  it('rejects untrusted or missing sender frames', () => {
    expect(() => handler({ senderFrame: { url: 'https://evil.example/' } }, { n: 1 })).toThrow('untrusted sender')
    expect(() => handler({ senderFrame: null }, { n: 1 })).toThrow('untrusted sender')
  })
  it('never echoes the payload in errors', () => {
    try {
      handler(fromApp, { n: 'secret-token-123' })
    } catch (e) {
      expect(String(e)).not.toContain('secret-token-123')
    }
  })
})
