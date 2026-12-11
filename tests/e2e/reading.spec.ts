// Packaged app, seeded profile: a message whose stored body is deliberately UNSANITIZED and hostile, to prove
// the second layer (sandboxed iframe + message-protocol CSP) blocks network loads and scripts on its own.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../../src/main/storage/db'

const APP = join(__dirname, '../../release/mac-arm64/Harbor Mail.app/Contents/MacOS/Harbor Mail')

let app: ElectronApplication
let page: Page
let userData: string
let accountId: string
let server: Server
const hits: string[] = []

test.beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push(req.url ?? '')
    res.writeHead(200, { 'content-type': 'image/gif' }).end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  userData = mkdtempSync(join(tmpdir(), 'mailpilot-e2e-read-'))
  const db = openDatabase(join(userData, 'mailpilot.db'))
  accountId = randomUUID()
  db.prepare(`INSERT INTO email_accounts VALUES (?, 'gmail', 'sub', 'owner@example.com', 'connected', ?, '2026-11-14', '2026-11-14')`).run(
    accountId,
    randomUUID(),
  )
  db.prepare(`INSERT INTO email_folders VALUES (?, 'INBOX', 'INBOX', 1)`).run(accountId)
  const hostile = [
    '<p id="visible">Hello from the body</p>',
    `<img src="${base}/img.gif">`,
    `<div style="background:url(${base}/css-bg.gif)">bg</div>`,
    `<link rel="stylesheet" href="${base}/style.css">`,
    `<script>new Image().src='${base}/script'; document.body.dataset.pwned = '1'</script>`,
    `<iframe src="${base}/frame"></iframe>`,
    '<a id="ext" href="https://example.com/clicked">open</a>',
  ].join('\n')
  db.prepare(
    `INSERT INTO email_messages VALUES (?, 'abc123', 'abc123', 'Person 1 <person1@example.com>', 'owner@example.com', '',
      'Seeded subject', 'Seeded snippet', ?, 1, 0, ?, NULL, 0)`,
  ).run(accountId, Date.UTC(2026, 10, 14), hostile)
  db.prepare(`INSERT INTO message_folder_memberships VALUES (?, 'abc123', 'INBOX')`).run(accountId)
  // A second, already-read message (opening it sends no mark-read) for the pending-action tests.
  db.prepare(
    `INSERT INTO email_messages VALUES (?, 'abc124', 'abc124', 'Person 2 <person2@example.com>', 'owner@example.com', '',
      'Second subject', 'Second snippet', ?, 0, 0, '<p>second</p>', NULL, 0)`,
  ).run(accountId, Date.UTC(2026, 10, 13))
  db.prepare(`INSERT INTO message_folder_memberships VALUES (?, 'abc124', 'INBOX')`).run(accountId)
  db.close()

  // --use-mock-keychain: safeStorage must not touch the owner's login Keychain. Each repackaged (re-signed) binary
  // would otherwise trigger a macOS Keychain permission prompt that blocks the app until someone answers it.
  app = await electron.launch({ executablePath: APP, args: ['--use-mock-keychain'], env: { ...process.env, MAILPILOT_USER_DATA: userData } })
  page = await app.firstWindow()
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] }
    g.__opened = []
    shell.openExternal = async (url: string) => void g.__opened.push(url)
  })
})

test.afterAll(async () => {
  await app?.close()
  rmSync(userData, { recursive: true, force: true })
  await new Promise((r) => server.close(r))
})

test('cached message renders in a sandboxed frame with no network loads and no scripts', async () => {
  await page.getByTestId('messages').getByText('Seeded subject').click()
  await expect(page.getByTestId('reader-account')).toHaveText('owner@example.com (Gmail)')
  await expect(page.getByTestId('reader-from')).toHaveText('Person 1 <person1@example.com>')

  const frame = page.frameLocator('[data-testid="message-body"]')
  await expect(frame.locator('#visible')).toHaveText('Hello from the body')
  await page.waitForTimeout(1000)
  expect(hits).toEqual([])
  expect(await frame.locator('body').getAttribute('data-pwned')).toBeNull()
  expect(await page.getByTestId('message-body').getAttribute('sandbox')).toBe('allow-popups allow-popups-to-escape-sandbox')
})

test('links in the body open in the system browser, and the frame does not navigate', async () => {
  const frame = page.frameLocator('[data-testid="message-body"]')
  await frame.locator('#ext').click()
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened))
    .toEqual(['https://example.com/clicked'])
  await expect(frame.locator('#visible')).toBeVisible()
  expect(app.windows()).toHaveLength(1)
})

test('an action Gmail does not confirm changes nothing on screen (no optimistic update)', async () => {
  await page.getByTestId('messages').getByText('Seeded subject').click()
  await page.getByTestId('action-archive').click()
  await expect(page.getByTestId('action-error')).toHaveText(/Sign-in expired\. The change was not confirmed\./)
  await expect(page.getByTestId('messages')).toContainText('Seeded subject')
  await expect(page.getByTestId('action-archive')).toBeEnabled()
  await expect(page.getByTestId('action-read')).toBeVisible() // still unread: mark-read on open was not confirmed either
})

test('an account with no stored credential is shown as sign-in expired after startup sync', async () => {
  await page.getByRole('button', { name: /^Accounts/ }).click()
  await expect(page.getByTestId('accounts')).toContainText('Sign-in expired')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('accounts')).toHaveCount(0)
})

// From here on, main's messageAction handler is replaced by one that holds every answer until the test releases it,
// so the renderer can be observed while "Gmail has not answered yet". No test hook ships in the app.
type Pending = { channel: string; key: string; resolve(r: unknown): void }
const hold = (channel: string) =>
  app.evaluate(({ ipcMain }, ch) => {
    const g = globalThis as unknown as { __pending?: Pending[] }
    g.__pending ??= []
    ipcMain.removeHandler(ch)
    ipcMain.handle(ch, (_e, p: { action?: string; messageId: string }) =>
      new Promise((resolve) => g.__pending!.push({ channel: ch, key: p.action ?? p.messageId, resolve })),
    )
  }, channel)
const holdActions = () => hold('mail:messageAction')
const releaseOn = (channel: string, key: string, result: unknown) =>
  app.evaluate(
    (_e, [ch, k, r]) => {
      const g = globalThis as unknown as { __pending: Pending[] }
      const i = g.__pending.findIndex((p) => p.channel === ch && p.key === k)
      g.__pending.splice(i, 1)[0]!.resolve(r)
    },
    [channel, key, result] as const,
  )
const release = (action: string, result: unknown) => releaseOn('mail:messageAction', action, result)
const second = (over: Record<string, unknown>) => ({
  accountId,
  id: 'abc124',
  from: 'Person 2 <person2@example.com>',
  to: 'owner@example.com',
  cc: '',
  subject: 'Second subject',
  snippet: 'Second snippet',
  date: Date.UTC(2026, 10, 13),
  unread: false,
  starred: false,
  ...over,
})

test('while Gmail has not answered, the screen shows the message unchanged; it changes only on the answer', async () => {
  await holdActions()
  await page.getByTestId('messages').getByText('Second subject').click()
  await page.getByTestId('action-star').click()
  await expect(page.getByText('Waiting for Gmail…')).toBeVisible()
  await expect(page.getByTestId('action-star')).toBeDisabled()
  await expect(page.getByTestId('action-star')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByTestId('action-unstar')).toHaveCount(0)
  await page.waitForTimeout(300)
  await expect(page.getByTestId('action-unstar')).toHaveCount(0)
  await release('star', { ok: true, message: second({ starred: true }), labels: ['INBOX', 'STARRED'] })
  await expect(page.getByTestId('action-unstar')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Waiting for Gmail…')).toHaveCount(0)
})

test('an action that finishes after the user opened another message leaves the new message alone', async () => {
  await page.getByTestId('messages').getByText('Second subject').click()
  await page.getByTestId('action-archive').click()
  await page.getByTestId('messages').getByText('Seeded subject').click()
  await expect(page.getByTestId('reader').getByRole('heading')).toHaveText('Seeded subject')
  await release('archive', { ok: true, message: second({}), labels: [] })
  await page.waitForTimeout(300)
  await expect(page.getByTestId('reader').getByRole('heading')).toHaveText('Seeded subject')
  await expect(page.getByTestId('action-error')).toHaveCount(0)
  await expect(page.getByTestId('action-archive')).toBeEnabled()
})

test('leaving a message and coming back before its action is answered: the reader shows Gmail\'s confirmed state', async () => {
  // The answer is Gmail's confirmed state of this same message, so showing it is correct; dropping it would leave the
  // reader showing the pre-action state, which is no longer true.
  await page.getByTestId('messages').getByText('Second subject').click()
  // Held answers never write the cache, so the message opens unstarred again.
  await page.getByTestId('action-star').click()
  await page.getByTestId('messages').getByText('Seeded subject').click()
  await page.getByTestId('messages').getByText('Second subject').click()
  await expect(page.getByTestId('reader').getByRole('heading')).toHaveText('Second subject')
  await expect(page.getByTestId('action-star')).toHaveAttribute('aria-pressed', 'false')
  await release('star', { ok: true, message: second({ starred: true }), labels: ['INBOX', 'STARRED'] })
  await expect(page.getByTestId('action-unstar')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('action-error')).toHaveCount(0)
})

test('a slow openMessage answer for an earlier selection never replaces the current message', async () => {
  await hold('mail:openMessage')
  const opened = (id: string, subject: string) => ({
    ok: true,
    message: second({ id, subject }),
    labels: ['INBOX'],
    accountEmail: 'owner@example.com',
    provider: 'gmail',
    bodyUrl: null,
    attachments: [],
  })
  await page.getByTestId('messages').getByText('Second subject').click()
  await page.getByTestId('messages').getByText('Seeded subject').click()
  await releaseOn('mail:openMessage', 'abc123', opened('abc123', 'Seeded subject'))
  await expect(page.getByTestId('reader').getByRole('heading')).toHaveText('Seeded subject')
  await releaseOn('mail:openMessage', 'abc124', opened('abc124', 'Second subject')) // the stale, earlier selection
  await page.waitForTimeout(300)
  await expect(page.getByTestId('reader').getByRole('heading')).toHaveText('Seeded subject')
})
