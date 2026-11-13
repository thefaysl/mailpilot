/// <reference types="vite/client" />
import type { MailpilotApi } from '../../shared/api'

declare global {
  interface Window {
    mailpilot: MailpilotApi
  }
}
