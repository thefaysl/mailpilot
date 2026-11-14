import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { CSP } from './src/main/security'

// Vite HMR needs inline scripts and a websocket; only the dev server gets this relaxed policy.
const DEV_CSP = CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
  .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
  .replace("connect-src 'self'", "connect-src 'self' ws://localhost:* http://localhost:*")

export default defineConfig({
  main: {
    // Only this prefix is baked into the main bundle at build time: the Desktop client ID and its secret,
    // both non-confidential for installed apps per Google. Never put other secrets under this prefix.
    envPrefix: 'MAILPILOT_GOOGLE_',
    build: { rollupOptions: { input: resolve('src/main/index.ts') } },
  },
  preload: {
    // Sandboxed preloads cannot require npm modules, so bundle everything.
    build: { externalizeDeps: false, rollupOptions: { input: resolve('src/preload/index.ts') } },
  },
  renderer: {
    root: 'src/renderer',
    build: { rollupOptions: { input: resolve('src/renderer/index.html') } },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'mailpilot-csp',
        transformIndexHtml: (html, ctx) => html.replace('%MAILPILOT_CSP%', ctx.server ? DEV_CSP : CSP),
      },
    ],
  },
})
