// Sandboxed preload: only fixed, named calls. No channel names or ipcRenderer leak to the page.
import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type MailpilotApi } from '../shared/api'

const api: MailpilotApi = {
  getInfo: () => ipcRenderer.invoke(IPC.getInfo),
}

contextBridge.exposeInMainWorld('mailpilot', api)
