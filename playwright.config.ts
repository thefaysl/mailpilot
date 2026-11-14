import { defineConfig } from '@playwright/test'

// Runs against the packaged .app built by `pnpm package:mac`, not the dev server.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  workers: 1,
  reporter: [['list']],
})
