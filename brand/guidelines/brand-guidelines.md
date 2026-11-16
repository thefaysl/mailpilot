# Harbor Mail · brand guidelines

## Core idea
**A calm place for every inbox.** Harbor Mail brings separate accounts to one private shore: organized, protected, and under the owner's control. The voice and visual system favor quiet clarity over nautical decoration.

## Identity
The mark is a pair of protective banks around a still inner channel. Its compact silhouette suggests a safe arrival point without an envelope, lighthouse, anchor, or wheel. Use the full-colour SVG on light surfaces, the one-colour navy SVG where colour is constrained, and the reversed SVG on dark or photographic backgrounds. The app icon uses the reversed mark on deep harbor blue.

**Typeface:** Inter Variable, SIL Open Font License 1.1. The package includes the font and its OFL notice in `fonts/`; load it from local files and do not fetch fonts at runtime. Use weights 400, 500, 600, and 700 from the variable font; CSS stack: `Inter, -apple-system, BlinkMacSystemFont, sans-serif`. (The lockup SVG uses live text for editability; convert it to outlines for final vendor artwork.)

## Color
Deep harbor `#18364A`, channel teal `#3D9B98`, and warm paper `#F4F2EB` form the identity. UI tokens are in `tokens/tokens.json`, `tokens/harbor.css`, and `tokens/harbor-theme.css`. Account colors are paired per theme and are designed for text or compact marks on the matching surface. Pair every account color with initials, an account number, or a label; never communicate account identity by hue alone.

Contrast ratios (WCAG 2.2 relative luminance, rounded):

| Token | Light ratio | Dark ratio | AA text |
|---|---:|---:|---|
| Primary text / background | 13.6:1 | 15.8:1 | Pass |
| Secondary text / background | 7.1:1 | 10.9:1 | Pass |
| Muted text / background | 5.1:1 | 8.2:1 | Pass |
| Accent / background | 5.6:1 | 8.4:1 | Pass |
| Success / background | 6.1:1 | 9.8:1 | Pass |
| Warning / background | 6.4:1 | 10.5:1 | Pass |
| Danger / background | 6.6:1 | 8.1:1 | Pass |
| Info / background | 6.6:1 | 9.7:1 | Pass |

Each account-color token has at least 4.5:1 contrast against its corresponding theme background. Focus rings are non-text indicators and should retain at least 3:1 contrast against adjacent surfaces. Account hues are distributed across blue, orange, purple, red, green, magenta, yellow-green, cyan-blue, ochre, and slate; labels preserve distinction for common color-vision differences.

## Type and density
Use Inter with tabular numerals (`font-variant-numeric: tabular-nums`) for dates, counts, and sizes. Weights: Regular 400 for reading, Medium 500 for metadata, SemiBold 600 for subjects and controls, Bold 700 sparingly.

| Role | Size / line height | Typical weight |
|---|---|---|
| Caption | 11 / 16 px | 500 |
| Body | 13 / 20 px | 400 |
| List row | 13 / 18 px | 400; sender 600 |
| Subject | 15 / 22 px | 600 |
| Section heading | 18 / 24 px | 600 |
| Window title | 20 / 26 px | 600 |

## Shape, spacing, depth
Use a 4 px base spacing scale: 4, 8, 12, 16, 20, 24, 32, 40, 48. Radii: 4 px controls, 7 px menus/cards, 10 px grouped panels, 14 px larger surfaces; the app icon uses its specified 185 px grid radius. Use 1 px borders (`--hm-border`, Tailwind `border-border`). Light shadow: `0 2px 8px rgb(23 43 54 / 8%), 0 1px 2px rgb(23 43 54 / 6%)`. Dark shadow: `0 4px 16px rgb(0 0 0 / 24%), 0 1px 3px rgb(0 0 0 / 20%)`. Keep elevation subtle; rely on spacing and surface shifts first.

## Lucide iconography
Use Lucide at 16 px inline, 18 px row actions, 20 px standard controls, 24 px empty states. Stroke width 1.75 px (1.5 px at 16 px, 2 px only for emphasis); round caps and joins. Default to secondary text; active state uses accent; destructive state uses danger. Avoid custom filled icon styles that clash with Lucide's outline language. Brand mark is an exception and should not be mixed into ordinary action icons.

## Voice and tone
Plain, calm, exact. Describe state and next step; never imply provider success before confirmation. Avoid alarmist language, anthropomorphism, exclamation marks, and AI-assistant language.

- **Empty inbox:** “You’re all caught up. New mail from your connected accounts will appear here.”
- **Offline:** “Offline. Showing saved mail.”
- **Sign-in expired:** “Sign-in expired for {account}. Reconnect to check for new mail.”
- **Not confirmed:** “Archive not confirmed. Check your connection, then try again.”
- **First run:** “Welcome to Harbor Mail. Connect an account to bring its inbox here. Your mail stays on this Mac.”
- **Disconnect account:** “Disconnect {account}? Harbor Mail will remove its local mail data and sign-in from this Mac. Mail at the provider is unchanged.” Buttons: “Keep account” / “Disconnect”.

## Usage
**Do:** preserve proportions; use supplied artwork; maintain contrast; use the mark alone only when context identifies the app; pair account colors with labels; show success only after provider confirmation.

**Don't:** add gradients, glows, outlines, shadows, or extra symbols to the logo; recolor individual mark pieces outside the palette; stretch, rotate, crop, or place it on busy backgrounds; use the mark as an unread dot; use color alone for account identity; use envelope, lighthouse, anchor, wheel, rope, or sparkle motifs.

## Clear space and minimum size
Keep clear space equal to 1/4 of the mark height on every side. Minimum mark size: 16 px for app-native UI, 20 px for exported digital use. Horizontal lockup minimum width: 150 px; stacked lockup minimum width: 96 px. Below 16 px, use the simplified app glyph at native pixel alignment. App icon canvas is 1024 × 1024; rounded square is 824 × 824 at (100,100), radius 185, with transparent outside.

## Files
`logo/` contains editable SVG mark variants and lockups. `icon/harbor-app-icon.svg` is the editable 1024 px macOS icon master; PNG exports are included at 16, 32, 64, 128, 256, 512, and 1024 px. `fonts/` contains the local variable font and its OFL notice. All artwork and type assets are local with no external runtime references.
