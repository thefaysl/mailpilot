// Packaged app, seeded profile with three Gmail accounts whose messages interleave in time: the unified inbox merges
// them newest first with an account badge each, and the filters narrow it.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../../src/main/storage/db'

const APP = join(__dirname, '../../release/mac-arm64/Harbor Mail.app/Contents/MacOS/Harbor Mail')

let app: ElectronApplication
let page: Page
let userData: string
const accounts = ['alice', 'bob', 'carol'].map((name, i) => ({ id: randomUUID(), email: `${name}@example.com`, created: `2026-11-14T1${i}:00:00Z` }))

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'mailpilot-e2e-unified-'))
  const db = openDatabase(join(userData, 'mailpilot.db'))
  for (const a of accounts) {
    db.prepare(`INSERT INTO email_accounts VALUES (?, 'gmail', ?, ?, 'connected', ?, ?, ?)`).run(a.id, randomUUID(), a.email, randomUUID(), a.created, a.created)
    db.prepare(`INSERT INTO email_folders VALUES (?, 'INBOX', 'INBOX', 1)`).run(a.id)
  }
  // Message n of account i is received at minute 3n+i, so the merged order cycles alice, bob, carol from the newest.
  // Every account uses the same Gmail ids ('aa01', 'aa02'): they must still be separate messages.
  accounts.forEach((a, i) =>
    [1, 2].forEach((n) => {
      const subject = `${a.email.split('@')[0]} message ${n}`
      const bob2 = a.email.startsWith('bob') && n === 2 // unread and starred
      const alice1 = a.email.startsWith('alice') && n === 1 // read and starred
      db.prepare(
        `INSERT INTO email_messages VALUES (?, ?, ?, 'Person 1 <person1@example.com>', ?, '', ?, 'snippet', ?, ?, ?, '<p>x</p>', NULL, 0)`,
      ).run(a.id, `aa0${n}`, `aa0${n}`, a.email, subject, Date.UTC(2026, 10, 14, 9, 3 * n + i), bob2 ? 1 : 0, bob2 || alice1 ? 1 : 0)
      db.prepare(`INSERT INTO message_folder_memberships VALUES (?, ?, 'INBOX')`).run(a.id, `aa0${n}`)
    }),
  )
  db.close()
  // --use-mock-keychain: never touch the owner's login Keychain (a re-signed build would prompt and block).
  app = await electron.launch({ executablePath: APP, args: ['--use-mock-keychain'], env: { ...process.env, MAILPILOT_USER_DATA: userData } })
  page = await app.firstWindow()
})

test.afterAll(async () => {
  await app?.close()
  rmSync(userData, { recursive: true, force: true })
})

const subjects = () => page.getByTestId('messages').getByTestId('row-subject').allTextContents()

test('All inboxes merges every account newest first, each message with its account badge', async () => {
  await expect(page.getByTestId('list-title')).toHaveText('All inboxes')
  await expect.poll(subjects).toEqual(['carol message 2', 'bob message 2', 'alice message 2', 'carol message 1', 'bob message 1', 'alice message 1'])
  await expect(page.getByTestId('account-badge')).toHaveText(['carol', 'bob', 'alice', 'carol', 'bob', 'alice'])
})

test('the same Gmail id in two accounts opens the right account\'s message', async () => {
  await page.getByTestId('messages').getByText('bob message 1').click()
  await expect(page.getByTestId('reader-account')).toHaveText('bob@example.com (Gmail)')
  await page.getByTestId('messages').getByText('carol message 1').click()
  await expect(page.getByTestId('reader-account')).toHaveText('carol@example.com (Gmail)')
})

test('filters: by account, unread and starred, alone and together, and back to everything', async () => {
  const unread = page.getByRole('button', { name: 'Unread', exact: true })
  const starred = page.getByRole('button', { name: 'Starred', exact: true })
  const account = page.getByTestId('account-filter')
  await account.selectOption({ label: 'alice@example.com' })
  await expect.poll(subjects).toEqual(['alice message 2', 'alice message 1'])
  await starred.click() // alice + starred
  await expect.poll(subjects).toEqual(['alice message 1'])
  await unread.click() // alice + starred + unread: alice's starred message is read
  await expect(page.getByText('No messages match these filters.')).toBeVisible()
  await account.selectOption({ label: 'All accounts' }) // starred + unread across accounts
  await expect.poll(subjects).toEqual(['bob message 2'])
  await unread.click() // starred only
  await expect.poll(subjects).toEqual(['bob message 2', 'alice message 1'])
  await starred.click()
  await unread.click() // unread only
  await expect.poll(subjects).toEqual(['bob message 2'])
  await unread.click()
  await expect.poll(subjects).toHaveLength(6)
})

test('one account\'s mailbox shows only its mail, without badges', async () => {
  await page.getByTestId('mailboxes').getByRole('button', { name: 'carol@example.com' }).click()
  await expect(page.getByTestId('list-title')).toHaveText('carol@example.com')
  await expect.poll(subjects).toEqual(['carol message 2', 'carol message 1'])
  await expect(page.getByTestId('account-badge')).toHaveCount(0)
  await page.getByTestId('mailboxes').getByRole('button', { name: 'All inboxes' }).click()
  await expect.poll(subjects).toHaveLength(6)
})

test('sync problems name each affected account (seeded accounts have no saved sign-in)', async () => {
  await expect(page.getByTestId('sync-problems').locator('li')).toHaveText([
    'alice@example.com: Sign-in expired. Reconnect the account to sync.',
    'bob@example.com: Sign-in expired. Reconnect the account to sync.',
    'carol@example.com: Sign-in expired. Reconnect the account to sync.',
  ])
})

test('disconnecting an account whose message is open closes it and removes its mail from All inboxes', async () => {
  await page.getByTestId('messages').getByText('carol message 2').click()
  await expect(page.getByTestId('reader-account')).toHaveText('carol@example.com (Gmail)')
  page.once('dialog', (d) => void d.accept())
  await page.getByRole('button', { name: /^Accounts/ }).click()
  await page.getByTestId('accounts').locator('li', { hasText: 'carol@example.com' }).getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.getByTestId('reader')).toHaveCount(0)
  await expect.poll(subjects).toEqual(['bob message 2', 'alice message 2', 'bob message 1', 'alice message 1'])
  await expect(page.getByTestId('mailboxes')).not.toContainText('carol@example.com')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('accounts')).toHaveCount(0)
})

// Last: main's listMessages handler is replaced by one that holds every answer until the test releases it.
test('a slow list answer for an earlier view never replaces the current one', async () => {
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __lists: { key: string; resolve(r: unknown): void }[] }
    g.__lists = []
    ipcMain.removeHandler('mail:listMessages')
    ipcMain.handle('mail:listMessages', (_e, q: { accountId: string | null }) => new Promise((resolve) => g.__lists.push({ key: q.accountId ?? 'all', resolve })))
  })
  const release = (key: string, subject: string) =>
    app.evaluate(
      (_e, [k, subj, accountId]) => {
        const g = globalThis as unknown as { __lists: { key: string; resolve(r: unknown): void }[] }
        const i = g.__lists.findIndex((p) => p.key === k)
        const row = { accountId, id: 'ff01', from: 'Person 1 <person1@example.com>', to: '', cc: '', subject: subj, snippet: '', date: 0, unread: false, starred: false }
        g.__lists.splice(i, 1)[0]!.resolve([row])
      },
      [key, subject, accounts[1]!.id] as const,
    )
  const bob = accounts[1]!.id
  await page.getByTestId('mailboxes').getByRole('button', { name: 'bob@example.com' }).click() // load for bob, held
  await page.getByTestId('mailboxes').getByRole('button', { name: 'All inboxes' }).click() // load for all, held
  await release('all', 'current view')
  await expect.poll(subjects).toEqual(['current view'])
  await release(bob, 'stale view') // the earlier, slower answer arrives last
  await page.waitForTimeout(300)
  await expect.poll(subjects).toEqual(['current view'])
  await expect(page.getByTestId('list-title')).toHaveText('All inboxes')
})
