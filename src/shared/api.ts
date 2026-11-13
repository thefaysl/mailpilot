// Contract between preload and renderer. Types only: no runtime code crosses this file.

export const IPC = {
  getInfo: 'app:getInfo',
} as const

export interface AppInfo {
  appVersion: string
  electronVersion: string
  schemaVersion: number
  fts5: boolean
}

export interface MailpilotApi {
  getInfo(): Promise<AppInfo>
}
