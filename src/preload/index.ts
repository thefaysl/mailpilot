// Sandboxed preload: only fixed, named calls. No channel names or ipcRenderer leak to the page.
import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type ImapSettings, type MailpilotApi } from '../shared/api'

const api: MailpilotApi = {
  getInfo: () => ipcRenderer.invoke(IPC.getInfo),
  listAccounts: () => ipcRenderer.invoke(IPC.listAccounts),
  checkAccounts: () => ipcRenderer.invoke(IPC.checkAccounts),
  connectGmail: () => ipcRenderer.invoke(IPC.connectGmail),
  connectImap: (s: ImapSettings) =>
    ipcRenderer.invoke(IPC.connectImap, {
      email: String(s.email),
      host: String(s.host),
      port: Number(s.port),
      username: String(s.username),
      password: String(s.password),
    }),
  // Only a string crosses; main validates it as a UUID.
  disconnectAccount: (id: string) => ipcRenderer.invoke(IPC.disconnectAccount, String(id)),
  syncMail: () => ipcRenderer.invoke(IPC.syncMail),
  listLabels: (accountId: string) => ipcRenderer.invoke(IPC.listLabels, String(accountId)),
  listMessages: (accountId: string, labelId: string) =>
    ipcRenderer.invoke(IPC.listMessages, { accountId: String(accountId), labelId: String(labelId) }),
  openMessage: (accountId: string, messageId: string) =>
    ipcRenderer.invoke(IPC.openMessage, { accountId: String(accountId), messageId: String(messageId) }),
}

contextBridge.exposeInMainWorld('mailpilot', api)
