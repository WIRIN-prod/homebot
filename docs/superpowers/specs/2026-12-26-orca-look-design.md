# Orca's look, and our version of it: "Graphite"

Ticket #172 (part 1 of #153), 2026-12-26. **Approved by the owner on 2026-12-27** ("Design approved", no changes asked). No product code changes.

Read: [`stablyai/orca`](https://github.com/stablyai/orca) at `67dc64523a5dd3db79a866c5ddc324258e2eb0d4` (2026-12-26). Its source was only read, never run; the running app was not looked at.
Paths below are in that repository. Short names: **main.css** = `src/renderer/src/assets/main.css`, **ui/** = `src/renderer/src/components/ui/`.

- Candidate stylesheet: [`2026-12-26-orca-look.css`](2026-12-26-orca-look.css)
- Pictures: [`../../screenshots/orca-look/`](../../screenshots/orca-look/), named `<screen>-<desktop|phone>-<light|dark>-<before|after>.png`, made by `test/look-shots.mjs` as it was then (it now pictures the built app, in [`../../screenshots/orca/`](../../screenshots/orca/)); retaken 2026-12-27 on the app with parts 4 to 10 in it

## In short

Orca is "monochrome and quiet" (`docs/STYLEGUIDE.md`): neutral greys carry the screen, and colour is kept for state. The primary button is near-black in light and near-white in dark. There is no brand blue. Corners are a little tighter, motion is short, and working things spin or shimmer.

## Colours (`main.css`, `:root` and `.dark`; roles in `docs/styleguide/color.md`)

| Role | Light | Dark |
|---|---|---|
| Canvas / text | `#fff` / `#0a0a0a` | `#0a0a0a` / `#f0f0f0` |
| Card, popover | `#fff` | `#171717` |
| Sidebar (list sidebar, its hover) | `#fafafa` (`#f5f5f5`, `#eaeaea`) | `#171717` (`#2a2a2a`, `#353535`) |
| Secondary, muted surface | `#f5f5f5` | `#262626` |
| Muted text | `#696969` | `#acacac` |
| Hover (accent) | `#f5f5f5` | `#404040` |
| Primary (its text) | `#171717` (`#fafafa`) | `#e5e5e5` (`#171717`) |
| Border / input | `#e5e5e5` / `#e5e5e5` | white 7% / white 15% |
| Focus ring | `#a1a1a1` | `#737373` |
| Destructive | `#e40014` | `#ff6568` |
| Success / warning | `#147638` / `#ca8a04` | `#86efac` / `#eab308` |
| Working / needs you | yellow-500 / orange-600 | yellow-500 / orange-500 |
| Unread | blue-500 | blue-400 |
| Git added, modified, deleted | `#587c0c`, `#895503`, `#ad0707` | `#81b88b`, `#e2c08d`, `#c74e39` |

Rules worth keeping: tints are `color-mix` of an existing variable, never a new hex; hover is one flat `accent` fill; there are only three elevations (hairline, small shadow, floating shadow). Dialogs and menus are translucent with a blur.

Type: Geist, 14px body, 13px in dense rows (`docs/STYLEGUIDE.md`). Homebot already uses Geist at 14px. Radius: `--radius: 0.625rem` (`main.css`).

Terminal (`src/shared/terminal-themes/defaults.ts`, `terminal-theme-defaults.ts`): dark is "Ghostty Default Style Dark" (`#282c34`, white text); light is "Builtin Tango Light" (white). So **Orca's terminal is light in the light version**.

## Motion

| What | Length and curve | Source |
|---|---|---|
| Button hover | colour and opacity only, 150ms (Tailwind's default); buttons never move or scale | ui/button.tsx |
| Menus | open 150ms; fade, zoom from 95%, slide 8px from the trigger's side | ui/dropdown-menu.tsx |
| Popovers, tooltips | the same fade, zoom and slide; tooltips wait 600ms | ui/popover.tsx, ui/tooltip.tsx |
| Dialog | 200ms fade and zoom from 95% | ui/dialog.tsx |
| Side sheet | in 300ms, out 200ms, ease-in-out | ui/sheet.tsx |
| Docked board sheet | in 300ms `cubic-bezier(.16,1,.3,1)`, out 200ms `cubic-bezier(.7,0,.84,0)` | main.css `.workspace-kanban-sheet-content` |
| Folding sections | open 200ms, close 180ms ease-out, height and fade | main.css `collapsible-down`/`up` |
| Rows expanding | 180ms `cubic-bezier(.16,1,.3,1)` | main.css `compact-agent-expansion-reveal` |
| A finished quiet turn leaving | fade 300ms, then space closes 280ms | main.css `native-chat-quiet-turn-leave` |
| "Look here" glow | once: 1.5s (current workspace), 2s (message box) | main.css |

## Hover, press, loading and status

- **Hover:** ghost buttons and rows get the `accent` fill; filled buttons dim to 90% (80% secondary). Outline buttons also firm up their border. (ui/button.tsx, `color.md`)
- **Press:** almost nothing. Only dialog footer buttons pull their ring in (main.css, `docs/styleguide/components.md`). Focus is a 3px ring at 50%.
- **Loading rule** (`docs/styleguide/ux-rules.md`): under 0.1s nothing; to 1s disabled only; to 3s spinner or label swap; longer, name the stage. Disable at once, show the spinner after about 200ms, and reserve its space so nothing jumps.
- **Spinner:** one turn a second in 12 steps a second, to save GPU work; an arc on a faint ring for agents (`agent/status/AgentWorkingSpinner.tsx`). With reduced motion the ring is filled and still, and the generic spinner becomes an hourglass (ui/LoadingSpinner.tsx).
- **Shimmer:** a light band crossing "working" text, 2s linear (`assets/text-shimmer.css`); skeleton bars 1.45s (main.css). Both off with reduced motion. Off-screen loops are paused.
- **Status shapes** (`agent/status/AgentStateDot.tsx`): working = spinning arc (yellow); needs you = question bubble (orange); done and unread = circled check (green); done and read = plain grey check; stopped = circled stop; failed = red dot; not confirmed = dashed ring (amber); idle = hollow dot. Shape differs, not only colour. This is the model for part 4.

## Licence

`LICENSE` is MIT, "Copyright (c) 2026 Lovecast Inc." (matches GitHub's label). We may use, change and sell copies of its code and values, **as long as that copyright line and the licence text go with any copy or substantial portion**.

- Colour values, durations and curves: we take some. A list of numbers is hardly a substantial portion, but the stylesheet's home in part 2 should still carry a one-line credit.
- Copying code (a component, a block of CSS): include the MIT notice beside it. This plan copies none.
- MIT gives no trademark rights: **no Orca name, logo or artwork**. Its terminal palettes come from Ghostty and Tango, and `text-shimmer.css` from shadcn/ui (MIT), so their own credits would apply.

## Our version: Graphite

Every colour variable of `:root` and `.dark` in `app/globals.css` has a value in the [stylesheet](2026-12-26-orca-look.css), under `:root[data-look="graphite"]`. The VS Code look stays the default.

Where we leave Orca's values, and why:

| Value | Orca | Ours | Why |
|---|---|---|---|
| Input border | `#e5e5e5` / white 15% | `#8a8a8a` / `#6e6e6e` | a control's edge needs 3:1; Orca's is about 1.3:1 |
| Focus ring (light) | `#a1a1a1` | `#737373` | 3:1 |
| Muted text (light) | `#696969` | `#666666` | 4.5:1 on hovered sidebar rows |
| Hover (light / dark) | `#f5f5f5` / `#404040` | `#f0f0f0` / `#333333` | visible on white; coloured text stays readable on it in dark |
| Destructive | `#e40014` / `#ff6568` | `#c10012` / `#ff7578` | 4.5:1 on hover fills |
| Warning (light) | `#ca8a04` | `#855800` | 2.9:1 as text |
| Charts | five blues | five different hues | Homebot's charts tell series apart by colour |
| Sidebar primary (dark) | `#1447e6` blue | `#e5e5e5` | Homebot uses it as text (the selected phone tab), where the blue is under 3:1 |
| Terminal red, blue, grey and a few others | Ghostty, Tango | lightened or darkened | 4.5:1 |

Kept from today: the agents' own hues and the code colours (adjusted only for contrast), layout, sizes and fonts.

Two things to look at in the pictures. Inputs and outline buttons have a clearer grey edge than in Orca (the 3:1 rule). And because the look has no brand colour, things Homebot paints with `primary`, such as usage bars and the selected phone tab, turn black or white; states already have their own shapes (part 4).

For part 2: in the dark version `--input` is also the fill behind fields. The message box needs `dark:has-disabled:bg-card` in `app/ui/composer.js`, or it turns solid grey while Send is disabled; the candidate stylesheet does this with one extra rule, so the pictures show the intended result.

Borders that only separate areas stay faint, as in Orca and today. They are not control edges.

### Terminal

**Light in the light version** (white, dark text), dark grey `#282c34` in the dark version. Today it is always dark; in the VS Code look it stays that way. See `terminal-*-after.png`. Values: `--term-*` in the stylesheet (16 colours, background, foreground, cursor, selection). Programs that pick their own 256 or true colours may still assume a dark screen, so part 2 should set xterm's `minimumContrastRatio: 4.5` for this look.

### Motion values (every look)

| Variable | Today | New | Used for |
|---|---|---|---|
| `--motion-fast` | none | 100ms | hover and press colour |
| `--motion` | 150ms | 150ms | menus, popovers, tooltips, pane fade |
| `--motion-panel` | 220ms | 200ms | dialogs, side panels, phone screens, folding |
| `--motion-exit` | none | 150ms | anything closing |
| `--ease` | `cubic-bezier(.2,0,0,1)` | `cubic-bezier(.16,1,.3,1)` | arriving |
| `--ease-exit` | none | `cubic-bezier(.7,0,.84,0)` | leaving |
| `--loop-spin` / `--loop-shimmer` | 1s / 1.4s | 1s / 1.45s | spinner / skeleton |

Press is a colour change with no movement, so buttons never jump. Loading follows Orca's rule above. Reduced motion stays as today: everything stops.

The pictures are still images, so they show colour and shape, not motion.

### Contrast, measured

WCAG ratios; for each colour, the worst of the surfaces it is used on. `test/look.test.js` checks all pairs (`LOOK_TABLE=1` prints every one). Text needs 4.5, control edges (`input`, `ring`) need 3. ANSI black is not text on a dark terminal, so it is not listed there.

**Light**

| Colour | Worst on | Ratio | Needs |
|---|---|---|---|
| `foreground` | `accent` | 17.37 | 4.5 |
| `muted-foreground` | `sidebar-accent` | 4.77 | 4.5 |
| `primary` | `accent` | 15.73 | 4.5 |
| `sidebar-primary` | `accent` | 15.73 | 4.5 |
| `destructive` | `accent` | 5.62 | 4.5 |
| `success` | `accent` | 5.01 | 4.5 |
| `warning` | `accent` | 5.43 | 4.5 |
| `link` | `accent` | 5.88 | 4.5 |
| `claude` | `accent` | 5.03 | 4.5 |
| `codex` | `accent` | 5.41 | 4.5 |
| `opencode` | `accent` | 5.77 | 4.5 |
| `shell` | `accent` | 5.28 | 4.5 |
| `card-foreground` | `card` | 19.80 | 4.5 |
| `popover-foreground` | `popover` | 19.80 | 4.5 |
| `primary-foreground` | `primary` | 17.18 | 4.5 |
| `secondary-foreground` | `secondary` | 16.44 | 4.5 |
| `accent-foreground` | `accent` | 15.73 | 4.5 |
| `sidebar-foreground` | `sidebar` | 18.97 | 4.5 |
| `sidebar-primary-foreground` | `sidebar-primary` | 17.18 | 4.5 |
| `sidebar-accent-foreground` | `sidebar-accent` | 14.90 | 4.5 |
| `syn-comment` | `sidebar` | 6.06 | 4.5 |
| `syn-keyword` | `sidebar` | 8.23 | 4.5 |
| `syn-control` | `sidebar` | 5.23 | 4.5 |
| `syn-string` | `sidebar` | 7.52 | 4.5 |
| `syn-number` | `sidebar` | 6.04 | 4.5 |
| `syn-function` | `sidebar` | 6.17 | 4.5 |
| `syn-type` | `sidebar` | 5.79 | 4.5 |
| `syn-variable` | `sidebar` | 14.52 | 4.5 |
| `input` | `sidebar` | 3.31 | 3 |
| `ring` | `sidebar` | 4.54 | 3 |
| `term-foreground` | `term-selection` | 7.80 | 4.5 |
| `term-cursor` | `term-background` | 12.67 | 4.5 |
| `term-red` | `term-background` | 6.48 | 4.5 |
| `term-bright-red` | `term-background` | 6.09 | 4.5 |
| `term-green` | `term-background` | 6.45 | 4.5 |
| `term-bright-green` | `term-background` | 5.46 | 4.5 |
| `term-yellow` | `term-background` | 5.69 | 4.5 |
| `term-bright-yellow` | `term-background` | 6.75 | 4.5 |
| `term-blue` | `term-background` | 6.99 | 4.5 |
| `term-bright-blue` | `term-background` | 8.78 | 4.5 |
| `term-magenta` | `term-background` | 6.58 | 4.5 |
| `term-bright-magenta` | `term-background` | 5.41 | 4.5 |
| `term-cyan` | `term-background` | 5.65 | 4.5 |
| `term-bright-cyan` | `term-background` | 9.88 | 4.5 |
| `term-white` | `term-background` | 5.74 | 4.5 |
| `term-bright-white` | `term-background` | 10.86 | 4.5 |
| `term-bright-black` | `term-background` | 7.31 | 4.5 |
| `term-black` | `term-background` | 12.65 | 4.5 |

**Dark**

| Colour | Worst on | Ratio | Needs |
|---|---|---|---|
| `foreground` | `accent` | 11.09 | 4.5 |
| `muted-foreground` | `accent` | 5.57 | 4.5 |
| `primary` | `accent` | 10.03 | 4.5 |
| `sidebar-primary` | `accent` | 10.03 | 4.5 |
| `destructive` | `accent` | 4.85 | 4.5 |
| `success` | `accent` | 9.00 | 4.5 |
| `warning` | `accent` | 6.59 | 4.5 |
| `link` | `accent` | 4.97 | 4.5 |
| `claude` | `accent` | 4.78 | 4.5 |
| `codex` | `accent` | 6.20 | 4.5 |
| `opencode` | `accent` | 5.26 | 4.5 |
| `shell` | `accent` | 6.93 | 4.5 |
| `card-foreground` | `card` | 15.73 | 4.5 |
| `popover-foreground` | `popover` | 15.73 | 4.5 |
| `primary-foreground` | `primary` | 14.23 | 4.5 |
| `secondary-foreground` | `secondary` | 13.28 | 4.5 |
| `accent-foreground` | `accent` | 11.09 | 4.5 |
| `sidebar-foreground` | `sidebar` | 15.73 | 4.5 |
| `sidebar-primary-foreground` | `sidebar-primary` | 14.23 | 4.5 |
| `sidebar-accent-foreground` | `sidebar-accent` | 13.28 | 4.5 |
| `syn-comment` | `sidebar` | 6.69 | 4.5 |
| `syn-keyword` | `sidebar` | 6.08 | 4.5 |
| `syn-control` | `sidebar` | 7.46 | 4.5 |
| `syn-string` | `sidebar` | 6.78 | 4.5 |
| `syn-number` | `sidebar` | 10.55 | 4.5 |
| `syn-function` | `sidebar` | 12.69 | 4.5 |
| `syn-type` | `sidebar` | 8.80 | 4.5 |
| `syn-variable` | `sidebar` | 12.02 | 4.5 |
| `input` | `card` | 3.52 | 3 |
| `ring` | `card` | 5.19 | 3 |
| `term-foreground` | `term-selection` | 6.34 | 4.5 |
| `term-cursor` | `term-background` | 14.00 | 4.5 |
| `term-red` | `term-background` | 5.05 | 4.5 |
| `term-bright-red` | `term-background` | 5.77 | 4.5 |
| `term-green` | `term-background` | 6.96 | 4.5 |
| `term-bright-green` | `term-background` | 7.74 | 4.5 |
| `term-yellow` | `term-background` | 8.69 | 4.5 |
| `term-bright-yellow` | `term-background` | 8.32 | 4.5 |
| `term-blue` | `term-background` | 6.17 | 4.5 |
| `term-bright-blue` | `term-background` | 6.46 | 4.5 |
| `term-magenta` | `term-background` | 6.10 | 4.5 |
| `term-bright-magenta` | `term-background` | 6.35 | 4.5 |
| `term-cyan` | `term-background` | 6.75 | 4.5 |
| `term-bright-cyan` | `term-background` | 6.58 | 4.5 |
| `term-white` | `term-background` | 8.30 | 4.5 |
| `term-bright-white` | `term-background` | 11.64 | 4.5 |
| `term-bright-black` | `term-background` | 5.31 | 4.5 |

## Useful things Orca added since `7043fcbe`

The assessment read `7043fcbe` (2026-12-22); 4,113 commits landed up to `67dc6452`. From the `feat` commit titles only, not tried or studied. **A list, not extra scope.**

- Submit a pull request review, with Approve beside Merge (near part 5).
- One card for what waits on you, and a line for the rest; on the phone, updates you missed fold into a line each; a "needs you" badge at the end of sidebar rows (near part 4).
- `.worktreeinclude` accepts `.gitignore` patterns (near part 8).
- Choose Enter or Cmd/Ctrl+Enter to send; reopen a closed chat with a shortcut.
- A list of worker questions still waiting for an answer.
- One-line agent rows with workflow progress bars; easier-to-read subagent runs.
- Prompt suggestions in the message box.
- Pin chats and folders to the top of the sidebar.
- A setting for a team to turn off full access for agents.
- On the phone: pin a sent message and keep the reply still; streamed words fade in; hold back half-formed markdown.
