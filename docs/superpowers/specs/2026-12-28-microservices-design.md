# Homebot as containers: target architecture

**Status: second draft for the owner's review, 28 December 2026. Nothing is built until it is approved.**

Asked for by the owner: all of Homebot in Docker containers, working as separate services, designed first and migrated after.
This draft replaces the first one (ten services, a container for each chat). It was redone after going through every feature,
the code, other systems and new measurements. Section 3 says what changed and why. **My call** marks proposals the owner has not decided.

## 1. The answer in short

Split Homebot **by what must stay alive and by what must be kept secret, not by feature**:

- **Seven services:** `edge`, `web`, `core`, `models`, `apps`, `jobs`, `manager`. Beside them Postgres and Prefect, as now.
- **An agent host in every workspace.** Agents stop being children of the service that shows them. This one change ends
  "a restart kills every chat", and no split of the server code does that by itself.
- **`core` stays one service:** sign-in, chats, board and projects. They share rows, rights and live state in nearly every action.
- **One workspace container for each person or team project,** as now, with limits for each chat inside it. Not a container for each chat: tests
  showed that loses data under gVisor (section 3).
- **The move goes in steps.** Homebot's services move first, projects move into gVisor one at a time.

## 2. What the design has to solve

| Problem today | Cause | Solved by |
|---|---|---|
| Restarting the agent service ends all chats | The agent's process ends with its connection (`runner.js` `session`), and open approvals live in the service | Agent host |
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
3. A chat that uses too much memory ends only itself.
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
| Can one chat be held to a memory limit inside a container? | `ulimit -d`: no, it was ignored. A watcher looking every 100 ms: yes, 6 of 6 runs; a program growing fast was stopped at about 740 MB with a 700 MB limit, and its neighbour lived | The agent host does the watching |
| What does one more service cost for each request? | 0.15 ms typical and 0.3 ms p95 alone; 9 ms p95 with 50 at once, on a busy server | One hop is fine, chains are not |

Not covered: real agents, a program that starts many small ones quickly, and memory used through files in `/tmp`.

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
| [Claude Agent SDK, hosting](https://code.claude.com/docs/en/agent-sdk/hosting) | One long-lived process for each chat; put the SDK inside the container and talk to it over HTTP or WebSocket; allow 1 GB for each agent; add keys in a proxy outside | Agent host, `models` |
| [OpenHands agent server](https://docs.openhands.dev/sdk/arch/agent-server) | A small server beside the agent; the main program connects to it | Same shape as the agent host |
| [Coder](https://coder.com/docs/admin/infrastructure/architecture) | One control program with Postgres, a separate part that creates workspaces, an agent in each | Same shape as `core`, `manager`, agent host |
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
- **B** gets nearly all the gain from three borders: agent host, `models`, `apps`.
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
  core -->|"numbered events, commands"| host
  core --> manager
  apps --> manager
  models -->|"calls in, carries model requests"| host
  models -->|"adds the shared key"| providers["Model providers"]
  manager -->|"the only one with Docker"| docker[("Docker")]
  jobs["jobs: backup, watching"] --> db[("Postgres")]
  core --> db
  apps --> db
  models --> db
  subgraph ws["Workspace, under gVisor"]
    host["Agent host"] --> agents["Claude, Codex, OpenCode"]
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
| **agent host**, in each workspace | Runs agents, keeps their events, limits each chat | `runner`, `claude`, `codex`, `opencode` | Must live as long as the agent | That workspace's agents end; chats offer **Continue** |

**Prefect** server and worker, **Postgres** and optional **Jaeger** stay ready-made. Prefect gets its own database in Postgres in place of SQLite.

**Size.** Four small Node services are new or newly in containers. Small ones here use 36 to 97 MB, so expect 0.2 to 0.4 GB more in all. An estimate, to be measured in stage 3.

### Borders inside `core`

`core` is one process with modules: `people`, `chats`, `board`, `projects`, `notices`, `budgets`, `data`. A module calls another only through its one exported file, and a test fails
when it does not. `server.js` is split up along these lines.

A module becomes a service **only when** one of these is true: it must stay up while `core` restarts, it needs a key `core` must not have, or measurements show it slows
the rest. Password hashing, the one slow spot, already runs beside the main thread; more threads come before a service.

## 7. How the parts work together

### The agent host

```mermaid
sequenceDiagram
  participant P as Page
  participant C as core
  participant H as Agent host
  participant A as Agent
  participant M as models
  P->>C: Send message
  C->>C: Rights and budget
  C->>H: Message, with an id
  H->>A: Deliver
  A->>H: Model request
  H->>M: Over the line models opened
  M-->>A: Answer
  A-->>H: Events
  H-->>C: Events 1 to 40
  C-->>P: Live reply
  Note over C: core restarts
  A-->>H: Events 41 to 60, kept in a file
  A->>H: May I run this?
  C->>H: Connect, I have up to 40
  H-->>C: Events 41 to 60 and the open question
  P->>C: Allow
  C->>H: Allow
```

- **It keeps the log.** Every event of a chat gets a number and goes into a file in the workspace before it is sent. `core` asks for everything after the last it has.
- **Commands carry an id,** so one sent twice is done once.
- **Questions wait in the host.** So do messages waiting behind a running reply, which today are only in memory, and calls to Homebot's own tools, until `core` is back.
- **It limits each chat.** Each chat is a group of processes. The host stops the one over its memory or process limit and says so in the chat. The container's own limit stays behind it.
- **It speaks the version before too.** A workspace may still run the old host after an update. It is replaced when nothing works in it, or when you say so.
- **It is not trusted.** It sits where the agent can reach it, as the agent's own program does today. What it says is checked for size and form, and it holds no shared key.
  Approvals protect against an agent's mistakes; the wall is gVisor and the network fence. That is so today, too.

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
| one for each workspace and app | Only itself, fenced as today |

`manager` listens on a socket file that `core`, `apps` and `models` have, each with its own part of the list. It needs the server's network to set the fence. If it cannot see the server's
own addresses, it refuses to start a workspace.

## 8. Every feature, and where it goes

"During a restart" is what a person sees while `core` restarts for an update.

| Feature | Where | Today during a restart | After |
|---|---|---|---|
| Sign-in, two-step, invitations, reset, sessions | core | Everyone waits | Short pause, nobody signed out |
| Teams, roles, removal, member-chat reading, audit | core | Waits | Short pause |
| Secrets, shared defaults, agent accounts | core; shared keys in `models` | Waits | Short pause |
| Chats with the three agents, subagents, context, compact | Agent host runs, `core` shows | **Reply is lost** | Goes on, page catches up |
| Approvals and questions | Host holds, `core` asks | **Lost with the reply** | Waits for you |
| Queue, steer, fork, side chat, rewind | core and host | **The reply and the messages waiting behind it are lost** | Goes on |
| Scheduled messages, going on after a usage limit | core | Late | Late by the pause |
| Connectors, skills, plugins, memory, rules, OpenCode setup | Workspace, through the host | Waits | Short pause |
| Search, sharing, uploads, Needs-you and Running lists | core | Waits | Short pause |
| Files, search in files, git, PRs, worktrees | Workspace, through the host | Waits | Short pause |
| Terminals and quick commands | Workspace; `core` passes them on | Page reconnects, tmux goes on | Same |
| Tickets, workflows, drafts, feedback | core, Prefect | The step's turn is cut off, then sent on again | Step goes on without a break |
| Pipelines, deploy OK, logs | Job in the workspace, `core` follows | Step goes on | Same |
| Opening apps, webhooks, schedules, wake and sleep | apps | **Closed** | Not affected |
| Building an app from a chat | core asks `apps` | Lost | Goes on |
| Apps that use Claude | apps, then models | Fails | Not affected |
| Usage, costs, prices, budgets | models counts shared keys, `core` the rest | Stops with the replies | Goes on |
| Notices | core | Late | Late by the pause |
| Alerts and health | jobs | **No alert that Homebot is down** | You are told |
| Backup | jobs | Runs | Same |
| Export, deletion, retention | core | Starts over | Same |
| Workspace limits and network rules | manager, set in `core` | Stay in force | Same |
| Updates | Command on the server | Ends chats | Chats go on |
| Android app | web | Works | Same |

## 9. Workspaces, and the server itself

One container for each person and for each team project, under gVisor, as built today: no capabilities, read-only system, fenced network, no shared key. It gains the agent host and limits for each chat.

**Other ways looked at**

| | Why not |
|---|---|
| A container for each chat, one home folder | Loses data (section 3) |
| A container for each chat, a home folder each | Safe, but sign-ins, memory and history drift apart, and `localhost` differs between a chat and its terminal. Could suit ticket steps later |
| Agents outside, only their commands inside | Best separation, but the three agents run their own tools, so all three would have to be rewritten |

**"This server".** Agents and terminals on the live Homebot now run on the server itself, and some projects need that: Docker, `systemctl`, the folder `/`. A container cannot
give that safely. The agent host is a program of its own, so the same one can run **on the server** as a workspace called "This server", for administrators only and marked as not isolated.
`core` reaches it through a socket file.

This changes the move: Homebot's services can go into containers while your projects stay where they are, and projects go into gVisor one at a time.
The price is plain: as long as "This server" exists, whoever takes over `core` or an administrator's account has the server, as today. New installs do not have it, and one setting removes it.

## 10. Getting there

Each stage is useful by itself and is deployed from `main`. The first real gain comes in stage 1.

| Stage | What | Done when | Way back |
|---|---|---|---|
| **0. Trials** | Agent host with the three real agents through a restart of `core`; the watcher against real builds; merge `homebot/gvisor-fence-net-raw` | A yes or no for each; this design corrected | Nothing live changes |
| **1. Agent host** | On the server as its own unit, and in workspaces | A restart in the middle of a reply and of an approval loses neither, on the live Homebot | A setting starts agents the old way |
| **2. Compose** | Images for `core`, `web`, `jobs`, `manager`, Prefect; Prefect on Postgres; borders inside `core` with their test; restore tested | A clean stage installs with one command; the live Homebot runs from Compose, projects untouched | Old units are kept, stopped |
| **3. Satellites** | `models`, then `apps`; database users; a key for each holder | Stopping each does only what section 6 says; the permission check stays under 20 ms | Each can run inside `core` again until stage 5 |
| **4. gVisor, project by project** | One small project first, then the rest you choose | The gVisor checks pass as written, `agents-real` included; the project's chats, git and terminals work | Point that project back at "This server" |
| **5. Clean up** | Remove old units and the ways back; update the guide and `SECURITY.md` | Nothing refers to them | From backup |

**#205** was stopped today and is no longer on the board. Its work on images and one-command installs fits stage 2; copies, Kubernetes and Helm come after stage 5. The owner's answers there still hold:
Prefect stays, a person's interrupted chat shows **Continue**, public images only for tagged versions, updating by one command with an optional small service that is off by default.

### Risks

| Risk | Answer |
|---|---|
| The agent host is new, and all chats depend on it | Stage 1 does only this, with a setting to go back |
| Host and `core` of different versions | Each speaks the version before; a test runs old with new |
| A program that grows faster than the watcher looks | The container's limit stops it, and all chats there offer **Continue** |
| `core` grows without borders | The border test, and the three rules in section 6 |
| `manager` in the path to every workspace | Connections are made again; the trial restarts it, too |

## 11. Growing later

- **More `core`:** row-by-row writes in place of `tables.js`, and one owner for each running chat. This is the largest step.
- **More servers:** `manager` for each, as only it knows Docker. The agent host already talks over a connection.
- **`web`, `models`:** can have copies from the start.

## 12. Decisions for the owner

1. **Seven services with one `core` (B), in place of ten?** Proposed: yes.
2. **"This server" for projects that need Docker or the whole server?**
   - **a. Keep it for the few projects that need it, administrators only (proposed).** Nothing you do now stops working; no full isolation.
   - **b. Only during the move,** then remove it. Full isolation; Docker, `systemctl` and `/` then only by SSH.
3. **How do the other projects get into their workspace?**
   - **a. Mount the folders you choose (proposed).** One copy; SSH sees the same files. But a program outside and one inside must not use the same SQLite file at once: the locks do not reach across.
   - **b. Copy them in,** as `upgrade.js move` does. Better separated, but two copies that drift apart.
