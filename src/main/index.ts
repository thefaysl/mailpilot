import { app, BrowserWindow, ipcMain, session, shell } from 'electron'
import { join } from 'node:path'
import { z } from 'zod'
import { IPC, type AppInfo } from '../shared/api'
import { hasFts5, openDatabase, schemaVersion } from './storage/db'
import { isAppUrl, isSafeExternalUrl, makeHandler, secureWebPreferences } from './security'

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
