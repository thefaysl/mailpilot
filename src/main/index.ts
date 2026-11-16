import { app, BrowserWindow, ipcMain, Menu, protocol, safeStorage, session, shell } from 'electron'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { GOOGLE_ENDPOINTS, type Fetch } from '../core/google/oauth'
import type { HttpFetch } from '../core/openinbox/client'
import { errorCode } from '../core/provider'
import { IPC, MESSAGE_ACTIONS, MESSAGE_SCHEME, REPLY_MODES, type AppInfo, type SaveAttachmentResult } from '../shared/api'
import { AccountService } from './accounts'
import { attachmentsDir, saveAttachment } from './attachments'
import { MailService, syncStateOf } from './mail'
import { getMessage, listLabels, queryMessages, unreadCounts } from './mail-store'
import { OutboxService } from './outbox'
import { makeMessageHandler } from './message-protocol'
import { hasFts5, openDatabase, schemaVersion } from './storage/db'
import { isAppUrl, isSafeExternalUrl, makeHandler, secureWebPreferences } from './security'
import { Vault } from './vault'

// The app is shown as "Harbor Mail" (productName) but keeps its original internal name. Electron names the macOS
// Keychain key behind safeStorage "<app name> Safe Storage" from it, and the data folder follows it, so a new internal
// name would strand every saved sign-in and the mail cache. Runs first, before anything touches safeStorage or userData.
const APP_NAME = 'Harbor Mail'
const INTERNAL_NAME = 'MailPilot'
app.setName(INTERNAL_NAME)
// MAILPILOT_USER_DATA is a test hook: e2e runs use a throwaway profile instead of the real one.
app.setPath('userData', process.env.MAILPILOT_USER_DATA ?? join(app.getPath('appData'), INTERNAL_NAME))

const entryUrl = (): string =>
  process.env.ELECTRON_RENDERER_URL
    ? new URL('/index.html', process.env.ELECTRON_RENDERER_URL).href
    : new URL(`file://${join(__dirname, '../renderer/index.html')}`).href

// Must run before 'ready'. Standard + secure gives message bodies their own opaque origin.
protocol.registerSchemesAsPrivileged([{ scheme: MESSAGE_SCHEME, privileges: { standard: true, secure: true } }])

// Global guards for every webContents, including any we did not create.
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault())
  contents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url, entryUrl())) e.preventDefault()
  })
  // Subframes (message bodies) may never navigate away from a message document.
  contents.on('will-frame-navigate', (e) => {
    if (!e.isMainFrame && !e.url.startsWith(`${MESSAGE_SCHEME}://`)) e.preventDefault()
  })
  contents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
})

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 560,
    show: false,
    title: APP_NAME,
    // macOS chrome: no title bar (the traffic lights sit on the sidebar) and native sidebar vibrancy, which shows
    // wherever the page paints nothing (see .sidebar-material in the renderer).
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    vibrancy: 'sidebar',
    visualEffectState: 'followWindow',
    backgroundColor: '#00000000',
    webPreferences: secureWebPreferences(join(__dirname, '../preload/index.js')),
  })
  win.once('ready-to-show', () => win.show())
  void win.loadURL(entryUrl())
}

void app.whenReady().then(() => {
  // Electron's default menu labels its items with the internal name ("Quit MailPilot"); name them for people instead.
  app.setAboutPanelOptions({ applicationName: APP_NAME })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: APP_NAME,
        submenu: [
          { role: 'about', label: `About ${APP_NAME}` },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide', label: `Hide ${APP_NAME}` },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit', label: `Quit ${APP_NAME}` },
        ],
      },
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]),
  )

  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  session.defaultSession.setPermissionCheckHandler(() => false)

  const db = openDatabase(join(app.getPath('userData'), 'mailpilot.db'))
  const fts5 = hasFts5(db)
  app.on('will-quit', () => db.close())

  // Bounded so an offline check or a stalled endpoint cannot hang the UI.
  const fetchWithTimeout = ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })) as Fetch
  const accounts = new AccountService({
    db,
    vault: new Vault(join(app.getPath('userData'), 'vault'), {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    }),
    fetch: fetchWithTimeout,
    endpoints: GOOGLE_ENDPOINTS,
    clientId: import.meta.env.MAILPILOT_GOOGLE_CLIENT_ID,
    clientSecret: import.meta.env.MAILPILOT_GOOGLE_CLIENT_SECRET,
    openBrowser: (url) => shell.openExternal(url),
    // Same bounded fetch; its Response also exposes Set-Cookie (getSetCookie) for OpenInbox sessions.
    httpFetch: fetchWithTimeout as unknown as HttpFetch,
  })
  const mail = new MailService(db, accounts, fetchWithTimeout)
  const outbox = new OutboxService(
    db,
    accounts,
    (a, m) => mail.send(a, m),
    (a, m) => mail.openMessage(a, m),
  )
  outbox.recover()
  session.defaultSession.protocol.handle(
    MESSAGE_SCHEME,
    makeMessageHandler((a, m) => {
      const msg = getMessage(db, a, m)
      return msg ? { html: msg.bodyHtml, text: msg.bodyText } : null
    }),
  )

  const accountId = z.uuid()
  const messageRef = z.object({ accountId, messageId: z.string().regex(/^[0-9a-f]{1,32}$/) })
  ipcMain.handle(IPC.syncMail, makeHandler(IPC.syncMail, z.undefined(), entryUrl, () => mail.syncAll()))
  ipcMain.handle(IPC.listLabels, makeHandler(IPC.listLabels, accountId, entryUrl, (id) => listLabels(db, id)))
  ipcMain.handle(
    IPC.listMessages,
    makeHandler(
      IPC.listMessages,
      z.strictObject({ accountId: accountId.nullable(), labelId: z.string().min(1).max(256), unreadOnly: z.boolean(), starredOnly: z.boolean() }),
      entryUrl,
      (q) => queryMessages(db, q),
    ),
  )
  ipcMain.handle(
    IPC.openMessage,
    makeHandler(IPC.openMessage, messageRef, entryUrl, (p) => mail.openMessage(p.accountId, p.messageId)),
  )
  ipcMain.handle(
    IPC.messageAction,
    makeHandler(IPC.messageAction, messageRef.extend({ action: z.enum(MESSAGE_ACTIONS) }), entryUrl, (p) =>
      mail.act(p.accountId, p.messageId, p.action),
    ),
  )
  ipcMain.handle(IPC.unreadCounts, makeHandler(IPC.unreadCounts, z.undefined(), entryUrl, () => unreadCounts(db)))
  ipcMain.handle(
    IPC.saveAttachment,
    makeHandler(IPC.saveAttachment, messageRef.extend({ attachmentId: z.string().regex(/^[0-9.]{1,32}$/) }), entryUrl, async (p): Promise<SaveAttachmentResult> => {
      let file: Awaited<ReturnType<typeof mail.attachment>>
      try {
        file = await mail.attachment(p.accountId, p.messageId, p.attachmentId)
      } catch (e) {
        return { ok: false, error: errorCode(e) === 'not_found' ? 'not_found' : syncStateOf(e) }
      }
      try {
        // Test runs (throwaway profile) keep downloads inside that profile and do not open Finder.
        const test = process.env.MAILPILOT_USER_DATA
        const path = saveAttachment(attachmentsDir(test ? join(test, 'Downloads') : app.getPath('downloads')), file.filename, file.data)
        if (!test) shell.showItemInFolder(path) // reveal only: the file is never opened or run by the app
        return { ok: true, name: basename(path) }
      } catch {
        return { ok: false, error: 'save_failed' }
      }
    }),
  )
  const outboxId = z.uuid()
  const line = (max: number) => z.string().max(max)
  ipcMain.handle(IPC.listOutbox, makeHandler(IPC.listOutbox, z.undefined(), entryUrl, () => outbox.list()))
  ipcMain.handle(
    IPC.saveDraft,
    makeHandler(
      IPC.saveDraft,
      z.strictObject({
        id: outboxId.nullable(),
        accountId: accountId.nullable(),
        to: line(10_000),
        cc: line(10_000),
        bcc: line(10_000),
        subject: line(998),
        body: line(1_000_000),
        replyTo: z.string().regex(/^[0-9a-f]{1,32}$/).nullable(),
      }),
      entryUrl,
      (d) => outbox.save(d),
    ),
  )
  ipcMain.handle(IPC.sendDraft, makeHandler(IPC.sendDraft, outboxId, entryUrl, (id) => outbox.send(id)))
  ipcMain.handle(IPC.deleteDraft, makeHandler(IPC.deleteDraft, outboxId, entryUrl, (id) => outbox.delete(id)))
  ipcMain.handle(
    IPC.replyDraft,
    makeHandler(IPC.replyDraft, messageRef.extend({ mode: z.enum(REPLY_MODES) }), entryUrl, (p) => outbox.reply(p.accountId, p.messageId, p.mode)),
  )
  ipcMain.handle(IPC.listAccounts, makeHandler(IPC.listAccounts, z.undefined(), entryUrl, () => accounts.list()))
  ipcMain.handle(IPC.checkAccounts, makeHandler(IPC.checkAccounts, z.undefined(), entryUrl, () => accounts.check()))
  ipcMain.handle(IPC.connectGmail, makeHandler(IPC.connectGmail, z.undefined(), entryUrl, () => accounts.connectGmail()))
  ipcMain.handle(
    IPC.connectOpenInbox,
    makeHandler(
      IPC.connectOpenInbox,
      z.strictObject({
        server: z.string().min(1).max(253),
        email: z.email().max(254),
        password: z.string().min(1).max(512),
        code: z.string().max(64).regex(/^[A-Za-z0-9-]*$/),
      }),
      entryUrl,
      (s) => accounts.connectOpenInbox(s),
    ),
  )
  ipcMain.handle(
    IPC.disconnectAccount,
    makeHandler(IPC.disconnectAccount, accountId, entryUrl, (id) => accounts.disconnect(id)),
  )

  ipcMain.handle(
    IPC.getInfo,
    makeHandler(IPC.getInfo, z.undefined(), entryUrl, (): AppInfo => ({
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron,
      schemaVersion: schemaVersion(db),
      fts5,
    })),
  )

  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
