# Phone app layout: design

Date: 2026-12-15. Status: draft. Approach A approved by the owner on 2026-12-15. Usage shows % left everywhere, and the 5-hour bar is red for what's left (owner).

## Why

The owner uses Homebot mostly through the Android app (a WebView around the web app). They find the phone layout unfriendly. It is the desktop workbench squeezed down: a slide-out side panel, a Home page listing everything, and a status bar along the bottom. Screens change with a plain 150 ms fade and there are no swipe gestures. They want the Claude mobile app's way of working: a bottom tab bar, screens that slide, and swipes. Claude's November 2026 redesign moved to a four-tab bottom bar on Android and iOS.

They also want:
- the 5-hour usage in view while chatting, to decide between a big task and a small one;
- a quieter first screen built around their projects;
- notifications when a chat finishes.

## Goals

1. Below 1000px, Homebot is a phone app with four tabs, **Projects · Overview · Apps · Settings**, in a bottom bar. A horizontal swipe moves between them.
2. Opening a project, chat, file or terminal slides a screen in over the tabs. Android's back gesture (or the back button) slides it away.
3. The **Projects** tab is the first screen:
   - favourites and projects with a live session at the top;
   - then the 3 most recently used projects;
   - everything else collapsed under "All projects (n)".
4. Tapping a project opens **its chats**: the project's sessions, with a new-chat box at the bottom. Its files are one tap away.
5. **Chat screen**: a thin 5-hour usage bar runs right under the title. The chat's ⋯ menu gets a **Usage** item with the full details.
6. **Overview** tab:
   - usage, the 5-hour and the weekly window;
   - open questions and permission requests waiting for an answer, with Allow/Deny;
   - agents that finished recently.
   It never lists every active session.
7. **Settings** tab holds:
   - connectors (MCP servers);
   - credentials (app secrets);
   - plugins and skills;
   - past chats (History moves here);
   - notifications and theme.
8. The phone has no bottom status bar. Usage lives on the chat screen and in Overview.
9. In the Android app, finished-chat notifications are on by default. Android asks for notification permission once, and each finished chat or agent posts "Done: ‹name›". Tapping one opens that chat.

## Non-goals

- Any change at 1000px and wider. The desktop workbench stays as it is.
- The Apps rework. The Apps tab shows today's Apps screens, restyled. Redesigning what Apps shows is the next separate project.
- Watching agents after the app is swiped away. That needs the Android service to poll the server on its own, which is the follow-up project after this one. This project keeps today's rule: swipe away and it stops.
- New features in chats, files or terminals beyond what's listed.
- A native Android UI. It stays the web app inside the WebView.

## Anti-goals (fails even if it works)

- It copies Claude's branding: its colours, logo, fonts or names. Claude is the reference for layout and motion only. Homebot keeps its own tokens, the flat blue accent and the 13px UI with 14px chat text.
- Deep links break. `?s=`, `?file=`, `?term=`, `?path=`, `?chat=`, `?app=`, `?new=` and `?memory=` must open the same thing on a phone as pushed screens. Notifications and shared links depend on them.
- Swipes fight other gestures. A horizontal swipe must not switch tabs:
  - while a pushed screen is open;
  - inside the terminal (xterm takes its own touches and the key bar scrolls sideways);
  - inside sideways-scrolling content such as code blocks, tables or the key bar.
- Motion that ignores "reduce motion". Under `prefers-reduced-motion` the slides become instant, as Task 9 did for fades.
- The desktop gets slower or changes because of phone code.

## Constraints

- Next.js App Router. Build on the existing shadcn/Base UI components, Tailwind 4 and lucide icons. **No new dependency**: swiping between tabs uses CSS scroll snapping, and pushed screens use CSS transforms with the existing `--motion`/`--ease` tokens.
- Reuse what exists:
  - `ChatPane`/chat, the Files pane, `TerminalPane` with the key bar, `Customize` (MCP, plugins, skills), the secrets list from `apps.js`, `PastChats`, `Waiting` rows (with the full-request wrap from Task 7), `useUsage`/`windowsOf`, `MemoryPane`.
  - The project list data: `useWorkspace`, with `fav` and per-project sessions.
- The Android app's Back calls `back.js`, which closes any open dialog, sheet, menu or listbox by sending Escape, and otherwise goes back in WebView history. Pushed screens must therefore be **URL history entries**, so Back (and the predictive back gesture) closes them with no Android change.
- `app/ui/shell.js` (501 lines) owns routing and the desktop workbench. The phone layout goes in its own files and shares the URL state. It must not grow `shell.js` into a bigger mix of both.
- E2E suites run on the staging stack (`test/stage.sh`). Phone checks run at 390×844. The existing suites' phone checks (`e2e.mjs`, `nav-e2e.mjs`, the Task 8 resize check in `workbench-e2e.mjs`) are updated to the new layout, not deleted.

## Approaches

- **A. A separate phone layout below 1000px (chosen by the owner).**
  - It has its own component tree: a tab pager, a pushed-screen stack and the four tab screens.
  - It reuses the existing panes.
  - Swiping uses native scroll snapping, so it feels like the phone's own scrolling.
  - The desktop is untouched.
  - Most new code, but each part is clean.
- **B. Rework today's phone flow inside `shell.js`.** Less new code. But today's flow is built around the side sheet and Home, and the new structure replaces most of it. It also tangles phone changes into the desktop routing file.
- **C. A plus an animation library** (e.g. Framer Motion) for spring physics. Adds a dependency for what scroll snapping already does natively. Only worth it if A's swipe feels wrong on the owner's phone.

## Design

### Shape

```
┌───────────────────────────┐        ┌───────────────────────────┐
│ Projects              ⌕   │        │ ‹  homebot · Fix login  ⋯ │
│ ★ homebot        ● 2      │  tap   │ ▓▓▓▓▓▓░░░░░  5h 38% left  │ ← thin 5h bar, red = left
│ ★ dashboard               │ ─────► │                           │
│ ● scraper     working     │        │  messages…                │
│ RECENT                    │        │                           │
│   notes · infra · site    │        │ ┌───────────────────────┐ │
│ All projects (14)       › │        │ │ Message Claude…    ➤  │ │
├───────────────────────────┤        │ └───────────────────────┘ │
│ ▣Projects ◷Overview ⚙Apps ⚙│        └───────────────────────────┘
└───────────────────────────┘           (pushed screen, no tab bar)
```

### Navigation

- **Tabs:** Projects, Overview, Apps, Settings, each with an icon and a label in the bottom bar. The bar clears the gesture area using `env(safe-area-inset-bottom)`.
  - The four tab screens sit side by side in a horizontal scroll-snap pager, one screen wide each. Swiping moves between them. Tapping a tab scrolls to it smoothly, or instantly under reduced motion.
  - The active tab is in the URL (e.g. `?tab=overview`; exact key left to the builder). A reload or shared link lands on the same tab. Switching tabs **replaces** the history entry rather than pushing one, so Back doesn't walk through tab switches.
- **Pushed screens:** a project, chat, file, folder, terminal, app, memory or past-chat view slides in from the right over the tabs. It covers the tab bar, has its own header with a back arrow, and sits on a new history entry.
  - Back (header arrow, Android back button or back gesture) pops it with a slide to the right.
  - Screens stack: project → chat → file. Each is one history entry.
  - On load, deep links open as the pushed screen on top of the tab that owns them:
    - `?s=`, `?new=`, `?path=`, `?file=` and `?term=` belong to Projects;
    - `?app=` belongs to Apps;
    - `?chat=` belongs to Settings → History;
    - `?memory=` belongs to Projects.
- **Motion:** pushes and pops slide (transform translateX) using the shared `--ease`, within 200–250 ms. Tab changes use the scroll snap. Nothing else animates on navigation. The Task 9 `page-in` fade is replaced by these slides on phones. Under reduced motion, everything is instant.

### Projects tab

- **Top group:** favourite projects (`fav`) and any project with a session that is working, waiting for you, or finished and not yet opened. Each row shows a dot for its state and a count when sessions are waiting. Favourites first, then by latest activity.
- **Recent:** the 3 most recently used projects not already in the top group. "Used" means the latest activity of any of its sessions or past chats (the builder picks the field the data already has).
- **All projects (n):** collapsed. It expands in place.
- **Header:** title "Projects", a search button (the existing command palette), and a "+" for Add project (the existing `ProjectDialog`). The connection dot moves here, at the left of the header, since the bottom status bar is gone.
- **Hidden projects** are listed at the end of "All projects", under a "Hidden" label.
- **Chats with no project** (the `'none'` group) appear as an "Other chats" row at the end of the top group when any exist. Otherwise they sit at the end of "All projects".
- **"Not yet opened"** is remembered on the phone in localStorage: the chat id and the time it was last seen. It doesn't sync with the desktop. A finished chat counts as unopened until it is opened on this device, or until 24 hours pass, the same window as Overview.
- **Tapping a project** pushes the **Project screen**:
  - Header with the project name and a ⋯ menu: the existing `ProjectMenu`, including Memory.
  - Two segments, **Chats | Files**. Chats is the default and lists the project's sessions (pinned first, then by activity), plus its terminals and side chats as rows. Parked or snoozed chats are folded under a "Parked (n)" row at the end.
  - A new-chat box is fixed at the bottom. Sending starts a chat in the project and pushes it.
  - **Files** shows the project folder in the existing Files pane. Opening a file pushes it.

### Chat screen

- **Header:** back arrow, the chat's name, the project name in small text, and a ⋯ menu (today's session panel actions plus **Usage**).
- **5-hour usage bar:**
  - 3px tall, full width, directly under the header.
  - **The fill shows the share of the 5-hour window left, as everywhere else in Homebot.** Owner's rule: a full-width red bar means 100% left, and no bar means nothing left. The fill is a red gradient (a deeper red to a lighter red along its length) that shrinks from the right as the window is used. The track behind it is the faint border colour, so the empty part still shows the window's full width.
  - A small label at the right end ("5h 38% left · resets 14:20") is always visible, in the 11px muted label style.
  - Applies to Claude chats. Codex chats show their own provider's 5-hour window if `useUsage` returns one; otherwise there's no bar.
- **⋯ → Usage** opens a sheet with the existing meters: the 5-hour and weekly windows with reset times, plus the existing usage history.
- The composer, with its red border for `!` commands, the model menu and permissions, is unchanged, apart from fitting the narrow width.

### Overview tab

Three sections, in this order, each hidden when empty (with a single "All quiet." when every section is empty):

1. **Usage:** the 5-hour and weekly windows, as meters with reset times, for each provider that reports usage. That's Claude, plus Codex when `useUsage('codex')` answers. Tapping opens the same Usage sheet.
2. **Needs you:** questions and permission requests across all sessions, as the existing compact `Waiting` rows with inline Allow/Deny and the full request text.
3. **Finished:** agents and chats that finished recently (the last 24 hours, newest first, at most 10). Tapping one opens that chat. Where "finished" comes from is left to the builder: the session state or `agentNews` the notification code already uses.

### Apps tab

Today's Apps screens (list, app detail, runs, logs), restyled to the phone tokens and placed in the tab. Opening an app or a run pushes a screen. No change to what they show: that's the next project.

### Settings tab

A grouped list. Each item pushes its screen:
- **Connectors:** MCP servers (`Customize`, mcp tab).
- **Plugins & skills:** `Customize`'s other tabs.
- **Credentials:** app secrets (the existing secrets list from Apps).
- **History:** `PastChats`.
- **Notifications:** on/off. In the Android app it uses the native permission; elsewhere it falls back to browser notifications.
- **Appearance:** theme.
- **About:** version, and the "Get the Android app" link when viewed in a browser.
- **Lock:** signs out, the same as today's Lock.

### Notifications in the Android app

- The page already calls the app's `notify(title, body, tag)` bridge when an agent finishes or needs you. Today that only happens after the user taps "Also notify me outside this tab".
- Inside the Android app, notifications are **on by default**. On first launch the page asks the app for permission via `askNotify()`. After that, every finished chat or agent posts "Done: ‹chat name›", and every question posts "Needs you: ‹chat name›".
- Tapping a notification opens that chat. This uses the deep link in the notification's intent; the builder confirms whether the existing `notify()` already does this and adds it if not.
- **When they post:** only while the app is in the background or the screen is off, as `tellSystem` in `app/ui/agents.js` decides today. While Homebot is on screen, the existing in-page toast and beep stay. The chat you're watching never notifies.
- **Tapping one opens that chat:** today it doesn't. `MainActivity.notify()` builds an intent with no deep link, and every notification shares request code 0 with `FLAG_UPDATE_CURRENT`. The fix:
  - put the chat's URL in the intent;
  - give each notification its own request code (e.g. from its tag);
  - load that URL in `onNewIntent`/`onCreate`.
  This is an Android change, so this project ships a new APK, **1.3.1** (versionCode 10301), built from main after the merge.
- Turning notifications off in Settings stops them.
- Browsers keep today's opt-in.

## Left to the builder

- The file split for the phone layout (expected: something like `app/ui/phone/{phone-shell,pager,stack,projects-tab,project-screen,overview-tab,settings-tab}.js`), and how it shares URL state with `shell.js`.
- The exact URL key for the active tab, and the history handling for the push stack, within the rules above.
- Pixel values (row heights for touch: 44px rows, a 56px bottom bar), the exact gradient stops, and the slide duration within 200–250 ms. Check these against screenshots at 390×844.
- Updating the existing phone e2e checks, plus new e2e coverage at 390px for:
  - swiping between tabs, and that a swipe inside the terminal or a code block doesn't switch tabs;
  - deep links opening as pushed screens, and Back popping them;
  - the Projects grouping (favourite/live, recent 3, collapsed rest);
  - the chat's 5-hour bar and ⋯ → Usage;
  - the Overview sections;
  - Settings items opening their screens;
  - reduced motion making slides instant.

## Calls made by the designer (check these)

- Notifications post only when the app is in the background; on screen, the existing toast and beep remain.
- Tapping a notification opens its chat, which needs Android 1.3.1.
- "Not yet opened" is per device, in localStorage, and expires after 24 hours.
- Hidden projects go at the end of All projects. Chats with no project get an "Other chats" row. Parked chats fold into "Parked (n)". Lock goes into Settings.
- Overview shows usage for every provider that reports it.

- The Projects top group includes projects whose sessions finished but haven't been opened. Reason: the owner wants "active" projects up top, and a fresh result counts.
- The bar's label is always shown.
- The connection dot moves into the Projects header.
- Terminals show inside a project's Chats list rather than in their own segment.
- Codex chats get a bar only if their 5-hour window is known.
- Notifications are on by default only inside the Android app.
- "Finished" in Overview means the last 24 hours, at most 10.
