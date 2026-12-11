import { defineConfig } from '@playwright/test'

// The screens with invented data (the `mock` feature of ui/), in a browser. `cargo` and `trunk` must be on PATH.
// From the repository root: pnpm test:rust-ui
export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  reporter: [['list']],
  // The installed Google Chrome, with an empty profile: nothing to download. (The packaged app uses WebKit.)
  use: { channel: 'chrome', baseURL: 'http://127.0.0.1:1421', viewport: { width: 1280, height: 800 } },
  webServer: {
    command: 'trunk serve index-mock.html --dist dist-mock --port 1421 --no-autoreload',
    url: 'http://127.0.0.1:1421',
    timeout: 300_000,
  },
})
