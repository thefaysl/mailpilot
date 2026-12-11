# UI1 — Design audit before release (passed the owner test, 2026-12-11)

Branch `ui-audit`. Asked for by the owner before P7: audit the design and fix it, with the `jury`, `awwwards` and
`ui-ux-pro-max` skills.

## Method
The release build of the screens with invented mail, every state captured at 1280×800 and 900×560, light and dark. A
`heavy` test case gives the shape of a real mailbox (long senders and subjects, large counts, many folders, many files,
a 640 px newsletter). Three blind critics, each new and without the earlier reports. Estimates, not from Awwwards.

| | Design | Usability | Creativity | Content | Overall |
|---|---|---|---|---|---|
| Before | 6.5 | 6 | 6.5 | 6.5 | **6.35** |
| After the first fixes | 7 | 7 | 7 | 7 | **7.0** |
| After the second fixes | 7 | 7 | 7 | 7 | **7.0** |

Accessibility 8 and Animations 6 in the third report. The third report's fixes were not scored again. The `ui-ux-pro-max` design-system search proposed a marketing
page layout, which does not fit a mail app; its interaction and accessibility rules were used.

## Fixed
- **Wide mail** fits a narrow reader (tables are limited to the pane).
- **Long headers** keep to their share; the subject is 3 or 4 lines, many recipients fold, the sender's address has its
  own line, and the files stand below the header (two show, the rest on request).
- **Mail without colours or tables** follows the dark theme. A sender's design stays on white.
- **Account colours** no longer change with the accent colour.
- **First run** is one welcome screen. Empty, loading, search and offline states say only what is known, and offer the
  next step.
- **Sheets:** domain sign-in fits the smallest window, no server is filled in, the cache rebuild is set apart, a
  question hides the sheet below it, a destructive button looks it, compose has one way out (the X or Esc).
- **Esc** closes a sheet after the pressed button disabled itself.
- **Sidebar:** the utilities are one row of icons; folders get the height; the narrow sidebar shows initials and counts.
- Smaller: waiting rows say so in full contrast, placeholders and loading shapes are readable, compact density drops
  the preview line, the command box has its own icon.

## Fixed after the third report
- The sidebar has one scroll area; folders sit inside their account.
- In a short window each file has its own row, with size and button; names keep their first letters.
- The J and K hint shows only when there are rows.
- An account that the banner or a search names as failed has the warning mark in the sidebar.
- The waiting row says "Waiting…"; one main button in Accounts when a sign-in needs repair; toolbar aligned.

## Not done (from the third report, "weak")
- Writing a reply inside the reading pane, so the message stays in view. A larger change; ask the owner.
- Loading shapes that match a real row. A different chevron for folded recipients. One empty message in an empty folder.
- A designed message in dark theme still fills the pane with its white ground.

## Kept on purpose
- Italic serif day headings (the design's signature, `rust/DESIGN.md`).
- Accent colours that look like an account colour: a fixed account colour matters more.
- Icon-only toolbar buttons in a narrow window (each has a tooltip).
- Shortened addresses in the narrow sidebar (full address on hover).

## Checks
| Command | Result |
|---|---|
| `cargo fmt --all --check`, `cargo clippy --all-targets -- -D warnings`, `pnpm lint` | clean |
| `cargo test` | 113 passed, 1 ignored |
| `pnpm test:rust-ui` | 41 passed |
| `cargo tauri build` | `Harbor Mail.app` built |

The screens were checked in Chrome with invented mail. The owner then installed the build in `/Applications`, used it
with real mail and reported "They look right". The report does not name the steps.

## Backgrounds and dark mode (owner, 2026-12-11; accepted)
The owner asked for a darker dark mode and background features, and chose from a question: both dark shades, colour
presets, gradients and a glass slider.

- **Dark mode shade:** Black (default; true black, solid sidebar) or Grey (neutral, without the blue-green tone).
- **Background:** Neutral, Paper, Sand, Slate, Sage, Plum, for light and grey dark.
- **Gradient** behind the sidebar: none, Dawn, Ocean, Forest, Dusk.
- **Glass:** a slider, 0 to 80 % of the desktop showing through, in place of on and off.
- Mail without a design now sits on the pane's own colour in light too.

Checks: a screen test measures text contrast for every background, shade, accent and gradient (4.5 : 1 or better; it
found Sand and Plum too weak, so the small text is darker now). `cargo test` 113 passed, `pnpm test:rust-ui` 44 passed.

The owner then asked for more colours: six more accents (14), six more backgrounds (12) and four more gradients (9).
The screen test now also reads the faint text of the sidebar over each gradient; it was below 4.5 : 1, so a gradient
gives it the stronger ink.
These screens were not scored by a critic.

Owner test (2026-12-11): the installed build with the new colours was accepted ("They look right").
