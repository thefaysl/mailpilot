# System Architecture

## Decision
Local-first Electron desktop application. No MailPilot cloud backend is required in Phase 1. Sync runs while the app is running. Provider servers remain authoritative; SQLite is a cache.

## Components
- Electron main: lifecycle, IPC, OAuth callbacks, provider operations, sync, SQLite, credentials.
- Preload: narrow typed API.
- Renderer: React UI only.
- Application services: accounts, messages, folders, search, compose, sync orchestration.
- Provider adapters: Gmail, Microsoft Graph, IMAP/SMTP.
- Persistence: SQLite, migrations, repositories, FTS index.
- Credential vault: Keychain-backed secret storage; SQLite contains opaque references only.

## Suggested structure
```text
mailpilot/
  CLAUDE.md
  electron/main/{ipc,security,storage,providers,sync}/
  electron/preload/
  src/{app,components,features,services,stores,types,styles}/
  database/migrations/
  tests/{unit,integration,fixtures}/
  docs/
```

## Boundaries
Privileged operations run in main/isolated utility process: OAuth, provider SDKs, IMAP/SMTP, SQLite, vault, attachment writes and sync. Renderer uses typed IPC only. No arbitrary channel/payload bridge.

## Provider contract
Define normalized account/message/folder/thread types and explicit capability flags. Common operations may include connect, refresh auth, list folders, sync, get message, search, send and apply action. Split interfaces where providers differ; do not require unsupported operations.

## Sync
- Bounded initial import with user choice: 30 days, 90 days, 1 year, all available where supported.
- Gmail: history IDs; recover invalid/expired history via controlled resync.
- Microsoft: Graph delta links; treat links as opaque and recover expired state.
- IMAP: UIDVALIDITY + UID; never use sequence numbers as stable IDs.
- Persist cursor per account/resource; apply message and cursor updates transactionally.
- Idempotency, pagination, rate-limit handling, exponential backoff+jitter, bounded concurrency, periodic reconciliation.
- IMAP IDLE with reconnect and polling fallback.
- Show last sync/status. App-closed sync is not available in this local-first phase.

## Data flow
Provider → adapter → normalized model → repository/SQLite → renderer.
User action → typed IPC → application service → adapter → provider confirmation → local reconciliation → UI.

## Portability
Isolate credential vault, notifications, OAuth callback, file paths and packaging. Add Windows Credential Manager/Linux Secret Service later. Do not claim cross-platform support until tested.
