# Harbor Mail in Rust

Decided by the owner on 2026-12-10: rewrite the whole app in Rust, with a better UI (skills `awwwards` and `jury`).

## Decisions
| Topic | Decision |
|---|---|
| Shell | Tauri 2 (stable). Tauri 3 is a pre-release. |
| UI | Leptos 0.8 (Rust compiled to WASM), plain CSS. No React, no JavaScript of our own. |
| Sign-ins | Users sign in again once. The Electron vault is not read and not changed. |
| Data | The Rust app uses `~/Library/Application Support/MailPilot-rust/`. Drafts are copied from the old database on first run (read only). It does not move into the old folder (owner, 2026-12-10). |
| GitHub | Branch `rust-rewrite`, started from `p4b-compose` (PR 9, not merged). |
| Review | No Codex (owner, 2026-11-16). Command-level checks in `docs/phases/RN.md`. |

The Rust app is the daily app since 2026-12-10; the Electron app stays as a fallback. Rules in `CLAUDE.md` (security, provider is
the source of truth, no "sent" before the provider confirms) apply unchanged.

## Layout
```
rust/
  core/     portable: provider contract, Gmail, OpenInbox, OAuth, compose/MIME, UI/app shared types. No tauri, fs or SQLite.
  desktop/  Tauri app: SQLite, Keychain, accounts, sync, outbox, attachments, commands.
  ui/       Leptos app (built by Trunk).
```
The JSON fixtures in `tests/fixtures/` are shared by both implementations until cutover.

## Stages
| Stage | Content | Accept |
|---|---|---|
| R1 Core | `core/` with fakes of Gmail and OpenInbox | the provider contract suite and the compose/header-injection tests pass in Rust |
| R2 Shell | Tauri + Leptos skeleton, CSP, capabilities, packaged `.app` | the app starts, opens the database, one typed command works |
| R3 Services | schema (same tables as v4), Keychain, sign-in, sync, actions, outbox, attachments, sanitizer, message scheme | the Vitest service tests exist in Rust and pass; the XSS corpus passes |
| R4 UI | the new design (`rust/DESIGN.md`) | all screens and states; keyboard and reduced motion work |
| R5 Parity and quality | `jury` rounds, owner test on real accounts, cutover | jury fix list done; owner accepts |

## Status
R1 to R4 are built on branch `rust-rewrite` (checks in `docs/phases/R1.md` to `R4.md`). The owner test of R4 passed (2026-12-10). R5 is done (`docs/phases/R5.md`): the Rust app is installed in Applications as the daily app. P6 (hardening, search) is built on `p6-hardening`; the owner test is open (`docs/phases/P6.md`).

## Known differences from Electron
- Tauri on macOS renders with WebKit, not Chromium. The liquid-glass refraction filter does not work there; blur and
  native vibrancy do. The sidebar vibrancy uses Tauri's `macos-private-api`, so the Mac App Store is not possible.
- Disconnect does not revoke Google access (both apps use one Google client).
- `tauri-driver` does not drive macOS, so the 35 Playwright `_electron` tests are replaced by Rust tests of the services
  and commands, plus browser tests of the UI against a fake backend.
