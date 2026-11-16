# Harbor Mail UI kit specification

This spec describes the static reference in `index.html`. Build the product components with semantic React elements and shadcn/ui primitives where useful; use Tailwind v4 names shown below. Include the theme mapping from `../tokens/harbor-theme.css` (in a product build) so `bg-surface`, `text-text-muted`, `border-border`, `bg-background`, `bg-panel`, `text-text-primary`, `text-text-secondary`, `text-accent`, `ring-focus-ring`, `text-danger`, `text-warning`, `text-info`, `text-success`, and `font-sans` resolve to the corresponding `--hm-*` values. The exact source values are in `../tokens/harbor.css`. The font is the local Inter Variable font declared there; never fetch it remotely.

## Global rules

- Typeface: `font-sans` = Inter, -apple-system, BlinkMacSystemFont, sans-serif. Weights used: 400 reading/body, 500 metadata and read senders, 600 headings/controls/unread sender and subject, 700 rare emphasis. Enable `font-variant-numeric: tabular-nums` for dates, counts, and file sizes.
- Color: only the `--hm-*` token palette. Tailwind classes map as: `bg-background`, `bg-surface`, `bg-panel`, `border-border`, `text-text-primary` (primary), `text-text-secondary`, `text-text-muted`, `bg-accent`/`text-accent`, `text-success`, `text-warning`, `text-danger`, `text-info`, `ring-focus-ring`. Do not hardcode UI colors. Account tokens are `--hm-account-1` through `--hm-account-10`; pair every hue with account text, initials, or number.
- Spacing: 4px base; use 4, 8, 12, 16, 20, 24, 32, 40, or 48px. Borders are 1px. Radii: 4px controls, 7px cards/menus, 10px grouped/window panels, 14px large surfaces.
- Focus: every interactive control gets `focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2`; ring must remain visibly distinct from the adjacent surface. Tab order follows visual reading order. Enter/Space activate buttons and toggles; native select/input keyboard behavior is retained. Minimum hit target is 24×24px; aim for 28–32px controls.
- Icons in production: Lucide outline, 16px (1.5px stroke) through 24px (1.75px stroke), rounded caps and joins. Use secondary text by default, accent for active, danger for destructive. No emoji, gradients, or decorative sparkle.

## App window

- Window: 1280×800 reference; three columns 240px sidebar, 380px message list, remaining 660px reader. Outer 1px `border-border`, 10px radius, `bg-background`; subtle light shadow `0 2px 8px rgb(23 43 54 / 8%), 0 1px 2px rgb(23 43 54 / 6%)`. Dark shadow `0 4px 16px rgb(0 0 0 / 24%), 0 1px 3px rgb(0 0 0 / 20%)`.
- Sidebar: `bg-surface`, 12–16px padding, right 1px border. Brand title 15/20px, 600; mailbox heading 11/16px, 600, muted uppercase; nav labels 13/18px, 500; selected nav uses `bg-panel`, primary text, 600. Nav hit height 32px, 8px horizontal padding, 4px radius. Account rows min-height 40px, 8px gap; provider 12px/16px 600, email 11px/16px muted. Expanded labels are 12px muted with 4px vertical rhythm. Buttons at bottom use 8px gaps.
- Account dot: 8px circle (9px in component palette, 6px in compact list badge), paired with full account label in the sidebar, message row, or badge. Use account token 1–10, same semantic account color in both themes.
- Message pane: fixed 380px, `bg-surface`, right 1px border. Pane title 15/22px 600. Header 52px high, 16px horizontal padding. Filter row 44px high with 6px gap and 12px side padding. Banner inset 8–10px. Message list scrolls independently.
- Message row: 80px minimum height, 9px 12px padding, 1px bottom `border-border`; sender 12/16px, read 500/secondary and unread 600/primary; subject 12/16px, read 500 and unread 600; account label 10/14px muted; snippet 11/15px muted, one-line ellipsis; date 11px muted. Selected row uses `bg-panel` and 3px inset `bg-accent` edge. Unread is conveyed by sender/subject weight and text color, not hue alone.
- Reader: flexible remainder, `bg-surface`. Toolbar 44px high, 16px horizontal padding, 4px gap; action buttons 28×28px; provider waiting state 11px muted. Content max width 760px, padding 24px 32px. Subject 20/26px 600. Metadata 12/18px, 5px row gap, labels 48px wide in muted 500. Body 13/21px 400, 16px paragraph spacing. Footer 11px muted with 10px/16px padding and top border. Email body uses a bounded `<iframe sandbox="">` with no scripts or same-origin permission; never inherit interactive app controls into message HTML.
- Theme: light is default `:root`; dark uses `.dark` on `<html>` or the dark showcase wrapper and the matching `--hm-*` variables. The optional inline script in `index.html` applies `.dark` to `<html>` only for `#dark`.

## Buttons and controls

- Primary: 32px min-height, 12px horizontal padding, 4px radius, `bg-accent text-accent-foreground`, 13/18px 600. Hover shifts to `focus-ring`/accent interaction color; disabled opacity 48% and no pointer action.
- Secondary: same size, `bg-surface text-text border border-border`; hover uses `bg-panel`.
- Quiet: same size, transparent background and `text-text-secondary`; hover uses `bg-panel`.
- Destructive: same size, `bg-danger` and surface foreground; hover retains danger with stronger emphasis. Confirm destructive actions in copy before mutation.
- Focused: 2px `ring-focus-ring` with 2px offset. Disabled controls retain readable labels, show disabled cursor, and cannot activate.
- Inputs: 32px height, full width, 8px horizontal padding, 1px `border-border`, 4px radius, `bg-surface text-text`, 13px/18px. Labels are 11px/16px, 500, `text-text-secondary`, with 4px gap. Placeholder uses `text-text-muted`. Invalid state uses `border-danger` plus adjacent explanatory text; never color alone.
- Select: native keyboard-accessible select; same 32px dimensions, 8px padding, 4px radius and token border/surface. Visible selected value uses primary text; helper label secondary.
- Toggle: 28px min-height, 9px horizontal padding, 1px token border, 4px radius, 11px/16px 500. Off is surface/secondary; pressed uses panel/primary and `aria-pressed="true"`. Toggling works with Space and Enter.
- Toolbar: 28×28px action buttons, 4px radius, 16px toolbar side inset, 4px gaps; icon 16px, secondary. Active star uses warning token; expose accessible names (“Archive”, “Trash”, “Mark unread”, “Star”). Waiting text reads “Waiting for Gmail…” in muted 11px and is not presented as provider success.

## Account badges and banners

- Badge: inline flex, 7px gap, 11px/16px secondary text. Dot 9×9px (sidebar/list may use 8px/6px compact). The component gallery uses Account 1–10 labels, each mapped in order to `--hm-account-1` … `--hm-account-10`; both hue and label are always present.
- Banner: min-height 40px, padding 8px 10px, 8px gap, 1px border, 7px radius, 12px/16px. Info: subtle token-tinted surface and `text-info`; warning: warning-tinted surface and `text-warning`; error: danger-tinted surface and `text-danger`. Use token-derived tints (e.g. `color-mix` with the semantic token and surface) and semantic border. Banner content must include plain-language state and next step; actions inherit semantic color and have a 24px minimum hit target.

## Forms and connection flows

- OpenInbox account form fields are ordered Server, Email, Password. Server and email are 32px controls with 12px vertical form rhythm; password uses a password input. Continue button is primary. Supporting text 12px/18px muted: “Credentials stay on this Mac.”
- 2FA is a separate step with heading “Two-factor verification,” helper 12px/18px, numeric code field 32px, and primary “Verify account” action. Preserve keyboard focus in the code field and provide accessible label.
- Gmail connect state uses a 16px token spinner and 12px gap, title 13px/20px 600, supporting text 12px muted. Copy exactly: “Finish signing in in your browser…” and “Return here after the provider confirms access.” Do not imply completion before provider confirmation.

## States

- Loading: 16px spinner with 2px border, surface/border and accent top edge; 12–13px status text “Checking for new mail…”. Respect reduced motion; static spinner indicator remains understandable with text.
- Empty inbox: 18/24px 600 heading “You’re all caught up.” and 12–13px body “You’re all caught up. New mail from your connected accounts will appear here.”
- First run: heading “Welcome to Harbor Mail.” and body “Connect an account to bring its inbox here. Your mail stays on this Mac.” Primary action “Connect an account.” Keep local-first claim explicit.
- Offline banner: info treatment, exact text “Offline. Showing saved mail.”
- Expired sign-in: warning treatment, “Sign-in expired for {account}. Reconnect to check for new mail.” Provide 24px minimum Reconnect action.
- Provider error: error treatment with specific provider and next step, e.g. “Gmail could not sync. Check your connection and try again.”
- Unconfirmed action: error treatment; exact example “Archive not confirmed. Check your connection, then try again.” Never state success until confirmed by provider.

## Compose window · later stage

- Compose surface: max-width 840px, `bg-surface`, 1px border, 7px radius. Header 12px 16px padding, title 13px/20px 600 and local draft status 11px muted.
- Fields are in order From, To, Cc/Bcc, Subject; each row min-height 36px, 76px label column, 8px column gap. Label 12px muted; inputs/select use 13px, 32px high, bottom `border-border`. From picker explicitly shows address and provider, e.g. “alex@example.com · Gmail”.
- Body: min-height 120px, 16px padding, 13/20px. Attachment chip uses 4px radius, 1px border, 4px 8px padding, 11px text, accessible remove button at least 24×24px.
- Footer actions: primary Send then secondary Save draft; 8px gaps, 12px 16px padding. Outbox strip uses panel surface, 10px 16px padding, 11px labels and states Queued, Sending, Sent, Failed, Unknown. State text is explicit; success is only shown after provider confirmation. Failed uses danger, queued uses info, other states use secondary/muted as appropriate.

## React + Tailwind v4 / shadcn mapping

Use shadcn `Button`, `Input`, `Select`, `Badge`, `Toggle`, and `Alert` primitives as semantic bases, overriding their variants with Harbor tokens. Suggested utility patterns: `bg-surface text-text border border-border rounded-[4px]`; secondary copy `text-text-secondary`; hints `text-text-muted`; selected rows `bg-panel border-l-[3px] border-l-accent`; focus `focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2`; alert semantic pairs `bg-info/10 text-info border-info/25`, `bg-warning/10 text-warning border-warning/25`, `bg-danger/10 text-danger border-danger/25`. Preserve 1px borders, dimensions, 4px spacing increments and radii described above. Use semantic `aria-pressed`, labels, status/live-region semantics for async state, and button names for icon-only actions.
