// Lints the screen tests of the Rust app (the only JavaScript and TypeScript here).
import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  // out/ and release/ are local builds of the removed Electron app.
  { ignores: ['out/', 'release/', 'node_modules/', 'playwright-report/', 'test-results/', 'chatgpt/', 'rust/target/', 'rust/ui/dist/', 'rust/ui/dist-mock/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
)
