import js from '@eslint/js'
import tseslint from 'typescript-eslint'

const NODE_AND_ELECTRON = [
  { name: 'electron', message: 'Privileged API: only allowed in src/main and src/preload.' },
  ...['fs', 'path', 'os', 'child_process', 'crypto', 'net', 'tls', 'http', 'https', 'url', 'buffer', 'stream'].map(
    (name) => ({ name, message: 'Use the node: prefix only in src/main.' }),
  ),
]
const NODE_PATTERN = { group: ['node:*'], message: 'Node APIs are only allowed in src/main.' }

export default tseslint.config(
  { ignores: ['out/', 'release/', 'node_modules/', 'playwright-report/', 'test-results/', 'prototype/dist/', 'chatgpt/', 'rust/target/', 'rust/ui/dist/', 'rust/ui/dist-mock/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Renderer is untrusted: no Node or Electron, ever.
    files: ['src/renderer/**/*.{ts,tsx}'],
    rules: { 'no-restricted-imports': ['error', { paths: NODE_AND_ELECTRON, patterns: [NODE_PATTERN] }] },
  },
  {
    // Portable core (future mobile): no Node, no Electron, no DOM globals.
    files: ['src/core/**/*.ts', 'src/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: NODE_AND_ELECTRON, patterns: [NODE_PATTERN] }],
      'no-restricted-globals': ['error', 'window', 'document', 'localStorage', 'process', 'require', 'Buffer'],
    },
  },
  {
    // Owner-run Node/Electron scripts.
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: Object.fromEntries(['Buffer', 'console', 'fetch', 'process', 'URL', 'URLSearchParams'].map((g) => [g, 'readonly'])),
    },
  },
)
