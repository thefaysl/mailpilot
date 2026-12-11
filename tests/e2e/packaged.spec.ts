import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CSP } from '../../src/main/security'

const APP = join(__dirname, '../../release/mac-arm64/Harbor Mail.app/Contents/MacOS/Harbor Mail')

let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  if (!existsSync(APP)) throw new Error(`Packaged app not found at ${APP}. Run pnpm package:mac first.`)
  userData = mkdtempSync(join(tmpdir(), 'mailpilot-e2e-'))
  // --use-mock-keychain: safeStorage must not touch the owner's login Keychain. Each repackaged (re-signed) binary
  // would otherwise trigger a macOS Keychain permission prompt that blocks the app until someone answers it.
  app = await electron.launch({ executablePath: APP, args: ['--use-mock-keychain'], env: { ...process.env, MAILPILOT_USER_DATA: userData } })
  page = await app.firstWindow()
})

test.afterAll(async () => {
  await app?.close()
  rmSync(userData, { recursive: true, force: true })
})

test('shown as Harbor Mail, while the internal name that owns the Keychain key and data folder stays MailPilot', async () => {
  expect(await page.title()).toBe('Harbor Mail')
  const r = await app.evaluate(({ app, BrowserWindow, Menu }) => ({
    name: app.getName(),
    window: BrowserWindow.getAllWindows()[0]?.getTitle(),
    appMenu: Menu.getApplicationMenu()?.items[0]?.submenu?.items.map((i) => i.label).filter(Boolean),
  }))
  // safeStorage's Keychain item is "<internal name> Safe Storage"; a different name would strand every saved sign-in.
  expect(r.name).toBe('MailPilot')
  expect(r.window).toBe('Harbor Mail')
  expect(r.appMenu).toEqual(expect.arrayContaining(['About Harbor Mail', 'Hide Harbor Mail', 'Quit Harbor Mail']))
  expect(r.appMenu!.join(' ')).not.toContain('MailPilot')
})

test('packaged app runs SQLite migrations and FTS5 through IPC', async () => {
  const info = await page.evaluate(() => window.mailpilot.getInfo())
  expect(info.fts5).toBe(true)
  expect(info.schemaVersion).toBe(4)
  await expect(page.getByTestId('fts5')).toHaveText('FTS5 available')
  expect(existsSync(join(userData, 'mailpilot.db'))).toBe(true)
})

test('renderer has no Node or Electron access', async () => {
  const globals = await page.evaluate(() => ({
    require: typeof (window as unknown as { require?: unknown }).require,
    process: typeof (window as unknown as { process?: unknown }).process,
    apiKeys: Object.keys(window.mailpilot),
  }))
  expect(globals).toEqual({
    require: 'undefined',
    process: 'undefined',
    apiKeys: ['getInfo', 'listAccounts', 'checkAccounts', 'connectGmail', 'connectOpenInbox', 'disconnectAccount', 'syncMail', 'listLabels', 'listMessages', 'openMessage', 'messageAction', 'unreadCounts', 'saveAttachment', 'listOutbox', 'saveDraft', 'sendDraft', 'deleteDraft', 'replyDraft'],
  })
})

test('window runs with locked-down webPreferences', async () => {
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    // getLastWebPreferences is runtime-only (absent from electron.d.ts).
    const wc = BrowserWindow.getAllWindows()[0]!.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences }
    const p = wc.getLastWebPreferences()
    return { contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, sandbox: p.sandbox }
  })
  expect(prefs).toEqual({ contextIsolation: true, nodeIntegration: false, sandbox: true })
})

test('CSP blocks eval and inline scripts', async () => {
  // Playwright's evaluate runs over DevTools, which is exempt from CSP. Run the eval from a page
  // timer so it executes in the page's own context, where the policy applies.
  const result = await page.evaluate(
    () =>
      new Promise<{ evalBlocked: boolean; inlineRan: boolean }>((resolve) => {
        setTimeout(() => {
          let evalBlocked = false
          try {
            eval('1')
          } catch {
            evalBlocked = true
          }
          const s = document.createElement('script')
          s.textContent = 'window.__inlineRan = true'
          document.body.appendChild(s)
          resolve({ evalBlocked, inlineRan: (window as unknown as { __inlineRan?: boolean }).__inlineRan === true })
        }, 0)
      }),
  )
  expect(result).toEqual({ evalBlocked: true, inlineRan: false })
})

test('packaged renderer ships the full production CSP', async () => {
  const meta = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')
  expect(meta).toBe(CSP)
})

test('with no accounts the list offers to connect one, and the Accounts sheet offers Gmail sign-in', async () => {
  await expect(page.getByText('No accounts yet')).toBeVisible()
  await page.getByRole('button', { name: 'Connect an account' }).click()
  await expect(page.getByTestId('accounts')).toContainText('No accounts connected.')
  await expect(page.getByRole('button', { name: 'Connect Gmail' })).toBeVisible()
  expect(await page.evaluate(() => window.mailpilot.listAccounts())).toEqual([])
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('accounts')).toHaveCount(0)
})

test('disconnectAccount rejects a non-UUID id in main', async () => {
  const err = await page.evaluate(() => window.mailpilot.disconnectAccount('../../etc/passwd').then(() => null, (e: Error) => e.message))
  expect(err).toContain('invalid payload')
})

test('page-supplied arguments never reach main (preload forwards fixed calls only)', async () => {
  const info = await page.evaluate(() => {
    const getInfo = window.mailpilot.getInfo as unknown as (p: unknown) => Promise<{ fts5: boolean }>
    return getInfo({ evil: true })
  })
  // Had the payload been forwarded, main's z.undefined() schema would have thrown (see tests/unit/security.test.ts).
  expect(info.fts5).toBe(true)
})

test('navigation away and new windows are denied', async () => {
  const before = page.url()
  await page.evaluate(() => {
    window.open('file:///etc/passwd')
    window.location.href = 'file:///etc/hosts'
  })
  await page.waitForTimeout(500)
  expect(page.url()).toBe(before)
  expect(app.windows()).toHaveLength(1)
})

test('window.open sends only https/mailto to the system browser', async () => {
  // Record instead of opening a real browser. Main reads electron.shell.openExternal at call time.
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] }
    g.__opened = []
    shell.openExternal = async (url: string) => {
      g.__opened.push(url)
    }
  })
  await page.evaluate(() => {
    for (const u of ['https://example.com/', 'mailto:a@b.c', 'http://example.com/', 'javascript:alert(1)', 'file:///etc/passwd'])
      window.open(u)
  })
  await page.waitForTimeout(500)
  const opened = await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)
  expect(opened).toEqual(['https://example.com/', 'mailto:a@b.c'])
  expect(app.windows()).toHaveLength(1)
})
