# Homebot: apps on people's computers, one central server

**Status: draft of 29 December 2026, waiting for the owner's approval.** It changes `2026-12-28-seven-services-design.md`; whatever is not mentioned here stays as written there. No code or server is changed by it.

Marked **(my call)**: decided by the writer and open to correction. Marked **(trial)**: must be proven first.

## 1. Why it changes

With everything on one server, a company with 500 people pays for all their agents, builds and tests in one place. An idle sandbox is cheap (about 175 MB); work is not: one build of Homebot takes 2 to 3 GB, so 100 people building at once need 200 to 300 GB. Their own computers already have that.

## 2. The parts

The name stays Homebot (owner's decision, 29 December 2026).

| Part | What it is | Where the work runs | Where it is kept |
|---|---|---|---|
| **Files** | A project's files | The person's computer | The Git host; the server holds a copy to show |
| **Chat** | One chat, open in both the app and the web | In the app: the person's computer, with files. On the web: the server, without files | **Every chat on the server**, for audit and use from anywhere |
| **Forge** (was Board) | Tickets, pipelines, reviews | The server, each step in a sandbox | The server |
| **Flow** (was Apps) | Apps, schedules, webhooks | The server, each run in a sandbox | The server |

| Program | Built with | Role |
|---|---|---|
| **App** | Rust with Tauri, showing the Next.js pages, with a small TypeScript program inside that drives the agents | Runs chats, files and terminals on Linux, Mac and Windows |
| **Web** | The same Next.js pages | Everything the app shows; its chats run on the server and have no project files |
| **Server** | TypeScript on Node | People, history, Forge, Flow, keys, limits, audit |

The pages are built once, as files without a Node server of their own **(my call)**, so app and web cannot drift apart.

```mermaid
flowchart TB
  subgraph PC["A person's computer: the app"]
    UI[Pages] --> R[App in Rust]
    R -- "stdin and stdout" --> HP[Agent program in TypeScript]
    HP --> A[Claude, Codex, OpenCode] --> P[(Project folders, one fence each)]
  end
  Web([Web and phone]) --> S
  S --> WC[Web chat: no files, no sandbox] --> G
  R -- "one line, opened by the app" --> S
  subgraph Server
    S[Core and Agents] --> Forge
    S --> Flow
    Forge --> Q[Runner: two separate queues]
    Flow --> Q
    Q --> K1[Forge sandboxes]
    Q --> K2[Flow sandboxes]
    G[Gateway and Vault]
  end
  A -- "company key: through the proxy" --> G
  K1 --> G
  K2 --> G
  G --> M([Models])
  A -. "own sign-in: direct" .-> M
  P <-- "Git" --> H([Git host])
  K1 <--> G
  G <--> H
```

## 3. What passes between app and server

One rule: **each thing has one owner.** The server owns what is shared, the app owns what is on the computer. Neither changes the other's data; they send messages.

| Server to app | App to server |
|---|---|
| Projects the person may use, and their Git address | Which projects are here, and that the app is online |
| What was said on the web since the app last had the chat; messages sent to a running agent | Every message, reply, step, command and its output, question and answer |
| Answers to questions, and "stop" | Status, cost, branch and commit |
| Rules, skills, agent settings | |
| Development `.env` values when a project starts, held in memory | Files or a terminal not yet in Git, only while someone with access has them open |

| Never leaves the computer | Never leaves the server |
|---|---|
| The person's Claude or Codex sign-in | Company model keys |
| Personal keys, and files outside the project | Secrets of live apps |

- **The line** is one WebSocket over HTTPS, always opened by the app. Messages are numbered and written down before sending; commands carry an id. The trials showed that nothing is lost or doubled after a cut.
- **Joining:** the person signs in once in the browser; that computer gets a key of its own. An administrator can cut it off.
- **Offline:** an agent on the person's own sign-in goes on, and its messages follow later. Work on a company key waits.
- The app removes secret values it knows from what it sends. It cannot know all of them.

## 4. Chat: one chat, two places

As with Claude's chat and Claude Code, except that it is the **same** chat. It can be opened in both; what it can do depends on where it is open. (Owner's decision.)

| | In the app | On the web and phone |
|---|---|---|
| Who answers | Claude Code, Codex or OpenCode on the computer | A chat agent on the server |
| Project files, terminal, Git | Yes | No |
| Questions, planning, uploaded files, web search, company connectors | Yes | Yes |
| Start a Forge ticket, run a Flow, see results | Yes | Yes |
| Paid by | Company key, or own sign-in | A key only: company key, or an API key |
| Needs the computer to be on | Yes | No |

- **The server's history is the chat.** Each side adds to it in one common form. When a chat goes on in the app, the agent there is first given what was said on the web since; the other way round, the web chat gets the text, the steps and their results.
- **One place answers at a time.** While an agent works in the app, the web shows it live and can answer its questions, send it a message or stop it.
- Asked on the web for something that needs files, the chat says so and offers two buttons: go on in the app, or make it a Forge ticket.
- **Web chats need no sandbox**, as they run no commands. So they cost the server little; most of the work is at the model provider. Spending limits hold for them. How many fit is measured. **(trial)**
- **A Claude or Codex subscription cannot be used for web chats.** It belongs to the providers' own programs, and products may not route requests through it. Someone who has only a subscription can still use the web to steer the app while their computer is on.

### Stored on the server

All chats are stored on the server. How that happens depends on who pays:

| | Company key | A person's own sign-in |
|---|---|---|
| Model requests | Through the server's proxy, which adds the key, counts cost and holds limits | Straight to Claude or OpenAI |
| Record on the server | The proxy's record and the app's messages | The app's messages: the same full chat |
| Can someone get around it | No | Yes, by changing the app |

**Why own sign-ins do not go through the proxy:** Anthropic forbids products to "intermediate Claude.ai credentials or session tokens", and a proxy would see that token on every request. Claude Code can technically do it, and Anthropic describes it for a company's own gateway. Whether our product may is a question for Anthropic; until then it stays direct. **A company that needs a record nobody can avoid must use company keys**, and can switch own sign-ins off.

- People see in the app that their chats are stored, and administrators see who read them. How long they are kept is a setting.
- Anthropic also asks that Claude Code is installed unchanged, that its own sign-in methods are not blocked, and that its commercial terms are accepted to offer it in a product. **Switching own sign-ins off in our product must be cleared with them first.**

## 5. Files, kept in step with Git

- The app saves work in progress to a branch of its own for each person and computer: after each agent reply, and every few minutes when something changed. It does not touch the person's own branch, commits or staging. **(my call)**
- Web and phone show that copy, with its age. Changes are made by asking the agent, or by editing while the app is online.
- Another computer continues from that branch. Two computers never write to the same one.
- Files ignored by Git are not synced, so `.env` stays out. The app looks for keys before it sends and stops if it finds one.
- Every project needs a Git host. For a homelab without one, the server can hold the repository itself. **(my call)**

## 6. Keeping projects apart on a computer

No virtual machine, only a fence for each project, made by the operating system. Tried here on Linux: writing to, deleting in and reading another project were refused, also through a link or a second program; Git and Node worked; starting took 0.01 to 0.02 s.

- An agent writes only in its own project. It cannot read other projects or personal keys.
- Each ticket or chat can have a worktree; each project has its own ports and variables.
- **Docker is a way around the fence**, so it is off and can be switched on for a project.
- Memory limits stay, so one build does not freeze the computer.
- Linux has Landlock and bubblewrap, Mac has Seatbelt, Windows a separate user. Anthropic's open source `sandbox-runtime` covers all three, but is a beta. **(trial, above all on Windows)**
- What is left: an agent can use the internet, and the fence is not a wall against an attack on the system.

## 7. Forge and Flow on the server

- Each Forge step and each Flow run works in a sandbox of its own: **Kata** in its Rust version, tested with Docker 29.
- **The limit is the number of sandboxes that can exist at one time, and it follows from the resources given to each part (owner's decision).** Forge and Flow each get their own memory and processors. Neither can take the other's.

| | Example homelab | Example enterprise | When it is full |
|---|---|---|---|
| Forge | 8 GB, 4 GB a sandbox: 2 | 80 GB: 20 | The step waits in line, with its place shown |
| Flow runs | 4 GB, 1 GB a sandbox: 4 | 40 GB: 40 | The run waits in line |
| Apps that stay open | 2.5 GB, 512 MB a sandbox: 5 | 25 GB: 50 | Publishing asks to stop one first |

- The administrator sets what each part gets; Homebot shows how many sandboxes that makes. The processors count in the same way; whichever runs out first decides. A project that needs a larger sandbox takes more of the allocation, so fewer run beside it.
- What Kata itself needs (about 175 MB for an idle sandbox) is counted in.
- Turns: when people wait, each gets a sandbox in turn. An administrator can also set the most for one person.
- **Open apps have an allocation of their own (my call)**: they never end, so inside Flow's they would block every schedule.

- A step that waits for a person gives its sandbox back; its work is saved to its Git branch first.
- At setup the server suggests an allocation from what the machine has, and refuses one that is larger.
- More machines can be added to the server for Forge and Flow. A person's computer is never used for them.
- **Forge needs a key that belongs to the company**, as no single person is behind a step. A homelab owner can run it on their own sign-in inside their server's sandbox.

### The sandbox, looked at again on 29 December 2026

The design of 28 December had one lasting sandbox for each project, with everyone's chats in it. That is gone: chats run on people's computers.

| Before | Now |
|---|---|
| One for each project, kept for months | **One for each Forge step or Flow run, then deleted** |
| Shared by several chats, so limits for each chat inside it | One job in each; the sandbox's own limit is the job's limit |
| Sleeps, wakes, storage of its own | Nothing of value stays inside: work goes to Git, results and logs to Core |
| Personal sign-ins kept in it | None, except for a homelab owner who runs Forge on their own |

**Open, the owner's decision. My recommendation since the trial on the owner's server (30 December): Kata where the machine has virtualization, gVisor where it does not, plain Docker only behind a warning.** Before that trial I had recommended gVisor as the standard, because of GitHub's figures below.

Measured on GitHub's machines with Docker 29, a real step on Homebot's own code (clone, `npm ci`, build; 4 processors, 4 GB). The processors differed, so only rough comparisons hold:

| | Plain Docker | gVisor | Kata | microsandbox 0.8 |
|---|---|---|---|---|
| The whole step from nothing | 37 s | 42 s | 80 s | 56 s |
| The same build from a prepared copy | 10 s | 10 s | 28 s | not tried |
| One sandbox ready | 0.2 s | 0.4 s | 2.2 s | 1.3 s, start and end |
| Eight started at once, all ready | 0.7 s | 0.9 s | 8.7 s | not tried |
| 40 short steps, four at a time | 4 s | 6 s | 39 s, nothing left behind | not tried |
| Docker inside, with a Postgres container (all capabilities, not `--privileged`) | Did not start | Works, up after 16 s | **Hung; stopped by the 25 minute limit, cause not known** | not tried |

**Measured on the owner's server on 30 December 2026** (Ryzen 7 2700, 23 GB, virtualization on, Docker's data on a slow hard disk that other programs kept about 30% busy). Same limits as above; script `trials/here.sh` on branch `homebot/sandbox-trials`:

| | Plain Docker | gVisor | Kata |
|---|---|---|---|
| The whole step from nothing, two runs | 131 s, 106 s | 124 s, 124 s | 132 s, 142 s |
| The same build from a prepared copy, three runs | 31 to 32 s | 40 to 41 s | 40 to 43 s |
| One sandbox ready | 2.1 to 3.5 s | 2.1 to 3.1 s | 4.9 to 6.6 s |
| Eight started at once, all ready | 13.4 s | 11.7 s | 20.4 s |
| Memory of an idle sandbox | about 9 MB | about 17 MB | about 179 MB |
| A program eats all the memory | Only the program ends, 2.8 s | **The whole sandbox ends**, 10 to 11 s without swap, about 25 s with it | Only the program ends, 0.9 to 1.5 s |
| Docker inside (all capabilities, not `--privileged`) | Not tried | Works | Works with two changes, below |

An earlier build from a prepared copy gave 121 s for plain Docker, 31 s for gVisor and 36 s for Kata, one run each. Plain Docker ran first and did not repeat it, so it is left out of the table.

- **On a real machine Kata builds about as fast as gVisor.** What it costs is about 3 s at each start and about 175 MB, which matters little for a step of minutes with 4 GB, and more for a Flow run with 1 GB.
- **gVisor and memory:** in one trial with swap the program was still running after 60 s, and Docker at first could not remove the sandbox. So gVisor sandboxes get no swap (`--memory-swap` equal to `--memory`), and Runner must treat a sandbox that ends this way as "out of memory" and check that it is really gone.
- **Docker inside Kata:** it stopped because `/sys/fs/cgroup` is read-only; mounting it again as writable fixes that. Containers then failed because Docker cannot put its layers on Kata's shared folder; with `/var/lib/docker` in memory (`--tmpfs`) a container ran. That uses the sandbox's memory, so a disk of its own is better. **(trial)** Whether this also explains the hang on GitHub is not known.

**How a step gets its files (my call):**

1. For each project the server keeps a **prepared copy**: the repository with its packages installed. It is made in a sandbox too, and made again when the lock file changes.
2. Each step gets a layer of its own over that copy. Two layers were made in under 0.1 s. In the trial the original stayed unchanged, and a second step saw nothing of the first.
3. The step fetches the newest commits, works, pushes its branch, and its layer is deleted. A ticket's next step starts from that branch.
4. The prepared copy belongs to one project and is only ever read by steps, so a bad step cannot leave anything in it for others.

On Kubernetes such layers need another way, such as copies of a volume. **(trial)**

- **Kata reads and writes files more slowly**, which is most of its extra time. A disk of its own instead of a shared folder may help. **(trial)**
- Published apps use the same sandbox but stay open. They are started again from their published version, never repaired in place.

| Also looked at | Why not now |
|---|---|
| E2B's runtime (Apache 2.0) | Now runs on one machine with one command, which my earlier page did not know. But it is one machine by design, more needs their commercial offer; it brings Redis and ClickHouse |
| CubeSandbox (Apache 2.0) | Fast copies, and works without virtualization by replacing the server's Linux kernel. Months old, needs root, XFS and 8 GB |
| OpenSandbox (Apache 2.0) | Can use Kata itself, but is a Python server that would replace Runner |
| microsandbox (Apache 2.0) | Driven from TypeScript without Docker, and quicker than Kata here. Calls itself beta. **The one to look at again** |

Runner has one small interface: make, run, stop, delete. So the sandbox can be exchanged later.

## 8. The server in TypeScript

The seven services stay; two get new names.

| Service | For |
|---|---|
| Core | People, permissions, projects, chat history, audit |
| Agents | The lines to apps and sandboxes |
| Forge | Tickets and pipelines |
| Flow: apps, and Flow: runs | As Apps and Workflows before; the engine behind it is open, see section 11 |
| Runner | Starts sandboxes, holds both limits |
| Gateway and Vault | Model proxy, secrets, way out |

- **One language (owner's decision, 29 December 2026): TypeScript for the server, the pages and the agent program; Rust for the app.** This replaces Python 3.14 in the design of 28 December.
- Nitro or Fastify (see section 11), with Postgres and hand-written SQL. Message and interface forms are written once in Zod and shared by server, pages and agent program; the Rust types are made from them. **(my call)**
- **Vercel's AI SDK** for the web chat and for steps that are not Claude Code, Codex or OpenCode **(my call)**: Apache 2.0, works with every large provider, tools, MCP and approvals. Mastra and LangGraph are the alternatives, heavier for what is needed here.
- **People's own apps and flows may still be in Python.** They run in Flow's sandboxes, which have a Python and a Node image. That is their code, not ours.

### The agent program

**The app is Rust, and the agents are driven in TypeScript (owner's decision, 29 December 2026).** It is one package, used in both the app and the Forge and Flow sandboxes, so the agents are connected only once. The server starts it in a sandbox and exchanges messages with it.

| Agent | How, as Homebot does it today |
|---|---|
| Claude Code | Anthropic's `@anthropic-ai/claude-agent-sdk` |
| Codex | `codex app-server` directly, with our own approvals and questions |
| OpenCode | Its makers' `@opencode/client` (MIT) |

About 2,900 lines for the three agents exist in JavaScript, with tests. They are carried over and given types. Python was looked at and dropped for this part: everything would be written again, its OpenCode kit is an old alpha, and Codex's kit accepts requests unasked unless a less public layer is used.

| Rust does | TypeScript does |
|---|---|
| Window, sign-in, the line to the server, local store of messages not yet sent | Starts, resumes and stops the agents |
| Files, Git, terminals | Passes on messages, steps, questions and approvals |
| The fence, starting and ending the agent program, memory limits, updates | Turns the three agents' events into Homebot's one form |

- **They talk in lines of JSON over stdin and stdout.** No port is opened. The message forms are the shared ones above.
- **One process for each running chat (my call)**, started by Rust inside that project's fence. If it fails, only that chat stops, and Rust resumes it.
- The agent program keeps nothing of its own: no database, no line to the server. **That is what makes a later change to Rust possible**, one agent at a time, once its maker offers a Rust kit.
- **Node comes with the app**; nobody installs it. Claude Code and Codex are large, so they are downloaded, unchanged and checked, when a person first switches that agent on. **(my call)**
- Measured on this server: Node 24 is about 120 MB. Loading Claude's kit takes 0.22 s and 79 MB of memory, OpenCode's client 0.16 s and 47 MB.
- On Mac and Windows every program inside the app must be signed as well. **(trial)**

**What it means for the present code:** the service has about 21,000 lines of JavaScript and 100 or so test files. Much of it can be moved over and given types instead of written again; how much is worth keeping is settled for each service in the build plan. The pages are largely kept. The app in Rust is new.

## 9. Installing

| | Homelab | Enterprise |
|---|---|---|
| Server | One Docker Compose command | One Helm chart |
| Needs | Virtualization for Kata, as Forge and Flow run there | Nodes that can run Kata |
| People | Download the app, enter the server's address, sign in | The same, or handed out by the company |

- Without virtualization: gVisor with a lasting warning, refused at the strict level. **(my call, to be confirmed; now backed by the figures in section 7)**
- The app updates itself, signed. The server works with the app's release before and after its own.

## 10. Building it

| Stage | Result that can be used |
|---|---|
| **0. Trials** | The list below |
| **1. App and server** | Sign in, one project, one chat on the computer, stored on the server, going on in the web and back |
| **2. Files** | Sync through Git, a second computer, the fence on all three systems |
| **3. Forge** | Tickets in Kata sandboxes, with their limit |
| **4. Flow** | Apps, schedules, webhooks, with theirs |
| **5. Enterprise** | Helm, company login, several copies |
| **6. Switch** | Import from Homebot, a week side by side |

**Trials**

1. Rust starting the TypeScript agent program, with all three agents: messages, questions, approvals, resuming, and a crash in the middle. Then packed and signed for Linux, Mac and Windows.
2. The fence on Mac and Windows.
3. Work-in-progress branches with large projects and without touching the person's own Git state.
4. Claude and Codex through the proxy with a company key.
5. The engine for Forge and Flow: the test in section 11, with both limits under load.
6. One chat going from app to web and back with each of the three agents, without losing the thread.
7. How many web chats one server holds.
8. A question to Anthropic and OpenAI on own sign-ins in this product. Anthropic's page on the Agent SDK says products built on it must use API keys unless approved, while its legal page lets a person sign in to the unchanged Claude Code. We use the first to start the second, so we need their answer.

## 11. Open

1. **The engine behind Forge and Flow.** One for both, in place of Prefect. The owner chose Prefect and Redis on 28 December, so this change is the owner's to make. Read from licences and documentation on 29 December 2026; **none has been run by us yet**.

   **Recommended after a second look: Vercel's Workflow SDK on our own Postgres, with Hatchet as second choice.** It was first left out because of one warning. Its production guide shows more:

| | Workflow SDK on Postgres | Hatchet |
|---|---|---|
| Licence | Apache 2.0 | MIT |
| Extra to run | Nothing: it works inside our own server, in our Postgres | One container more; Helm chart for several copies |
| Several copies, one dies | Another goes on after about 45 s, once a setting is made; free | Another goes on |
| Waiting for a person | Pauses without using anything | Gives its place back |
| Total and per-person limits | A lock with places, still experimental, first come first served | Built in, with turns |
| Schedules | None on Postgres; we add them | Built in |
| Versions | Runs stay on the build that started them, with a setting | Not checked |
| People's Python flows | They run in our sandbox either way | The same |

   - **The limits stay in Runner**, as section 8 already says. A step asks Runner for a sandbox and pauses until it gets one. So turns and both limits are our own rule, and we do not need the experimental lock.
   - Schedules: a small table and the job queue it already brings (Graphile Worker).
   - Its internal address accepts any caller, so it is closed to everything outside the server's own machine. **Checked in a test.**
   - **There is little load on it (owner's point).** It only starts, follows and ends the work; agents, builds and flows run in the sandboxes, and Runner decides how many there are. That its makers call the Postgres version not tuned for scale therefore matters little. To keep it so, agents' messages and logs go to Core directly and never through the engine, which stores only each step's start, result and waits.
   - It has guides for Nitro and NestJS, none for Fastify, so the server's framework is chosen with it. Nitro is the first to try. **(my call)**

   The others, for comparison:

| | Hatchet (second choice) | Temporal | DBOS | Prefect |
|---|---|---|---|---|
| Licence | MIT | MIT | MIT; its Conductor is proprietary | Apache 2.0 |
| Kits | TypeScript, Python, Go, Ruby | TypeScript, Python and more | TypeScript, Python and more | Python only |
| Limit on all runs at once | Yes, also shared by several workflows | By the number of worker places | Yes | Yes |
| Limit for one person, taking turns | Yes, both at once | Turns yes; no limit on running ones found | Limit yes; turns not found | Not checked |
| A step waiting for days gives its place back | Yes | Yes | To be tried | Not checked |
| Extra to run, homelab | One container, on our Postgres | One container, on our Postgres | Nothing | Prefect |
| Several copies | Helm chart for it | Yes, the most proven | Automatic recovery on another copy needs Conductor; without it each copy recovers only its own work after restarting | Needs Redis |
| Against it | Version 0.x, so changes are likely; its single container is meant for low volume | More to learn and run | The gap in recovery; smallest project | Python; teams not kept apart |

   Left out: Restate (Business Source Licence), Inngest (SSPL), n8n and Windmill (parts not free, or AGPL); Trigger.dev (needs Redis, ClickHouse, object storage and a registry, and starts containers itself, which is Runner's job); pg-boss, BullMQ and Graphile Worker (queues without steps that resume); Kestra, Conductor, Airflow, Dagster and Argo (a large Java, Python or Kubernetes system of their own); Absurd, OpenWorkflow, pgflow and Resonate (young or small).

   - The engine only remembers steps and waits. **Runner starts the sandboxes**, and code in a sandbox never reaches the engine: it reports through Homebot.
   - **Trial, Workflow SDK first; Hatchet only if it fails:** both limits full, one person sending 100 runs, the engine and a worker killed in the middle, a step waiting for a person through a restart, memory when idle, an upgrade. A step can run twice after a crash, so each must stand that.
2. The standard sandbox: Kata, with gVisor where there is no virtualization (recommended), or gVisor everywhere, or Kata only (sections 7 and 9).

## 12. Sources

[Claude Code: legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) ·
[Claude Code: gateways](https://code.claude.com/docs/en/llm-gateway) ·
[Codex app-server](https://developers.openai.com/codex/app-server) ·
[sandbox-runtime](https://github.com/anthropics/sandbox-runtime) ·
[Tauri](https://github.com/tauri-apps/tauri) ·
[Claude Agent SDK for TypeScript](https://github.com/anthropics/claude-agent-sdk-typescript) ·
[Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview) ·
[AI SDK](https://github.com/vercel/ai) ·
[Workflow SDK: Postgres in production](https://workflow-sdk.dev/worlds/postgres-production) ·
[Workflow SDK: lock](https://workflow-sdk.dev/docs/api-reference/workflow/lock) ·
[Hatchet: concurrency](https://docs.hatchet.run/v1/concurrency) ·
[Hatchet: durable tasks](https://docs.hatchet.run/v1/durable-tasks) ·
[Temporal: small setup](https://docs.temporal.io/self-hosted-guide/small-deployment) ·
[Temporal: fairness](https://docs.temporal.io/develop/task-queue-priority-fairness) ·
[DBOS: recovery](https://docs.dbos.dev/production/workflow-recovery) ·
[DBOS for TypeScript](https://github.com/dbos-inc/dbos-transact-ts) ·
[pg-boss](https://github.com/timgit/pg-boss) ·
[OpenCode client](https://github.com/anomalyco/opencode/tree/dev/packages/client).
Kata and gVisor figures: `2026-12-28-sandbox-options.md`.
