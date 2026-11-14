import { app, BrowserWindow, ipcMain, protocol, safeStorage, session, shell } from 'electron'
import { join } from 'node:path'
import { z } from 'zod'
import { GOOGLE_ENDPOINTS, type Fetch } from '../core/google/oauth'
import { IPC, MESSAGE_SCHEME, type AppInfo } from '../shared/api'
import { AccountService } from './accounts'
import { MailService } from './mail'
import { getMessage, listLabels, listMessages } from './mail-store'
import { makeMessageHandler } from './message-protocol'
import { hasFts5, openDatabase, schemaVersion } from './storage/db'
import { isAppUrl, isSafeExternalUrl, makeHandler, secureWebPreferences } from './security'
import { Vault } from './vault'

// Test hook: lets e2e runs use a throwaway profile instead of the real one.
if (process.env.MAILPILOT_USER_DATA) app.setPath('userData', process.env.MAILPILOT_USER_DATA)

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
    title: 'MailPilot',
    webPreferences: secureWebPreferences(join(__dirname, '../preload/index.js')),
  })
  win.once('ready-to-show', () => win.show())
  void win.loadURL(entryUrl())
}

void app.whenReady().then(() => {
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
  })
  const mail = new MailService(db, accounts, fetchWithTimeout)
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
    makeHandler(IPC.listMessages, z.object({ accountId, labelId: z.string().min(1).max(256) }), entryUrl, (p) =>
      listMessages(db, p.accountId, p.labelId),
    ),
  )
  ipcMain.handle(
    IPC.openMessage,
    makeHandler(IPC.openMessage, messageRef, entryUrl, (p) => mail.openMessage(p.accountId, p.messageId)),
  )
  ipcMain.handle(IPC.listAccounts, makeHandler(IPC.listAccounts, z.undefined(), entryUrl, () => accounts.list()))
  ipcMain.handle(IPC.checkAccounts, makeHandler(IPC.checkAccounts, z.undefined(), entryUrl, () => accounts.check()))
  ipcMain.handle(IPC.connectGmail, makeHandler(IPC.connectGmail, z.undefined(), entryUrl, () => accounts.connectGmail()))
  ipcMain.handle(
    IPC.connectImap,
    makeHandler(
      IPC.connectImap,
      z.strictObject({
        email: z.email().max(254),
        // A DNS name or IPv4 address; never a URL, so no scheme can be smuggled in.
        host: z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i),
        port: z.int().min(1).max(65535),
        username: z.string().max(254),
        password: z.string().min(1).max(256),
      }),
      entryUrl,
      (p) => accounts.connectImap(p),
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
