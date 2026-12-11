# Harbor Mail in Rust

Decided by the owner on 2026-12-10: rewrite the whole app in Rust, with a better UI (skills `awwwards` and `jury`).

## Decisions
| Topic | Decision |
|---|---|
| Shell | Tauri 2 (stable). Tauri 3 is a pre-release. |
| UI | Leptos 0.8 (Rust compiled to WASM), plain CSS. No React, no JavaScript of our own. |
| Sign-ins | Users sign in again once. The Electron vault is not read and not changed. |
| Data | The Rust app uses `~/Library/Application Support/MailPilot-rust/`. Drafts are copied from the old database on first run (read only). It does not move into the old folder (owner, 2026-12-10). |
| GitHub | R1 to R5 (PR 10) and P6 (PR 11) are merged into `main`, after P4b (PR 9), on 2026-12-11. |
| Review | No Codex (owner, 2026-11-16). Command-level checks in `docs/phases/RN.md`. |

The Rust app is the daily app since 2026-12-10; the Electron app was removed from the repository on 2026-12-11 (a built copy stays on the owner's Mac). Rules in `CLAUDE.md` (security, provider is
the source of truth, no "sent" before the provider confirms) apply unchanged.

## Layout
```
rust/
  core/     portable: provider contract, Gmail, OpenInbox, OAuth, compose/MIME, UI/app shared types. No tauri, fs or SQLite.
  desktop/  Tauri app: SQLite, Keychain, accounts, sync, outbox, attachments, commands.
  ui/       Leptos app (built by Trunk).
```
The JSON fixtures in `tests/fixtures/` are shared by both implementations while both exist.

## Stages
| Stage | Content | Accept |
|---|---|---|
| R1 Core | `core/` with fakes of Gmail and OpenInbox | the provider contract suite and the compose/header-injection tests pass in Rust |
| R2 Shell | Tauri + Leptos skeleton, CSP, capabilities, packaged `.app` | the app starts, opens the database, one typed command works |
| R3 Services | schema (same tables as v4), Keychain, sign-in, sync, actions, outbox, attachments, sanitizer, message scheme | the Vitest service tests exist in Rust and pass; the XSS corpus passes |
| R4 UI | the new design (`rust/DESIGN.md`) | all screens and states; keyboard and reduced motion work |
| R5 Parity and quality | `jury` rounds, owner test on real accounts, cutover | jury fix list done; owner accepts |

## Status
R1 to R5 and P6 are done and merged into `main` (checks in `docs/phases/R1.md` to `R5.md` and `P6.md`). The Rust app is
installed in Applications as the daily app. Next: P7 (release), which needs the Apple Developer Program.

## Known differences from Electron
- Tauri on macOS renders with WebKit, not Chromium. The liquid-glass refraction filter does not work there; blur and
  native vibrancy do. The sidebar vibrancy uses Tauri's `macos-private-api`, so the Mac App Store is not possible.
- Disconnect does not revoke Google access (both apps use one Google client).
- `tauri-driver` does not drive macOS, so the 35 Playwright `_electron` tests are replaced by Rust tests of the services
  and commands, plus browser tests of the UI against a fake backend.

## Security fixes (2026-12-11, owner's order after two audits)
- Replies go to the real address; names with commas or quotes stay one person.
- Each message of an OpenInbox thread is cleaned on its own, in a box; the latest writer is the sender.
- Saved attachments carry the macOS quarantine mark; names lose text-direction characters; at most 100 are listed.
- Limits: 2 MB of a body, 80 MB for one answer, 5 minutes for one account's sync, 5 seconds to clean one body.
- An unconfirmed message stays unconfirmed; a message that could not be saved is not sent; sent words are removed.
- A late token refresh cannot restore a removed sign-in; the sign-in link opens through macOS, not a command line.
- Not changed: **Disconnect** still does not end Google access (owner's decision, R4). Revisit when the old build goes.
