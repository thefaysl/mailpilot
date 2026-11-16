// Clickable UI prototype (P3c): fake data only, never the real app or your mail. Run: pnpm prototype
// The production build carries the app's exact CSP, so anything the app would block also fails here.
import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { CSP } from '../src/main/security'

export default defineConfig({
  root: resolve(__dirname),
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'prototype-csp',
      transformIndexHtml: (html, ctx) =>
        html.replace('<!--CSP-->', ctx.server ? '' : `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
    },
  ],
  resolve: { alias: { '@': resolve(__dirname, 'src') } },
  build: { outDir: resolve(__dirname, 'dist'), emptyOutDir: true },
  server: { port: 5199, strictPort: true },
})
