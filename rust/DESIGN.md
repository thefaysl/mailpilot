# Harbor Mail UI — design

Method: the `awwwards` skill's concept and system steps, bounded by the project rules (desktop-native, dense,
three panes, source and From account always clear). Scored with `jury`.

## Concept card
- **Idea:** mail from many accounts as one timetable, where nothing is shown as done before the server says so.
- **Anchor (a fact of this app):** several accounts in one list, and every change and send waits for the provider.
- **Signature:** the *passage line*: This Mac → Gmail → Done. The last part fills only on the server's answer.
- **Emotion:** calm and certain.
- **Motion verb:** *arrive along a line*: items move a short way and stop softly (200 ms, ease-out). Still at rest,
  by decision. No loader, no page transitions, no decorative motion.
- **Screenshot frame:** the day-grouped list with its time column beside an open message with a serif subject.

## System
- **Colour:** brand tokens (`brand/tokens`): ground, surface, panel, border, three inks, one accent (8 presets),
  danger, warning, success. Account colours 1–10 appear only as flag stripes and dots, always with the address.
- **Type:** Inter for the interface (13 px base, tabular figures for times and counts). The macOS serif
  (`ui-serif`, New York) for the message subject and day headings: one contrasting voice, no extra download.
- **Grid:** sidebar 232 px, list 392 px, reader flexible; 4 px steps; toolbar height 52 px (44 compact).
- **Shape:** 8 px controls, 12 px sheets; hairlines instead of boxes.

## Layout
```
┌──────────────┬──────────────────────────────┬──────────────────────────────────┐
│ New message  │ All inboxes          Sync    │ Reply ↩ ↪ │ Archive Trash ✉ ☆    │
│              │ All · Unread · Starred       ├──────────────────────────────────┤
│ All inboxes 4│ Today                        │ Subject in serif, large          │
│ ▍alex      1 │ 14:31 ▍Sender                │ From ▍to account · date          │
│ ▍work      2 │       ▍Subject               │                                  │
│ ▍me          │       ▍preview     account   │ body                             │
│              │ Yesterday                    │                                  │
│ Accounts ⌘K  │ …                            │                                  │
└──────────────┴──────────────────────────────┴──────────────────────────────────┘
```

## Rules from the design audit (2026-12-11, `docs/phases/UI1.md`)
- An account keeps its colour whatever the accent: it is how the account is recognised.
- The message keeps most of the reading pane. A long header scrolls; files stand below it, two shown until asked.
- Mail without colours or tables follows the dark theme; a sender's design stays on white.
- An empty state claims only what is known, and offers the next step.

## Backgrounds (2026-12-11)
- Twelve tints for light and grey dark; black dark has no tint and a solid sidebar. Gradients (nine choices) lie behind
  the sidebar only, black dark too; a gradient gives the sidebar's faint text the stronger ink.
- Every combination with every accent keeps small text at 4.5 : 1 (screen test).

## Genericness test
Three panes with coloured avatar circles is the common answer. Changed: no avatar circles; a time column and day
headings give the list its structure; the account is a flag stripe plus its name; the pending state is drawn as a
passage, not a spinner.

## Parity list (from the Electron app; all must exist before R4 is done)
Light/dark/system · 14 accents · glass on/off · density · ⌘K palette · keys J K E # S U C R A F ? ⌘\ ⌘Enter ·
Accounts, Appearance, Shortcuts, Drafts sheets · compose with not-sent and not-confirmed states · unread counts ·
folded sync banner · toasts only after confirmation · attachments · toolbar labels that drop when narrow.

## Not the same as before
Liquid-glass refraction does not render in WebKit: blur and macOS vibrancy only.
