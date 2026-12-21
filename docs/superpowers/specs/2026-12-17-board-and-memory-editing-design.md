# Board (software factory) and memory editing: design

Date: 2026-12-17. Status: owner said "start building" on 2026-12-17 after the brainstorm; built on branch `board`. Not yet merged or deployed.

## Why

Talking to an LLM in a chat and following along is hard work, and afterwards it's still unclear what it did. The owner wants to work like a project manager:
- plan the project up front as epics, features and stories with story points;
- move a ticket to start it, and the AI picks it up and keeps it moving;
- see where everything stands by looking at the board, not by chasing a senior dev in a chat.

The ticket holds everything. The Tasks screen (2026-12-15) was v1 of this.

Second, the owner wants to view and edit the memory and rule files (project and global), not just read them.

## Decisions (owner)

- The board is its own tab, not part of Apps. Phone and desktop are one design.
- One runnable ticket = one workflow run, one worktree, one PR. Both the user and the AI add tickets.
- The plan and the list of subtasks are published to the ticket itself.
- Everything is configuration: columns, types, points, and workflows. Each workflow step is its own session (agent, model, tools, skills, goal). Where the AI waits for the user is set per step.
- What happens to subtasks is decided by the workflow. The default hierarchy follows common enterprise practice.

## Calls made by the designer (check these)

- **Storage:** Homebot's own `tasks.json` in the agent service, extending the Tasks engine (worktrees, Prefect flow, per-step chats). Not markdown files in the repo, and not GitHub Issues.
- **Default hierarchy:** Epic → Feature → Story/Bug → Task.
  - Epic and Feature run "Break down": read-only, in the project folder, creating child tickets.
  - Story and Bug run "Software factory": Plan → Implement (waits for OK) → Review → Publish (waits for OK).
  - Task has no workflow. The parent's steps work through its Tasks and tick them off, and a Task shows inside its parent's card.
- **Default columns:** Backlog, To-do, Planning, Building (limit 3), Review, Needs you, Done.
  - Each column has a kind: backlog, todo, work, needs or done.
  - Dropping a card into a work column starts its workflow. A todo or backlog column can be set to "AI picks up".
  - Limits apply to running steps: a step waits until its column has room.
- **Card position:**
  - A running ticket follows the column of its current step.
  - A step that's waiting for an OK, asking for permission, or has failed puts the card in Needs you.
  - A finished run goes to Done.
  - After a run ends, a manual move wins.
  - Moving a failed ticket back into a work column resumes it in the same worktree.
- **Agent tools:** `ticket_list`, `ticket_create`, `ticket_update`, `ticket_report`, on the chat's project (or the step's ticket).
  - The AI's tickets always land in the Backlog.
  - The AI can change only title, text, points, priority, labels, and `done` on Tasks.
  - It can create at most 100 tickets an hour.
- **Reports:** a step's report comes from `ticket_report`, falling back to `.task/<step>.md` for older behaviour. It is kept on the ticket and passed to the next steps in their prompt.
- **Done** means the run finished (Publish opened the PR). Merge detection was skipped.
- **Memory editing:** memory files can be added, edited and removed. Rule files are listed by id and can be edited and added:
  - global and project `CLAUDE.md`;
  - `.claude/CLAUDE.md` and `CLAUDE.local.md`;
  - `.claude/rules/*.md`, global and project;
  - `AGENTS.md` and `~/.codex/AGENTS.md`.

  Writes happen only by name from that list and never through a symlink. Size is capped at 256 KB, and memory files are mode 600.

## Approaches considered

- **A. Extend Tasks into the board (chosen):** keeps the working engine; the board is a new view and model on top.
- **B. Tickets as markdown files in the repo:** agents could edit them with plain tools, but they'd clutter every repo and give no live state.
- **C. GitHub Issues/Projects:** needs the network and a push-like OK for every change, and the owner's rule gates outward actions.

## Not done (next)

- Detect when a PR is merged, so that Done means merged.
- Drag to reorder cards within a column (cards sort by priority, then by most recently updated).
- Sprints, velocity charts, assignees.
- Codex steps can't pass `ask` (no `auto` mode). That's unchanged from Tasks.

## Later the same day: fire and forget

The first version stopped after planning: epics ran Break down, their tickets landed in the Backlog, and nothing built them. The owner's rule: "give task, answer whatever questions the AI had in planning, and forget about it until they get the PR". Changes:

- One workflow for every type, all steps in Auto mode with no approvals. `questions` lets a step use `ticket_ask` (the step waits, state `asking`); `each` gives every leaf ticket inside its own session, in the order they were made. Break down is gone.
- What a step creates stays inside its ticket. Cards are only tickets with no parent or with a run of their own.
- Sessions of steps carry `ticket`; `/api/workspace` lists them apart (`steps`) and the chat list, History and search leave them out.
- A turn that ends with no report gets one nudge, then fails. A running step whose chat is silent (service restart, crash) is found by the flow's own polling.
- Starting a ticket counts as the owner's OK to push its branch and open its pull request.
- The upgrade (`v: 2`) replaces only workflows that were never edited, and leaves a ticket that was only broken down stopped, ready for Continue.
