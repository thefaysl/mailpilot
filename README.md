# Harbor Mail

A local-first macOS mail client with one inbox for Gmail and domain mail (OpenInbox). Shown as **Harbor Mail**; the
internal name stays **MailPilot** (see `CLAUDE.md`). Plan and status: `docs/PLAN.md` and `docs/RUST.md`.

## Layout
- `rust/core`: providers, Google sign-in and outgoing mail. No Tauri, files or SQLite.
- `rust/desktop`: the app (Tauri 2), SQLite cache, Keychain.
- `rust/ui`: the screens (Leptos).
- `tests/fixtures`: recorded provider answers for the Rust tests.
- `brand`, `build`: icons and fonts.

## Commands
```bash
cd rust && cargo test
```
```bash
pnpm install && pnpm lint && pnpm test:rust-ui
```
```bash
cd rust/desktop && cargo tauri build
```
A build needs `MAILPILOT_GOOGLE_CLIENT_ID` and `MAILPILOT_GOOGLE_CLIENT_SECRET` in `.env.local` for Gmail sign-in.

## Licence
MIT: see `LICENSE`. Third-party software and fonts keep their own licences (`brand/fonts/OFL-Inter.txt`; the list of packages is in the release files).
