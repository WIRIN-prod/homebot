# Audit backlog: the master checklist, sections 1 to 8

Made 2 January 2027 on branch `homebot/ux-sweep`, after the 80 findings of [REPORT.md](REPORT.md) were fixed. This file lists only what the checklist found on top of those.
Every route, dialog, drawer and state in the report was looked at again at 320, 390, 844 and 1440 px in light and dark, and Home, a chat, the Board, Files and Settings at 2560 px. Screenshots come from a throwaway copy with made-up data.
Most “before” pictures are the original audit’s, so they can also show gaps fixed since.


**0 of 28 done.** A box is ticked only when a screenshot of the fixed state exists.

| Done | ID | Severity | Section | Gap | Before | File / selector | Fix | After |
|---|---|---|---|---|---|---|---|---|
| [ ] | G01 | **P1** | 3 Navigation & copy | A waiting request shows only “Clean th…”: its name and what it wants share one line of the list. | [chats](chats/1440-populated-light.png) | `app/ui/session-row.js` `WaitingRow`, `em.blocked` | The name has its own line; what it asks and the project come under it. On a phone the answers go below the text. | not captured yet |
| [ ] | G02 | **P1** | 5 Status & recovery | A working chat could show no elapsed time: a turn the agent starts by itself never recorded when it began. | [chat](chat/390-working-dark.png) | `agents/hub.js` `state` event; `.msg-working` in `app/ui/chat.js` | Note the start whenever a chat begins to work. | not captured yet |
| [ ] | G03 | **P1** | 8 Data & permissions | Two tabs (or you and an agent) can edit the same ticket, board settings or rules file. The last Save wins and the other change is gone without a word. | [ticket](ticket/1440-epic-light.png) | `app/ui/tasks.js` `saveEdit`, `Settings`; `app/ui/memory.js` `write`; `agents/tasks.js` `edit`, `saveBoard`; `agents/memory.js` | Send what the change was made from. If it changed meanwhile, nothing is saved and a dialog offers “Save mine over it” or “Go on editing”. A ticket sends only the fields you changed. | not captured yet |
| [ ] | G04 | **P1** | 4 Flow & speed | A half-written new ticket is lost on reload or Back. | [board](board/390-new-ticket-light.png) | `app/ui/tasks.js` `NewTicket` | Keep title and description in this browser until the ticket is added or Cancel is pressed. | not captured yet |
| [ ] | G05 | **P1** | 7 Responsive | “Schedule a message”: the Schedule button is below the edge of the dialog at 390 px. | [scheduled](scheduled/390-run-later-dialog-light.png) | `components/ui/dialog.jsx` `DialogFooter`, `DialogContent` | Buttons stick to the bottom of every dialog, and no dialog is taller than the screen. | not captured yet |
| [ ] | G06 | **P1** | 2 Hierarchy | The zoom buttons of a graph cover its steps. | [workflows](workflows/390-populated-light.png) | `app/globals.css` `.react-flow__controls`; `app/ui/graph.js` `BAR` | The buttons have a strip of their own under the drawing. | not captured yet |
| [ ] | G07 | **P2** | 1 Layout | No focus mode: the rail, the list, tabs and status bar always take space from a chat, board, file or log. | [chat](chat/1440-finished-light.png) | `app/ui/shell.js` `toggleFocus`; `.workspace-focus` in `app/globals.css` | A Focus button in the title bar, Ctrl+Shift+F and a command in the palette. | not captured yet |
| [ ] | G08 | **P2** | 1 Layout | The list beside the rail has one fixed width, so long names are cut and cannot be given room. | [chats](chats/1440-populated-dark.png) | `app/ui/list-handle.js`, `app/ui/shell.js` | Drag its edge, or use the arrow keys on it; the width is remembered. | not captured yet |
| [ ] | G09 | **P2** | 1 Layout | Hiding the navigation is forgotten on reload, and its shortcut (Ctrl+B) is written nowhere. | [chats](chats/1440-populated-light.png) | `app/ui/shell.js` `SidebarProvider`; `app/ui/nav.js` | Remember it; name the shortcut in the button’s tooltip. | not captured yet |
| [ ] | G10 | **P2** | 3 Navigation & copy | The title bar says “⌂ Home” on every page, so it reads as the place you are in. | [board](board/1440-populated-light.png) | `app/ui/shell.js` `.title-bar` | A house icon, then the name of the page you are on. | not captured yet |
| [ ] | G11 | **P2** | 3 Navigation & copy | “Home command center” is an internal name; everywhere else the page is Home. | [home](home/1440-populated-light.png) | `app/ui/home.js` `h1` | “Home”. | not captured yet |
| [ ] | G12 | **P2** | 3 Navigation & copy | The phone’s usage strip says “5h 32% left” and is red with a third still left. | [chat](chat/390-finished-light.png) | `app/ui/phone/usage-bar.js` `.five-hour-bar` | “Claude: 32% left these 5 hours, resets 5:35 PM”. Red only at 20% or less. | not captured yet |
| [ ] | G13 | **P2** | 3 Navigation & copy | The app list shows raw schedules (“0 7 * * * Asia/Kolkata”) while the cards say “Every day at 07:00”. | [apps](apps/1440-populated-light.png) | `app/ui/apps.js` `.app-row` | The same words as the card (`startsBy`). | not captured yet |
| [ ] | G14 | **P2** | 3 Navigation & copy | The audit log shows <code>terminal.open</code>, and on a phone cuts who did it to “stage@exa…”. | [settings-audit](settings-audit/390-populated-light.png) | `lib/audit.js`; `app/ui/audit.js` `.audit-row` | “Opened a terminal”; the person gets a line of their own. | not captured yet |
| [ ] | G15 | **P2** | 3 Navigation & copy | Two chats whose names start alike are still cut before they differ. | [chats](chats/1440-populated-light.png) | `app/ui/session-row.js` `long` | Three lines for names that start like another; full name on hover. | not captured yet |
| [ ] | G16 | **P2** | 7 Responsive | Phone message box: with a long permission name, Send or Stop drops to a second row. | [chat](chat/390-working-light.png) | `app/globals.css` `.composer-tools` | One row; the permission name shortens instead. | not captured yet |
| [ ] | G17 | **P2** | 7 Responsive | Phone Files: the actions sit on a row of their own above the filter. | [files](files/390-folder-light.png) | `app/ui/files.js` breadcrumb | Path and Actions share one row. | not captured yet |
| [ ] | G18 | **P2** | 7 Responsive | Phone Apps: “Your apps” wraps beside the search box; on the Dashboard five counts are squeezed so their labels touch. | [apps](apps/390-populated-light.png) | `app/ui/apps-home.js`; `app/ui/apps-screens.js` `.state-tab` | Keep the title on one line; three counts a row. | not captured yet |
| [ ] | G19 | **P2** | 2 Hierarchy | New ticket: fields and help text run the full width of a desktop window. | [board](board/1440-new-ticket-light.png) | `app/ui/tasks.js` `TicketForm` | At most 48 rem wide. | not captured yet |
| [ ] | G20 | **P2** | 1 Layout | A running step’s log stops following once you scroll up, with no way back to the end. | [pipelines](pipelines/1440-running-light.png) | `app/ui/pipeline-run.js` `Log`, `.log-latest` | A “Latest” button while you are away from the end. | not captured yet |
| [ ] | G21 | **P2** | 4 Flow & speed | Up and Down do nothing in the lists of chats, apps, settings, files and tickets; only Tab moves, one stop per row. | [files](files/1440-folder-light.png) | `lib/arrows.js`; `aside` in `app/ui/side-bar.js`; `.file-grid`; `.ticket-card` | Up, Down, Home and End move between rows. | not captured yet |
| [ ] | G22 | **P2** | 6 Accessibility | Screen readers: most desktop pages have no level-one heading, the list is outside every landmark, and lists on the phone’s Chats lose their list role. | [board](board/1440-populated-light.png) | `app/ui/*.js` headings; `aside.context-list`; `app/ui/phone/projects-tab.js`; `components/ui/command.jsx` | One `h1` per page, sections under it in order, the list is a named landmark. | not captured yet |
| [ ] | G23 | **P2** | 6 Accessibility | Tabs not chosen are grey on grey at 4.07 to 1 in the light theme; 4.5 is needed. | [app-detail](app-detail/1440-failed-light.png) | `components/ui/tabs.jsx` | Use the muted text colour every other label uses. | not captured yet |
| [ ] | G24 | **P2** | 6 Accessibility | On a phone, Close in side sheets, the buttons of the session panel, steps, audit rows and “scroll to end” are 24 to 38 px high. | [chat](chat/390-session-panel-light.png) | `app/globals.css`, coarse-pointer block | At least 44 px. | not captured yet |
| [ ] | G25 | **P2** | 8 Data & permissions | Unsaved board settings and ticket edits are dropped without asking when you leave the page. | [board](board/1440-settings-light.png) | `app/ui/forms.js` `useUnsaved` | Ask “Leave without saving?” as the other editors do. | not captured yet |
| [ ] | G26 | **P2** | 8 Data & permissions | Pages jump while they load: on the phone’s Home most of the screen moves (layout shift 0.58), in Files 0.36, on a new chat 0.21, on the desktop’s Home 0.18. Above 0.1 is felt as a jump. | [home](home/390-loading-light.png) | `app/ui/home.js`, `app/ui/phone/overview-tab.js`, `app/ui/new-chat.js`, `hooks/use-mobile.js` | Placeholders the size of what comes, and the phone or desktop layout chosen before the first paint. Now 0.00, 0.05, 0.07 and 0.03. | not captured yet |
| [ ] | G27 | **P2** | 8 Data & permissions | A folder with 1,500 files draws every row at once (16,800 page elements), which makes the filter and scrolling slow. | [files](files/390-folder-light.png) | `app/ui/files.js` `PAGE` | 300 rows, then “Show 300 more of 1,500”. The filter still searches all of them. Now 3,600 elements. | not captured yet |
| [ ] | G28 | **P2** | 2 Hierarchy | In the dark theme every graph (workflow, live view, app canvas) is drawn in the VS Code look’s greys, whatever look you chose. | [workflows](workflows/1440-populated-dark.png) | `app/globals.css` `:root.dark` | The dark colours belong to the page only, so the graph takes those of the look. | not captured yet |

## What was looked at

Each page against each section. A number is a gap above; “ok” means it was checked and nothing more was found after the report’s fixes. App-wide gaps (G05, G07 to G10, G21 to G24) count for every page and are listed once, under “Every page”.

| Page | 1 Layout | 2 Hierarchy | 3 Navigation & copy | 4 Flow & speed | 5 Status & recovery | 6 Accessibility | 7 Responsive | 8 Data & permissions |
|---|---|---|---|---|---|---|---|---|
| Every page | G07, G08, G09 | ok | G10 | G21 | ok | G22, G23, G24 | G05 | ok |
| Apps and app detail | ok | ok | G13 | ok | ok | ok | G18 | ok |
| Board | ok | G19 | ok | G04 | ok | ok | ok | G25 |
| Chat | ok | ok | G12 | ok | G02 | ok | G16 | ok |
| Chats and projects | ok | ok | G01, G15 | ok | ok | ok | ok | ok |
| Settings (all pages) | ok | ok | G14 | ok | ok | ok | ok | ok |
| Files | ok | ok | ok | ok | ok | ok | G17 | G27 |
| Home | ok | ok | G11 | ok | ok | ok | ok | G26 |
| Sign-in and join | ok | ok | ok | ok | ok | ok | ok | ok |
| Memory | ok | ok | ok | ok | ok | ok | ok | G03 |
| New chat | ok | ok | ok | ok | ok | ok | ok | ok |
| Pipelines | G20 | G06 | ok | ok | ok | ok | ok | ok |
| Scheduled | ok | ok | ok | ok | ok | ok | ok | ok |
| Search | ok | ok | ok | ok | ok | ok | ok | ok |
| Terminal | ok | ok | ok | ok | ok | ok | ok | ok |
| Ticket | ok | G06, G28 | ok | ok | ok | ok | ok | G03 |
| Workflows | ok | G06, G28 | ok | ok | ok | ok | ok | ok |

## Looked at and left as it is

- **Colour mode “System”.** Light and dark are chosen in Settings and remembered; following the device was not added.
- **Pure black for OLED.** The darkest look is `#0a0a0a` (Graphite). Nothing in the app needs true black.
- **Undo after a delete.** Deletes name what goes and ask first. An undo would need the services to keep deleted things for a while.
- **Virtual scrolling.** Long lists load in pages instead; the longest page measured is 3,600 elements.
- **Edits at the same time.** Tickets, board settings and rules files are checked before saving. Files themselves cannot be edited in Homebot.

## Not checked

- A real phone, a real screen reader, Safari and Firefox. Everything was measured in Chromium with phone sizes and touch switched on; accessibility was measured with axe and the keyboard.

