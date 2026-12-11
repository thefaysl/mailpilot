// Sandboxed preload: only fixed, named calls. No channel names or ipcRenderer leak to the page.
import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type DraftInput, type MailpilotApi, type MessageAction, type MessageQuery, type OpenInboxSettings, type ReplyMode } from '../shared/api'

const text = (v: unknown) => (v === null ? null : String(v))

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
  unreadCounts: () => ipcRenderer.invoke(IPC.unreadCounts),
  saveAttachment: (accountId: string, messageId: string, attachmentId: string) =>
    ipcRenderer.invoke(IPC.saveAttachment, { accountId: String(accountId), messageId: String(messageId), attachmentId: String(attachmentId) }),
  listOutbox: () => ipcRenderer.invoke(IPC.listOutbox),
  // Only plain strings cross; main validates lengths and ids.
  saveDraft: (d: DraftInput) =>
    ipcRenderer.invoke(IPC.saveDraft, {
      id: text(d.id),
      accountId: text(d.accountId),
      to: String(d.to),
      cc: String(d.cc),
      bcc: String(d.bcc),
      subject: String(d.subject),
      body: String(d.body),
      replyTo: text(d.replyTo),
    }),
  sendDraft: (id: string) => ipcRenderer.invoke(IPC.sendDraft, String(id)),
  deleteDraft: (id: string) => ipcRenderer.invoke(IPC.deleteDraft, String(id)),
  replyDraft: (accountId: string, messageId: string, mode: ReplyMode) =>
    ipcRenderer.invoke(IPC.replyDraft, { accountId: String(accountId), messageId: String(messageId), mode: String(mode) }),
}

contextBridge.exposeInMainWorld('mailpilot', api)
