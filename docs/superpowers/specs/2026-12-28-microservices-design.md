# Homebot as containers: target architecture

**Status: draft for the owner's review, 28 December 2026. Nothing is built until it is approved.**

Asked for by the owner: every part of Homebot runs in a Docker container, as separate services. First this design, then
its review, then the migration. The move to gVisor workspaces happens inside that migration, not before it.

It takes the place of the design note planned as #208 in ticket #205, and keeps the answers the owner gave there. Lines marked
**My call** are proposals the owner has not decided.

## 1. Why

What is wrong today, from the code and from the gVisor trial of 28 December:

| Problem | Cause |
|---|---|
| Restarting the agent service ends every running chat and locks everyone out until it is back | One process does sign-in, chats, board, pipelines, apps and files, with live state in memory |
| One program that runs out of memory ends every chat and terminal of that person | A workspace is a single container. Under gVisor the whole container is killed |
| Installing needs work by hand | The agent service, workspace manager, terminal server and backup are systemd units on the server |
| Two copies of the agent service would erase each other's rows | `agents/tables.js` deletes rows that its own memory does not know |
| Changes are hard to keep small | `agents/server.js` has 228 routes and imports 68 of our modules |

### Goals

1. `docker compose up -d` starts all of Homebot. The server needs only Docker and gVisor.
2. Any one service can restart without ending a running agent, and without signing anyone out.
3. One chat that runs out of memory or processes ends only itself.
4. Only one service can reach Docker. Each service holds only the keys and data it needs.
5. The live Homebot moves over without losing data, and has a tested way back.

### Not goals now

- Kubernetes, several servers, 1,000 people. The boundaries here allow them later (section 10).
- New features, or a new look. Addresses and screens stay as they are.
- Rewriting in another language. The code stays Node.js in this one repository.

### What would make this a failure

- Weaker isolation than today, or a service that quietly falls back to it.
- Services that can only be deployed together, or that write each other's tables.

## 2. Approaches

| | A. Same code, in containers | **B. Split by failure and trust (proposed)** | C. A service per feature |
|---|---|---|---|
| Our services | 3: web, agents, manager | 10 | about 20 |
| A restart ends chats | Yes | No | No |
| Work | Least | Large | Largest |
| Running it | Easy | Moderate | Hard: most actions cross several services |
| Fits the request | Containers, but not microservices | Yes | Yes, at a cost one server and one team do not earn back |

**B is proposed.** A part becomes a service only if it must keep running when another stops, holds something others must
not reach, or needs to grow by itself. A is not wasted: it is a stage on the way (section 9).

## 3. The whole picture

Interactive version, with details for each service: [2026-12-28-microservices.html](2026-12-28-microservices.html). Its source is the `.architecture.json` file beside it.

```mermaid
flowchart TB
  user["Browser and Android app"] -->|HTTPS| edge["edge: Caddy"]
  edge -->|"who is this?"| identity
  edge --> web["web: pages"]
  edge --> chat
  edge --> board
  edge --> apps
  edge --> spaces
  edge --> usage
  edge --> ops
  edge --> appc["App containers"]
  board -->|"start a step"| chat
  board <-->|"which step is next"| prefect["Prefect"]
  chat --> spaces
  board --> spaces
  spaces --> manager
  apps --> manager
  ops --> manager
  manager -->|"the only one with Docker"| docker[("Docker")]
  spaces <--> base["Workspace: base container"]
  spaces <--> agent["Workspace: one container per running chat"]
  agent -->|"by way of spaces"| usage
  usage -->|"adds the shared key"| models["Model providers"]
```

Left out of the picture: every service has its own part of Postgres, and all but `edge`, `web` and `manager` ask
`identity` who may do what.

## 4. The services

| Service | Does | Comes from (`agents/` unless named) | Holds | If it stops |
|---|---|---|---|---|
| **edge** | HTTPS, routing, refusing requests from other sites | `Caddyfile` | Certificates | Nothing can be reached; agents go on |
| **web** | Serves the pages and the Android app | `app/`, `lib/` | Nothing | No new page loads; open pages go on |
| **identity** | Accounts, sessions, teams, roles, projects, who may see what, secrets, app sign-in | `auth` `access` `permissions` `teams` `gate` `secrets` `mail` | Master key, signing key | Nothing new gets in; running agents go on |
| **chat** | Chats, live events, approvals, message queue, schedules | `hub` `workspace` `store` `queue` `ask` `ui-tools` | No model key | Pages reconnect; agents go on and are picked up again |
| **board** | Tickets, workflows, pipelines | `tasks` `pipelines` `workflow-drafts` `ticket-drafts` | Prefect's password | Running steps go on; no new step starts |
| **apps** | Making, versions, webhooks and records of apps | `app-api` `app-box` `app-runs` | App files | Running apps go on |
| **spaces** | The one way into workspaces: files, git, terminals, commands, agents | `places` `pipe` `library` `git` `terminal-proxy` | Workspace keys | Files and terminals pause; agents go on |
| **usage** | Tokens, prices, budgets, and the proxy that adds shared model keys | `spend` `budgets` `prices` `agent-accounts` | Team and organisation model keys, in memory | Chats on a shared key wait; others finish their turn |
| **ops** | Notices, alerts, health, backup, export, deletion, retention | `notices` `health` `backup` `data-export` `data-delete` | Nothing lasting | Notices and backups are late |
| **manager** | Starts, stops and limits containers, from a fixed list of requests | `workspace-manager` `workspaces` `app-ops` | The Docker socket | Nothing new starts; what runs goes on |

Ready-made beside them: **Postgres**, **Prefect server** and **Prefect worker**, and optional **Jaeger**.

**Size.** The agent service now uses 317 to 351 MB. Small Node services here use 36 to 97 MB each. Eight services in
place of two should therefore need roughly 0.5 to 0.8 GB in total. That is an estimate, to be measured in stage 3.

## 5. How they work together

### Who is asking

1. `edge` asks `identity` about every request, as it asks the agent service now.
2. `identity` answers with a note that names the person, organisation, role and session, valid for 60 seconds and
   signed with a key only it has. Other services can check the note, but cannot make one.
3. Each service still decides itself whether this person may do this. For projects it asks `identity`.
4. When access ends, `identity` says so in an event, and open pages, terminals and streams are closed. Every stream
   also asks again at each ping, so a missed event ends it within seconds.

Between services: each has its own credential, and a list says who may call whom. `web` can call nobody.

### Calls and events

- **A call (HTTP)** when the answer is needed now: may this start, start this chat, start this container.
- **An event** when others only need to know: chat finished, ticket moved, access ended, tokens used.

Events go through a table in Postgres, written in the same transaction as the change, with Postgres's own `NOTIFY` as the
bell. An event can arrive twice, so each has an id and a receiver skips one it has had. **My call:** no Redis, NATS or Kafka.
One server does not need them, and Postgres is there already.

The words of a running reply are not events. They stream from the workspace through `spaces` and `chat` to the page.

### Data

One Postgres server. Each service has its own schema and its own database user, which can open no other schema.
Row-level security stays as it is now.

| Service | Tables |
|---|---|
| identity | orgs, users, memberships, teams, team_members, invitations, identities, auth_sessions, auth_attempts, resets, two_step, recovery_codes, projects, secrets, shared_defaults |
| chat | chats, items, open_chats, schedules, settings, uploads |
| board | tickets, boards, workflows, workflow_drafts, ticket_drafts, pipelines, pipeline_runs |
| apps | apps, app_trash |
| usage | usage, usage_marks, prices, budgets |
| spaces | space_rules |
| ops | notices, exports, deletions, moved_files |
| shared, add only | audit, audit_chain, and the new events table |

`schema_migrations` becomes one for each schema. Services change single rows, checked by version, in place of today's
write-everything from memory. That is what makes a second copy safe later.

### Networks

| Network | Who is on it |
|---|---|
| edge | `edge`, and the services it routes to |
| data | Postgres and the services with a schema |
| flow | `board`, Prefect server and worker |
| one for each workspace and app | That workspace or app only, fenced as today |

`manager` has no network port. It listens on a socket file that only `spaces`, `apps` and `ops` have mounted, each with
its own part of the list. Only `edge` publishes ports to the network.

## 6. Workspaces: one container for each running chat

```mermaid
flowchart LR
  chat["chat"] --> spaces["spaces"]
  spaces --> base
  spaces --> a1
  spaces --> a2
  subgraph ws["One person's workspace, under gVisor"]
    base["Base: terminals, files, git"]
    a1["Chat 1: agent host and agent"]
    a2["Chat 2: agent host and agent"]
    home[("Home folder")]
    base --- home
    a1 --- home
    a2 --- home
  end
```

- **Base container:** terminals, file browser, git and `!` commands.
- **Chat container:** made when a chat starts working, removed when it has been idle. It has its own memory and process limit,
  so a program that uses too much ends that chat only.
- **The same home folder** in all of them, so agents and terminals see the same files.
- **Agent host:** a small Homebot program in the chat container. It runs Claude, Codex or OpenCode, numbers every event and
  keeps them in a file. If `chat` restarts, it asks for everything after the last number it had. A waiting approval waits there too.

What this changes for people: `localhost` in a chat is not `localhost` in a terminal. A development server started by an
agent is reached by the chat container's name. Homebot's own port previews must be taught this.

If a chat container itself dies, the owner's earlier answer applies: board steps and scheduled messages carry on by
themselves, and a person's chat shows **Continue**.

**The isolation stays as it is:** gVisor, no capabilities for the user, read-only system, fenced network, and no shared model
key inside. What a workspace sends is still checked before it is used. Without gVisor nothing starts, unless
`HOMEBOT_WORKSPACE_RUNTIME=runc` is set on purpose.

**To try before building on it:**

1. Whether SQLite and file locks hold when two gVisor containers share a home folder. Codex and OpenCode keep state in such files.
   If they do not hold, each chat gets its own state folder, and only project files are shared.
2. An agent carrying on through a restart of `chat`, for all three agents.
3. Start time and memory with ten chats at once on this server.

If trial 1 or 3 fails in a way that cannot be solved, the fallback is two containers for each workspace: one for terminals, one for
all its agents. Chats would then still share one failure.

## 7. One message, from start to end

```mermaid
sequenceDiagram
  participant P as Page
  participant E as edge
  participant C as chat
  participant U as usage
  participant S as spaces
  participant A as Agent host
  P->>E: Send message
  E->>E: Ask identity who this is
  E->>C: Message with signed note
  C->>U: Is there budget?
  C->>S: Deliver to this chat's container
  S->>A: Start or wake, then deliver
  A-->>C: Numbered events
  C-->>P: Live reply
  A->>C: May I run this command?
  P->>C: Allow
  C->>A: Allow
  A-->>U: Tokens used
```

If `chat` restarts in the middle, the agent keeps working. The page reconnects by itself, `chat` asks the agent host for
what it missed, and the reply continues.

## 8. What the move takes away

Today agents and terminals run on the server itself and can reach all of it. In containers they cannot. That matters here, as
Homebot is also used to manage this server: 15 projects, one of which (`server_level`) is the folder `/`.

| Today | After |
|---|---|
| Projects under `/home/w1` | See decision 1 |
| Whole server readable from chats and files (`server_level`) | Gone. Use SSH |
| `docker` and `systemctl` in chats, terminals and pipelines | Gone, for every project. Use SSH |
| Homebot's pipeline restarts its own services | One update command, plus an optional small service on the server that runs it after your OK. Off by default (decided in #205) |
| Two old-style apps (`dhan-digest`, `homebot-task`) on the shared Prefect worker | `dhan-digest` moves to the app platform. `homebot-task` becomes the board's own flow |

The optional update service is the one part that is not a container. Whoever controls it controls the server.

## 9. Getting there

The live Homebot stays as it is until stage 5. Until then each service is also a module that the present agent service can load,
so `main` can always be deployed the way it is now.

| Stage | What | Done when | Way back |
|---|---|---|---|
| **0. Trials** | The three trials in section 6. Merge the finished network fixes from `homebot/gvisor-fence-net-raw` | Each has a yes or no, and this design is corrected | Nothing live changes |
| **1. Boundaries in the code** | Split `server.js` into the modules of section 4. No module touches another's tables | All present tests pass, on one process | Ordinary revert |
| **2. Everything in Compose** | Images for all parts; one settings file; health checks; backup. Still one agent service: approach A | A clean stage installs with one command: sign-in, chat, terminal, board, app | Nothing live changes |
| **3. Separate services** | One at a time: manager, usage, apps, ops, board, spaces, identity, chat. Schemas, events, signed notes | Each can be stopped in a test and only what section 4 says stops | Load the module in the agent service again |
| **4. Chat containers** | Agent host, a container for each chat, limits that hold | The gVisor checks pass as written, `agents-real` included; a restart of `chat` ends no agent | Nothing live changes |
| **5. Move the live Homebot** | Rehearse on a copy of the live data, then back up, copy, switch and check. Reuses `agents/upgrade.js` | Same counts of projects, chats and tickets; all three agents answer | Old services and database are kept, stopped, and started again with one command |
| **6. Clean up** | Remove the host workspace and the systemd units; update the guide and `SECURITY.md` | Nothing refers to them | After this, only from backup |

The host workspace cannot run in a container, so the live switch to Compose and the move into gVisor workspaces are one step: stage 5.
Homebot is away while it runs. The rehearsal gives the real length.

### What happens to ticket #205

It was stopped today at 12:14 and is no longer on the board. Its tickets #209 to #215 match stages 2 and 5 here. Its parts on several copies,
Kubernetes and Helm come after stage 6. New tickets should be made from this design.

## 10. Growing later

- **More copies:** `web`, `identity`, `usage` and `board` first, as they keep nothing in memory that matters. `chat` and `spaces` need
  one owner for each running chat, kept as a lease in Postgres.
- **More servers or Kubernetes:** only `manager` knows about Docker, so only it needs a second driver.
- **Prefect:** moves from SQLite to its own database in Postgres in stage 2. More workers raise today's limit of 8 runs at once.

## 11. Decisions for the owner

1. **How do your projects under `/home/w1` get into workspaces?**
   - **a. Mount chosen folders (proposed).** You list the folders. Agents work on the real files, and SSH sees the same ones. An agent can
     damage only what is on the list.
   - **b. Copy them in,** as `upgrade.js move` does now. Better separated, but there are then two copies that drift apart.
2. **Is it acceptable that no chat, terminal or pipeline can use Docker or `systemctl`?** Proposed: yes, and SSH for the rest. If some
   projects need it, name them. The honest alternative is a separate, clearly marked way to run on the server, which gives up the isolation there.
3. **A container for each running chat, or one for all of a person's agents?** Proposed: one for each chat, if the trials pass.
4. **Ten services, as in section 4?** `ops` and `usage` could be folded into others, for fewer parts and less separation.
