# Workbench redesign and Claude memory: design

Date: 2026-12-15. Status: approved by the owner on 2026-12-15.

## Why

The owner thinks Homebot looks like AI slop. It already uses VS Code's colours (`#1e1e1e`, `#252526`, `#007acc`, 4px corners), so colour isn't the problem. The problem is the shape: big 15–16px text, roomy spacing, stacked bordered cards and large buttons make it read as a generic web app. VS Code reads as a tool because it is dense and structured. The owner picked **option B: a VS Code workbench layout plus a re-skin to match**.

Second, Claude Code already keeps automatic memory per project (`~/.claude/projects/<sanitized cwd>/memory/`, a `MEMORY.md` index plus one file per memory). Homebot never shows it, and nobody has confirmed that chats started from Homebot write to it. The owner wants to **show Claude's memory and make sure it works**. Nothing more: no memory system of Homebot's own, no Codex memory, no auto-saving of skills.

## Goals

1. Homebot looks and behaves like a VS Code-style workbench on screens 1000px and wider.
2. Chats, files, terminals, apps and past chats open as **tabs in one editor area**.
3. A **status bar** and a **command palette** replace scattered header chrome.
4. Density and type match VS Code: compact, flat, small.
5. Claude chats started from Homebot read and write auto memory, and the memory for a project can be read in Homebot.

## Non-goals

- Copying VS Code itself: no VS Code logo, codicons font, menus that do nothing, or "Visual Studio Code" naming. It's a reference for structure and density, not a clone.
- New features beyond the layout and memory: no editing files, no extensions view, no settings UI rework.
- A new phone layout. Below 1000px the current phone flow stays, restyled with the new tokens.
- Codex memory, Homebot-owned memory, skills generated from chats (dropped by the owner).

## Anti-goals (it fails even if it works)

- It still looks like a stack of cards with big padded buttons.
- Deep links break: `?s=`, `?file=`, `?term=`, `?path=`, `?chat=`, `?app=`, `?new=` must keep opening the same thing, because notifications, the Android app and shared links use them.
- Terminal keys stop working: keys typed in a terminal still belong to it (Ctrl+K stays the shell's; Ctrl+Shift+K opens search).
- Memory contents leak further than today: memory can hold secrets, so it's shown only to signed-in users, through the agent service, never cached in the browser's storage.

## Constraints

- Next.js app with shadcn components on Base UI, Tailwind 4, lucide icons. Build on them; no new UI library.
- `app/ui/shell.js` owns layout and routing (URL params, the `PANES` rule that one pane is open at a time, files beside a pane, `NARROW = 999px`). That rule is what changes.
- Terminal tabs already exist (`lib/terminal/tabs.js`, `homebot-tabs` in localStorage, max 12). Generalize them, don't add a second tab system.
- The agent service (`agents/`) runs on the host as the user. It is the only part that can read `~/.claude`. The web app reaches it through `/agents/api/*` behind sign-in.
- Existing e2e suites (`test/*-e2e.mjs` on the staging stack) must pass after updating selectors that move.

## Approaches considered

- **A. Re-skin only:** new density and type, layout unchanged. Smallest, but keeps the web-app shape that causes the problem.
- **B. Workbench layout + re-skin (chosen):** tabs, panel, status bar and command palette, restyled. Bigger, mostly in `shell.js`, but fixes the cause.
- **C. Rewrite on a new component system:** discards working code for nothing B can't do. Dropped.

## Design

### Layout (≥1000px)

```
┌ title bar: [⌕ Search files, chats, commands  Ctrl+K]          ┐
│act│ side bar    │ [● chat ×][README.md ×][>_ term ×]  ⋯       │
│bar│ (Chats,     │ editor area: the active tab                 │
│48 │  Files,     ├─────────────────────────────────────────────┤
│px │  History,   │ panel (toggle): Terminal                    │
│   │  Apps)      │                                             │
└ status bar: ● Connected · ⎇ main · Claude 5h 32% · wk 15% · 🔔 ┘
```

- **Activity bar:** the existing rail (`side-bar.js` `TABS`), restyled: 48px wide, icons only, a 2px accent bar on the active one, badge for "waiting for you".
- **Side bar:** the existing lists (projects, files, history, apps), restyled as a VS Code tree: 22px rows, 13px text, collapsible section headers in small caps-free 11px semibold, hover/active row colours from the theme. "Waiting for you" stays at the top as compact rows with inline Allow/Deny, not large cards.
- **Editor area with tabs:** every openable thing is a tab: chat (`s`), past chat (`chat`), new chat (`new`), file (`file`), folder (`path`), terminal (`term`), app (`app`). Tab = icon + title + close; active tab has a top accent border; a dot replaces × when an agent needs you. Middle-click closes. Tabs can be reordered by drag (builder may skip drag in the first cut). Closing a tab never ends a session.
- **Split:** the current "file beside a chat/terminal" behaviour becomes a two-group split: one tab group left, one right, divider remembered (`homebot-split`, existing). Opening a file while a chat is active opens it in the other group, as today.
- **Panel:** a bottom panel that can hold one terminal, toggled from the status bar and with Ctrl+`. Terminals can live as tabs or in the panel; the builder may ship tabs-only first if the panel adds risk, but the toggle is a goal.
- **Status bar (22px):** connection state, git branch of the active project, Claude usage left (5h and week, from the existing usage data; clicking opens the existing usage card), notifications bell, theme toggle. Removes the usage text from chat headers.
- **Title bar / command palette:** a centred search box opening the existing `CommandDialog`, which gains commands (New chat, New terminal, Open project, Toggle panel, Customize, Toggle theme, Show memory) alongside file and chat search. Ctrl+K and `/` keep opening it.

### Routing and tab state

- The URL keeps addressing **the active tab** with today's params, so every existing link opens that thing and makes it the active tab (adding it to the tab list if missing).
- The tab list (kind + id + title, max 12, as today) lives in localStorage under `homebot-tabs`, migrated from today's terminal-only list (old string entries become `{kind:'term', id}`).
- The `PANES` rule ("one pane at a time") is replaced by "one active tab per group". Back/forward still walks the URL history.

### Re-skin

- **Type:** UI font becomes the platform UI font (`system-ui, -apple-system, "Segoe UI", Ubuntu, sans-serif`) at **13px** base, 11px for labels and status bar; drop Source Sans and the "step up from Tailwind sizes" override. Monospace stays Cascadia Code. Chat message text may stay at 14px for reading.
- **Density:** 22px list rows, 28–30px controls, 35px tab strip, 4–8px paddings. Buttons default to compact; primary buttons only for the one main action on a screen.
- **Surfaces:** flat. Borders 1px from theme tokens; no drop shadows except menus and dialogs; no nested cards. Permission requests and questions in a chat become a bordered block with an accent left edge, not a yellow-filled card.
- **Colour:** keep the existing VS Code-derived tokens (light and dark). Accent stays blue. Replace the purple-gradient logo (`public/icon.svg`) with a flat single-colour mark in the accent blue.
- **README:** drop the emoji headings added on 2026-12-15 and retake the screenshots after the redesign.

### Phone (<1000px)

Unchanged flow (one thing at a time, side bar as a sheet, key bar), restyled with the new type and density. No tabs strip on phones; the status bar collapses to the connection dot and usage.

### Claude memory

**Make it work:**
- In `agents/claude.js`, pass settings so chats have auto memory on: `autoMemoryEnabled: true` (and leave `autoDreamEnabled` at Claude's default). Respect a user who turned it off in their own `~/.claude/settings.json`: only set it when the user's setting is absent.
- Verify with a real chat on the staging stack's real-Claude mode or the live host: a chat in a project, told a preference, leaves a file in that project's memory folder. Record the check in the plan.

**Show it:**
- Agent service: `GET /api/memory?cwd=<folder>` returns the files in `~/.claude/projects/<sanitized cwd>/memory/` (name, frontmatter `name`/`description`/`type`, body, modified time). Path is computed from the folder exactly as Claude Code sanitizes it (non-alphanumerics → `-`); the folder must be a project or a session's cwd the service already knows; file names are listed from the directory, never taken from the request. Also returns the user-level `~/.claude/CLAUDE.md` and the project's `CLAUDE.md` if present, labelled.
- UI: a **Memory** tab kind (opened from a project's ⋯ menu, from the command palette "Show memory", and from the chat session panel). It lists memories grouped by type (user, feedback, project, reference) with description, and opens a memory's body read-only, rendered as Markdown with the existing renderer. Empty state: "Claude hasn't saved anything for this project yet."
- Read-only in this version (owner said "just show"). Editing stays in a terminal or file editor.

## Left to the builder

- Exact component split of the new `shell.js` (it's 406 lines; splitting tabs/status bar/panel into their own files is expected).
- Whether drag-reorder of tabs and the bottom panel land in the first cut or a follow-up (both are goals; the tab strip, status bar, palette, re-skin and memory are required).
- Exact pixel values within the ranges above, checked against screenshots.
- How existing e2e tests are updated for moved controls; new e2e coverage for: deep link opens a tab, tab list survives reload, closing a tab keeps the session, memory tab lists files and refuses an unknown folder.

## Calls made by the designer (check these)

- Memory is read-only, Claude only, and includes the two `CLAUDE.md` files.
- Auto memory is switched on for Homebot chats unless the user has turned it off themselves.
- The logo changes from the purple gradient to a flat blue mark.
- Phones keep their current flow; no tabs on phones.
- Chat message text stays at 14px while the rest of the UI goes to 13px.

## Addendum (2026-12-15): Android app connection

Owner requests made after approval:

- **Task 10, stay connected:** the Android app keeps its connections while in the background, using a foreground service with a "Homebot is connected" notification. It stops when the app is swiped away or the user taps Disconnect. On return it retries the current address before reloading. The owner accepted the permanent notification.
- **Task 11, built-in Tailscale:** the owner doesn't want the phone-wide Tailscale VPN app or Always-on VPN. Instead the Homebot app joins the tailnet itself.
  - Embed Tailscale's `tsnet` (Go, built with gomobile into an AAR inside the Docker build). It serves a loopback-only proxy that only the app's WebView uses, set through `androidx.webkit` `ProxyController`.
  - Only the `*.ts.net` / tailnet addresses go through it. Home Wi-Fi addresses are tried directly first, as today.
  - Sign-in: the first time, the app shows "Add this phone to Tailscale" and opens Tailscale's login URL in the browser. The device ("homebot-phone") is remembered in app storage. After that the user signs in to Homebot with the passphrase as now.
  - No auth key or other secret goes into the APK.
  - The Task 10 foreground service keeps the embedded Tailscale running until the app is closed.
  - Costs accepted: an APK roughly 30 MB larger, Go and gomobile in the build image, and the `androidx.webkit` dependency.
