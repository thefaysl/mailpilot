// Sandboxed preload: only fixed, named calls. No channel names or ipcRenderer leak to the page.
import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type MailpilotApi } from '../shared/api'

const api: MailpilotApi = {
  getInfo: () => ipcRenderer.invoke(IPC.getInfo),
  listAccounts: () => ipcRenderer.invoke(IPC.listAccounts),
  checkAccounts: () => ipcRenderer.invoke(IPC.checkAccounts),
  connectGmail: () => ipcRenderer.invoke(IPC.connectGmail),
  // Only a string crosses; main validates it as a UUID.
  disconnectAccount: (id: string) => ipcRenderer.invoke(IPC.disconnectAccount, String(id)),
}

contextBridge.exposeInMainWorld('mailpilot', api)
