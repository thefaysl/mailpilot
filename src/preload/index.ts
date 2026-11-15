// Sandboxed preload: only fixed, named calls. No channel names or ipcRenderer leak to the page.
import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type MailpilotApi, type MessageAction, type MessageQuery, type OpenInboxSettings } from '../shared/api'

const api: MailpilotApi = {
  getInfo: () => ipcRenderer.invoke(IPC.getInfo),
  listAccounts: () => ipcRenderer.invoke(IPC.listAccounts),
  checkAccounts: () => ipcRenderer.invoke(IPC.checkAccounts),
  connectGmail: () => ipcRenderer.invoke(IPC.connectGmail),
  connectOpenInbox: (s: OpenInboxSettings) =>
    ipcRenderer.invoke(IPC.connectOpenInbox, { server: String(s.server), email: String(s.email), password: String(s.password), code: String(s.code) }),
  // Only a string crosses; main validates it as a UUID.
  disconnectAccount: (id: string) => ipcRenderer.invoke(IPC.disconnectAccount, String(id)),
  syncMail: () => ipcRenderer.invoke(IPC.syncMail),
  listLabels: (accountId: string) => ipcRenderer.invoke(IPC.listLabels, String(accountId)),
  listMessages: (q: MessageQuery) =>
    ipcRenderer.invoke(IPC.listMessages, {
      accountId: q.accountId === null ? null : String(q.accountId),
      labelId: String(q.labelId),
      unreadOnly: Boolean(q.unreadOnly),
      starredOnly: Boolean(q.starredOnly),
    }),
  openMessage: (accountId: string, messageId: string) =>
    ipcRenderer.invoke(IPC.openMessage, { accountId: String(accountId), messageId: String(messageId) }),
  messageAction: (accountId: string, messageId: string, action: MessageAction) =>
    ipcRenderer.invoke(IPC.messageAction, { accountId: String(accountId), messageId: String(messageId), action: String(action) }),
}

contextBridge.exposeInMainWorld('mailpilot', api)
