# Orchestration: Prefect, or agents calling each other (A2A)

Date: 2026-12-21. Status: decided by the owner: Prefect orchestrates. This note says who calls whom today, what the A2A protocol
would add or cost here, and when that answer would change.

## Who calls whom today

1. **You start a ticket** (drag it into a working column, or **Add and start**). `tasks.run` (agents/tasks.js) makes the ticket's
   worktree and branch, copies the workflow onto the ticket (a started ticket keeps the version it started with), and asks Prefect
   for one run of the `homebot-task` deployment (`apps.runTask`, which deploys `agents/task-flow.py` first when it changed).
2. **Prefect runs the flow** in its worker container. The flow calls Homebot's ask endpoint (agents/ask.js, on the Docker network's
   gateway, with the `homebot-task-key` secret): `POST /task/order` gives the steps and what each waits for.
3. **One Prefect task per step**, submitted as soon as the steps it waits for are done (steps with nothing between them run at the
   same time). Each task calls `POST /task/start` once, then `POST /task/status` every 10 seconds until the step is `done` or
   `failed`. Retries only ask again: a started step is never started twice.
4. **Homebot starts the step** inside `status` when it is asked for, approved (a gated step waits for your OK) and its column is
   under its limit: `tasks.begin` creates a session (`workspace.createSession`, with the step's agent, model, effort, permissions
   and, now, its setup) and sends it the step's prompt. The hub opens the agent: Claude through the Claude Agent SDK
   (agents/claude.js) or Codex through `codex app-server` (agents/codex.js), in the ticket's worktree.
5. **The agent works** with its own tools plus Homebot's (the `homebot` MCP server, agents/terminal-mcp.js): `ticket_list`,
   `ticket_create` (tickets inside its ticket), `ticket_update`, `ticket_ask` (questions to you, if the step may ask) and
   `ticket_report` (its report; `changes: true` from a reviewing step, `failed: true` if it cannot be done).
6. **The turn ends** (hub `onEnd`). With a report the step is done or failed; without one it is nudged once. A step that gives every
   sub-ticket its own chat loops inside Homebot: the next sub-ticket gets a fresh session while Prefect's task keeps polling.
7. **Reports go forward in prompts.** Steps never talk to each other. The next step's prompt (`tasks.prompt`) carries the ticket,
   your answers, every earlier step's report, the tickets inside, and its own instructions. All steps share the worktree, so the
   code itself is the other thing passed on.
8. **Sending work back.** A step with `back` that reports `changes: true` does not finish: Homebot puts its findings in
   `rounds`, runs the earlier step in a fresh chat on the same step record (`fix`), with the findings as its job, then runs the
   checking step again with what was found and what was fixed. Up to three rounds, then the ticket needs you. Prefect sees only
   one task that is still running.
9. **Prefect shows it**: each task run is named after its step (and the sub-ticket it builds, or the round of fixes it waits
   for), and when the step is over its report is a markdown artifact on that task run. `status` returns `name` and `report`
   for this. Neither can fail a step.

So there is one control path: Prefect decides *when* a step runs (order, parallel branches, retries, timeouts, the record of the
run); Homebot decides *how* (sessions, prompts, tools, your answers, rounds, column limits). Agents never call agents, except a
Claude step's own subagents, which run inside its session.

## Several sessions for one step, and pipelines (added 2026-12-23)

Prefect is still the only orchestrator: nothing starts unless a Prefect run asks for it.

- **Several sessions, one Prefect task.** A step that gives every sub-ticket its own chat now builds the ones that wait for
  nothing at the same time, each in its own git worktree. That happens inside Homebot, within point 4: each `status` call starts
  what is ready, up to **Sessions at once** and the column's limit, and joins finished work into the ticket's branch before what
  waits for it starts. Prefect sees one task that is still running, named after the sub-tickets it builds.
- **A pipeline run is two Prefect runs** of the same `homebot-task` flow (agents/pipelines.js): one for build and test, and,
  only after your OK, one for the deploy. `order` gives the steps in their order; `start` and `status` run each command on its
  own (agents/pipeline-run.js), outside the agent service, so a restart keeps it. No Prefect run is held while the pipeline waits
  for your OK. A deploy that waits for Homebot to be quiet answers `later`, which ends the Prefect run without failing it;
  Homebot asks for a new one when it is quiet.

## What A2A would add

A2A (Agent2Agent) is a protocol for agents that are separate services to find and call each other: each publishes an **agent
card** (who it is, its skills, its endpoint, its auth), and others send it **tasks** (with messages and artifacts, a task
lifecycle, streaming updates over SSE, push notifications for long work).

- **Agent cards**: every step would be a published agent with a card. Here a step is a session Homebot starts for one ticket and
  lets go; it has no lasting address. Cards would describe something that exists only for minutes, on this one machine.
- **Tasks between agents**: a step would call the next one (or the one that fixes its findings) as an A2A task. That moves the
  workflow graph out of one place and into the agents' prompts: each agent decides whom to call, so order, parallel branches, the
  three-round limit, gates and column limits would have to be enforced again in every agent, or by a broker that is Prefect again.
- **Streaming between agents**: steps do not need to see each other's work as it happens; each needs the finished report and the
  worktree. You already see every step live in Homebot's chat view.
- **A second control path beside Prefect**: Prefect would still have to know when a ticket is done, and A2A calls would start
  work Prefect did not schedule. Two places that can start a step means two places to look when one runs twice or never.
- **Auth across machines**: A2A is built for agents on different hosts and owners (OAuth, API keys in cards). Everything here runs
  on one host behind one gateway key. Adding that surface means more to secure for no reach we use.
- **Cost**: an A2A server per step (or one Homebot endpoint speaking it), cards, task stores, its SDK, and a protocol still
  changing; plus rewriting rounds and sub-ticket loops as agent-to-agent calls.

What it would give: a standard way for an **outside** agent (another machine, another vendor's agent) to take a step, or for
Homebot's board to be called as an agent by something else.

## Recommendation

Keep Prefect as the only orchestrator and keep steps talking through Homebot (reports in prompts, a shared worktree). A2A adds
nothing worth having now: every agent here is started by Homebot on one machine, the graph is already explicit and checked
(`checkWorkflow`), and A2A's strengths (discovery, cross-host auth, streaming between independent services) answer problems this
setup does not have, while it would add a second control path next to Prefect.

What makes each step "an agent in itself" is its setup, not a protocol: each step now gets everything a Claude chat can be set up
with (extra instructions, allowed and blocked tools, its MCP servers, subagents, a turn limit, its own settings on or off), from
the UI.

What would change this:
- A step should be done by an agent that **Homebot does not start**: on another machine, or another product's agent that speaks
  A2A. Then add one A2A *client* step type: Prefect still runs the step; the step sends an A2A task and waits for its artifact,
  as it now waits for `ticket_report`.
- Something **outside** should start or follow Homebot's tickets as an agent. Then expose an A2A *server* in front of
  `tasks.add`/`tasks.detail`, still with Prefect running the work behind it.
- Steps need to **negotiate** at run time (not a fixed graph). That is a different product; even then a supervisor agent inside
  one step, using subagents, is the smaller change.
