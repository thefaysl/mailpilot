# P3c — UI kit and brand

Branch: `p3c-ui-kit`. Scope per `docs/PLAN.md`: apply the brand kit (`brand/`) and the UI kit before P4b, so compose is
built once on the final design. The owner approved a clickable prototype (`prototype/`, fake data, `pnpm prototype`)
on 2026-11-16 ("Prototype as is"); this stage moves that design into the app. No provider, IPC or database change.

## What changed
- **Brand**: Dock icon (`build/icon.icns`, from `brand/icon/`), Inter (bundled), `--hm-*` tokens with light/dark
  (`brand/tokens/`), mapped to Tailwind (`bg-surface`, `text-text-muted`, `bg-account-N`…).
- **Layout**: sidebar (mailboxes, account colour dots, labels, a sign-in-expired mark; collapses with ⌘\), message list
  (glass header with title, Sync and filters; avatar rows; one banner for sync problems with **Reconnect…**), reader
  (glass toolbar with labelled buttons Archive/Restore, Trash, Mark read/unread, Star; account chip). Empty states for
  no account, no message, filters that match nothing.
- **macOS window**: hidden title bar with the traffic lights on the sidebar, native sidebar vibrancy, drag regions on
  the toolbars (`src/main/index.ts`).
- **Appearance** (sidebar → Appearance, or ⌘K): theme System/Light/Dark, 8 accent colours (each ≥ 5.1:1 contrast in both
  themes), liquid glass On/Off, density Comfortable/Compact. Saved in the renderer's `localStorage` (display preferences
  only), validated on read, applied before first paint (`src/renderer/src/appearance.ts`). Glass also turns off with
  macOS "Reduce transparency".
- **Accounts** moved from the sidebar into a sheet (sidebar → Accounts, ⌘K, or a banner's Reconnect…). App now loads the
  account list; the sheet reports changes back.
- **⌘K palette**: go to an inbox or account, sync, accounts, actions on the open message, appearance, shortcuts.
- **Keyboard**: J/K (or ↓/↑) next/previous, E archive, # trash, S star, U read/unread, ? shortcuts, ⌘\ sidebar.
  Ignored while typing or while a sheet or the palette is open; message actions are ignored while one is waiting.
- **Toasts** after the provider confirmed an action ("Archived"…); nothing is shown as done before that (P4a rule kept).

## Third-party code (21st.dev), vetted
- `ui/liquid-glass.tsx`, adapted from "Apple Liquid Glass" by manfromexistence: signed-distance displacement map drawn
  to a canvas, used as an SVG `feDisplacementMap` backdrop filter (Chromium only; elsewhere the plain blur).
- `ui/command-palette.tsx`, adapted from vovalopuh13's command palette: amber replaced by the accent, controlled
  open state, demo removed.
- Checked: no network, `eval`, `innerHTML` or injected `<style>`; styles are set through React (CSSOM), allowed by the
  unchanged CSP (`style-src 'self'`); the displacement map is a `data:` image (`img-src 'self' data:`). `sonner` was tried
  and dropped because it injects a `<style>` tag the CSP blocks.
- New dev dependencies (bundled into the renderer): `lucide-react`, `framer-motion`, `clsx`, `tailwind-merge`.

## Left for later (deliberately)
- Search field: P6 (FTS across accounts). Compose / New message: P4b. Unread counts in the sidebar: need a new IPC call,
  not in this stage. Message bodies keep a white background in dark mode (email HTML is written for white).

## Acceptance checks

| # | Criterion | Command | Expected |
|---|---|---|---|
| 1 | Lint, types (app, e2e, prototype), unit tests, build | `pnpm verify` | exit 0, `Tests 241 passed (241)` |
| 2 | Saved appearance is validated: unknown values (e.g. `red; background:url(x)`) and unavailable storage fall back to defaults | `pnpm test` | `appearance.test.ts` (3 passed) |
| 3 | Packaged app: CSP unchanged, renderer has no Node, API is exactly the 11 named calls; every earlier P2–P4a check passes on the new layout (reader, sandboxed body, actions wait for the provider, unified inbox, filters, sync problems, disconnect closes the reader) | `pnpm verify:packaged` | `26 passed` |
| 4 | No accounts → the list offers **Connect an account**, which opens the Accounts sheet with **Connect Gmail**; Escape closes it | `pnpm verify:packaged` | `packaged.spec.ts › with no accounts…` |
| 5 | Accounts sheet shows sign-in-expired accounts and Disconnect works from it | `pnpm verify:packaged` | `reading.spec.ts`, `unified.spec.ts` |
| 6 | Prototype still builds under the app CSP | `pnpm prototype:build` | exit 0 |

## Results recorded on the owner's Mac (2026-11-16, macOS 27.2 arm64)
- `pnpm verify` → exit 0, `Tests 241 passed`.
- `pnpm verify:packaged` → `26 passed`.
- Visual check: packaged app with a seeded fake profile (three example.com accounts), captured with `screencapture`:
  light, dark + violet accent, ⌘K palette, Appearance and Accounts sheets, collapsed sidebar. Traffic lights sit in the
  sidebar strip; vibrancy shows behind the sidebar.

## Review
Codex (2026-11-16): round 1 REVISE, 3 warnings, all fixed: the 5-minute sync timer reloaded the view shown when it was
set (now calls the latest sync through a ref); sheets now keep Tab inside; a failed list load shows "Could not load
messages." instead of an unhandled rejection. Round 2 APPROVED; its suggestion (Framer Motion ignored Reduce motion) is
applied with `MotionConfig reducedMotion="user"`.

## Owner check
Open the packaged app (`pnpm package:mac`, then `release/mac-arm64/Harbor Mail.app`) on your real profile: try
Appearance (theme, accent, glass, density), ⌘K, J/K/E/S/U, collapse the sidebar, and the Accounts sheet.
