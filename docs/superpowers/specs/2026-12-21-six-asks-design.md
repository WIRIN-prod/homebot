# Six asks: drafts, workflow choice, tickets by chat, merging PRs, steps as agents, app front ends

Date: 2026-12-21. Status: the owner asked for all six to be built, each by its own subagent in its own worktree. The owner decided
that Prefect stays the orchestrator (point 5). The other calls below are the designer's, stated to the owner before building.

## Shared rules (every part)

- Phone and desktop are one design: every screen change is made for both and tested at both sizes.
- Work only in your worktree and on its branch. Commit as you go; never leave work uncommitted. Unfinished work says so in the commit.
- Never build for real use, deploy, restart `homebot-agents`, touch the live Docker stack (`ignis-docker`, `homebot-reader`,
  `homebot-stage-*`), push, open pull requests, or write to the live `~/.config/homebot`. Tests use temporary folders.
- Browser tests run on your own staging slot only: `/tmp/hb-stage/stage.sh <worktree> <slot> up|down` and
  `/tmp/hb-stage/e2e.sh <worktree> <slot> test/<name>-e2e.mjs` (bring the stack up fresh before each run; take it down when done).
- `cd agents && npm test` and `npm test` (app) must pass. New logic gets tests. Update `docs/guide.md` for what users see.
- Follow the code's own style: short functions, plain-English comments that say why, user-facing text in plain words.

## 1. Unsent text stays (bug)

The message box keeps what you typed for each chat when you go to another page, reload, or come back; it is cleared when sent.
Stored per session in localStorage (survives a reload), capped in size, removed when the session is closed. Includes the board's and
workflow chats, which use the same composer.

## 2. Choose the workflow of a ticket

The New ticket form gets a Workflow picker: the type's workflow by default, any saved workflow, or none (worked inside its parent).
Starting a ticket that has not run shows which workflow it will run and lets you change it there. Both use the existing `chosen` field.

## 3. Tickets by chat

- In your own chats, `ticket_create` stops creating tickets silently: it shows the whole ticket (type, title, description, points,
  parent, workflow) as a question you answer with Create or No, unless the chat is in Auto mode, as the app tools already do.
  Steps of a ticket's run are unchanged.
- The tool learns `workflow` and `start`: a ticket you agree to may be started at once.
- The board's New ticket screen gets **Talk it through**: a chat beside the form (on the phone, a tab), on the project's folder, told
  to understand the intent first, ask what is unclear, read the code if useful, then propose the ticket. Its proposal fills the form
  (draft, like the workflow chat's), and the person presses Add or Add and start. It reuses the workflow chat's pattern
  (`agents/workflow-drafts.js`, `kind` on a session, tools limited to the job, kept out of the chat lists).
- The chat page: the composer's `/` menu gets **New ticket** (Homebot's own command), which asks the agent in this chat to turn the
  conversation into a ticket for this project with the confirmation above.

## 4. Merge a pull request from Homebot

- Where a PR shows (the git bar, a ticket's Pull request link), an open PR gets **Merge**. It shows checks, whether GitHub says it can
  merge, and the methods the repository allows; squash is the default (main here requires a straight-line history). Merging always
  asks for confirmation, names the PR and the target branch, and can delete the branch afterwards.
- `gh pr merge` through `agents/git.js`, only in folders Homebot knows (the existing `folder()` check). Errors are shown as GitHub says them.
- A ticket whose PR was merged moves to Done ("Detect when a PR is merged" from the board design): checked when the ticket is
  viewed and every few minutes for tickets waiting in Done with an open PR.

## 5. Each step is a full agent; Prefect orchestrates

- Decided by the owner: Prefect is the orchestrator. Write `docs/superpowers/specs/2026-12-21-orchestration.md`: who calls whom
  today (Prefect flow → ask endpoint → Homebot → agent session; reports passed forward in prompts), what A2A would add or cost
  (agent cards, tasks, streaming between agents; a second control path next to Prefect), and the recommendation, with reasons.
- A step gets everything a Claude chat can be configured with, from the UI: agent, model, effort, permissions, skills, plus:
  extra instructions (appended system prompt), allowed and blocked tools, which MCP servers it gets (from those configured here),
  subagents it may use (name, description, prompt, tools, model), a turn limit, and whether your own settings and hooks load.
  Codex steps get what Codex supports; the UI hides what does not apply. All checked in `checkWorkflow`, passed through
  `workspace.createSession` / hub / `claude.js` like `kind` is. The workflow chat's `workflow_options`/`propose` know the new fields.
- Prefect shows the run better: each step's report is published as a Prefect artifact (markdown) on its task run, and the task run is
  named after the step and the sub-ticket. `agents/task-flow.py` stays the only flow; it keeps calling Homebot.

## 6. Front ends for apps

- An app may have a front end: files in `ui/` in its folder (`index.html` plus assets, no build step), written by the agents through
  the app tools (`app_create`/`app_update` take `ui` files; `app_guide` explains it), tested like the backend.
- Homebot serves it signed-in only at `/apps/<id>/` (the web app checks the session, as `/api/app` does), with a strict content
  security policy: its own files only, no outside scripts.
- The page calls its backend with `fetch('/agents/api/apps/<id>/call', { parameters })` (or a tiny `homebot.js` helper served
  with it): Homebot runs the app's flow with those parameters, waits up to a minute, and returns what `run` returned (or its error).
  Longer runs return the run id to poll.
- The app's page in Homebot gets **Open** for its front end; the Apps list marks apps that have one.
