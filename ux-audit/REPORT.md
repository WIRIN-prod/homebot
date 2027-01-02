# Homebot UX audit

Audited 2 January 2027, at commit `5ab477f`. The fixes are on the branch `homebot/ux-sweep`, each with an after picture in the checklist at the end. They are not merged or deployed. Later gaps, found with the eight-section checklist, are in [AUDIT_BACKLOG.md](AUDIT_BACKLOG.md). The findings below describe the app **before** the fixes.

## Executive summary

| Severity | Findings |
|---|---|
| P0 Blocker | 2 |
| P1 High friction | 26 |
| P2 Polish / UX debt | 52 |
| **Total** | **80** |

Layout is in good shape: no page scrolls sideways at any of the four widths, chat drafts survive Tab, Shift+Tab, switching chats and reloading, and every control reached in the keyboard test had a focus style. The problems are mostly about trust: the app says things that are not quite true, or hides the one fact the user needs.

### The three fixes that help most

1. **Make approvals honest and safe** (U10, U11, U26). Name the project, send risky commands to the chat for review, say why Allow is missing, and never say “Ran” before it ran. Three small files: `session-row.js`, `home.js`, `lib/chat.js`.
2. **Show the failure itself, everywhere** (U12, U28, U46, U52, U60, U61). One rule for chats, tickets, pipelines and apps: say what failed, show the failing line, link to the full output, offer Try again.
3. **One better error box** (U01, U13, U21, U78, U76). Change `lib/said.js` and `Problem` in `forms.js` once: plain sentence, always a Retry, the id behind “Copy error details”.

## How this was checked

- A separate throwaway copy of Homebot with made-up projects and stand-in agents. No real chats, accounts or data were used, and the live app was not touched.
- 1429 screenshots: 1020 at window size and 409 `-full` ones showing the whole scrolled page. Name: `<route>/<width>-<state>-<theme>.png`.
- Widths: 320×640, 390×844, 844×390 (phone held sideways) and 1440×900, each in light and dark.
- Automatic accessibility check (axe) at 390 and 1440, size measurements at every width, and a keyboard test of Home, a chat and the Run later dialog.
- **Forced states.** Loading, offline, send-failed and error pictures were made by blocking or replacing the server’s answers, as was the wrong-password message. `ticket/*-failed-mocked-*`, `apps/*-empty-*`, `sign-in/*-first-account-*` and the skills list use made-up data.
- **Limits.** One browser (Chromium). No real phone, no screen reader, and no real first-time users. Two-step sign-in, password reset by mail, team pages with teams in them, and the Android app’s own screens were not captured.

### Already changed since this audit

Commits `15c807d` and `821d2e3`, made in another session, are on `main`. They say they fix: the session panel and terminal panel sharing one saved setting, flickering `@` file suggestions, Ctrl+K inside dialogs, the repeated “Agent” label, two-line titles cut off in phone chat headers, the phone’s new-chat box looking disabled, and pale ticket labels. They are **not counted above** and **not confirmed here**: no new screenshots were taken of them.

## Per-page breakdown

### App-wide (shell, shared components)

States captured: every route.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U01 | **P1** | 5 Failure & recovery | Every error ends in a raw id, e.g. “(request f275036c-28b5-…)”. It is often longer than the message, and a first-time user cannot tell what to do with it. | [board/390-error-light](board/390-error-light.png)<br>[sign-in/320-error-light](sign-in/320-error-light.png)<br>[home/1440-error-light](home/1440-error-light.png)<br>`lib/said.js`; `app/ui/forms.js:33` | Show the sentence only. Put the id behind a small “Copy error details” button. |
| U02 | **P1** | 6 Friction & a11y | With a keyboard, a chat is more than 45 Tab presses away on desktop: the rail and every row of the chat list come first, and there is no skip link. | [chat/1440-finished-light](chat/1440-finished-light.png)<br>`app/ui/shell.js` (no “Skip to” anywhere in `app/`) | Add a “Skip to content” link as the first focusable item, pointing at the main pane. |
| U03 | **P1** | 4 Navigation & labels | Chat titles are cut at 60 characters with no “…”, and lists cut the end again. Two chats, “…queue: consumer si” and “…queue: producer si”, look the same in the sidebar. | [chats/1440-populated-light](chats/1440-populated-light.png)<br>[chat/1440-send-failed-light](chat/1440-send-failed-light.png)<br>`agents/hub.js:192,457,719`; `app/ui/session-row.js` | Cut at a word and add “…”. In rows, let a title use two lines when another title starts the same way. |
| U04 | **P2** | 2 Density | Desktop stacks a title bar, a tab strip and a page header, so the chat name appears up to four times (title bar, tab, header, sidebar) before any content. | [chat/1440-finished-dark](chat/1440-finished-dark.png)<br>[chat/1440-steps-open-light](chat/1440-steps-open-light.png)<br>`app/ui/shell.js:617-626` | Drop the name from the title bar when the tab strip is showing. |
| U05 | **P2** | 4 Navigation & labels | The account button shows “5”: the first character of the user id, not of a name. It reads like a count of something. | [home/1440-populated-light](home/1440-populated-light.png)<br>`app/ui/shell.js:624` | Use the first letter of the name or email, or a person icon. |
| U06 | **P2** | 4 Navigation & labels | The status bar says “5h 32% · wk 15%” in red. Nothing says whether that is used or left, or of what. | [home/1440-populated-dark](home/1440-populated-dark.png)<br>`app/ui/usage.js:65` | “Claude: 15% left this week”. Colour only the window that is low. |
| U07 | **P2** | 6 Friction & a11y | Touch sizes are enlarged below 768 px, but the phone layout runs up to 999 px. On a phone held sideways, “Actions” is 24×24, the Board row 32 high and “All projects” 26 high. | [home/844-populated-light](home/844-populated-light.png)<br>[chats/844-populated-light](chats/844-populated-light.png)<br>`max-md:` classes, e.g. `app/ui/session-row.js:71` | Use one custom breakpoint for “phone shell” (below 1000 px) for these sizes. |
| U08 | **P2** | 6 Friction & a11y | Screen readers: the tab strip is a `tablist` containing plain buttons (axe: critical). The names of Search, Chats, Board and the account button leave out their visible text. Phone screens have no `main` landmark. | [app-detail/1440-canvas-light](app-detail/1440-canvas-light.png)<br>[apps/390-empty-light](apps/390-empty-light.png)<br>`app/ui/tab-strip.js:12`; `app/ui/side-bar.js:31`; `app/ui/phone/phone-shell.js` | Move the close buttons out of the tablist, start each label with the visible text, and wrap the active phone page in `<main>`. |
| U09 | **P2** | 6 Friction & a11y | Red error text on its pink box has contrast 4.18–4.45 in the light theme, and grey text on grey panels 4.07. Normal text needs 4.5. | [app-detail/390-failed-light](app-detail/390-failed-light.png)<br>[board/390-error-light](board/390-error-light.png)<br>destructive and muted colours in `app/globals.css` | Darken both light-theme colours slightly. |

### Home

States captured: populated, empty, loading, error, notice, menu-open, two-people, privacy-notice.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U10 | **P0** | 3 Status & trust | One click on Home runs <code>rm -rf … && curl … \| sh</code>. The card does not name the project or folder, gives no risk cue, and makes “Allow” the brightest button on the page. It looks as safe as allowing <code>ls</code>. | [home/1440-populated-light](home/1440-populated-light.png)<br>[home/390-two-people-dark](home/390-two-people-dark.png)<br>[home/844-populated-light](home/844-populated-light.png)<br>`app/ui/session-row.js:62-79`; `app/ui/home.js` | Name the project on the card. For commands that delete, pipe a download to a shell or use sudo, replace Allow with “Review” and open the chat. |
| U11 | **P1** | 3 Status & trust | At 320 px and in the desktop sidebar the same card offers only “Deny”. Allow is hidden because the command does not fit, but nothing says so, so it looks as if refusing is the only choice. | [home/320-populated-dark](home/320-populated-dark.png)<br>[chats/1440-populated-light](chats/1440-populated-light.png)<br>`app/ui/session-row.js:75` (`invisible`) | Show “Review to allow” in that spot, opening the chat. |
| U12 | **P1** | 3 Status & trust | “Fix the login page” has a green ✓ under Finished although its <code>npm test</code> step failed. The user learns of the failure only by opening the chat and unfolding the steps. | [home/1440-two-people-light](home/1440-two-people-light.png)<br>[chat/1440-steps-open-light](chat/1440-steps-open-light.png)<br>`app/ui/home.js`; `lib/overview.js`; `app/ui/steps.js:74` | Carry the failed-step count to the row: “Finished · 1 step failed” in amber. |
| U13 | **P1** | 5 Failure & recovery | Phone: when the agent service is down, Home says only “Can’t reach the terminal server.” It looks as if nothing is waiting, and there is no retry. | [home/390-error-light](home/390-error-light.png)<br>`app/ui/phone/overview-tab.js:32-36` | Show the agent-service error first, with Retry, as desktop Home does. |
| U14 | **P1** | 1 Hierarchy | First run has no next step. Desktop says “All caught up” and tells the user to go to Files and find “Add project”; phone says “Nothing is open.” Neither has a button, and a solo owner never sees the Welcome screen. | [home/1440-empty-light](home/1440-empty-light.png)<br>[home/390-empty-light](home/390-empty-light.png)<br>`app/ui/home.js:171,174`; `app/ui/phone/overview-tab.js:38`; `app/ui/welcome.js:12` | When there are no projects, show one card: “Add your first project”, with the button. |
| U15 | **P1** | 4 Navigation & labels | “Status” and “Continue” on a project look like navigation, but each sends a message to the agent at once. Clicking the project name starts a new chat instead of opening the project. | [home/1440-populated-dark-full](home/1440-populated-dark-full.png)<br>`app/ui/home.js:66,88-89` | Label them “Ask for status” and “Tell it to continue”. Make the name open the project. |
| U16 | **P2** | 3 Status & trust | A ticket the user stopped sits under “Needs you” with a red ✕, as if it had failed. | [home/390-two-people-dark](home/390-two-people-dark.png)<br>[ticket/390-stopped-dark](ticket/390-stopped-dark.png)<br>`agents/tasks.js:1005-1010` | Show “Stopped by you” in grey, outside Needs you. |
| U17 | **P2** | 3 Status & trust | Phone loading shows only the Scheduled card on an empty page. Desktop errors leave grey loading bars running under the error, as if it were still trying. | [home/390-loading-dark](home/390-loading-dark.png)<br>[home/1440-error-light](home/1440-error-light.png)<br>`app/ui/phone/overview-tab.js`; `app/ui/home.js` | Use the desktop skeletons on the phone, and remove them once the load has failed. |
| U18 | **P2** | 5 Failure & recovery | The usage card tells the user to run <code>codex login --device-auth</code> but offers no way to do it. | [home/1440-empty-light](home/1440-empty-light.png)<br>`app/ui/usage.js` | Add “Sign in to Codex”, opening the existing agent-accounts screen or a terminal. |
| U19 | **P2** | 2 Density | “Run later” appears in the header as the main action, again under Scheduled, and once per project. | [home/1440-populated-dark-full](home/1440-populated-dark-full.png)<br>`app/ui/home.js:92,159`; `app/ui/schedule-dialog.js:50` | Keep it under Scheduled and in the project menu. The header’s main action is New chat. |
| U20 | **P2** | 4 Navigation & labels | The first thing a second user makes the owner see is “Administrators can read your chats”, shown to the administrator, over whatever they were doing. | [home/390-privacy-notice-light](home/390-privacy-notice-light.png)<br>`app/ui/reads-notice.js:16` | Word it for the reader: “You can now read members’ chats; each reading is logged.” |

### Chats list and projects

States captured: chats: populated, past-open, by-status, loading, error; project: populated, new-dialog, edit-dialog.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U21 | **P1** | 5 Failure & recovery | If the chat list fails to load there is no retry, and desktop still offers an empty “What are we working on?” with no message box. | [chats/390-error-dark](chats/390-error-dark.png)<br>[chats/1440-error-light](chats/1440-error-light.png)<br>`app/ui/projects.js`; `app/ui/phone/projects-tab.js` | Pass `onRetry` to the existing Problem box, and say in the new-chat pane that the agent service is down. |
| U22 | **P2** | 4 Navigation & labels | The phone tab is called “Chats” but lists projects. To reach a running chat the user must guess its project. | [chats/390-populated-light](chats/390-populated-light.png)<br>`app/ui/phone/projects-tab.js`; `app/ui/phone/phone-shell.js` | Put working and waiting chats at the top of this tab, above the projects. |
| U23 | **P2** | 4 Navigation & labels | “All projects (1)” appears under three listed projects. The 1 counts only the remaining or hidden ones. | [chats/390-populated-light](chats/390-populated-light.png)<br>`app/ui/phone/projects-tab.js:71` | “Other projects (1)”, or “Hidden (1)” when all of them are hidden. |
| U24 | **P2** | 4 Navigation & labels | Switching the sidebar from Projects to Status also removes “New project” and each project’s menu, with no hint of where they went. | [chats/1440-by-status-light](chats/1440-by-status-light.png)<br>`app/ui/projects.js:212` | Keep “New project” at the bottom in both views. |
| U25 | **P2** | 2 Density | Adding or editing a project shows a folder browser, app address, build folder, test command, files to copy and setup at once. | [project/1440-edit-dialog-light](project/1440-edit-dialog-light.png)<br>[project/390-new-dialog-light](project/390-new-dialog-light.png)<br>`app/ui/projects.js` (ProjectDialog) | Show Folder and Name; fold the rest under “Build and test settings”. |

### Chat

States captured: finished, working, needs-approval, needs-answer, limit-reached, long-title, subagent, elements, forms, steps-open, changes, session-panel, menus, past, closed, loading, offline, send-failed.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U26 | **P0** | 3 Status & trust | While the agent is still asking permission, the chat already says “Ran a command” above it. For a destructive command, the user is told it has happened. | [chat/390-needs-approval-light](chat/390-needs-approval-light.png)<br>[chat/1440-needs-approval-dark](chat/1440-needs-approval-dark.png)<br>`lib/chat.js:325-340` (`stepSummary`, past tense only) | While a step is waiting or running, say “Wants to run a command” or “Running a command”. |
| U27 | **P1** | 3 Status & trust | “Working” is all a long run shows: no elapsed time, no current step. The user cannot tell slow from stuck, and Stop is an unlabelled square. | [chat/390-working-dark](chat/390-working-dark.png)<br>[chat/1440-working-light](chat/1440-working-light.png)<br>`app/ui/chat.js:467`; `app/ui/composer.js:192` | “Working · 2m 14s · npm test”, and the word “Stop” on the button. |
| U28 | **P1** | 5 Failure & recovery | Failed steps are folded into a grey line, with “1 failed” at its end. Seeing the output takes two more clicks, and nothing jumps to it. | [chat/390-past-dark](chat/390-past-dark.png)<br>[chat/1440-steps-open-light](chat/1440-steps-open-light.png)<br>`app/ui/steps.js:74-104` | Make “1 failed” a button that unfolds the group and opens that step. |
| U29 | **P1** | 7 Responsive | On a phone held sideways, header, git bar and message box leave about a third of the height for the chat, and an approval pushes the message box partly off screen. | [chat/844-needs-approval-dark](chat/844-needs-approval-dark.png)<br>`app/ui/composer.js`; `app/ui/git-bar.js` | Below 500 px height, hide the git bar and keep the message box to one line until focused. |
| U30 | **P2** | 2 Density | At 320 px the git bar and message box fill about half the screen. Attach, dictate, permissions, model, agent and tasks all compete with the text. | [chat/320-finished-light](chat/320-finished-light.png)<br>[chat/320-commands-dark](chat/320-commands-dark.png)<br>`app/ui/composer.js`; `app/ui/git-bar.js` | Put model and agent in one “Options” button on phones, and the git bar in the chat menu. |
| U31 | **P2** | 5 Failure & recovery | A failed send keeps the text (good), but the error has no Retry and does not say the text was kept. | [chat/390-send-failed-dark](chat/390-send-failed-dark.png)<br>`app/ui/chat.js` (`.chat-error`) | “Not sent. Your message is still in the box.” with Retry. |
| U32 | **P2** | 5 Failure & recovery | “That session is closed.” offers only “Back to files”, which has nothing to do with the chat. | [chat/390-closed-session-light](chat/390-closed-session-light.png)<br>`app/ui/shell.js:554` | Offer “Open in Past chats” and “New chat”. |
| U33 | **P2** | 3 Status & trust | Reaching the limit is said twice, by a note and by a card, and Home lists the chat as “Recent” instead of paused. | [chat/390-limit-reached-light](chat/390-limit-reached-light.png)<br>[home/1440-populated-light](home/1440-populated-light.png)<br>`app/ui/chat.js`; `lib/overview.js` | Keep the card, which has the time and the actions, and show “Paused until 2:40 PM” on Home. |
| U34 | **P2** | 6 Friction & a11y | The branch and “Last commit” buttons are 24 px high at both phone sizes, next to Push. | [chat/390-finished-light](chat/390-finished-light.png)<br>[chat/844-finished-light](chat/844-finished-light.png)<br>`app/ui/git-bar.js` | Give them the 44 px minimum on the phone layout. |

### New chat

States captured: empty, populated.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U35 | **P2** | 2 Density | Before typing, the user meets a project picker, three agents, a folder path, “Own branch”, a git bar, permissions and a model. | [new-chat/1440-populated-light](new-chat/1440-populated-light.png)<br>[new-chat/390-populated-light](new-chat/390-populated-light.png)<br>`app/ui/new-chat.js`; `app/ui/composer.js` | Show project and message box first. Put agent, model and branch in one “Claude · Ask before acting” summary that opens. |

### Scheduled

States captured: list (nothing scheduled), populated, run-later-dialog.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U36 | **P1** | 6 Friction & a11y | Pressing Esc in “Run later” throws away the message being written, without asking. Focus is also lost to the page instead of returning to the button. | [scheduled/320-run-later-dialog-light](scheduled/320-run-later-dialog-light.png)<br>[scheduled/1440-run-later-dialog-light](scheduled/1440-run-later-dialog-light.png)<br>`app/ui/schedule-dialog.js:59-68` | Keep the draft as the chat box does, and return focus to the opener. |
| U37 | **P2** | 4 Navigation & labels | Every scheduled run has the same bold title, “New Claude chat in Garden shop”; the actual task is the small grey line. | [scheduled/1440-populated-dark](scheduled/1440-populated-dark.png)<br>[scheduled/390-populated-light](scheduled/390-populated-light.png)<br>`app/ui/schedule-dialog.js:42` | Make the message the title, with project, agent and time under it. |
| U38 | **P2** | 5 Failure & recovery | A scheduled run can only be deleted with an unlabelled ×. It cannot be edited or run now. | [scheduled/390-populated-light](scheduled/390-populated-light.png)<br>`app/ui/schedule-dialog.js` | Open the filled-in Run later form when a row is tapped. |
| U39 | **P2** | 4 Navigation & labels | One feature has three names: “Scheduled”, “Scheduled chats” and “Run later”. | [scheduled/1440-list-light](scheduled/1440-list-light.png)<br>`app/ui/schedule-center.js:16`; `app/ui/schedule-dialog.js:90` | Use “Scheduled” for the list and “Schedule a message” for the action. |

### Board

States captured: populated, empty, filter-none, new-ticket, settings, loading, error.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U40 | **P1** | 4 Navigation & labels | A filter that matches nothing shows seven empty columns saying “No tickets”. The board looks as if the work is gone, and nothing says a filter is on. | [board/1440-filter-none-dark](board/1440-filter-none-dark.png)<br>[board/390-filter-none-dark](board/390-filter-none-dark.png)<br>`app/ui/tasks.js:595-602,655` | “No tickets match ‘zzqqxx’” with “Clear filter”, in place of the columns. |
| U41 | **P1** | 4 Navigation & labels | Board settings has a box containing only “0” under every column. It is the limit of running sessions, but its name exists only for screen readers and as a hover hint. | [board/390-settings-light](board/390-settings-light.png)<br>`app/ui/tasks.js:91` | Add a visible label, “Running at once (0 = no limit)”. |
| U42 | **P2** | 7 Responsive | The phone Board spends about 190 px on navigation, New ticket, project, filter and column tabs before the first ticket. At 320 px the settings icon drops to a second row. | [board/320-populated-light](board/320-populated-light.png)<br>[board/390-populated-light](board/390-populated-light.png)<br>`app/ui/tasks.js:645-665` | One row: title, New ticket and a menu with Workflows, Pipelines, Settings and Filter. |
| U43 | **P2** | 2 Density | New ticket asks nine things at once, and Start is below the fold on a phone. | [board/390-new-ticket-dark-full](board/390-new-ticket-dark-full.png)<br>`app/ui/tasks.js:214` | Show project, title and description; fold the others under “More”. |
| U44 | **P2** | 4 Navigation & labels | Hidden projects such as “Old website” are still listed in the Board sidebar. | [board/1440-filter-none-dark](board/1440-filter-none-dark.png)<br>`app/ui/shell.js:470` | Leave hidden projects out, as the chat list does. |

### Ticket

States captured: not-started, asks, finished, stopped, failed (mocked), epic, gone.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U45 | **P1** | 1 Hierarchy | On phones “+ New ticket” is the largest, brightest button on every ticket, above the ticket’s own Start, Continue and Send answers. | [ticket/390-asks-dark](ticket/390-asks-dark.png)<br>[ticket/390-epic-light](ticket/390-epic-light.png)<br>`app/ui/tasks.js:662` | Show New ticket only on the board itself. |
| U46 | **P1** | 5 Failure & recovery | A failed ticket states the same error twice, offers “Continue” instead of “Try again”, and has no link to the failed step’s output. | [ticket/390-failed-mocked-light](ticket/390-failed-mocked-light.png)<br>[ticket/1440-failed-mocked-dark](ticket/1440-failed-mocked-dark.png)<br>`app/ui/tasks.js` | One error box: what failed, “Show the output”, “Try again”. |
| U47 | **P2** | 3 Status & trust | The badge “Needs you · running” says two opposite things. | [ticket/390-asks-dark](ticket/390-asks-dark.png)<br>`app/ui/tasks.js` | “Waiting for your answers”. |
| U48 | **P2** | 1 Hierarchy | On a finished ticket, Merge and “Pull request” are the faintest items in a row of six; “Send back” stands out more. | [ticket/390-finished-light](ticket/390-finished-light.png)<br>`app/ui/tasks.js` | Make Merge the main button, with the pull request beside it. |
| U49 | **P2** | 4 Navigation & labels | “Forget” does not say that it deletes the ticket. | [ticket/390-stopped-dark](ticket/390-stopped-dark.png)<br>`app/ui/tasks.js:490` | “Delete”, with the existing confirmation. |
| U50 | **P2** | 5 Failure & recovery | A ticket that no longer exists offers “Retry”, which can never work. | [ticket/390-gone-light](ticket/390-gone-light.png)<br>`app/ui/tasks.js` | “This ticket was deleted.” with “Back to the board”. |

### Workflows

States captured: populated.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U51 | **P2** | 7 Responsive | On a phone the workflow graph is shrunk until its text is unreadable (about 5 px). | [workflows/390-populated-dark](workflows/390-populated-dark.png)<br>`app/ui/workflow-editor.js:92` | Lay it out top to bottom on narrow screens, as the live view already does. |

### Pipelines

States captured: empty, populated, running, failed-run.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U52 | **P1** | 5 Failure & recovery | A failed run shows the last 12 lines, and here they are all “ok 80 … ok 90”. The real failure, “not ok 61 – expected 12, got 15”, is not on screen, and nothing says the log is cut. | [pipelines/1440-failed-run-light](pipelines/1440-failed-run-light.png)<br>[pipelines/390-failed-run-light](pipelines/390-failed-run-light.png)<br>`app/ui/pipeline-run.js:126-127` | Start the excerpt at the first line that looks like a failure, mark it, and add “Show full log”. |
| U53 | **P1** | 1 Hierarchy | Pipelines opens on a long settings form. “Last runs”, the part people come to check, is at the very bottom, several screens down on a phone. | [pipelines/390-populated-light-full](pipelines/390-populated-light-full.png)<br>`app/ui/pipelines.js:105` | Put Last runs and Run now first; fold the steps under “Edit pipeline”. |
| U54 | **P2** | 7 Responsive | The zoom buttons cover the first step of the graph, hiding its state. | [pipelines/844-failed-run-light](pipelines/844-failed-run-light.png)<br>[ticket/1440-asks-light](ticket/1440-asks-light.png)<br>`app/ui/graph.js:31`; `app/ui/live-view.js:89` | Put the controls outside the drawing area. |

### Apps (list, dashboard, runs, flows)

States captured: apps: populated, empty, loading, error, new-app, dashboard, runs, flows.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U55 | **P1** | 4 Navigation & labels | On phones the dashboard shows five boxes, “3 0 2 1 0”, without names. Only a thin coloured line hints which one means Failed. | [apps/390-dashboard-dark](apps/390-dashboard-dark.png)<br>[apps/320-dashboard-light](apps/320-dashboard-light.png)<br>`app/ui/apps-screens.js:73-74` (`@max-lg:hidden`) | Show the names on all widths; wrap to two rows if needed. |
| U56 | **P1** | 3 Status & trust | “✓ 4 of 4 apps running” in green sits beside three failed runs. It means the service is up, but reads as “all is well”. | [apps/1440-dashboard-dark](apps/1440-dashboard-dark.png)<br>[apps/390-dashboard-dark](apps/390-dashboard-dark.png)<br>`app/ui/apps-screens.js:104` | “4 apps ready · 2 failed their last run”. |
| U57 | **P2** | 3 Status & trust | An app that “Has not run yet” is marked “✓ Running”. | [apps/390-populated-dark](apps/390-populated-dark.png)<br>`app/ui/apps-home.js` | “Ready · never run”. |
| U58 | **P2** | 4 Navigation & labels | Dashboard is titled “Overview”, and Runs, Flows and Deployments come from Prefect, as do run names such as “quiet-lynx”. The user made “apps”. | [apps/390-flows-dark](apps/390-flows-dark.png)<br>[apps/390-runs-light](apps/390-runs-light.png)<br>`app/ui/apps-screens.js`; `app/ui/prefect-views.js` | Use one word per thing: Apps, Runs, Schedule. Show the app name first in each run. |
| U59 | **P2** | 6 Friction & a11y | Run and flow links are about 20 px high on phones. | [apps/844-runs-light](apps/844-runs-light.png)<br>[apps/844-flows-dark](apps/844-flows-dark.png)<br>`app/ui/prefect-views.js` | Make the whole row the link. |

### App detail

States captured: failed, running (seeded run was cut off), never-run, canvas, menu, gone.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U60 | **P1** | 7 Responsive | At 390 px “Ask Claude to fix it” covers the failure message: “No message. The log has the d…”. | [app-detail/390-canvas-light](app-detail/390-canvas-light.png)<br>[app-detail/320-failed-dark](app-detail/320-failed-dark.png)<br>`app/ui/apps-screens.js:236-239` | Put the button on its own row below the message on narrow screens. |
| U61 | **P1** | 5 Failure & recovery | The failure says “The log has the details” but has no link to the log. The user has to guess the Runs tab. | [app-detail/1440-canvas-dark](app-detail/1440-canvas-dark.png)<br>`app/ui/apps-screens.js:238` | Add “Open the log”, which opens the failed run. |
| U62 | **P2** | 5 Failure & recovery | The cause (a missing secret) and the failed run are two unrelated boxes, and Run is greyed out with no reason beside it. | [app-detail/390-failed-light](app-detail/390-failed-light.png)<br>`app/ui/apps-screens.js`; `app/ui/app-forms.js:181` | Add “Add weather-key to run this app” next to the disabled button. |
| U63 | **P2** | 5 Failure & recovery | An unknown app shows an error and an otherwise empty screen. | [app-detail/390-gone-dark](app-detail/390-gone-dark.png)<br>`app/ui/apps-screens.js` | Add “All apps”. |

### Files and search

States captured: files: populated, empty, folder, markdown, code, missing, beside-chat, loading, error; search: open, no-results.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U64 | **P2** | 5 Failure & recovery | “Try again” hangs out of the error box on phones, and trying again cannot bring back a missing file. | [files/390-missing-dark](files/390-missing-dark.png)<br>`app/ui/files.js:212,261` | For a missing file, offer “Open the folder”; give the box room for the button. |
| U65 | **P2** | 4 Navigation & labels | On phones the three folder actions are icons without names (chat, terminal, hidden files). | [files/390-folder-light](files/390-folder-light.png)<br>`app/ui/files.js` | Put them in one menu with names. |
| U66 | **P2** | 4 Navigation & labels | The same place is called “Files”, “All files” and “Library”. | [files/1440-error-light](files/1440-error-light.png)<br>`app/ui/files.js:241,258,281`; `app/ui/shell.js:439` | Use “Files”. |
| U67 | **P2** | 5 Failure & recovery | Search with no result says only “Nothing matches.” It does not say what was searched. | [search/390-no-results-light](search/390-no-results-light.png)<br>`app/ui/shell.js:668` | “No files, chats or commands match ‘…’”, plus “Search past chats”. |

### Terminal and memory

States captured: terminal: populated, new-dialog; memory: populated.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U68 | **P2** | 4 Navigation & labels | The phone terminal has two back controls side by side, “‹” and “← Files”. | [terminal/390-populated-dark](terminal/390-populated-dark.png)<br>`app/ui/terminal-pane.js`; `app/ui/phone/stack.js` | Keep “‹”. |
| U69 | **P2** | 7 Responsive | The terminal key bar runs off the right edge with no sign that it scrolls. | [terminal/390-populated-dark](terminal/390-populated-dark.png)<br>[terminal/320-populated-light](terminal/320-populated-light.png)<br>`app/ui/terminal-pane.js` | Fade the edge, or wrap to two rows. |
| U70 | **P2** | 4 Navigation & labels | Memory uses file names (CLAUDE.md, AGENTS.md) without saying what they do. | [memory/390-populated-dark](memory/390-populated-dark.png)<br>`app/ui/memory.js` | One line under each heading: “Read by Claude at the start of every chat”. |

### Settings and connectors

States captured: 16 pages populated; people, teams, organisation, members, audit, data, costs and status as administrator; connectors, people, costs and secrets with errors.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U71 | **P1** | 5 Failure & recovery | OpenCode providers shows “Not found” on an otherwise empty page, with no retry and no reason. | [settings-providers/390-populated-light](settings-providers/390-populated-light.png)<br>[settings-providers/1440-populated-light](settings-providers/1440-populated-light.png)<br>`app/ui/opencode-settings.js`, `app/ui/opencode-setup.js:63` | “OpenCode is not set up on this server”, with Set up and Retry. (The cause here may be the stand-in agent; the dead end is real.) |
| U72 | **P2** | 1 Hierarchy | Total cost is a heading of six lines on phones: “$12.40 + ≈ $3.10 estimated + 1 record of unknown cost”. | [settings-costs/390-populated-dark](settings-costs/390-populated-dark.png)<br>[settings-costs/320-populated-light](settings-costs/320-populated-light.png)<br>`lib/costs.js:9`; `app/ui/costs.js` | Show “$12.40” large, and the rest as one small line. |
| U73 | **P2** | 2 Density | The phone audit log opens with six filters; the first entry is past half the screen. Entries use internal names such as “mcp.check”. | [settings-audit/390-populated-light](settings-audit/390-populated-light.png)<br>`app/ui/audit.js` | One “Filter” button, and plain words: “Checked connectors”. |
| U74 | **P2** | 4 Navigation & labels | For one person, “This app” mixes personal pages (Account, Notifications) with server pages (Audit log, Data, Status) in one list of ten. | [settings-status/1440-populated-light](settings-status/1440-populated-light.png)<br>`lib/admin.js:6-17` | Use “You” and “This server” groups. |
| U75 | **P2** | 1 Hierarchy | “Remove” and “Suspend” a person look the same as “Teams and sessions”. | [settings-people/1440-admin-light](settings-people/1440-admin-light.png)<br>[settings-people/390-admin-dark](settings-people/390-admin-dark.png)<br>`app/ui/people.js:164` | Move both to a menu, with Remove in red. |
| U76 | **P2** | 5 Failure & recovery | Errors on Connectors have no retry, and the page still offers “Add server”. | [settings-connectors/1440-error-dark](settings-connectors/1440-error-dark.png)<br>`app/ui/connectors.js` | Pass `onRetry` to the existing Problem box. |
| U77 | **P2** | 4 Navigation & labels | The Account page opens with an empty circle and no name when none was given. | [settings-security/390-populated-light](settings-security/390-populated-light.png)<br>`app/ui/account.js` | Fall back to the email address. |

### Sign-in and join

States captured: sign-in: default, error, forgot, service-down, loading, first-account; join: bad-link.

| ID | Severity | Category | Issue | Evidence | Recommended fix |
|---|---|---|---|---|---|
| U78 | **P1** | 5 Failure & recovery | When the server cannot be reached, sign-in says “Failed to fetch” and marks Email and Password red, as if the user had typed something wrong. | [sign-in/390-service-down-dark](sign-in/390-service-down-dark.png)<br>`app/login.js:64,118`; `app/ui/two-step-setup.js:15` | “Can’t reach Homebot. Check your connection.” with Try again. Mark fields red only for a wrong password. |
| U79 | **P1** | 5 Failure & recovery | A used or expired invitation still shows the whole form and an active “Create account”. The user can fill it in and fail. | [join/390-bad-link-light](join/390-bad-link-light.png)<br>`app/login.js:61` | Show only the message and “Go to sign in”. |
| U80 | **P2** | 4 Navigation & labels | The first account asks for a “Library passphrase” with the hint “DOCS_PASSWORD in .env”. | [sign-in/320-first-account-light](sign-in/320-first-account-light.png)<br>`app/login.js:116` | “Setup passphrase: the DOCS_PASSWORD value from the .env file on your server”. |

## Before/after verification checklist

Rule: a fix is **not done** until a new screenshot of the same route, state, width and theme shows it. It is saved as `ux-audit/<route>/<width>-<state>-<theme>-after.png`. Where the same picture could not show the fix, the link goes to one that does (an opened menu, a kept draft). U08 and U09 are about names and contrast: the automatic accessibility check no longer reports them. Check 320, 390, 844 and 1440 in both themes, because phone and desktop are one design.

| Done | ID | Severity | Before | After |
|---|---|---|---|---|
| ☑ | U10 | P0 | [home/1440-populated-light](home/1440-populated-light.png) | [home/1440-populated-light-after](home/1440-populated-light-after.png) |
| ☑ | U26 | P0 | [chat/390-needs-approval-light](chat/390-needs-approval-light.png) | [chat/390-needs-approval-light-after](chat/390-needs-approval-light-after.png) |
| ☑ | U01 | P1 | [board/390-error-light](board/390-error-light.png) | [board/390-error-light-after](board/390-error-light-after.png) |
| ☑ | U02 | P1 | [chat/1440-finished-light](chat/1440-finished-light.png) | [chat/1440-skip-link-light-after](chat/1440-skip-link-light-after.png) |
| ☑ | U03 | P1 | [chats/1440-populated-light](chats/1440-populated-light.png) | [chats/1440-long-names-light-after](chats/1440-long-names-light-after.png) |
| ☑ | U11 | P1 | [home/320-populated-dark](home/320-populated-dark.png) | [home/320-populated-dark-after](home/320-populated-dark-after.png) |
| ☑ | U12 | P1 | [home/1440-two-people-light](home/1440-two-people-light.png) | [home/1440-failed-step-light-after](home/1440-failed-step-light-after.png) |
| ☑ | U13 | P1 | [home/390-error-light](home/390-error-light.png) | [home/390-error-light-after](home/390-error-light-after.png) |
| ☑ | U14 | P1 | [home/1440-empty-light](home/1440-empty-light.png) | [home/1440-empty-light-after](home/1440-empty-light-after.png) |
| ☑ | U15 | P1 | [home/1440-populated-dark-full](home/1440-populated-dark-full.png) | [project/1440-say-buttons-light-after](project/1440-say-buttons-light-after.png) |
| ☑ | U21 | P1 | [chats/390-error-dark](chats/390-error-dark.png) | [chats/390-error-dark-after](chats/390-error-dark-after.png) |
| ☑ | U27 | P1 | [chat/390-working-dark](chat/390-working-dark.png) | [chat/390-working-dark-after](chat/390-working-dark-after.png) |
| ☑ | U28 | P1 | [chat/390-past-dark](chat/390-past-dark.png) | [chat/390-past-dark-after](chat/390-past-dark-after.png) |
| ☑ | U29 | P1 | [chat/844-needs-approval-dark](chat/844-needs-approval-dark.png) | [chat/844-needs-approval-dark-after](chat/844-needs-approval-dark-after.png) |
| ☑ | U36 | P1 | [scheduled/320-run-later-dialog-light](scheduled/320-run-later-dialog-light.png) | [scheduled/320-draft-kept-light-after](scheduled/320-draft-kept-light-after.png) |
| ☑ | U40 | P1 | [board/1440-filter-none-dark](board/1440-filter-none-dark.png) | [board/1440-filter-none-dark-after](board/1440-filter-none-dark-after.png) |
| ☑ | U41 | P1 | [board/390-settings-light](board/390-settings-light.png) | [board/390-settings-light-after](board/390-settings-light-after.png) |
| ☑ | U45 | P1 | [ticket/390-asks-dark](ticket/390-asks-dark.png) | [ticket/390-asks-dark-after](ticket/390-asks-dark-after.png) |
| ☑ | U46 | P1 | [ticket/390-failed-mocked-light](ticket/390-failed-mocked-light.png) | [ticket/390-failed-mocked-light-after](ticket/390-failed-mocked-light-after.png) |
| ☑ | U52 | P1 | [pipelines/1440-failed-run-light](pipelines/1440-failed-run-light.png) | [pipelines/1440-failed-run-light-after](pipelines/1440-failed-run-light-after.png) |
| ☑ | U53 | P1 | [pipelines/390-populated-light-full](pipelines/390-populated-light-full.png) | [pipelines/390-populated-light-after](pipelines/390-populated-light-after.png) |
| ☑ | U55 | P1 | [apps/390-dashboard-dark](apps/390-dashboard-dark.png) | [apps/390-dashboard-dark-after](apps/390-dashboard-dark-after.png) |
| ☑ | U56 | P1 | [apps/1440-dashboard-dark](apps/1440-dashboard-dark.png) | [apps/1440-dashboard-dark-after](apps/1440-dashboard-dark-after.png) |
| ☑ | U60 | P1 | [app-detail/390-canvas-light](app-detail/390-canvas-light.png) | [app-detail/390-canvas-light-after](app-detail/390-canvas-light-after.png) |
| ☑ | U61 | P1 | [app-detail/1440-canvas-dark](app-detail/1440-canvas-dark.png) | [app-detail/1440-canvas-dark-after](app-detail/1440-canvas-dark-after.png) |
| ☑ | U71 | P1 | [settings-providers/390-populated-light](settings-providers/390-populated-light.png) | [settings-providers/390-populated-light-after](settings-providers/390-populated-light-after.png) |
| ☑ | U78 | P1 | [sign-in/390-service-down-dark](sign-in/390-service-down-dark.png) | [sign-in/390-service-down-dark-after](sign-in/390-service-down-dark-after.png) |
| ☑ | U79 | P1 | [join/390-bad-link-light](join/390-bad-link-light.png) | [join/390-bad-link-light-after](join/390-bad-link-light-after.png) |
| ☑ | U04 | P2 | [chat/1440-finished-dark](chat/1440-finished-dark.png) | [chat/1440-finished-dark-after](chat/1440-finished-dark-after.png) |
| ☑ | U05 | P2 | [home/1440-populated-light](home/1440-populated-light.png) | [home/1440-populated-light-after](home/1440-populated-light-after.png) |
| ☑ | U06 | P2 | [home/1440-populated-dark](home/1440-populated-dark.png) | [home/1440-populated-dark-after](home/1440-populated-dark-after.png) |
| ☑ | U07 | P2 | [home/844-populated-light](home/844-populated-light.png) | [home/844-populated-light-after](home/844-populated-light-after.png) |
| ☑ | U08 | P2 | [app-detail/1440-canvas-light](app-detail/1440-canvas-light.png) | [app-detail/1440-canvas-light-after](app-detail/1440-canvas-light-after.png) |
| ☑ | U09 | P2 | [app-detail/390-failed-light](app-detail/390-failed-light.png) | [app-detail/390-failed-light-after](app-detail/390-failed-light-after.png) |
| ☑ | U16 | P2 | [home/390-two-people-dark](home/390-two-people-dark.png) | [home/390-two-people-dark-after](home/390-two-people-dark-after.png) |
| ☑ | U17 | P2 | [home/390-loading-dark](home/390-loading-dark.png) | [home/390-loading-dark-after](home/390-loading-dark-after.png) |
| ☑ | U18 | P2 | [home/1440-empty-light](home/1440-empty-light.png) | [home/1440-empty-light-after](home/1440-empty-light-after.png) |
| ☑ | U19 | P2 | [home/1440-populated-dark-full](home/1440-populated-dark-full.png) | [home/1440-populated-dark-after](home/1440-populated-dark-after.png) |
| ☑ | U20 | P2 | [home/390-privacy-notice-light](home/390-privacy-notice-light.png) | [home/390-privacy-notice-light-after](home/390-privacy-notice-light-after.png) |
| ☑ | U22 | P2 | [chats/390-populated-light](chats/390-populated-light.png) | [chats/390-populated-light-after](chats/390-populated-light-after.png) |
| ☑ | U23 | P2 | [chats/390-populated-light](chats/390-populated-light.png) | [chats/390-populated-light-after](chats/390-populated-light-after.png) |
| ☑ | U24 | P2 | [chats/1440-by-status-light](chats/1440-by-status-light.png) | [chats/1440-by-status-light-after](chats/1440-by-status-light-after.png) |
| ☑ | U25 | P2 | [project/1440-edit-dialog-light](project/1440-edit-dialog-light.png) | [project/1440-edit-dialog-light-after](project/1440-edit-dialog-light-after.png) |
| ☑ | U30 | P2 | [chat/320-finished-light](chat/320-finished-light.png) | [chat/320-finished-light-after](chat/320-finished-light-after.png) |
| ☑ | U31 | P2 | [chat/390-send-failed-dark](chat/390-send-failed-dark.png) | [chat/390-send-failed-dark-after](chat/390-send-failed-dark-after.png) |
| ☑ | U32 | P2 | [chat/390-closed-session-light](chat/390-closed-session-light.png) | [chat/390-closed-session-light-after](chat/390-closed-session-light-after.png) |
| ☑ | U33 | P2 | [chat/390-limit-reached-light](chat/390-limit-reached-light.png) | [chat/390-limit-reached-light-after](chat/390-limit-reached-light-after.png) |
| ☑ | U34 | P2 | [chat/390-finished-light](chat/390-finished-light.png) | [chat/390-finished-light-after](chat/390-finished-light-after.png) |
| ☑ | U35 | P2 | [new-chat/1440-populated-light](new-chat/1440-populated-light.png) | [new-chat/1440-populated-light-after](new-chat/1440-populated-light-after.png) |
| ☑ | U37 | P2 | [scheduled/1440-populated-dark](scheduled/1440-populated-dark.png) | [scheduled/1440-populated-dark-after](scheduled/1440-populated-dark-after.png) |
| ☑ | U38 | P2 | [scheduled/390-populated-light](scheduled/390-populated-light.png) | [scheduled/390-edit-light-after](scheduled/390-edit-light-after.png) |
| ☑ | U39 | P2 | [scheduled/1440-list-light](scheduled/1440-list-light.png) | [scheduled/1440-list-light-after](scheduled/1440-list-light-after.png) |
| ☑ | U42 | P2 | [board/320-populated-light](board/320-populated-light.png) | [board/320-populated-light-after](board/320-populated-light-after.png) |
| ☑ | U43 | P2 | [board/390-new-ticket-dark-full](board/390-new-ticket-dark-full.png) | [board/390-new-ticket-dark-after](board/390-new-ticket-dark-after.png) |
| ☑ | U44 | P2 | [board/1440-filter-none-dark](board/1440-filter-none-dark.png) | [board/1440-filter-none-dark-after](board/1440-filter-none-dark-after.png) |
| ☑ | U47 | P2 | [ticket/390-asks-dark](ticket/390-asks-dark.png) | [ticket/390-asks-dark-after](ticket/390-asks-dark-after.png) |
| ☑ | U48 | P2 | [ticket/390-finished-light](ticket/390-finished-light.png) | [ticket/390-finished-light-after](ticket/390-finished-light-after.png) |
| ☑ | U49 | P2 | [ticket/390-stopped-dark](ticket/390-stopped-dark.png) | [ticket/390-stopped-dark-after](ticket/390-stopped-dark-after.png) |
| ☑ | U50 | P2 | [ticket/390-gone-light](ticket/390-gone-light.png) | [ticket/390-gone-light-after](ticket/390-gone-light-after.png) |
| ☑ | U51 | P2 | [workflows/390-populated-dark](workflows/390-populated-dark.png) | [workflows/390-populated-dark-after](workflows/390-populated-dark-after.png) |
| ☑ | U54 | P2 | [pipelines/844-failed-run-light](pipelines/844-failed-run-light.png) | [pipelines/844-failed-run-light-after](pipelines/844-failed-run-light-after.png) |
| ☑ | U57 | P2 | [apps/390-populated-dark](apps/390-populated-dark.png) | [apps/390-populated-dark-after](apps/390-populated-dark-after.png) |
| ☑ | U58 | P2 | [apps/390-flows-dark](apps/390-flows-dark.png) | [apps/390-flows-dark-after](apps/390-flows-dark-after.png) |
| ☑ | U59 | P2 | [apps/844-runs-light](apps/844-runs-light.png) | [apps/844-runs-light-after](apps/844-runs-light-after.png) |
| ☑ | U62 | P2 | [app-detail/390-failed-light](app-detail/390-failed-light.png) | [app-detail/390-failed-light-after](app-detail/390-failed-light-after.png) |
| ☑ | U63 | P2 | [app-detail/390-gone-dark](app-detail/390-gone-dark.png) | [app-detail/390-gone-dark-after](app-detail/390-gone-dark-after.png) |
| ☑ | U64 | P2 | [files/390-missing-dark](files/390-missing-dark.png) | [files/390-missing-dark-after](files/390-missing-dark-after.png) |
| ☑ | U65 | P2 | [files/390-folder-light](files/390-folder-light.png) | [files/390-folder-light-after](files/390-folder-light-after.png) |
| ☑ | U66 | P2 | [files/1440-error-light](files/1440-error-light.png) | [files/1440-error-light-after](files/1440-error-light-after.png) |
| ☑ | U67 | P2 | [search/390-no-results-light](search/390-no-results-light.png) | [search/390-no-results-light-after](search/390-no-results-light-after.png) |
| ☑ | U68 | P2 | [terminal/390-populated-dark](terminal/390-populated-dark.png) | [terminal/390-populated-dark-after](terminal/390-populated-dark-after.png) |
| ☑ | U69 | P2 | [terminal/390-populated-dark](terminal/390-populated-dark.png) | [terminal/390-populated-dark-after](terminal/390-populated-dark-after.png) |
| ☑ | U70 | P2 | [memory/390-populated-dark](memory/390-populated-dark.png) | [memory/390-populated-dark-after](memory/390-populated-dark-after.png) |
| ☑ | U72 | P2 | [settings-costs/390-populated-dark](settings-costs/390-populated-dark.png) | [settings-costs/390-populated-dark-after](settings-costs/390-populated-dark-after.png) |
| ☑ | U73 | P2 | [settings-audit/390-populated-light](settings-audit/390-populated-light.png) | [settings-audit/390-populated-light-after](settings-audit/390-populated-light-after.png) |
| ☑ | U74 | P2 | [settings-status/1440-populated-light](settings-status/1440-populated-light.png) | [settings-status/1440-populated-light-after](settings-status/1440-populated-light-after.png) |
| ☑ | U75 | P2 | [settings-people/1440-admin-light](settings-people/1440-admin-light.png) | [settings-people/1440-admin-light-after](settings-people/1440-admin-light-after.png) |
| ☑ | U76 | P2 | [settings-connectors/1440-error-dark](settings-connectors/1440-error-dark.png) | [settings-connectors/1440-error-dark-after](settings-connectors/1440-error-dark-after.png) |
| ☑ | U77 | P2 | [settings-security/390-populated-light](settings-security/390-populated-light.png) | [settings-security/390-populated-light-after](settings-security/390-populated-light-after.png) |
| ☑ | U80 | P2 | [sign-in/320-first-account-light](sign-in/320-first-account-light.png) | [sign-in/320-first-account-light-after](sign-in/320-first-account-light-after.png) |

Also checked:

- ☑ The fixes in `15c807d` and `821d2e3` listed above: their own suite (`ux-e2e`) passes at all four widths. Not photographed one by one.
- ☑ Nothing scrolls sideways at any width: measured in 1,162 new captures.
- ☑ 31 of the 34 browser test suites pass, and so does one app’s whole life with real containers. Not run: `opencode-e2e` (needs the real OpenCode program), `move-e2e` and `upgrade-e2e` (upgrading an old Homebot; no screens).
