// Build-time values injected by electron-vite from .env / .env.local (envPrefix in electron.vite.config.ts).
interface ImportMetaEnv {
  /** Public OAuth client ID of the Google "Desktop app" client. Not a secret. */
  readonly MAILPILOT_GOOGLE_CLIENT_ID?: string
  /** Its secret. Google requires it at the token endpoint and documents it as non-confidential for desktop apps. */
  readonly MAILPILOT_GOOGLE_CLIENT_SECRET?: string
}
interface ImportMeta {
  readonly env: ImportMetaEnv
}
