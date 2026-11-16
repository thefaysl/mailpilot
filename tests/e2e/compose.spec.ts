// Packaged app: writing, saving and sending mail (P4b). The seeded account has no saved sign-in, so nothing can reach
// Gmail: sends either stop in main (bad recipients, expired sign-in) or their answer is held by the test, to watch the
// window while "Gmail has not answered yet".
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../../src/main/storage/db'

const APP = join(__dirname, '../../release/mac-arm64/Harbor Mail.app/Contents/MacOS/Harbor Mail')
const accountId = randomUUID()
const account = { id: accountId, provider: 'gmail', email: 'owner@example.com', status: 'connected' }
const HOSTILE_NAME = '../../<img src=x onerror=alert(1)>.pdf'

let app: ElectronApplication
let page: Page
let userData: string

async function launch() {
  // --use-mock-keychain: never touch the owner's login Keychain (a re-signed build would prompt and block).
  app = await electron.launch({ executablePath: APP, args: ['--use-mock-keychain'], env: { ...process.env, MAILPILOT_USER_DATA: userData } })
  page = await app.firstWindow()
  // The window lists the account as connected (without a saved sign-in it would show as expired and From would be
  // empty). Main still has no credential for it, which is what the tests rely on.
  await app.evaluate(({ ipcMain }, a) => {
    for (const ch of ['accounts:list', 'accounts:check']) {
      ipcMain.removeHandler(ch)
      ipcMain.handle(ch, () => [a])
    }
  }, account)
  await page.reload()
  await expect(page.getByTestId('messages')).toContainText('Plans for Friday')
}

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'mailpilot-e2e-compose-'))
  const db = openDatabase(join(userData, 'mailpilot.db'))
  db.prepare(`INSERT INTO email_accounts VALUES (?, 'gmail', ?, 'owner@example.com', 'connected', ?, '2026-11-14', '2026-11-14')`).run(accountId, randomUUID(), randomUUID())
  db.prepare(`INSERT INTO email_folders VALUES (?, 'INBOX', 'INBOX', 1)`).run(accountId)
  db.prepare(
    `INSERT INTO email_messages VALUES (?, 'abc123', 'abc123', 'Ann Lee <ann@example.com>', 'owner@example.com', '', 'Plans for Friday', 'snippet', ?, 0, 0,
      '<p>See you at <b>noon</b></p><p>Ann</p>', NULL, 1)`,
  ).run(accountId, Date.UTC(2026, 10, 14))
  db.prepare(`INSERT INTO message_folder_memberships VALUES (?, 'abc123', 'INBOX')`).run(accountId)
  db.prepare(`INSERT INTO message_attachments VALUES (?, 'abc123', '1', ?, 'application/pdf', 20480)`).run(accountId, HOSTILE_NAME)
  db.close()
  await launch()
})

test.afterAll(async () => {
  await app?.close()
  rmSync(userData, { recursive: true, force: true })
})

const form = () => page.getByTestId('compose')
const field = (name: string) => form().locator(`[name=${name}]`)
const outbox = () => page.evaluate(() => window.mailpilot.listOutbox())

test('a new message is saved as a draft while typing, and survives closing the sheet', async () => {
  await page.getByRole('button', { name: 'New message' }).click()
  await expect(page.getByTestId('compose-from')).toHaveValue(accountId)
  await field('to').fill('not-an-address')
  await field('subject').fill('Hello from the test')
  await field('body').fill('First line\nSecond line')
  await expect(page.getByTestId('compose-status')).toHaveText('Draft saved on this Mac')
  expect(await outbox()).toMatchObject([{ state: 'draft', to: 'not-an-address', subject: 'Hello from the test', body: 'First line\nSecond line', accountId }])
})

test('an invalid recipient is refused in main before anything is queued', async () => {
  await form().getByRole('button', { name: 'Send' }).click()
  await expect(page.getByTestId('compose-problem')).toHaveText('One of the addresses is not valid. Check To, Cc and Bcc.')
  expect((await outbox())[0]).toMatchObject({ state: 'draft' })
})

test('an expired sign-in ends as "not sent" (no request was made), never as sent', async () => {
  await field('to').fill('Bob <bob@example.com>')
  await expect(page.getByTestId('compose-status')).toHaveText('Draft saved on this Mac')
  await form().getByRole('button', { name: 'Send' }).click()
  await expect(page.getByTestId('compose-problem')).toContainText('Sign-in expired.')
  await expect(page.getByTestId('compose-problem')).toContainText('Nothing was sent.')
  await expect(page.getByText(/^Sent from/)).toHaveCount(0)
  expect((await outbox())[0]).toMatchObject({ state: 'failed', error: 'unauthorized' })
  await page.keyboard.press('Escape')
  await expect(form()).toHaveCount(0)
})

test('Drafts lists the unsent message; opening it shows why it was not sent', async () => {
  await page.getByRole('button', { name: /^Drafts/ }).click()
  await expect(page.getByTestId('drafts')).toContainText('Hello from the test')
  await expect(page.getByTestId('drafts')).toContainText('Not sent')
  await page.getByTestId('drafts').getByText('Hello from the test').click()
  await expect(field('to')).toHaveValue('Bob <bob@example.com>')
  await expect(page.getByTestId('compose-problem')).toContainText('Nothing was sent.')
})

// From here on, main's send handler is replaced by one that holds its answer until the test releases it.
// No test hook ships in the app.
const holdSend = () =>
  app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __send?: (r: unknown) => void }
    ipcMain.removeHandler('outbox:send')
    ipcMain.handle('outbox:send', () => new Promise((resolve) => (g.__send = resolve)))
  })
const answerSend = (result: unknown) => app.evaluate((_e, r) => (globalThis as unknown as { __send: (r: unknown) => void }).__send(r), result)
const item = async (over: Record<string, unknown>) => ({ ...(await outbox())[0], ...over })

test('nothing says "sent" until the provider confirmed; an unconfirmed send is shown as such', async () => {
  await holdSend()
  await form().getByRole('button', { name: 'Send' }).click()
  await expect(page.getByTestId('compose-status')).toHaveText('Sending with Gmail…')
  await expect(field('body')).toBeDisabled()
  await page.waitForTimeout(400)
  await expect(page.getByText(/^Sent from/)).toHaveCount(0) // no answer yet: nothing claims success
  await expect(form()).toBeVisible()
  await answerSend({ ok: true, item: await item({ state: 'unknown', error: 'network' }) })
  await expect(page.getByTestId('compose-problem')).toContainText('could not confirm that this was sent')
  await expect(page.getByText(/^Sent from/)).toHaveCount(0)
  await expect(form().getByRole('button', { name: 'Send again' })).toBeVisible()
})

test('sending again after "not confirmed" asks first; "Sent" appears only with the confirmed answer', async () => {
  page.once('dialog', (d) => void d.dismiss())
  await form().getByRole('button', { name: 'Send again' }).click()
  await expect(page.getByTestId('compose-status')).toHaveText('') // declined: nothing was sent
  page.once('dialog', (d) => void d.accept())
  await form().getByRole('button', { name: 'Send again' }).click()
  await expect(page.getByTestId('compose-status')).toHaveText('Sending with Gmail…')
  await answerSend({ ok: true, item: await item({ state: 'sent', error: null }) })
  await expect(page.getByText('Sent from owner@example.com')).toBeVisible()
  await expect(form()).toHaveCount(0)
})

test('Reply is prefilled by main: recipient, subject, quoted text, and the receiving account as From', async () => {
  await page.evaluate(() => window.mailpilot.listOutbox().then((all) => Promise.all(all.map((o) => window.mailpilot.deleteDraft(o.id)))))
  await page.getByTestId('messages').getByText('Plans for Friday').click()
  await page.getByTestId('reply-reply').click()
  await expect(field('to')).toHaveValue('Ann Lee <ann@example.com>')
  await expect(field('subject')).toHaveValue('Re: Plans for Friday')
  await expect(field('body')).toHaveValue(/Ann Lee <ann@example\.com> wrote:\n> See you at noon\n> Ann$/)
  await expect(page.getByTestId('compose-from')).toBeDisabled()
  await expect(field('body')).toBeFocused()
  await page.keyboard.type('Thanks!')
  await expect(page.getByTestId('compose-status')).toHaveText('Draft saved on this Mac')
  expect((await outbox())[0]).toMatchObject({ replyTo: 'abc123', body: expect.stringMatching(/^Thanks!\n\nOn /) })
  await page.keyboard.press('Escape')
})

test('an attachment name from the sender is shown as text, and a failed download says so', async () => {
  const chip = page.getByTestId('attachments').getByRole('button')
  await expect(chip).toContainText(HOSTILE_NAME) // as text: no element was created from it
  expect(await page.getByTestId('attachments').locator('img').count()).toBe(0)
  await chip.click()
  await expect(page.getByText('Sign-in expired. Reconnect the account to download attachments.')).toBeVisible()
})

test('after a restart, a message that was mid-send is "not confirmed" and is not sent again by itself', async () => {
  const id = (await outbox())[0]!.id
  await app.close()
  const db = openDatabase(join(userData, 'mailpilot.db'))
  db.prepare(`UPDATE outbox SET state = 'sending' WHERE id = ?`).run(id)
  db.close()
  await launch()
  expect(await outbox()).toMatchObject([{ id, state: 'unknown', error: 'interrupted' }])
  await page.getByRole('button', { name: /^Drafts/ }).click()
  await expect(page.getByTestId('drafts')).toContainText('Not confirmed')
  await expect(page.getByTestId('drafts')).toContainText('check Sent in Gmail before sending again')
})
