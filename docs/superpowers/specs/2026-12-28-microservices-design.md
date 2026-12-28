# Homebot as containers: target architecture

**Status: replaced on 28 December 2026 by [the design with seven services](2026-12-28-seven-services-design.md). Kept for its measurements (section 3). Its approval no longer counts.**

Asked for by the owner: all of Homebot in Docker containers, working as separate services, designed first and migrated after.
This draft replaces the first one (ten services, a container for each chat). It was redone after going through every feature,
the code, other systems and new measurements (section 3). The third draft adds the owner's answers of 28 December: seven services with one `core`,
a container for each project, projects live in git, gRPC between the parts. **My call** marks proposals the owner has not decided.

## 1. The answer in short

- **Each project is a worker:** one container with the project's files, terminals, git and its agents. It sleeps when nothing happens and wakes when needed.
- **A project is a folder on the server, mounted into its worker, and a git repository.** A new project gets a new folder with a clone in it. What is not pushed is shown as not safe.
- **An app is a project too.** Its worker is where it is built; the running app is a container of its own, made from a commit.
- **Seven services around the workers:** `edge`, `web`, `core`, `models`, `apps`, `jobs`, `manager`, with Postgres and Prefect beside them.
- **`core` stays one service:** sign-in, chats, board and projects share rows, rights and live state in nearly every action. It keeps the records; workers do the work.
- **gRPC between the parts,** with written contracts that are checked before each merge. Browsers go on using HTTPS.
- **The move goes in steps.** Homebot's services move first, projects one at a time.

## 2. What the design has to solve

| Problem today | Cause | Solved by |
|---|---|---|
| Restarting the agent service ends all chats | The agent's process ends with its connection (`runner.js` `session`), and open approvals live in the service | Worker |
| Restarting it also closes everyone's apps and drops webhooks | Every request to an app asks that service first (`/gate` in `Caddyfile`) | `apps` |
| The most exposed code sits beside every key | One process reads what workspaces send, and holds the shared model keys and the master key | `models`, `apps` |
| One greedy chat can take the whole workspace down | Under gVisor, a container over its memory is killed whole | Limits for each chat |
| Nothing reports that Homebot itself is down | The health check runs in the process it checks | `jobs` |
| Installing takes hand work | Services, backup and terminals are systemd units | Compose |

**Load is not one of the problems.** In `docs/benchmark.md`, 200 people and 50 stand-in agents used 440 MB and on average 60% of one core.
The one target it missed was sign-in, because of password hashing. The tightest target is the permission check: 18 ms of the 20 allowed. Extra calls
between services are paid from those 2 ms.

### Goals

1. `docker compose up -d` starts Homebot. The server needs only Docker and gVisor.
2. Any service can restart without ending a running agent or signing anyone out.
3. A chat that uses too much memory ends only itself, and one project cannot harm or reach another.
4. Only `manager` reaches Docker. Only `models` holds shared model keys while they are used.
5. The live Homebot moves without losing data, in steps that can each be undone.

### Not goals

Kubernetes, several servers, 1,000 people, new features, a new look, another language. Section 11 says what growth would take.

### What would make this a failure

Weaker isolation than today; services that can only be deployed together; data that two services both write.

## 3. What the research showed

### Measured here, 28 December

Throwaway containers of the workspace image, without network, deleted afterwards.

| Question | Result | Meaning |
|---|---|---|
| Can two gVisor containers share a home folder? | **No.** Both got the same exclusive `flock`. SQLite, classic mode: 3,964 writes reported saved, 3,540 there, with "disk I/O error" and "malformed". WAL mode: one of the two writers died after 14 and 18 rows, in both runs that overlapped | A container for each chat with one shared home is out |
| The same in one gVisor container, or in two ordinary ones? | Correct, 6,000 of 6,000 in both | It is gVisor between containers, not the test |
| Do git worktrees work from two gVisor containers? | Yes, 60 commits each at the same time | A ticket step in its own container stays possible later |
| Does gRPC's transport (HTTP/2) reach a gVisor container without opening its network? | Yes, through `docker exec`: 1.1 ms typical and 2.2 ms p95 for a call; 52 MB in 1.1 s, with small calls beside it at 3.6 ms p95. Opening the line takes 0.8 s, once | One lasting line to each worker carries everything |
| Can one chat be held to a memory limit inside a container? | `ulimit -d`: no, it was ignored. A watcher looking every 100 ms: yes, 6 of 6 runs; a program growing fast was stopped at about 740 MB with a 700 MB limit, and its neighbour lived | The worker does the watching |
| What does one more service cost for each request? | 0.15 ms typical and 0.3 ms p95 alone; 9 ms p95 with 50 at once, on a busy server | One hop is fine, chains are not |

Not covered here: real agents, a program that starts many small ones quickly, and memory used through files in `/tmp`. The trials below did.

### Results of stage 0

The code is on the branch `homebot/worker-trials`, never merged. The three real agents ran in gVisor boxes, answered by a stand-in for the models, so nothing was spent.

| Question | Answer | Figures | What it changes |
|---|---|---|---|
| Do Claude, Codex and OpenCode go on when the line to Homebot is cut? | **Yes**, 6 checks for each | Cut after event 3, in the middle of an event, before an approval, and with the box restarted: every event came once and in order, an approval was still open and worked, a command sent twice was done once, and the chat knew what was said before | Nothing: section 7 holds |
| Does a mounted project folder work? | **Yes**, one surprise | Same path, git, worktrees, owner, spaces and letters like ø in the name, stopped in the middle of a write, SQLite 6,000 of 6,000 | A script just written in the worker cannot be run **on the server** for a while ("Text file busy"): gVisor keeps it open until many other files are used or the worker sleeps. Reading it is fine |
| Does a git hook written in the worker run on the server? | **Yes**, so the warning in section 9 is real | | Homebot never runs git there on the server |
| Can one gRPC line carry everything? | **Yes** | 1,000 messages each way in 0.15 s; small calls beside 50 MB at 3.5 ms typical, 7 ms p95; a reader that stops for 5 s holds up nothing, the box grows by 42 MB; a cut is noticed in 9 ms, a new line works in 0.5 s; old server with new client works; a breaking contract is refused | The line must run over a real socket on Homebot's side: straight on the pipes of `docker exec`, Node lost small answers (33 of 474). A cut looks like "Canceled" and must not be taken for the person's own cancel |
| Can the worker hold each chat to its limits? | **Yes for memory, slow for a fork bomb** | One big program: 5 of 5, at about 740 MB with a limit of 700. 60 small ones at once: 5 of 5, at 1.1 to 1.7 GB. Fork bomb: 5 of 5, but after 14 to 30 s; the neighbour never waited over 0.4 s. A real build of Homebot (137 s) was left alone | See section 7. The watcher uses 7 to 8% of one core while a worker is awake, not the 3% aimed at |
| What about files in `/tmp`? | The watcher does not see them; the size limit of `/tmp` holds | 900 MB written, 5 of 5, neighbour unharmed | `/tmp` keeps its own limit, at most half the worker's memory |
| Does the present code run under gVisor? | **After three fixes**, one limit open | Fence and process limit fixed. Codex's own sandbox cannot start there, so every Codex command failed: it is now off in all workspaces, as it already was without gVisor. A program that takes all memory still takes the whole workspace down | The fixes are on the trials branch and go to `main` with stage 1. The watcher is the answer to the open one |
| Docker inside a worker? | Not tried yet | | Waits for the owner: it needs a change to Docker's settings |
| Your own sign-in in two workers? | Not tried yet | | Waits for the owner: only they can sign in |

**Found on the way: this server's Docker disk is slow.** Docker's data is on a spinning laptop disk (`sdc`). While an image was built or a large container removed, *starting any container* took from 100 seconds to
several minutes, under gVisor and without. Otherwise it takes about 4 seconds. A worker that wakes at such a moment would seem dead. Moving Docker's data to an SSD solves it; section 10 has it as a risk.

### From the code

- **Who writes what:** nearly every table is written by one module. The exceptions cut across everything: removing a person, export, and restoring a backup.
- **Rights are in the database.** Almost every table's row rules use the same functions (`homebot_teams()` and others) and point at `users`, `teams` and `orgs`.
  A schema for each service that no other may touch, as in the first draft, would break these rules, or turn each check into a call.
- **Chats and board are one thing in practice.** `tasks.js` uses the chat code throughout: projects, sending, state, stopping.
- **The way in already exists.** Terminals and pipeline jobs are started by the runner in the workspace and outlive Homebot. The three agents share one small interface
  (send, stop, control, set mode, close, and events).
- **Homebot calls into a workspace, never the other way.** That keeps the network fence simple and stays.

### From others

| Source | What it says | Used here |
|---|---|---|
| [Fowler, Monolith First](https://martinfowler.com/bliki/MonolithFirst.html) and [Microservice Premium](https://martinfowler.com/bliki/MicroservicePremium.html) | Moving work between services is much harder than inside one. Start coarse, split when borders are stable. The main reason to split is a system too big to change | `core` stays whole, with borders inside |
| [Anthropic, Managed Agents](https://www.anthropic.com/engineering/managed-agents) | Keep the agent, its workspace and its log apart, so each can fail alone. Keep keys out of the workspace | The log and the keys, yes. The agent stays in the workspace, since Claude Code, Codex and OpenCode run their own tools there |
| [Claude Agent SDK, hosting](https://code.claude.com/docs/en/agent-sdk/hosting) | One long-lived process for each chat; put the SDK inside the container and talk to it over HTTP or WebSocket; allow 1 GB for each agent; add keys in a proxy outside | Worker, `models` |
| [OpenHands agent server](https://docs.openhands.dev/sdk/arch/agent-server) | A small server beside the agent; the main program connects to it | Same shape as the worker |
| [Coder](https://coder.com/docs/admin/infrastructure/architecture) | One control program with Postgres, a separate part that creates workspaces, an agent in each | Same shape as `core`, `manager`, worker |
| [gVisor, Docker in gVisor](https://gvisor.dev/docs/tutorials/docker-in-gvisor/) | Works, with limits: extra network rights in the sandbox, no published ports by the usual way | A trial, for projects that need Docker |
| [Claude Code, sign-in](https://code.claude.com/docs/en/authentication) | `claude setup-token` makes a token for one year, for places without a browser | Your own sign-in in many workers |
| [Connect for Node](https://connectrpc.com/docs/node/using-clients/), [Buf](https://buf.build/docs/breaking/) | A Node library that speaks gRPC over Node's own HTTP/2; a tool that finds breaking changes in contracts | Section 7 |
| [Codex app-server](https://developers.openai.com/codex/app-server) | WebSocket mode is experimental; threads can be resumed | The host talks to Codex over stdio, as now |
| [Quarkslab on the Docker socket](https://blog.quarkslab.com/why-is-exposing-the-docker-socket-a-really-bad-idea.html) | Whoever has it has the server | One holder, with a fixed list of requests |
| [DBOS on Postgres NOTIFY](https://dbos.dev/blog/postgres-listen-notify-scalability) | 2,900 writes a second even unoptimised | No Redis, NATS or Kafka |

Most evidence for and against microservices is experience, not measurement. The measurements above weigh more here.

## 4. The approaches compared

| | A. Same code in containers | **B. Core and satellites (proposed)** | C. First draft: ten services | D. One for each feature |
|---|---|---|---|---|
| Our services | 3 | **7** | 10 | about 20 |
| Restarting the main service | Ends all chats, closes apps | Chats, apps and model traffic go on | Same as B | Same as B |
| Services in starting a ticket step | 1 | 1, then the workspace | 5: board, identity, usage, chat, spaces | 6 or more |
| Services in removing a person | 1 | 2: `core`, `apps` | 7 | nearly all |
| Permission check | As now | As now, in `core` | A call to `identity` from each service | The same |
| Row rules and foreign keys | Stay | Stay | Redone | Redone |
| What a break-in at the main service reaches | Everything | Not the shared model keys or app secrets | Least | Least |
| Changing one feature | Easy, borders blur with time | Easy, borders tested | Often two or three services at once | Mostly several at once |
| New failure kinds | None | Few: satellite away, versions differ | Many: half-done actions between services | Most |
| Work | Least | Medium | Large | Largest |

- **A** gives containers, not independence. It is a good stop on the way.
- **B** gets nearly all the gain from three borders: worker, `models`, `apps`.
- **C** also survives restarts, but pays for it in every action. Its extra borders (`identity`, `board`, `usage`, `spaces`, `ops`) run through things that change together.
  An `identity` that is away stops everyone anyway, so splitting it off buys little.
- **D** suits many teams that release separately. Homebot has one.

**What B gives up:** `core` stays the largest part, and a bug that crashes it still takes sign-in, chats and board away for some seconds. Agents go on meanwhile.

## 5. The picture

Interactive, with details for each part: [2026-12-28-microservices.html](2026-12-28-microservices.html). Its source is the `.architecture.json` file beside it.

```mermaid
flowchart TB
  user["Browser and Android app"] -->|HTTPS| edge["edge: Caddy"]
  edge --> web["web: pages"]
  edge -->|"who is this? and all of Homebot"| core["core: sign-in, chats, board, projects"]
  edge -->|"may they open this app?"| apps["apps"]
  edge --> appc["App containers"]
  core <-->|"which step is next"| prefect["Prefect"]
  core <-->|"gRPC: work, numbered events"| host
  core --> manager
  apps --> manager
  models <-->|"gRPC: model requests"| host
  models -->|"adds the shared key"| providers["Model providers"]
  manager -->|"the only one with Docker"| docker[("Docker")]
  jobs["jobs: backup, watching"] --> db[("Postgres")]
  core --> db
  apps --> db
  models --> db
  subgraph ws["One worker for each project, under gVisor"]
    host["Worker program"] --> agents["Claude, Codex, OpenCode"]
    host --> term["Terminals, files, git, jobs"]
  end
```

## 6. The services

| Service | Does | From (`agents/` unless named) | Why it is separate | If it stops |
|---|---|---|---|---|
| **edge** | HTTPS, routing, refusing other sites | `Caddyfile` | Ready-made | Nothing can be reached; agents go on |
| **web** | Pages and the Android app | `app/`, `lib/` | Holds nothing, no rights | New pages do not load; open ones go on |
| **core** | Sign-in, teams, rights, projects, chats, approvals, queue, schedules, board, pipelines, notices, budgets, export, deletion | `server` `auth` `hub` `workspace` `tasks` `pipelines` and the rest | It is the shared part | Pages reconnect; agents, terminals, pipeline steps and apps go on; approvals wait |
| **models** | Passes on model requests, adds the shared key, counts, stops at the budget | The proxy in `space-agents`, part of `spend` | Agents need it in the middle of an answer. Holds the most valuable keys | Agents on a shared key retry; others go on |
| **apps** | Making, versions, waking, access and webhooks of apps | `app-box` `app-api` `app-runs` `gate` `apps` | People use apps while Homebot is updated. Holds app secrets | Open apps and webhooks fail; chats go on |
| **jobs** | Backup and its check, watching the others and telling you | `backup`, `audit-check`, part of `health` | Heavy work, and it must notice when `core` is gone | Backup is late |
| **manager** | Starts, stops and limits containers from a fixed list; the network fence | `workspace-manager` `workspaces` `app-ops` | The Docker socket is the whole server | Nothing new starts; connections into workspaces are made again |
| **worker**, one for each project | Files, git, terminals, pipeline jobs and agents of one project; keeps events, limits each chat | `runner`, `claude`, `codex`, `opencode` | Must live as long as the agent, and be fenced | That project's agents end and offer **Continue**; other projects notice nothing |

**Prefect** server and worker, **Postgres** and optional **Jaeger** stay ready-made. Prefect gets its own database in Postgres in place of SQLite.

**Size.** Four small Node services are new or newly in containers. Small ones here use 36 to 97 MB, so expect 0.2 to 0.4 GB more in all. An estimate, to be measured in stage 3.

### Borders inside `core`

`core` is one process with modules: `people`, `chats`, `board`, `projects`, `notices`, `budgets`, `data`. A module calls another only through its one exported file, and a test fails
when it does not. `server.js` is split up along these lines.

A module becomes a service **only when** one of these is true: it must stay up while `core` restarts, it needs a key `core` must not have, or measurements show it slows
the rest. Password hashing, the one slow spot, already runs beside the main thread; more threads come before a service.

## 7. How the parts work together

### The worker

```mermaid
sequenceDiagram
  participant P as Page
  participant C as core
  participant W as Worker
  participant A as Agent
  participant M as models
  P->>C: Send message
  C->>C: Rights and budget
  C->>W: Wake if asleep, message with an id
  W->>A: Deliver
  A->>W: Model request
  W->>M: Over the line models opened
  M-->>A: Answer
  A-->>W: Events
  W-->>C: Events 1 to 40
  C-->>P: Live reply
  Note over C: core restarts
  A-->>W: Events 41 to 60, kept in a file
  A->>W: May I run this?
  C->>W: Connect, I have up to 40
  W-->>C: Events 41 to 60 and the open question
  P->>C: Allow
  C->>W: Allow
```

- **A worker with a name, not one of a pool.** Work for a project goes to that project's worker only, as the files are there. There is never a second one for the same project.
- **The agent runs beside the files.** Its commands, edits and tests cross no service. The gain in speed is small, as one call to a worker costs about 1 ms and a model answer takes seconds.
  The real gain is that it outlives `core` and stays inside its fence.
- **`core` keeps the records.** Chats, tickets and rights are in Postgres, so a sleeping project can be listed and searched, and an agent cannot change its own ticket's history or rights.
- **It keeps the log.** Every event of a chat gets a number and goes into a file in the worker before it is sent. `core` asks for everything after the last it has.
- **Commands carry an id,** so one sent twice is done once.
- **Questions wait in the worker.** So do messages waiting behind a running reply, which today are only in memory, and calls to Homebot's own tools, until `core` is back.
- **It limits each chat.** Each chat is a group of processes. The worker stops the one over its memory or process limit and says so in the chat. The container's own limit stays behind it.
  All chats of a project share one process limit (256 in the trial), set below the worker's own (512), so the worker can always start a program: the kernel counts by user, not by chat.
  A program that starts a group of its own is counted apart, so stage 1 has to find a chat's processes by more than the group.
- **It is not trusted.** The agent can reach the worker program, as it can its own program today. What it says is checked for size, form and project, and it holds no shared key.
  Approvals protect against an agent's mistakes; the wall is gVisor and the network fence. That is so today, too.

### gRPC, and changing one part without breaking the rest

| Between | How | Why |
|---|---|---|
| `core`, `models` and each worker | gRPC, one lasting line each, streams both ways, over a private socket joined to `docker exec` | Many things at once on one line; replaces our own line-by-line JSON |
| `core`, `apps`, `models`, `jobs`, `manager` | gRPC over a socket or the inner network | One kind of contract everywhere |
| Browser and Android app to Homebot | HTTPS and live events, as now | Browsers cannot speak gRPC directly, and nothing would be gained |
| `edge` asking who someone is | HTTP, as now | Caddy asks that way |
| Prefect, Postgres, model providers | Their own | Not ours to change |

- **Homebot opens the line, never the worker,** through `manager`. The fence keeps no hole, and a worker has no address anyone can call.
- **Library, my call:** Connect for Node, which speaks gRPC over Node's own HTTP/2. It worked in the trial.

gRPC gives the contract. Not breaking things takes these five together:

1. **Contracts in one folder,** `proto/`, one file for each service with a version in its name. No service uses another's code or tables.
2. **A merge is refused when a contract breaks.** Fields are added, never changed or removed, while an older version still runs.
3. **Old with new is tested.** Workers are updated when they sleep, so for a while both versions run.
4. **Each service starts alone,** with stand-ins for the others, as `npm run dev` does now with `fake.js`.
5. **One is deployed at a time,** and goes back by itself when its health check fails.

Inside `core` the same is done by the border test of section 6. A module that later has to become a service gets a contract then, not now.

### While `core` restarts

`edge` holds requests for up to 10 seconds in place of failing them, so most people see a pause. Pages reconnect by themselves.

There is one `core`. Before it starts work it takes a lock in Postgres, so two can never run at once. This matters because `tables.js` deletes rows it does not know.
Rewriting that is only needed for several copies, so it is not part of this.

### Who is asking

`edge` asks `core` about each request, as now. App visits are asked of `apps`, which reads the session through a function in Postgres. So apps stay open while `core` is away,
and signing out still ends them. Services know each other by a key for each pair; `web` may call nobody.

### Data

One Postgres database, with the present tables, row rules and foreign keys. Each service signs in as its own database user:

| User | May |
|---|---|
| core | Its tables, as now |
| apps | Write `apps`; read sessions and rights through functions; add notices and audit lines |
| models | Add to `usage`; read budgets and prices, and whose request it is, through functions |
| jobs | Read everything for the backup; write its own state |

**A table has one writer.** Three only ever grow and may be added to by several: `usage`, `audit`, `notices`. Removing a person stays one action in `core`, which asks `apps` to do its part first.

Secrets are encrypted with a key for each holder: `models` for shared model keys, `apps` for app secrets, `core` for the rest. A key typed in Settings goes to its holder to be encrypted.

**No event bus.** With these borders only notices cross as events. They are rows, with `NOTIFY` as the bell, and `core` catches up when it starts. My call.

### Networks

| Network | Who |
|---|---|
| front | `edge`, `web`, `core`, `apps` |
| data | Postgres, `core`, `apps`, `models`, `jobs` |
| flow | `core`, Prefect |
| out | `models`, to the model providers |
| one for each worker and running app | Only itself, fenced as today |

`manager` listens on a socket file that `core`, `apps` and `models` have, each with its own part of the contract. It needs the server's network to set the fence. If it cannot see the server's
own addresses, it refuses to start a worker.

## 8. Every feature, and where it goes

"During a restart" is what a person sees while `core` restarts for an update.

| Feature | Where | Today during a restart | After |
|---|---|---|---|
| Sign-in, two-step, invitations, reset, sessions | core | Everyone waits | Short pause, nobody signed out |
| Teams, roles, removal, member-chat reading, audit | core | Waits | Short pause |
| Secrets, shared defaults, agent accounts | core; shared keys in `models` | Waits | Short pause |
| Chats with the three agents, subagents, context, compact | Worker runs, `core` shows | **Reply is lost** | Goes on, page catches up |
| Approvals and questions | Host holds, `core` asks | **Lost with the reply** | Waits for you |
| Queue, steer, fork, side chat, rewind | core and host | **The reply and the messages waiting behind it are lost** | Goes on |
| Scheduled messages, going on after a usage limit | core | Late | Late by the pause |
| Connectors, skills, plugins, memory, rules, OpenCode setup | Workspace, through the host | Waits | Short pause |
| Search, sharing, uploads, Needs-you and Running lists | core | Waits | Short pause |
| Files, search in files, git, PRs, worktrees | Workspace, through the host | Waits | Short pause |
| Terminals and quick commands | Worker; `core` passes them on | Page reconnects, tmux goes on | Same |
| Tickets, workflows, drafts, feedback | core, Prefect | The step's turn is cut off, then sent on again | Step goes on without a break |
| Pipelines, deploy OK, logs | Job in the worker, `core` follows | Step goes on | Same |
| Opening apps, webhooks, schedules, wake and sleep | apps | **Closed** | Not affected |
| Building an app from a chat | The app's worker, then `apps` | Lost | Goes on |
| Apps that use Claude | apps, then models | Fails | Not affected |
| Usage, costs, prices, budgets | models counts shared keys, `core` the rest | Stops with the replies | Goes on |
| Notices | core | Late | Late by the pause |
| Alerts and health | jobs | **No alert that Homebot is down** | You are told |
| Backup | jobs | Runs | Same |
| Export, deletion, retention | core | Starts over | Same |
| Workspace limits and network rules | manager, set in `core` | Stay in force | Same |
| Updates | Command on the server | Ends chats | Chats go on |
| Android app | web | Works | Same |

## 9. Projects as workers

**What exists already.** Team projects have a container of their own today, personal projects share one for each person. Workspaces already sleep when unused, wake on use and have limits
for memory, CPU, processes and disk (`workspaces.js`). The change is that **every** project gets one.

### Awake and asleep

| | |
|---|---|
| Wakes for | A message, a ticket step, a schedule, a pipeline, opening files or a terminal. 2.5 s in the benchmark |
| Stays awake for | A working agent, an open question, a program running in a terminal, a pipeline |
| Falls asleep | After some time without any of these. Files stay on the server; programs end |
| Costs | Nothing but disk asleep; about 18 MB idle; each agent 200 to 290 MB |
| How many at once | By today's rule, up to 15 awake on this server. A further one waits until an idle one sleeps |

### Files and git

| In the worker | Comes from | Holds |
|---|---|---|
| The project folder, at the same path as on the server | Mounted from the server, for example `/home/w1/dashx` | The repository, `.env` files, local databases, packages, unfinished work |
| The home folder | A volume of its own for each project | Tool settings, agent history, the worker's event files |

- **Current projects stay where they are.** Their folder is mounted, and nothing is copied. A new project gets a new folder, and the repository is cloned there.
- **Only that folder.** A worker sees no other project and nothing else of the server. The same path inside and outside keeps git worktrees and the agents' chat history working.
- **Files keep their owner.** The user in the container and yours on the server have the same number, 1000. An install where they differ must be refused with a clear message.
- **Worktrees move inside.** `buildx`, `homebot` and `LLMesh` have some outside their folder. They get a folder of their own for each project, mounted with it.
- **Sleeping or removing a worker never deletes the folder.** Deleting it is a separate question to you.
- **Not pushed is shown,** on the project and before it is removed. Homebot does not commit by itself, as that would put half-done work and maybe secrets into history.
- **Passwords for the work** come from Homebot's secrets where possible, not from files in the folder.

**What mounting costs, against a volume of its own:**

| Risk | Answer |
|---|---|
| An agent can change files that later run **on the server**: git hooks, git settings, build scripts. Using `git` or `npm` over SSH in that folder then runs them with your rights | Use the project's terminal in Homebot for that folder. Homebot itself never runs git or a script there on the server |
| A program on the server and one in the worker using the same SQLite file lose data (section 3) | Stop the one on the server before the project moves |
| Docker cannot hold a folder to a size | Homebot measures it and refuses new work above the limit, as it does now where there is no hard limit |
| A script an agent has just written cannot be run on the server for a while | Run it in the project's terminal in Homebot; it can be run on the server once the worker sleeps |
| A link in the folder that points elsewhere on the server | In the worker it leads nowhere. Backup does not follow links |

### Who can get in

Only through Homebot: `core` checks the person's rights on the project for each request. People in one project share its container, so nobody's own agent sign-in is put into a shared project; those use a team or
organisation key, as today.

**Your own sign-in, in your own projects.** Today you sign in once for all of them. Copying one sign-in into many containers is fragile, since each copy renews itself. For Claude, a one-year token is kept in
Homebot's secrets and given to your workers. Codex and OpenCode have to be tried; an API key works for sure.

### Apps

An app is a project: a repository, a worker, chats and a board. **The running app stays a separate container,** made from a commit:

- visitors and webhooks never reach the container where the agent, the git access and unfinished code are;
- an agent can break its working copy while the app goes on;
- going back is starting an earlier commit;
- app and worker sleep separately.

App data and secrets belong to the running app, not to the repository.

### Projects that need more

| Case | Answer |
|---|---|
| Docker or Compose in a project (7 of your 15 have a Compose file) | Try Docker **inside** the gVisor worker, as a switch for each project. It loosens that worker, not the server. Where it does not work: a database as a service beside the worker, or builds on GitHub |
| Homebot itself | Edited and tested in its worker like any project. Installing it is the update command on the server |
| The project `/` | Not a project in this sense. It goes; SSH takes its place |
| Work over two repositories | A chat sees one project. The second repository is cloned beside it, or the ticket is split |
| System packages | One image for all to begin with; tools go into the home folder. An image for each project only once one needs it |
| Chats without a project | Go into a small personal project for each person |

### Other ways looked at

| | Why not |
|---|---|
| A container for each chat, one home folder | Loses data (section 3) |
| One container for each person | One project can harm or fill up the others |
| Any free worker takes the next job | Every job would first fetch files and packages, and terminals would have no home |
| Chats and board inside each worker | A sleeping project could not be listed or searched, and an agent could change its own records |
| Agents outside, only their commands inside | The three agents run their own tools, so all three would have to be rewritten |

## 10. Getting there

Each stage is useful by itself and is deployed from `main`. The first real gain comes in stage 1.

| Stage | What | Done when | Way back |
|---|---|---|---|
| **0. Trials** | A worker with the three real agents through a restart of `core`; one gRPC line for everything; your own sign-in in two workers; Docker inside gVisor; merge `homebot/gvisor-fence-net-raw` | A yes or no for each; this design corrected | Nothing live changes |
| **1. Worker** | The worker program and its contract, first on the server as its own unit | A restart in the middle of a reply and of an approval loses neither, on the live Homebot | A setting starts agents the old way |
| **2. Compose** | Images for `core`, `web`, `jobs`, `manager`, Prefect; Prefect on Postgres; borders inside `core` with their test; restore tested | A clean stage installs with one command; the live Homebot runs from Compose, projects untouched | Old units are kept, stopped |
| **3. A worker for each project** | Mounted folder, sleep, limits. One small project first, then one at a time | The gVisor checks pass, `agents-real` included; the project's chats, git and terminals work in its worker | Point the project back at its old folder |
| **4. Models and apps** | `models`; `apps` with apps as projects; database users; a key for each holder | Stopping each does only what section 6 says; the permission check stays under 20 ms | Each can run inside `core` again until stage 5 |
| **5. Clean up** | Remove the worker on the server, old units and the ways back; update the guide and `SECURITY.md` | Nothing runs on the server itself but Docker | From backup |

Until stage 5 the server keeps one worker of its own, for projects that have not moved. It is not isolated and is for administrators only.

### Before a project can move

State after the clean-up of 28 December. Of the 15 projects in Homebot:

| | |
|---|---|
| Committed and pushed | `buildx` `LLMesh` `MCPMesh` `ai_roadmap` `dashx` `homebot` `ideax` `monkey-bunch` `osx` `specx`, and the new private `dareordrink` and `house_plan` |
| Committed, pushed to a private repository of its own | `tmuxlab`, as its first repository is public |
| Left as it is, on the owner's word | `zoombiee`, 198 open files. It moves last |
| Not a project | `/` |

Open work that was on `main` is on the branch `wip/local-changes-2026-12-28` in each. Before a move: stop its programs on the server, bring worktrees inside, measure its size.

### Risks

| Risk | Answer |
|---|---|
| A worker for each project uses more memory and disk than one for each person | Sleep, and the limit on how many are awake. Disk is measured before each move |
| The worker is new, and all chats depend on it | Stage 1 does only this, with a setting to go back |
| Host and `core` of different versions | Each speaks the version before; a test runs old with new |
| Starting a worker takes minutes while Docker builds an image or removes a large container (measured here) | Docker's data on an SSD before stage 3; until then no image is built while people work, and the page says that the worker is starting |
| A program that grows faster than the watcher looks | The container's limit stops it, and all chats there offer **Continue** |
| `core` grows without borders | The border test, and the three rules in section 6 |
| `manager` in the path to every workspace | Connections are made again; the trial restarts it, too |

## 11. Growing later

- **More `core`:** row-by-row writes in place of `tables.js`, and one owner for each running chat. This is the largest step.
- **More servers:** `manager` for each, as only it knows Docker. The worker already talks over a connection.
- **`web`, `models`:** can have copies from the start.

## 12. Decisions

**Made by the owner, 28 December:**

- Seven services with one `core`, and gRPC where it fits.
- A container for each project, asleep when unused.
- A project is a git repository in a folder on the server, mounted into its worker. Current folders are mounted as they are; a new project gets a new folder with a clone.
- An app is a project, and the running app is a container apart from its worker.
- Docker inside a worker: tried in stage 0, off unless a project turns it on. If the trial fails, those projects build on GitHub.
