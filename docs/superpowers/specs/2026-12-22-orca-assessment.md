# Orca compared with Homebot

Ticket #58, 2026-12-22. An assessment only, as written. **All seven items in [the list](#what-to-add-in-order) were built in epic #153 (2026-12-27)**, with a second look, [Graphite](2026-12-26-orca-look-design.md), and shared motion rules besides; [the guide](../../guide.md) says how each works. The comparison below describes Homebot as it was before.

## Short answer

Orca is a desktop app for running many coding agents in git worktrees, with phone apps and remote servers. Homebot already covers much of the same ground for one private server, and its board goes further than Orca's experimental orchestration as a hands-off path from a request to a pull request. The gaps worth closing are at the two ends of that path: what happens **after** the pull request (failing checks, review comments), and **around** the worktree (setting it up, removing it, seeing at a glance what is waiting).

| # | Add | Points | Built |
|---|---|---|---|
| 1 | Send a finished ticket back: failing checks, PR comments, your notes | 8 | #177 |
| 2 | Review a ticket's changes on the ticket | 3 | #176 |
| 3 | One "Needs you" and "Finished" list for chats and tickets, on both sizes | 5 | #175 |
| 4 | Remove worktrees that are done with | 3 | #178 |
| 5 | Set up a new worktree: copy chosen ignored files, run a setup command | 5 | #179 |
| 6 | Quick commands shared by phone and desktop | 3 | #180 |
| 7 | Scheduled messages: a check before the run, weekly and weekday repeats | 3 | #181 |

## How this was checked

- **Orca:** its documentation at commit [`7043fcbe`](https://github.com/stablyai/orca/tree/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs), read 2026-12-22. Orca was not run, so judgements about its interface come from its docs and style guide, not from use.
- **Homebot:** [the guide](../../guide.md) and the code on `main` at `72df5fe`. File and code references are to that commit; #25 landed after it, on `origin/main` at `5b77ba5`.
- **Status of other work:** #25 (OpenCode as a third agent) is **in main** (`origin/main` at `5b77ba5`); #26 (Apps platform) is **on a branch**; #59 (faster, more visual board) is **in progress**: uncommitted work in its worktree, branch `homebot/59-faster-more-visual-board-pa-09zb`. Everything else described as Homebot's is **in main**.
- **Orca's own labels:** orchestration, the Activity inbox, agent hibernation and Cloud VMs are experimental; the phone app and Remote Orca Servers are beta.

## Comparison

Verdicts: **adopt** (take the idea as it is), **adapt** (take it, changed to fit), **have** (Homebot already does it), **skip**.

### Agent workflows

| Orca | Homebot today | Gap | Verdict |
|---|---|---|---|
| Many agent CLIs, mostly as terminals; [Chat UI][docs:agents/native-chat] for many | Claude and Codex chats and terminals (guide, Chats); OpenCode (#25, in main) | Fewer agents | **skip**: three is enough |
| [Line comments on a diff][docs:review/annotate-ai-diff], sent to an agent in one batch | Same, from a chat's git bar, into the message box (`app/ui/review.js`) | Not on tickets | **adapt** (item 2) |
| [Fix broken checks][docs:review/github] hands failing check names and links to an agent | Merge shows check counts and review state (`app/ui/merge-pr.js`); nothing goes back to an agent | Whole step missing | **adopt** (item 1) |
| [Design Mode][docs:browser/design-mode]: click an element in a built-in browser to send it to the agent | Attachments and screenshots by hand | No element picker | **skip**: needs a built-in browser |
| [Agents run with permission prompts off][docs:model/agents-sessions] by default | Ask or Auto (guide, Chats). OpenCode's Auto runs commands unchecked, except what its settings deny (guide at `5b77ba5`, OpenCode) | None wanted | **skip** |
| [Fork from a reply][docs:agents/native-chat], side chat, queued follow-ups | Fork, side chat, queue, send into a running reply (guide, Chats) | None | **have** |
| [Usage and limits][docs:agents/usage-tracking], auto-switch between accounts | Usage card, history, carries on after a reset (guide, Chats) | No account switching | **have**; skip accounts |

### Orchestration

| Orca | Homebot today | Gap | Verdict |
|---|---|---|---|
| [Runs, tasks, workers, decision gates][docs:cli/orchestration], driven by a coordinating agent (experimental) | Board: plan, implement, review, publish; send-back rounds; wait-for-OK gates; secret and test checks Homebot runs itself (guide, Board; `agents/tasks.js`) | Tickets inside a run are built one after another | **have**; parallel building is #59 (in progress: uncommitted work in its worktree, branch `homebot/59-faster-more-visual-board-pa-09zb`) |
| Agents message each other by CLI | Steps hand over through reports on the ticket | No free messaging | **skip**: Prefect was chosen on 2026-12-21 ([why](2026-12-21-orchestration.md)) |
| [Short status "checkpoints"][docs:cli/worktree-checkpoints] an agent writes on its worktree card | A card says which step or sub-ticket is running (`lineOf`); the open ticket shows each step's latest words | The card does not say what the agent is doing now | **adapt**: input for #59, not a new ticket |

### Projects and worktrees

| Orca | Homebot today | Gap | Verdict |
|---|---|---|---|
| [A worktree for every task][docs:model/worktrees], from any starting ref | One per ticket; optional "Own branch" for a chat (`addWorktree` in `agents/git.js`) | No choice of starting ref | **have**; skip the picker |
| [Copies ignored files and shares folders][docs:model/orca-yaml] into new worktrees, runs a setup script | `git worktree add` only | A fresh worktree has no `.env` and no dependencies | **adapt** (item 5) |
| [Removes worktrees][docs:model/worktrees], by hand or by rule | Nothing removes one; Forget keeps worktree and branch (`agents/tasks.js`) | They pile up on the server's disk | **adapt** (item 4) |
| [Multi-repo project groups][docs:model/worktrees] | One folder per project | No grouping | **skip**: no clear need |

### Mobile and remote access

| Orca | Homebot today | Gap | Verdict |
|---|---|---|---|
| [Phone app paired to a desktop][docs:mobile] (beta): chat, terminal, files, source control | The same web app on the phone, plus an Android app (guide, Android) | No iPhone app | **have** |
| Accessory keys, dictation, photo attach | Key bar (`lib/terminal/keys.js`), dictation where the browser has it (`app/ui/composer.js`), attachments | None important | **have** |
| [Chat messages queue on the phone while the host is unreachable][docs:mobile] | Unsent text is kept; nothing sends itself later (guide, Chats) | No offline send | **skip**: a late send into a changed chat can surprise |
| [Public relay and push gateway][docs:mobile] | Private network only; notices while connected (guide, Terminal) | Away from home needs your own VPN | **skip** |
| [Remote servers][docs:remote-servers] (beta), [SSH hosts, cloud VMs][docs:ways-to-run] | One server, which is the point | Single machine | **skip** |
| [Per-device pairing and revoke][docs:remote-servers] | One passphrase; signing one device out means signing all out (guide, Terminal) | No per-device revoke | **adapt** later: a security ticket of its own, see [Not ranked](#not-ranked) |

### Automation

| Orca | Homebot today | Gap | Verdict |
|---|---|---|---|
| [Scheduled prompts][docs:cli/automations]: cron, fresh or reused session | Run later: once or daily, to a new or the latest chat (`agents/workspace.js`) | Fewer repeat choices | **adapt** (item 7) |
| [Precheck command][docs:cli/automations] that can skip a run | None for chats | A run spends usage even with nothing to do | **adopt** (item 7) |
| Missed-run grace, run history | A failed send is tried again an hour later, three tries in all (`runSchedule` in `agents/workspace.js`); apps have run history (guide, Apps) | No history for scheduled chats | **skip**: the chat is the history |
| [Bots reached through webhooks][docs:remote-servers], by way of Orca's cloud sign-in | Apps: schedules, and webhooks on your own network (guide, Apps) | Webhooks start apps, not chats | **have** |

### Workspace UI

| Orca | Homebot today | Gap | Verdict |
|---|---|---|---|
| [Agents feed][docs:activity] with unread, plus an experimental Activity inbox | Home "Now" (`app/ui/home.js`), phone Overview (`app/ui/phone/overview-tab.js`); tickets only as a count on Board | Split by size and by kind | **adapt** (item 3) |
| [State shown by shape and colour][docs:model/agents-sessions]: spinner, ?, check | A coloured dot (`app/ui/status-dot.js`); "needs you" also has a ring. Chat rows and the phone's Projects tab put it in words for screen readers (`app/ui/session-row.js`, `app/ui/projects.js`, `app/ui/phone/projects-tab.js`) | Running, finished and failed dots differ only by colour | **adopt**, inside item 3 |
| [Jump palette][docs:model/quick-open] | Ctrl/Cmd+K over tickets, chats, projects, sessions, files (`app/ui/shell.js`) | None | **have** |
| [Split panes][docs:model/tabs-panes-splits], pop-out windows | Two tab groups, a terminal panel, file beside terminal | No free splitting | **skip**: does not carry to a phone |
| [Quick Commands][docs:terminal], shared with the phone | `/` commands and skills in chats; a key bar in terminals | No saved one-tap commands | **adapt** (item 6) |
| [Keeps terminals and layout across restarts][docs:model/session-restore] | tmux keeps terminals; sessions stay in the workspace file | None | **have** |
| [Pauses idle agents][docs:agents/hibernation] (experimental) | Closes idle chats that are not open sessions (`idleMs` in `agents/hub.js`) | Open sessions keep their process | **skip** until memory is a problem |

## What to add, in order

Points use the board's scale and are rough. Order is by value to a one-person home server, then risk.

### 1. Send a finished ticket back (8 points)

**Built** in #177.

**Value.** Today a run ends at the pull request. If a check fails on GitHub or a reviewer comments, you carry the text into a new chat or ticket yourself.

**Smallest scope.** On a ticket with an open pull request, **Send back** shows the failing checks and unresolved review comments, each with a tick box, plus a box for your own words. Sending reopens the run at Implement in the same worktree, then Review and Publish as usual, so the same pull request is updated. Only by your press; nothing is sent automatically. Failing check names and links first; job logs can come later.

**Files.** `agents/git.js` (checks and comments through `gh`), `agents/tasks.js` (reopen a finished run, reusing the send-back rounds), `app/ui/tasks.js`, `docs/guide.md`.

**Depends on.** `gh` signed in. No new packages.

**Security.** Check output and PR comments are written by others, on a public repository by anyone, and would reach an agent that runs in Auto mode and may push. So: show the exact text before sending, send only ticked items, mark them in the prompt as quoted material rather than instructions, and cut long ones. This lowers the risk but does not remove it.

**Deploy.** Restarting the agent service stops replies in progress.

**Done when.** A ticket with a failing check can be sent back from the phone, the fix lands on the same pull request, and nothing not ticked reaches the agent. A test covers that last point.

### 2. Review a ticket's changes on the ticket (3 points)

**Built** in #176.

**Value.** The ticket shows reports but not the code. To read the diff you leave for GitHub.

**Smallest scope.** A **Changes** button on a ticket with a branch opens the existing review sheet on its worktree, "whole branch" first. Read and comment only: no commit or push buttons here. Comments go into item 1's box, or, on a failed or stopped ticket, into **Continue**'s advice. Before item 1, a finished ticket is read-only.

**Files.** `app/ui/review.js`, `app/ui/tasks.js`.

**Depends on.** The worktree still existing (item 4 must not remove it while the pull request is open).

**Security and deploy.** Nothing new: the diff route already exists. Web app only.

**Done when.** A ticket's diff opens on phone and desktop, and line comments reach the next step's instructions.

### 3. One "Needs you" and "Finished" list (5 points)

**Built** in #175.

**Value.** Home on the desktop shows what is waiting or running but not what finished and is unread. The phone's Overview shows finished chats. Neither lists tickets. You have to look in two or three places.

**Smallest scope.** One component used by both Home and Overview: **Needs you** (chats, tickets, terminals) and **Finished** (chats and tickets from the last day, unread ones bold until opened). Status dots for running, finished and failed gain different shapes. App notices are kept only in memory, in `agents/notices.js` (the last 50, lost on a restart), so a list could be built from them but would not survive a restart. They stay out: they are messages from apps, not agent work waiting on you or finished, and apps already have run history (guide, Apps).

**Files.** `app/ui/home.js`, `app/ui/phone/overview-tab.js`, a new shared component, `app/ui/status-dot.js`, `lib/seen.js`, `agents/tasks.js` (`news()` if it lacks a finished time).

**Depends on.** Nothing. It serves backlog item 2 (one design at two sizes).

**Security and deploy.** None new. Unread stays per device, as today. A restart of the agent service still forgets which chats finished; keeping that is not part of this.

**Done when.** The same rows appear on both sizes, a finished ticket shows there, and opening it clears its unread mark.

### 4. Remove worktrees that are done with (3 points)

**Built** in #178.

**Value.** Every ticket and "Own branch" chat leaves a full folder, often with `node_modules`, on the server.

**Smallest scope.** A project's ⋯ menu gets **Worktrees**: each one Homebot made, its branch, size, and why it can or cannot go. **Remove** is offered only when nothing is uncommitted or untracked, every commit is on the remote or in the main branch, and no chat, terminal or ticket run is using it. It removes the folder and keeps the branch. No automatic rules.

**Files.** `agents/git.js`, `agents/server.js`, a small screen in `app/ui/`.

**Depends on.** Nothing.

**Security.** This deletes files. Never `--force`. Ignored files (a copied `.env`, local data) are not protected by git's checks, so list them before asking.

**Deploy.** Agent service and web app; restarting the agent service stops replies in progress.

**Done when.** A merged ticket's worktree can be removed from the phone, and one with uncommitted or unpushed work cannot. Tests cover both refusals.

### 5. Set up a new worktree (5 points)

**Built** in #179.

**Value.** A fresh worktree has no local config and no dependencies, so a step can spend turns installing, or fail its tests for no real reason.

**Smallest scope.** Two fields in **Edit project**, beside the test command: **Files to copy** (literal paths, only ones git ignores) and **Setup command**, run once after the worktree is made and before the first step. A failure stops the run with its output.

**Files.** `agents/git.js`, `agents/workspace.js`, `agents/tasks.js`, the project form, `docs/guide.md`.

**Depends on.** Better after item 4, since installed dependencies make worktrees much bigger.

**Security.** A decision for you: copying `.env` puts secrets in more folders, where every agent step can read them. Empty by default. Both fields live in Homebot's settings and are never read from a file in the repository, so a pull request cannot add a command or a file to copy. No symlinks, no paths outside the project. The setup command runs with your rights and without Homebot's own keys, like the test command.

**Deploy.** Agent service and web app (the restart stops replies in progress). Only worktrees made afterwards are affected.

**Done when.** A project with both set gets a worktree whose tests run at once; a path outside the project or not ignored is refused. Tests cover the refusals.

### 6. Quick commands (3 points)

**Built** in #180.

**Value.** Typing `docker compose logs -f reader` on a phone keyboard is slow.

**Smallest scope.** A saved list, per project or for all, of a label and a command or a chat message. In a terminal it is **typed without Enter**; in a chat it goes into the message box. Kept on the server, so phone and desktop share it.

**Files.** `agents/workspace.js`, `agents/server.js`, `app/ui/terminal-pane.js`, `app/ui/key-bar.js`, `app/ui/composer.js`.

**Depends on.** Nothing. For agent prompts alone, custom `/` commands and skills already work, so this is mainly for terminals.

**Security.** A stored command is something a signed-in person could type anyway. Not pressing Enter keeps a wrong tap harmless. Do not store secrets in them; say so in the form.

**Deploy.** Agent service and web app; restarting the agent service stops replies in progress.

**Done when.** A command saved on the desktop is one tap away in a terminal on the phone.

### 7. Better scheduled messages (3 points)

**Built** in #181.

**Value.** "Every morning, triage new issues" spends usage even on mornings with none.

**Smallest scope.** Add **weekdays** and **weekly** repeats, and an optional **check command**: exit 0 sends, anything else skips and the list says so. A 60 second limit.

**Files.** `agents/workspace.js`, `app/ui/schedule-dialog.js`, `docs/guide.md`.

**Depends on.** Nothing.

**Security.** The check is a command that runs unattended with your rights. Only the signed-in person sets it: no agent tool may. Run it without Homebot's own keys.

**Deploy.** Agent service and web app; restarting the agent service stops replies in progress. Existing schedules keep working, with no check.

**Done when.** A schedule with a failing check sends nothing and shows "skipped"; tests cover send, skip and time-out.

## Screens to prototype

One design each, for both sizes.

### A. Inbox (item 3)

Desktop, at the top of Home:

```
NEEDS YOU (2)
 ?  #61 Add login            Plan has 3 questions              4m
 ?  Fix the backup job       rm -r build/        [Allow][Deny] 1m
FINISHED
 ✓  #59 Faster board         Pull request ready               12m   <- bold: unread
 ✓  Explain the Caddyfile    "It serves three sites…"          2h
RUNNING (3)  ▸
```

Phone, the Overview tab: the same rows in two lines each, usage above as now.

```
NEEDS YOU (2)
 ? #61 Add login        4m
   Plan has 3 questions
FINISHED
 ✓ #59 Faster board    12m
   Pull request ready
```

To learn: whether tickets and chats read well mixed, or want a small type mark.

### B. Send back and changes (items 1 and 2)

Desktop, on the ticket:

```
#59 Faster board     [Pull request] [Changes] [Send back] [Merge]

Send back to Implement
 [x] Check failing: build            (link)
 [ ] @reviewer on app/ui/tasks.js:40 "this re-renders every poll"
 [x] Your note on agents/git.js:12   "keep the timeout"
 Anything else: [______________________________]
                                      [Cancel] [Send 2 items]
```

Phone: the ticket's buttons wrap to two rows; **Changes** and **Send back** open as full-height sheets, with the Send button fixed at the bottom.

```
#59 Faster board
[Pull request] [Changes]
[Send back]    [Merge]
--- Send back sheet ------
[x] Check failing: build
[ ] @reviewer, tasks.js:40
    "this re-renders…"
[x] Your note, git.js:12
Anything else: [________]
[Cancel]   [Send 2 items]
```

To learn: whether one list for checks, comments and notes is clear enough about which text came from someone else.

### C. Quick commands (item 6)

Desktop terminal, a button in the pane header:

```
[⚡ Commands ▾]   Logs            docker compose logs -f reader
                 Tests           npm test
                 + Add command
```

Phone terminal: a ⚡ key at the start of the key bar opens the same list as a bottom sheet.

```
--- Commands -------------
Logs
  docker compose logs -f…
Tests
  npm test
+ Add command
--------------------------
[⚡] [Esc] [Tab] [Ctrl] …
```

To learn: whether one tap to type, a second on Enter, feels quick enough.

### One habit worth copying

Orca's [UX rules](https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/styleguide/ux-rules.md) match feedback to how long an action takes, and reserve the space first so buttons do not jump. Worth holding the prototypes to; no ticket of its own.

## Not ranked

- **Per-device sign-in and revoke.** Real value for a lost phone, but it changes authentication and deserves its own security design, not a line in this list.
- **A live line on board cards** ([checkpoints][docs:cli/worktree-checkpoints]): give to #59.

## What to skip, and why

| Orca feature | Why not for Homebot |
|---|---|
| Public relay, phone push through outside servers | Text about your projects leaves your network; Homebot must not face the internet |
| Remote servers, SSH hosts, cloud VMs | Homebot is one home server; each adds credentials and exposure |
| Permission prompts off by default | A worktree is not a sandbox: the agent still has the whole user account |
| A second orchestrator, agent-to-agent mail | Prefect and the board already do this |
| [Bots and Slack connectors][docs:bots], [plugin catalogs][docs:plugins/overview] | Outside accounts and third-party code; Customize already adds MCP servers, skills and plugins |
| [Desktop computer use][docs:cli/computer-use], built-in browser, Design Mode | Homebot's server has no desktop to drive, and an embedded browser is a large thing to secure |
| Linear, Jira, GitLab integrations | The board is the task list, and the repository is on GitHub |
| Free split panes, extra windows, terminal theme import | Desktop-only; breaks one design at two sizes |
| Many more agent CLIs, account hot-swap | Claude, Codex and OpenCode cover it |

[docs:activity]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/activity.mdx
[docs:agents/hibernation]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/agents/hibernation.mdx
[docs:agents/native-chat]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/agents/native-chat.mdx
[docs:agents/usage-tracking]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/agents/usage-tracking.mdx
[docs:bots]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/bots/index.mdx
[docs:browser/design-mode]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/browser/design-mode.mdx
[docs:cli/automations]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/cli/automations.mdx
[docs:cli/computer-use]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/cli/computer-use.mdx
[docs:cli/orchestration]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/cli/orchestration.mdx
[docs:cli/worktree-checkpoints]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/cli/worktree-checkpoints.mdx
[docs:mobile]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/mobile.mdx
[docs:model/agents-sessions]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/model/agents-sessions.mdx
[docs:model/orca-yaml]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/model/orca-yaml.mdx
[docs:model/quick-open]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/model/quick-open.mdx
[docs:model/session-restore]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/model/session-restore.mdx
[docs:model/tabs-panes-splits]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/model/tabs-panes-splits.mdx
[docs:model/worktrees]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/model/worktrees.mdx
[docs:plugins/overview]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/plugins/overview.mdx
[docs:remote-servers]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/remote-servers.mdx
[docs:review/annotate-ai-diff]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/review/annotate-ai-diff.mdx
[docs:review/github]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/review/github.mdx
[docs:terminal]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/terminal.mdx
[docs:ways-to-run]: https://github.com/stablyai/orca/blob/7043fcbeec6a43df7b297fafc7e538639f02758a/docs/site/content/docs/ways-to-run.mdx
