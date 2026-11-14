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

const APP = join(__dirname, '../../release/mac-arm64/MailPilot.app/Contents/MacOS/MailPilot')

let app: ElectronApplication
let page: Page
let userData: string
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
  const accountId = randomUUID()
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
  db.close()

  app = await electron.launch({ executablePath: APP, env: { ...process.env, MAILPILOT_USER_DATA: userData } })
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

test('an account with no stored credential is shown as sign-in expired after startup sync', async () => {
  await expect(page.getByTestId('accounts')).toContainText('Sign-in expired')
})
