import { expect, test, type Page } from '@playwright/test'

// What the screens may claim, and when. Server answers are held, delayed or failed by query parameters (src/mock.rs).

const errors = new WeakMap<Page, string[]>()
test.beforeEach(({ page }) => {
  const list: string[] = []
  errors.set(page, list)
  page.on('pageerror', (e) => list.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && list.push(m.text()))
})
test.afterEach(({ page }) => expect(errors.get(page)).toEqual([]))

const rows = (page: Page) => page.getByTestId('messages').getByRole('button')
const open = (page: Page, subject: string) => rows(page).filter({ hasText: subject }).click()
const subject = (page: Page) => page.getByTestId('reader').getByRole('heading', { level: 2 })

async function start(page: Page, query = '') {
  await page.goto('/' + query)
  await expect(rows(page).first()).toBeVisible()
}

async function write(page: Page, to = 'r.chen@example.com') {
  await page.keyboard.press('c')
  const sheet = page.getByRole('dialog', { name: 'New message' })
  await sheet.getByRole('textbox', { name: 'To' }).fill(to)
  await sheet.getByRole('textbox', { name: 'Message' }).fill('The two questions are answered.')
  return sheet
}

test('an action is not shown as done while the server has not answered', async ({ page }) => {
  await start(page, '?hold=message_action')
  const all = await rows(page).count()
  await open(page, 'Delivery window confirmed')
  await expect(subject(page)).toBeVisible()
  // Opening asks to mark it read; that call is held, so it stays unread.
  await expect(rows(page).first()).toHaveClass(/unread/)
  await page.keyboard.press('e')
  await expect(page.getByText('Waiting for OpenInbox…')).toBeVisible()
  await expect(page.getByTestId('action-archive')).toBeDisabled()
  await expect(rows(page)).toHaveCount(all)
  await expect(page.getByText('Archived')).toHaveCount(0)
})

test('a late answer does not replace the message chosen after it', async ({ page }) => {
  await start(page, '?slow=0')
  await open(page, 'Delivery window confirmed')
  await open(page, 'Your monthly statement is ready')
  await expect(subject(page)).toHaveText('Your monthly statement is ready')
  await page.waitForTimeout(1200)
  await expect(subject(page)).toHaveText('Your monthly statement is ready')
})

test('nothing says Sent until the server has confirmed', async ({ page }) => {
  await start(page, '?hold=send_draft')
  const sheet = await write(page)
  await sheet.getByRole('button', { name: 'Send' }).click()
  await expect(sheet.getByText('Sending with Gmail…')).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Send' })).toBeDisabled()
  await expect(page.getByText(/^Sent from/)).toHaveCount(0)
})

test('a confirmed send closes the sheet, says which account sent it and leaves no draft', async ({ page }) => {
  await start(page)
  const sheet = await write(page)
  await sheet.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Sent from alex@example.com')).toBeVisible()
  await expect(sheet).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Drafts/ })).toHaveCount(0)
})

test('a refused send keeps the text and says that nothing was sent', async ({ page }) => {
  await start(page, '?send=failed')
  const sheet = await write(page)
  await sheet.getByRole('button', { name: 'Send' }).click()
  await expect(sheet.getByRole('alert')).toContainText('Nothing was sent')
  await sheet.getByRole('button', { name: 'Close' }).last().click()
  await page.getByRole('button', { name: /^Drafts/ }).click()
  await expect(page.getByRole('dialog', { name: 'Drafts' })).toContainText('Not sent')
})

test('a send without an answer is never repeated without asking', async ({ page }) => {
  await start(page, '?send=unknown')
  const sheet = await write(page)
  await sheet.getByRole('button', { name: 'Send' }).click()
  await expect(sheet.getByRole('alert')).toContainText('could not confirm')
  await expect(sheet.getByRole('button', { name: 'Check Sent' })).toHaveClass('primary')
  await sheet.getByRole('button', { name: 'Send again' }).click()
  const question = page.getByRole('dialog', { name: 'Send again?' })
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(question).toHaveCount(0)
  await expect(sheet.getByRole('alert')).toContainText('could not confirm')
})

test('text typed just before closing is kept as a draft', async ({ page }) => {
  await start(page)
  await write(page)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Drafts/ }).click()
  await page.getByRole('dialog', { name: 'Drafts' }).getByRole('button', { name: /No subject/i }).first().click()
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('The two questions are answered.')
})

test('a reply is sent from the account that received the message', async ({ page }) => {
  await start(page)
  await open(page, 'Project notes for review')
  await page.getByTestId('reply-reply').click()
  const sheet = page.getByRole('dialog', { name: 'Reply' })
  await expect(sheet.getByTestId('compose-from')).toBeDisabled()
  await expect(sheet.getByTestId('compose-from').locator('option:checked')).toContainText('work@example.com')
  await expect(sheet.getByRole('textbox', { name: 'Message' })).toBeFocused()
})

test('Disconnect asks first, then removes only that account', async ({ page }) => {
  await start(page)
  await page.getByRole('navigation').getByRole('button', { name: 'Accounts', exact: true }).click()
  const accounts = page.getByRole('dialog', { name: 'Accounts' })
  await accounts.getByRole('button', { name: 'Disconnect work@example.com' }).click()
  const question = page.getByRole('dialog', { name: 'Disconnect work@example.com?' })
  await expect(question).toContainText('the old app keeps working')
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(accounts.getByRole('button', { name: 'Disconnect work@example.com' })).toBeVisible()
  await accounts.getByRole('button', { name: 'Disconnect work@example.com' }).click()
  await question.getByRole('button', { name: 'Disconnect', exact: true }).click()
  await expect(accounts.getByRole('button', { name: 'Disconnect work@example.com' })).toHaveCount(0)
  await expect(accounts.getByRole('button', { name: 'Disconnect alex@example.com' })).toBeVisible()
})

test('Command K goes to a folder', async ({ page }) => {
  await start(page)
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByRole('combobox').fill('trash')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Trash')
})

test('the filter field narrows the list and its letters are not shortcuts', async ({ page }) => {
  await start(page)
  await page.keyboard.press('/')
  await page.keyboard.type('statement')
  await expect(rows(page)).toHaveCount(1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(rows(page).nth(1)).toBeVisible()
})

test('Tab stays inside an open sheet', async ({ page }) => {
  await start(page)
  await page.keyboard.press('?')
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(sheet).toBeVisible()
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
  await expect(sheet.locator(':focus')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
})

test('the reader shows who the message was sent to, not only the account it is in', async ({ page }) => {
  await start(page)
  await open(page, 'Project notes for review')
  const reader = page.getByTestId('reader')
  await expect(reader).toContainText('to work@example.com, Sam <sam@example.com>')
  await expect(reader).toContainText('cc Priya N. <priya@example.com>')
  await expect(reader.getByTestId('reader-account')).toHaveText('work@example.com')
})

test('Disconnect closes an open message of that account', async ({ page }) => {
  await start(page)
  await open(page, 'Project notes for review')
  await expect(subject(page)).toBeVisible()
  await page.getByRole('navigation').getByRole('button', { name: 'Accounts', exact: true }).click()
  // Chrome only: just after a sheet opens over the message frame (its own process), a driven click can go to the
  // frame. Without the wait the click is lost in most runs; with it, in none.
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: 'Disconnect work@example.com' }).click()
  await page.getByRole('dialog', { name: 'Disconnect work@example.com?' }).getByRole('button', { name: 'Disconnect', exact: true }).click()
  await expect(subject(page)).toHaveCount(0)
  await expect(page.getByText('Select a message')).toBeVisible()
})

test('an expired account can be connected again from its own row', async ({ page }) => {
  await start(page, '?scenario=problems')
  await page.getByRole('button', { name: 'Reconnect…' }).click()
  await expect(page.getByRole('button', { name: 'Reconnect notes@example.com' })).toBeVisible()
})

test('an empty cache is not called empty while the first sync runs', async ({ page }) => {
  await page.goto('/?scenario=empty&hold=sync_mail')
  await expect(page.getByRole('status', { name: 'Loading messages' })).toBeVisible()
  await expect(page.getByText('Nothing here.')).toHaveCount(0)
})

test('J keeps the selected row in view', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 560 })
  await start(page)
  for (let i = 0; i < 12; i++) await page.keyboard.press('j')
  await expect(page.getByTestId('messages').locator('[aria-current]')).toBeInViewport({ ratio: 1 })
})

test('a reply starts with the cursor above the quoted text', async ({ page }) => {
  await start(page)
  await open(page, 'Project notes for review')
  await page.getByTestId('reply-reply').click()
  const body = page.getByRole('dialog', { name: 'Reply' }).getByRole('textbox', { name: 'Message' })
  await expect(body).toBeFocused()
  await expect.poll(() => body.evaluate((e: HTMLTextAreaElement) => [e.selectionStart, e.value.length > 0])).toEqual([0, true])
})

test('Check Sent leaves the unconfirmed message in Drafts and shows the Sent folder', async ({ page }) => {
  await start(page, '?send=unknown')
  const sheet = await write(page)
  await sheet.getByRole('button', { name: 'Send' }).click()
  await sheet.getByRole('button', { name: 'Check Sent' }).click()
  await expect(sheet).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Sent')
  await expect(page.getByRole('button', { name: /^Drafts/ })).toBeVisible()
})

test('the window itself never scrolls, whatever the list holds', async ({ page }) => {
  await start(page, '?open=first')
  expect(await page.evaluate(() => document.scrollingElement!.scrollHeight - innerHeight)).toBe(0)
})

test('a changed accent moves only the account colour that looks like it', async ({ page }) => {
  const colours = async () => {
    const names = page.getByRole('navigation').getByRole('button', { name: /@example\.com/ })
    await expect(names.first()).toBeVisible()
    return names.evaluateAll((rows) => rows.map((r) => r.querySelector('.flag')!.className))
  }
  await start(page)
  const before = await colours()
  await start(page, '?accent=violet')
  const after = await colours()
  expect(after.filter((c, i) => c !== before[i])).toHaveLength(1)
})

test('in the command box an account is marked by a thin stripe', async ({ page }) => {
  await start(page)
  await page.keyboard.press('ControlOrMeta+k')
  const stripe = page.getByRole('option', { name: 'work@example.com' }).locator('.flag')
  expect((await stripe.boundingBox())!.width).toBeLessThan(6)
})
