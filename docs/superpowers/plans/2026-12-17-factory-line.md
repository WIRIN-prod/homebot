# Factory line: implementation plan

**Goal:** a model per step, review sends work back to the builder, and workflows configured with pickers and a chat.
**Spec:** `docs/superpowers/specs/2026-12-17-factory-line-design.md`
**Worked by:** one session, in order, on branch `factory-line`. Tests first for each engine task; commit after each task.

**Constraints:** `MAX_ROUNDS = 3`. Prefect's flow file does not change. Only the user's Save writes a workflow. Phone and desktop change
together. No new dependencies. Build and deploy only from `main`, after the merge.

## 1. Rounds in the engine (`agents/tasks.js`, `agents/terminal-mcp.js`, `agents/test/tasks.test.js`)

- Step field `back: ''` (a step id). `checkWorkflow` refuses one that is not an earlier step, on a step with `each`, or with `worktree: false`.
- During a fix the reviewing step's own record holds the fix chat (`fix: true`), so nudge, stop, silence and restart work unchanged. Helper
  `actor(t, id)` is the node doing the work now: the builder during a fix. It decides column, limit, model, name and questions.
- `rounds: [{ found, checked, fixed, fixedBy }]` on the record (texts and session ids); `since` is where the current set of three starts.
- `ticket_report` takes `changes: true`; refused where `back` is empty, during a fix, and together with `failed`.
- Tests: back once then done; three rounds then Needs you; Continue gives three more; stop and restart during a fix; builder with sub-tickets gets
  one fix chat; refusals; the builder's column limit holds a fix.

## 2. The new default and its upgrade (`agents/tasks.js`)

- Models opus, sonnet, haiku, haiku; `review.back = 'implement'`. State `v: 3`: a software-factory whose hash is the v2 default is replaced.
- Tests: unedited replaced, edited kept, started ticket keeps its own copy.

## 3. Drafts and the chat's tools (`agents/workflow-drafts.js` new, `hub.js`, `workspace.js`, `claude.js`, `terminal-mcp.js`, `server.js`)

- `createDrafts({ workspace, hub, tasks, home, file })` gives `view(id)`, `edit(id, { workflow, rev })`, `undo(id)`, `drop(id)`, `forget(id)`,
  `chat(id, { fresh })`, `options()`, `tool(chat, name, args)`, `owns(chat)`. Kept in `workflow-drafts.json`; `rev` only goes up.
- A session has `workflow: <id>`; its process starts with `kind: 'workflow'`: no built-in tools, no user settings or hooks, only the workflow and
  UI tools, and a system prompt saying what it is for.
- Tests: get, propose, stale refused, unknown model or skill refused with the reason, unchanged old values allowed, undo, other chats refused,
  nothing saved by a tool, restart keeps drafts, kept out of the lists.

## 4. Screen (`app/ui/workflow-editor.js` new, taken out of `tasks.js`; `tasks.js`, `shell.js`)

- Pickers for model, effort and skills; "Sends work back to"; dashed arrow; draft bar with Undo and Discard; chat beside the graph or as a tab.
- The ticket lists its rounds with both chats.
- `test/board-e2e.mjs` covers these on desktop and phone. `docs/guide.md` is updated.

## Review focus

- A hand edit and a proposal at the same moment: the older one is refused, and the person is told.
- A model that is no longer offered: shown as such, kept, and still saveable.
- A step renamed or removed while another sends work back to it: refused with a reason, never a stuck ticket.
- A workflow saved before `back` existed: runs as before.
- Findings that quote "STATUS: failed": still a send-back, not a failure.
