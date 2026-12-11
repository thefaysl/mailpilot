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
  await expect(question).toContainText('your drafts stay')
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

test('a changed accent moves no account colour: the colour is how an account is known', async ({ page }) => {
  const colours = async () => {
    const names = page.getByRole('navigation').getByRole('button', { name: /@example\.com/ })
    await expect(names.first()).toBeVisible()
    return names.evaluateAll((rows) => rows.map((r) => r.querySelector('.flag')!.className))
  }
  await start(page)
  const before = await colours()
  await start(page, '?accent=violet')
  expect(await colours()).toEqual(before)
})

test('in the command box an account is marked by a thin stripe', async ({ page }) => {
  await start(page)
  await page.keyboard.press('ControlOrMeta+k')
  const stripe = page.getByRole('option', { name: 'work@example.com' }).locator('.flag')
  expect((await stripe.boundingBox())!.width).toBeLessThan(6)
})

const title = (page: Page) => page.getByRole('heading', { level: 1 })
async function search(page: Page, words: string) {
  await page.getByRole('searchbox').fill(words)
  await page.getByRole('searchbox').press('Enter')
}

test('Enter searches all mail: saved matches first, then older mail from the server, which opens', async ({ page }) => {
  await start(page, '?hold=search_account')
  await search(page, 'elm')
  await expect(title(page)).toHaveText('Search results')
  await expect(rows(page)).toHaveCount(1)
  await expect(page.getByText('Searching your accounts…')).toBeVisible()
  await start(page)
  await search(page, 'elm')
  await expect(rows(page)).toHaveCount(2)
  await expect(page.getByText('2 matches')).toBeVisible()
  await open(page, 'pelican sketch')
  await expect(subject(page)).toHaveText('The pelican sketch from last year')
  await page.keyboard.press('Escape')
  await expect(title(page)).toHaveText('All inboxes')
  await expect(rows(page)).toHaveCount(13)
  await expect(page.getByRole('searchbox')).toHaveValue('')
})

test('an account that cannot be searched is named, and the other results stay', async ({ page }) => {
  await start(page, '?search=failed')
  await search(page, 'elm')
  await expect(page.getByRole('status').filter({ hasText: 'work: offline' })).toBeVisible()
  await expect(rows(page)).toHaveCount(2)
})

test('a late answer of an old search does not replace the new one', async ({ page }) => {
  await start(page, '?slow_search=elm')
  await search(page, 'elm')
  await search(page, 'parcel')
  await expect(rows(page)).toHaveCount(1)
  await page.waitForTimeout(1500)
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page).first()).toContainText('Parcel updates')
})

test('a search result moved to Trash leaves the results, and an archived one stays', async ({ page }) => {
  await start(page)
  await search(page, 'elm')
  await expect(rows(page)).toHaveCount(2)
  await open(page, 'quote for the shop sign')
  await expect(subject(page)).toBeVisible()
  await page.keyboard.press('e')
  await expect(page.getByText('Archived')).toBeVisible()
  await expect(rows(page)).toHaveCount(2)
  await page.keyboard.press('#')
  await expect(rows(page)).toHaveCount(1)
})

test('every change to a message has a key', async ({ page }) => {
  await start(page)
  await open(page, 'Your monthly statement is ready')
  await expect(subject(page)).toBeVisible()
  for (const [key, said] of [['u', 'Marked unread'], ['u', 'Marked read'], ['s', 'Starred'], ['s', 'Unstarred'], ['e', 'Archived']]) {
    await page.keyboard.press(key)
    // In the toasts only: the list has a filter that is also called "Starred".
    await expect(page.locator('.toasts').getByText(said, { exact: true })).toBeVisible()
  }
  await open(page, 'Updated delivery address')
  await expect(subject(page)).toHaveText('Updated delivery address')
  await page.keyboard.press('#')
  await expect(page.getByText('Moved to Trash', { exact: true })).toBeVisible()
  await page.getByRole('navigation').getByRole('button', { name: 'Trash', exact: true }).click()
  await open(page, 'Updated delivery address')
  await expect(subject(page)).toBeVisible()
  await page.keyboard.press('z')
  await expect(page.getByText('Restored from Trash', { exact: true })).toBeVisible()
})

test('Rebuild mail cache asks first and says what stays', async ({ page }) => {
  await start(page)
  await page.getByRole('navigation').getByRole('button', { name: 'Accounts', exact: true }).click()
  await page.getByRole('button', { name: 'Rebuild mail cache' }).click()
  const question = page.getByRole('dialog', { name: 'Rebuild the mail cache?' })
  await expect(question).toContainText('Accounts, drafts and settings stay')
  await page.waitForTimeout(300)
  await question.getByRole('button', { name: 'Rebuild', exact: true }).click()
  await expect(page.getByText('Saved mail is downloading again')).toBeVisible()
})

test('offline: the saved list stays, and the screens say what did not happen', async ({ page }) => {
  await start(page, '?scenario=offline')
  await expect(page.getByRole('status').filter({ hasText: 'Offline. Saved mail is shown.' })).toBeVisible()
  await expect(rows(page)).toHaveCount(13)
  await open(page, 'Delivery window confirmed')
  await expect(page.getByRole('alert')).toContainText('You are offline')
  await expect(rows(page).first()).toHaveClass(/unread/)
})

test('a lost connection during a change leaves the message as it was and says so', async ({ page }) => {
  await start(page, '?fail=message_action')
  await open(page, 'Your monthly statement is ready')
  await expect(subject(page)).toBeVisible()
  await page.keyboard.press('e')
  await expect(page.getByRole('alert')).toContainText('Offline. The change was not confirmed.')
  await expect(rows(page)).toHaveCount(13)
  await expect(page.locator('.toasts').getByText('Archived')).toHaveCount(0)
})

test('Show more results fetches the next page of an account until there is none', async ({ page }) => {
  await start(page, '?page_size=1')
  await search(page, 'elm')
  // The saved quote and, as the first server page of that account, the same quote.
  await expect(page.getByText(/^1 match( so far)? for/)).toBeVisible()
  const more = page.getByRole('button', { name: 'Show more results' })
  await more.click()
  await expect(rows(page)).toHaveCount(2)
  await expect(rows(page).filter({ hasText: 'pelican sketch' })).toHaveCount(1)
  await expect(more).toHaveCount(0)
})

test('a new search drops the pages of the old one', async ({ page }) => {
  await start(page, '?page_size=1')
  await search(page, 'elm')
  await expect(page.getByRole('button', { name: 'Show more results' })).toBeVisible()
  await search(page, 'parcel')
  await expect(page.getByText(/^1 match( so far)? for/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Show more results' })).toHaveCount(0)
})

// What a real mailbox does to the layout (design audit, 2026-12-11).
const small = { width: 900, height: 560 }

test('a long subject, many people and many files still leave room for the message', async ({ page }) => {
  await page.setViewportSize(small)
  await start(page, '?scenario=heavy')
  await rows(page).nth(1).click()
  const frame = page.locator('.body iframe')
  await expect(frame).toBeVisible()
  expect((await frame.boundingBox())!.height).toBeGreaterThan(200)
  // Which account the message is in is never scrolled out of sight.
  await expect(page.getByTestId('reader-account')).toBeInViewport()
  await expect(page.getByText(/and 8 others/)).toBeVisible()
  await expect(page.getByText('5 attachments')).toBeVisible()
const files = page.getByRole('list', { name: 'Attachments' }).getByRole('listitem')
  // Seen without scrolling anything, in the smallest window.
  await expect(files.nth(1)).toBeInViewport()
  // The names differ only in the middle: what differs must be what shows.
  await expect(files.nth(0)).toContainText('Steuer…1_Kopie')
  await expect(files.nth(1)).toContainText('Steuer…2_Kopie')
  await expect(files.nth(2)).toBeHidden()
  await page.getByRole('button', { name: 'Show all 5' }).click()
  await expect(files.nth(4)).toBeAttached()
  await expect(files.nth(2)).toBeVisible()
})

test('with no account the screen shows only how to start', async ({ page }) => {
  await page.goto('/?scenario=none')
  await expect(page.getByText('Welcome to Harbor Mail')).toBeVisible()
  await expect(page.getByRole('button', { name: 'New message' })).toBeHidden()
  await expect(page.getByRole('searchbox')).toBeHidden()
  await expect(page.getByRole('button', { name: 'Sync' })).toBeHidden()
  await expect(page.getByText('J and K')).toHaveCount(0)
})

test('adding a domain account shows the whole form in the smallest window', async ({ page }) => {
  await page.setViewportSize(small)
  await start(page)
  await page.getByRole('navigation').getByRole('button', { name: 'Accounts', exact: true }).click()
  await page.getByRole('button', { name: 'Add OpenInbox account' }).click()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeInViewport()
  await expect(page.getByLabel('Server')).toHaveValue('')
})

test('a message that did not open can be asked for again', async ({ page }) => {
  await start(page, '?scenario=offline')
  await open(page, 'Delivery window confirmed')
  await expect(page.getByRole('alert')).toContainText('did not open')
  await expect(page.getByRole('button', { name: 'Open again' })).toBeVisible()
})

test('Escape closes the sheet after the pressed button disabled itself', async ({ page }) => {
  await start(page, '?send=failed')
  const sheet = await write(page)
  await sheet.getByRole('button', { name: 'Send' }).click()
  await expect(sheet.getByRole('alert')).toContainText('Nothing was sent')
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
})

test('while the first sync runs, nothing is called empty or read', async ({ page }) => {
  await page.goto('/?scenario=empty&hold=sync_mail')
  await expect(page.getByRole('status', { name: 'Loading messages' })).toBeVisible()
  await expect(page.getByText('Nothing to read here')).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Unread in each account' })).toBeHidden()
})

test('a question over a sheet gives focus back to the sheet', async ({ page }) => {
  await start(page)
  await page.getByRole('navigation').getByRole('button', { name: 'Accounts', exact: true }).click()
  await page.waitForTimeout(800)
  const ask = page.getByRole('button', { name: 'Disconnect work@example.com' })
  await ask.click()
  await page.getByRole('dialog', { name: 'Disconnect work@example.com?' }).getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toBeFocused()
})

test('the keys are not offered when the list shows no row', async ({ page }) => {
  await start(page)
  await expect(page.getByText('J and K move through the list.')).toBeVisible()
  await page.getByRole('searchbox').fill('zzzz')
  await expect(page.getByText('J and K move through the list.')).toHaveCount(0)
})

test('an account that is named as offline is marked in the sidebar too', async ({ page }) => {
  await start(page, '?search=failed')
  const work = page.getByRole('navigation').getByRole('button', { name: /work@example\.com/ })
  await expect(work).not.toContainText('Needs attention')
  await search(page, 'elm')
  await expect(work).toContainText('Needs attention')
})

// Backgrounds, dark shades, gradients and glass (owner, 2026-12-11).
const BACKGROUNDS = ['default', 'paper', 'sand', 'slate', 'sage', 'plum', 'sky', 'mint', 'rose', 'peach', 'honey', 'stone']
const GRADIENTS = ['none', 'dawn', 'ocean', 'forest', 'dusk', 'sunset', 'aurora', 'berry', 'lagoon']
const ACCENT_IDS = ['harbor', 'blue', 'indigo', 'violet', 'rose', 'orange', 'green', 'graphite', 'red', 'amber', 'olive', 'cyan', 'magenta', 'brown']

test('every background, shade and accent keeps text readable (4.5 : 1)', async ({ page }) => {
  await start(page)
  const low = await page.evaluate(
    ([backgrounds, accents, gradients]) => {
      const root = document.documentElement
      const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
      const rgba = (css: string) => {
        paint.clearRect(0, 0, 1, 1)
        paint.fillStyle = css
        paint.fillRect(0, 0, 1, 1)
        return Array.from(paint.getImageData(0, 0, 1, 1).data)
      }
      const light = ([r, g, b]: number[]) => {
        const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
      }
      const ratio = (a: number[], b: number[]) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05)
      const over = (top: number[], under: number[]) => under.slice(0, 3).map((u, i) => (top[i] * top[3] + u * (255 - top[3])) / 255)
      const low: string[] = []
      for (const shade of ['light', 'grey', 'black']) {
        root.classList.toggle('dark', shade !== 'light')
        root.dataset.shade = shade === 'black' ? 'black' : 'grey'
        for (const bg of backgrounds) {
          root.dataset.bg = bg
          for (const accent of accents) {
            root.dataset.accent = accent
            const v = (name: string) => rgba(getComputedStyle(root).getPropertyValue(name))
            const grounds = { surface: v('--surface'), panel: v('--panel'), bg: v('--bg') }
            const check = (what: string, text: number[], ground: number[]) => {
              const r = ratio(text, ground)
              if (r < 4.5) low.push(`${shade} ${bg} ${accent}: ${what} ${r.toFixed(2)}`)
            }
            for (const [name, ground] of Object.entries(grounds)) {
              check(`ink-3 on ${name}`, v('--ink-3'), ground)
              check(`accent on ${name}`, v('--accent'), ground)
            }
            check('text on accent', v('--on-accent'), v('--accent'))
          }
          // The sidebar's gradient lies over the panel colour: its two ends are the extremes.
          for (const gradient of gradients) {
            root.dataset.grad = gradient
            const style = getComputedStyle(root)
            for (const end of ['--grad-a', '--grad-b']) {
              const tint = style.getPropertyValue(end).trim()
              if (!tint) continue
              const ground = over(rgba(tint), rgba(style.getPropertyValue('--panel')))
              // Read from the sidebar itself: it may give its small text a stronger ink than the panes.
              for (const ink of ['--ink-2', '--ink-3']) {
                const r = ratio(rgba(getComputedStyle(document.querySelector('.side')!).getPropertyValue(ink)), ground)
                if (r < 4.5) low.push(`${shade} ${bg} ${gradient}: sidebar ${ink} ${r.toFixed(2)}`)
              }
            }
          }
        }
      }
      return low
    },
    [BACKGROUNDS, ACCENT_IDS, GRADIENTS],
  )
  expect(low).toEqual([])
})

const paintOf = (page: Page, selector: string) => page.locator(selector).first().evaluate((e) => getComputedStyle(e).backgroundColor)

test('black is black: panes are #000 and the sidebar lets nothing through', async ({ page }) => {
  await start(page, '?theme=dark')
  await expect(page.locator('html')).toHaveAttribute('data-shade', 'black')
  expect(await paintOf(page, '.list')).toBe('rgb(0, 0, 0)')
  expect(await paintOf(page, '.reader')).toBe('rgb(0, 0, 0)')
  await expect(page.locator('html')).toHaveAttribute('data-glass', 'off')
})

test('Appearance changes background, shade, gradient and glass, and keeps them', async ({ page }) => {
  await start(page)
  await page.getByRole('navigation').getByRole('button', { name: 'Appearance' }).click()
  const sheet = page.getByRole('dialog', { name: 'Appearance' })
  await sheet.getByRole('radio', { name: 'Sand' }).click()
  await sheet.getByRole('radio', { name: 'Ocean' }).click()
  await sheet.getByRole('slider', { name: /Glass/ }).fill('70')
  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-bg', 'sand')
  await expect(root).toHaveAttribute('data-grad', 'ocean')
  expect(await root.evaluate((e) => e.style.getPropertyValue('--glass'))).toBe('70%')
  await sheet.getByRole('radio', { name: 'Dark', exact: true }).click()
  await sheet.getByRole('radio', { name: 'Grey' }).click()
  await expect(root).toHaveAttribute('data-shade', 'grey')
  await page.reload()
  await expect(root).toHaveAttribute('data-bg', 'sand')
  await expect(root).toHaveAttribute('data-shade', 'grey')
  await expect(root).toHaveClass(/dark/)
})

test('a message that could not be saved is neither called saved nor sent', async ({ page }) => {
  await start(page, '?fail=save_draft')
  const sheet = await write(page)
  await expect(sheet.getByTestId('compose-status')).toContainText('Not saved')
  await sheet.getByRole('button', { name: 'Send' }).click()
  await expect(sheet.getByTestId('compose-problem')).toContainText('it was not sent')
  await expect(page.getByText(/^Sent from/)).toBeHidden()
})

test('OpenInbox comes first and Gmail is an option that a build without Google does not show', async ({ page }) => {
  await start(page)
  await page.getByRole('navigation').getByRole('button', { name: 'Accounts' }).click()
  const sheet = page.getByRole('dialog', { name: 'Accounts' })
  await expect(sheet.getByRole('button', { name: 'Add OpenInbox account' })).toHaveClass(/primary/)
  await expect(sheet.getByRole('button', { name: 'Connect Gmail' })).toHaveClass(/secondary/)
  const [openinbox, gmail] = await Promise.all(
    ['Add OpenInbox account', 'Connect Gmail'].map((name) => sheet.getByRole('button', { name }).evaluate((b) => b.getBoundingClientRect().left)),
  )
  expect(openinbox).toBeLessThan(gmail)

  await page.goto('/?scenario=none&gmail=off')
  await expect(page.getByText('Connect your OpenInbox account.')).toBeVisible()
  await expect(page.getByText(/Gmail/)).toBeHidden()
  await page.getByRole('button', { name: 'Connect an account' }).click()
  await expect(page.getByRole('button', { name: 'Add OpenInbox account' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Connect Gmail' })).toBeHidden()
})
