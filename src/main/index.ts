import { app, BrowserWindow, ipcMain, safeStorage, session, shell } from 'electron'
import { join } from 'node:path'
import { z } from 'zod'
import { GOOGLE_ENDPOINTS, type Fetch } from '../core/google/oauth'
import { IPC, type AppInfo } from '../shared/api'
import { AccountService } from './accounts'
import { hasFts5, openDatabase, schemaVersion } from './storage/db'
import { isAppUrl, isSafeExternalUrl, makeHandler, secureWebPreferences } from './security'
import { Vault } from './vault'

// Test hook: lets e2e runs use a throwaway profile instead of the real one.
if (process.env.MAILPILOT_USER_DATA) app.setPath('userData', process.env.MAILPILOT_USER_DATA)

const entryUrl = (): string =>
  process.env.ELECTRON_RENDERER_URL
    ? new URL('/index.html', process.env.ELECTRON_RENDERER_URL).href
    : new URL(`file://${join(__dirname, '../renderer/index.html')}`).href

// Global guards for every webContents, including any we did not create.
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault())
  contents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url, entryUrl())) e.preventDefault()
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

  const accounts = new AccountService({
    db,
    vault: new Vault(join(app.getPath('userData'), 'vault'), {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    }),
    // Bounded so an offline check or a stalled endpoint cannot hang the UI.
    fetch: ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })) as Fetch,
    endpoints: GOOGLE_ENDPOINTS,
    clientId: import.meta.env.MAILPILOT_GOOGLE_CLIENT_ID,
    clientSecret: import.meta.env.MAILPILOT_GOOGLE_CLIENT_SECRET,
    openBrowser: (url) => shell.openExternal(url),
  })
  const accountId = z.uuid()
  ipcMain.handle(IPC.listAccounts, makeHandler(IPC.listAccounts, z.undefined(), entryUrl, () => accounts.list()))
  ipcMain.handle(IPC.checkAccounts, makeHandler(IPC.checkAccounts, z.undefined(), entryUrl, () => accounts.check()))
  ipcMain.handle(IPC.connectGmail, makeHandler(IPC.connectGmail, z.undefined(), entryUrl, () => accounts.connectGmail()))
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
