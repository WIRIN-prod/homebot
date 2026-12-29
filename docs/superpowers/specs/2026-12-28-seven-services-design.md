# Homebot: design with seven services

**Changed by the draft `2026-12-29-app-and-server-design.md`: chats and files move to people's computers. The server is TypeScript instead of Python, and Prefect is open again. The diagrams here show the older picture.**

**Status: approved by the owner on 28 December 2026, with Kata, Python 3.14 and the answer on gRPC (section 11) added after that. What to do without hardware virtualization (section 10) waits for the owner.** It replaces `2026-12-28-microservices-design.md`. No code or server is changed by it.

Marked **(my call)**: decided by the writer and open to correction. Marked **(trial)**: must be proven before anything is built on it.

## 1. Who it is for

| | Homelab | Enterprise |
|---|---|---|
| Who | 1 to 5 people, one machine | 50 to 500 people in teams (an assumption) |
| Installs with | One Docker Compose command | One Helm chart, on a cluster they have |
| Uses it for | Own projects, own apps, automations | A software factory, and internal apps for staff |
| Brings | A model key, or their own sign-in | Company login, Git host, model contract, perhaps its own Postgres, storage and vault |

The main path is the same for both: **ask → an agent works → a person reviews → code is merged or an app goes live.**

### Goals

1. One set of images; Compose and Helm differ only in settings.
2. An agent that goes wrong harms at most its own project.
3. Each service is upgraded alone, without ending agent runs or closing apps.
4. A new agent, model provider, Git host or container platform is one adapter, not a rebuild.

### Not goals

- Selling it as one hosted service for many unrelated companies.
- Several clusters or regions in one install.
- Hiding from an agent what it needs for its work. It can read its project's code and development variables.

## 2. The ways compared

| | For | Against |
|---|---|---|
| A service for each feature, 11 in all | Every part is separate | About 13 containers in a homelab. Most features share people and projects, so much of the traffic would be calls between them |
| One program | Simplest to run | An upgrade stops everything; the part facing people would also hold container rights and keys |
| **Seven services by responsibility: chosen by the owner** | Each has its own reason to be apart | More contracts to keep than one program |

A part is a service only if it needs **other rights**, **scales differently**, or **must be upgraded without stopping the rest**. Everything else is a module inside a service.

## 3. The picture

Detailed, linked diagrams, to open in a browser: [overview](2026-12-28-seven-services-diagrams/overview.html), [inside a sandbox](2026-12-28-seven-services-diagrams/sandbox.html), [from ticket to live app](2026-12-28-seven-services-diagrams/ticket.html), [Kubernetes](2026-12-28-seven-services-diagrams/kubernetes.html).

```mermaid
flowchart TB
  People([People and phones]) --> Entry[Entry: HTTPS]
  Entry --> Core
  Entry --> Apps
  Core --> Board
  Core --> Agents
  Core --> Workflows
  Board --> Agents
  Agents --> Runner
  Apps --> Runner
  Workflows --> Runner
  Runner -. starts .-> Sandbox[Project sandboxes]
  Runner -. starts .-> Running[Running apps]
  Runner -. starts .-> Flows[Flow runs]
  Sandbox -- opens its line --> Agents
  Sandbox --> Gateway
  Running --> Gateway
  Flows --> Gateway
  Gateway --> Out([Models, Git, packages, internet])
```

Every service also keeps its own data in Postgres; these lines are left out.

## 4. The seven services

| Service | Owns | Why apart | Scales with | Rights nobody else has |
|---|---|---|---|---|
| **Core** | Pages, people, teams, permissions, admin rules, projects, chat, notices, audit log | What people see changes most | People online | Says who may do what |
| **Agents** | Agent runs, the queue, the line to each sandbox; adapters for Claude, Codex and OpenCode | Runs go on while Core is replaced | Running agents | Talks to sandboxes |
| **Board** | Tickets, pipelines, reviews, approvals of steps | Long work with its own state | Tickets in progress | None |
| **Workflows** | Prefect, schedules, flow runs and their logs | Prefect has its own versions and load | Flows running | Talks to Prefect |
| **Apps** | App versions, builds, publishing, going back, the door to each app | Apps stay open while the rest is replaced | Visits and builds | Publishes |
| **Runner** | Starting, stopping, limits, storage and networks of containers | Has rights over the host or cluster, so it is small and strict | Containers starting | Container rights |
| **Gateway and Vault** | Secrets, model access, allowed addresses, spending limits, traffic log | Holds the keys | Outgoing traffic | Reads secrets, reaches the internet |

**Agents scales in two places.** The service itself is light: its copies hold lines and queues. The agents run *inside the project sandboxes*, and that is where the memory goes. In a homelab, further
runs wait in the queue. In a cluster, sandboxes spread over the machines.

**Core has modules** (people, projects, chat, notices, audit). Each has its own tables and is used only through its interface; a test refuses anything else. A module can become a service when it meets
the test in section 2.

### When one stops

| Stopped | Stops working | Goes on |
|---|---|---|
| Core | Pages, sign-in, starting new work | Running agents, open apps, flows |
| Agents | New messages to agents, files and terminals | Agents already at work; they keep their events until the line is back |
| Board | Next step of a ticket | The step at work, chats, apps |
| Workflows | New scheduled runs, which start late | Runs at work, everything else |
| Apps | Visits to apps, publishing | Everything else |
| Runner | Waking and starting | What already runs |
| Gateway | Model answers, Git, internet | Pages, tickets, reading files. Agents try again |
| Postgres | Nearly everything | Agents at work, until they need an approval |

An enterprise runs at least two copies of each service but Runner, where one works and one waits. A homelab runs one of each and has these pauses.

## 5. The project sandbox

One for each project, and one more for a member who uses their own Claude or Codex sign-in in a shared project (section 7). It sleeps when unused and wakes on a message, ticket step, terminal or open file.

| On its own storage, kept while asleep | Never there |
|---|---|
| Repository and worktrees, installed packages, tool settings, agent history, events not yet delivered | Company model keys, another person's sign-in, live app secrets, other projects, container rights |

- **Git is the record.** A project starts by cloning. Work leaves as a branch. The page shows what is not pushed, and asks before deleting storage.
- **Each ticket has its own worktree.** Chats work in the main copy or in a worktree, as the person chooses.
- **Each sandbox has its own storage, and never shares it.** Two containers writing to one storage lost data in our tests. On Kubernetes the storage uses the access mode for a single pod.
- **Limits for each chat.** A small program in the sandbox starts the agents, watches memory and processes, and stops the chat that goes over. In the trials this held for memory; a fork bomb took 14 to 30 s
  to stop, while its neighbours waited at most 0.4 s. That was on gVisor. Kata has a real Linux kernel inside, so the kernel's own limits for groups of processes may do this better. **(trial)**
- **What is left to accept:** a program that uses up all memory faster than that takes down the whole project's sandbox. Other projects are not affected.
- **The line.** That program opens one connection to Agents, with a pass made for this start only. Events are numbered and written down before they are sent, commands carry an id, and questions wait. All three agents
  came through a cut line and a restart in the trials without losing or doubling anything.
- **It is not trusted.** An agent could take it over. So Agents checks what it says for size, form and project, and it never holds a shared key.
- **An existing folder** is brought in through Git, and its `.env` into the vault. Mounting a server folder is not offered, as it works only on one machine and lets agents change files that later run on the
  server. **(my call)**

## 6. Vault

| Kind | Example | Who can read it |
|---|---|---|
| **Project variables** | Development `.env` values | The project's sandbox, so **its agents too**. For test values only; the page says so |
| **App secrets** | Live database password | Only the running app |
| **Workflow secrets** | A report's API key | Only that flow's runs |
| **Shared keys** | Company model key, Git access | Only the Gateway, which adds them to requests |

- **Giving values:** a person pastes a `.env` file or single values. Core passes them on and keeps nothing. Afterwards the page shows names, never values.
- **Using them:** when a container starts, it fetches its own values from the Gateway with a pass that works once. Runner never sees them. They become environment variables and, if the project wants it, a `.env` file
  held in memory and ignored by Git. After a change, the page offers a restart.
- **Keeping them:** encrypted in the Gateway's database. The master key is outside the database and its backups. Losing it loses the secrets, so setup makes the person save it.
- **An outside vault:** an adapter for the HashiCorp Vault interface, which OpenBao largely shares. **(trial)** Then Homebot keeps only the path, never the value.
- **Every read is logged:** who or what, which name, when.

## 7. Gateway

Sandboxes, apps and flows have no other way out. It works in two ways:

| For | How | What it can see |
|---|---|---|
| Models, Git hosts, package registries | A Homebot address for each. The Gateway adds the key and passes the request on | The request: it can count cost, and limit Git to the project's own repository |
| Other allowed addresses | A passage by host name | Only the host name and size; it does not open encrypted traffic **(my call)** |

- The default list has the model providers in use, the project's Git host and the common package registries. Everything else is closed until allowed. A blocked address is shown in the chat with a button to ask for it.
- Private and cloud metadata addresses are always closed, unless an administrator opens one by name.
- Spending limits hold for a person, project, team or company. A limit reached stops new model requests with a clear message.
- **An allowed address can still be used to send code out.** The list makes this harder and visible, not impossible.

### Who pays for the model: two ways (owner's decision)

| | Company keys | A person's own sign-in |
|---|---|---|
| Set up by | An administrator, once for all or for a team | Each person, for themselves |
| For example | OpenRouter, Anthropic, OpenAI | Their own Claude or Codex subscription |
| Used for | Everybody's work, tickets and schedules | **Only work that person starts** |
| Kept in | The vault; it never enters a sandbox | The storage of that person's own sandbox. Homebot does not copy it into the vault, and nobody else can use it |
| Costs and limits | Counted and limited by Homebot | The provider's own limits; Homebot shows only what the agent reports |

- The person signs in with the official Claude or Codex program, in a terminal of their sandbox. Homebot shows only whether it is signed in.
- An administrator can switch personal sign-ins off, or make them the only way.
- **In a shared project** all members' agents share the project's sandbox, and could read a sign-in kept there. So a person who uses their own sign-in in a shared project gets **a sandbox of their own for that project**, with its own
  clone. Work meets in Git, as between two developers' computers. The price is more disk. **(my call)**
- **Tickets and schedules** use company keys, as no single person is behind them. A ticket can run on its starter's own sign-in if they choose so.
- **Codex renews its sign-in, and users report that one copy cannot serve several machines.** So it may need a sign-in for each project. **(trial)**
- **To read closely before release:** Anthropic does not let a product offer claude.ai login or handle such sign-ins without approval. Each person signing in to the official program themselves is meant to stay within that; it is not
  confirmed.
- **OpenRouter** is planned for OpenCode first. Whether Claude Code and Codex work well through it has to be tried. **(trial)**

## 8. Board and Workflows

| | Board | Workflows |
|---|---|---|
| For | Work with people and agents | Code that runs by itself, on a schedule or webhook |
| Example | "Add a login page": plan, build, test, review, merge | "Every morning at 7, send the sales report" |
| Runs in | The project's sandbox, in the ticket's worktree | A container of its own for each run, from committed code |
| Asks people | Yes, that is its purpose | Only by opening a ticket |

**Board** writes down each step before it asks Agents to do it, with an id, so a restart neither loses nor repeats it. Merging needs a person by default. An administrator can require a second person who did not start the ticket.

**Workflows** is a small Homebot service with a Prefect server behind it.

- People never reach Prefect itself. They see runs and logs in Homebot, with Homebot's permissions.
- A Prefect worker of our own asks Runner for each container, so Prefect gets no container rights.
- **Open risk (trial):** a flow has to report to Prefect. Prefect's own server is not assumed to keep teams apart. So a run would talk to Workflows with a pass for that run alone, and Workflows would pass on only what
  belongs to it. If that proves impractical, each team gets a Prefect server of its own.
- **Redis comes with Prefect for scaling (owner's decision).** With it, several Prefect servers and background services share the work. The Helm chart always has it; Compose starts one Prefect server without Redis, and one setting adds it.
  Only Prefect uses Redis: Homebot's own data and events stay in Postgres.

Schedules for *agents*, such as "every Monday, look for outdated packages", are Workflows runs that open a ticket on the Board.

## 9. Apps

1. An agent, or a person, asks to publish a commit.
2. Apps starts a build container. It installs packages through the Gateway, runs the tests, and stores the result as a numbered version in file storage.
3. A person approves. The first publication and any new right, such as a new secret or address, always need this.
4. Runner starts the version beside the old one. It takes over when it answers its health check; otherwise the old one stays.

- Apps run on Homebot's standard Python and Node images, so no image is built and no registry is needed. An enterprise can name a ready image by its digest instead. **(my call)**
- Each app has its own address and its own storage. An app that nobody uses sleeps.
- Visitors go through the Apps service, which checks Homebot's sign-in by itself. So apps stay open while Core restarts.
- Going back restarts an earlier version. The page asks whether the data should go back too.

## 10. Security

| Threat | Answer | What is left |
|---|---|---|
| Agent breaks out to the server | No root, no extra rights, read-only system, limits; Kata: each sandbox is a small virtual machine with its own kernel | A hole in the virtual machine software |
| Agent reaches other projects or the home or company network | Own network for each project; only Gateway and Agents can be reached | |
| Keys are stolen | Shared keys never enter; each pass is short-lived and for one container | Development variables can be read by the agent |
| Text on a page or in a repository misleads the agent | Assume it happens: the walls do not depend on the agent behaving | Bad code in its own branch, for the reviewer to find |
| Bad code goes live | A person approves merging and publishing | A careless approval |
| Someone alters history | The audit log can only be added to, is chained, and can be sent to the company's own log system | |

**Three levels, set by the administrator, that users can only make stricter:**

| | Relaxed | Standard (default) | Strict |
|---|---|---|---|
| Internet from a sandbox | Any public address | The list | The list, changed only by administrators |
| Merge and publish | Owner of the project | A person | A second person |
| Machine without hardware virtualization | gVisor | gVisor, with a lasting note | Refused |

- **Kata is the standard (owner's decision)**, for sandboxes, apps, builds and flows. It needs hardware virtualization: switched on in the BIOS of a homelab machine, and in a cloud only on some machine types or on bare metal.
- **Without it (my call, to be confirmed):** gVisor instead, which the trials have measured. The administrator sees this at setup and has to agree. The runtime's name is a setting, so it needs no second Runner.
- **Kata was tested with Docker 29.10** and passes Homebot's whole workspace suite; Docker Sandboxes are proprietary and cannot be used. Figures, needed settings and other sandboxes: `2026-12-28-sandbox-options.md`.
- **Kata with Docker:** its Rust version, as the older Go version sometimes starts a program before its network is there. The process limit is set for the user, as Docker's own limit does nothing inside Kata. A sandbox needs about 3 s to wake and 175 MB when idle.
- **Runner** accepts a fixed list of requests with fixed shapes: never a free image, mount or right. On Docker, whoever controls Runner controls the machine; on Kubernetes its rights end at its own namespace.
- **Between services:** each has its own identity and accepts only the callers it expects. A person's request carries a statement signed by Core, valid for minutes, saying who, which project and which right.
- **Long work** has a grant from Core that is checked again at each step. Removing a person withdraws it and stops their agents.
- **Kubernetes:** network rules do nothing if the cluster's network plugin ignores them. So the install starts two test containers and **refuses to finish** if a closed address can be reached.

## 11. Data and contracts

- **One Postgres server, one database and user for each service.** No service reads another's tables.
- **Calls** between services are plain HTTP with JSON. Each service describes its interface once, in Zod; the types and an OpenAPI file with a version come from that. A merge is refused when the new file breaks the released one.
- **The line from a sandbox** is one WebSocket, carrying numbered events and commands with ids. The browser uses HTTPS and live events.
- **Why not gRPC:** it worked in the trials, but is not needed. The traffic is small, six of seven services are TypeScript and can share types, and lasting gRPC connections are not spread over copies by plain Kubernetes. It would add
  generated code and a second way to describe data. What was wanted from it, contracts that cannot break unnoticed, comes from the check above.
- **Events:** each service writes what happened ("ticket approved") in the same transaction as the change, numbered. Others ask for everything after the last number they have. Nothing is lost while one is down, and no message
  broker is needed. If this becomes too slow, a broker such as NATS can carry the same events.
- **Files,** such as uploads, app versions and logs, are on a disk or in S3-compatible storage.
- **Tracing** goes through all services from the first day: one id from a click to the agent's command.
- **Deleting a person or project** is an event that every service has to answer with "done". Core shows what is still open.

## 12. Installing

| | Compose | Helm |
|---|---|---|
| Containers | 10: seven services, Prefect, Postgres, HTTPS entry | The same with several copies, and Redis |
| Needs | Docker, hardware virtualization, and Kata, installed by a separate command with its own explanation | A network plugin that enforces rules, storage, an entry with wildcard addresses, and nodes that can run Kata |
| Starts sandboxes through | Docker | Pods and storage claims made by Runner |
| Login | Password and two-step | Company login (OIDC), groups become teams |
| Asks for | Address, first administrator, model key | A values file; secrets from the cluster |

Kubernetes has a young project, Agent Sandbox, for exactly such containers with lasting storage. Runner starts with plain pods, which need no extra install with cluster-wide rights, and can take it up later as one more adapter. **(my call)**

Expected need of a homelab, an estimate to be measured: 1 to 1.5 GB for Homebot itself, and 0.3 GB or more for each agent at work, plus what Kata needs for each sandbox. 8 GB is a sensible minimum, with Docker's data on an SSD: on this server's
spinning disk, starting a container took minutes while an image was being built.

**Backup** pauses new work for a moment, then saves all databases and file storage as one numbered set. Project storage is saved separately, as Git holds what was pushed. The master key is never in the backup.

## 13. Adding and upgrading

| To add | Do |
|---|---|
| An agent | Adapter in Agents, program in the sandbox image |
| A model provider or outside vault | Adapter in Gateway |
| A Git host | Adapter in Core and Gateway |
| A container platform | Adapter in Runner |
| A feature | Module in the service that owns its data |
| A service | Its own database, a contract, and the events it listens to |

Each adapter kind has one shared set of tests that every adapter must pass.

**Upgrade rules**

1. A release is one tested set of versions with one number.
2. Each service works with the release before and after its own. A merge that breaks a contract is refused by a check.
3. A database change only adds. What is old is removed one release later. So going back **one** release is always possible.
4. Order: backup, database changes, Gateway, Runner, Agents, Workflows, Board, Apps, Core. After each, a health check; if it fails, that service goes back and the upgrade stops.
5. A sandbox gets its new image the next time it sleeps. One awake for 7 days asks its owner for a restart.
6. Skipping releases is refused with the name of the one to install first.

## 14. Where each feature goes

| Today | Service |
|---|---|
| Sign-in, two-step, invitations, teams, roles, audit, export, deletion | Core |
| Chats, search, sharing, uploads, notices, phone app | Core |
| Agent settings, connectors, skills, memory, subagents, queue, steer, fork, scheduled messages | Core shows and keeps; Agents carries out |
| Files, Git, worktrees, terminals | Core shows; Agents reaches them in the sandbox |
| Approvals inside a chat | Agents holds; Core asks |
| Board, pipelines, ticket workflows | Board |
| Schedules and webhooks of apps | Workflows runs them; Apps keeps which app they belong to |
| Apps, versions, sleep and wake, access | Apps, through Runner |
| Workspace limits | Rules in Core, carried out by Runner |
| Secrets, costs, budgets, prices | Gateway and Vault |
| Health, metrics, alerts | Each service reports; alerts are sent by Workflows, and Core's absence by the entry's health check |

**Falls away:** a terminal on the server itself. It would go around every wall in this design. **(my call)**

## 15. Building it

Today's code is reused where it fits: the agent adapters, pages, workspace manager, network fence and tests. The new Homebot is installed beside the present one, and projects, chats and tickets are brought over by an import that can be repeated.
The present one stays untouched until the owner switches.

| Stage | Result that can be used |
|---|---|
| **0. Trials** | Answers to the list below; this design corrected |
| **1. Base** | Core, Runner, Gateway with vault and Agents: one project, one chat, safely, from one Compose command |
| **2. Factory** | Board, from ticket to merged branch |
| **3. Apps** | Build, publish, go back |
| **4. Workflows** | Prefect, schedules, webhooks |
| **5. Kubernetes** | Helm chart, company login, several copies, strict level |
| **6. Switch** | Import, a week side by side, then the switch |

Contracts, tracing and the Runner's Kubernetes adapter are tried in a small test cluster from stage 1 on, so stage 5 holds no surprise.

**Trials**

0. **First, as all else rests on it:** Kata with Docker 29. Network and fence, storage, limits, memory for each virtual machine, start time, and the three agents. The earlier trials ran on gVisor and are repeated.
1. A flow that reports through Workflows and sees no other team's runs.
2. All three agents, Git, npm and pip through the Gateway, with no key in the sandbox.
3. A sandbox on Kubernetes: Kata, storage kept through sleep, closed network, line to Agents.
4. Several copies of Agents: one is killed, and another takes over its sandboxes.
5. A person's own Claude and Codex sign-in in several sandboxes, and the providers' rules read for this product.
6. OpenRouter with each of the three agents.

## 16. Risks

| Risk | Answer |
|---|---|
| Seven services are much for a small team to keep | One repository, one release number, one test install that starts everything |
| Core grows until it is everything | The module test, and the test in section 2 |
| Prefect cannot keep teams apart | Trial 1; otherwise one for each team |
| A homelab finds it heavy | Measured at the end of stage 1, before more is built |
| Many rented servers and cluster nodes offer no hardware virtualization | gVisor there; the setup check says so before anything is installed |
| Each virtual machine needs memory of its own | Measured in trial 0; sandboxes sleep when unused |

## 17. Technology

"Today" means Homebot already uses it.

| For | Choice | Today | Why, and what was left out |
|---|---|---|---|
| Services | TypeScript on Node.js 24 | JavaScript | One language for six services, and the agents' own kits are for it. Types matter once seven services share contracts. Go for Runner: a second language for little gain |
| Workflows, flows, Python apps | Python 3.14 | 3.12 | Python has no LTS: each version gets five years. 3.14 has them until October 2030, and Prefect supports it. 3.15 is new, and packages follow later |
| Pages | Next.js 16, React 19, Tailwind 4, Base UI with shadcn | Yes | No reason to change |
| Terminal, graphs, diagrams | xterm.js, React Flow, Mermaid | Yes | |
| Phone | Capacitor, Android | Yes | Same pages |
| Between services | HTTP with JSON, contracts in Zod and OpenAPI, checked by oasdiff | HTTP, Zod | gRPC: see section 11 |
| Line from a sandbox | WebSocket (`ws`) | Yes | |
| Checking input | Zod | Yes | |
| Database | PostgreSQL 17, SQL written by hand, numbered migrations | Yes | No ORM: row rules and exact SQL matter here |
| Events | Tables in Postgres | No | NATS or Kafka only when needed |
| Schedules and flows | Prefect 3 | Yes | |
| Prefect's scaling | Redis | No | Prefect names Redis. Valkey has a freer licence, but Prefect's support for it is not confirmed |
| Vault | Built in, AES-256-GCM from Node's own crypto; adapter for HashiCorp Vault and OpenBao | Own secrets | A vault server of its own would be one more thing to run and unlock in a homelab |
| Model access | Own Gateway: OpenRouter, Anthropic, OpenAI; Amazon Bedrock and Google Vertex later | Partly | LiteLLM would be a large part holding all keys |
| Way out to other addresses | Own small proxy in the Gateway | No | Envoy if it proves too slow |
| Agents | Claude Agent SDK, Codex app-server, OpenCode | Yes | |
| Sandbox | Debian image in Kata Containers 4; gVisor where there is no virtualization | No | Plain containers share the server's kernel |
| Terminals in the sandbox | tmux, node-pty | Yes | Survive a closed page |
| Containers | Docker Engine; the official Kubernetes client for Node | Docker | |
| HTTPS entry | Caddy 2 in Compose; the cluster's own entry with Helm | Caddy | |
| Login | Password with two-step; OpenID Connect through `openid-client` | Password | Keycloak can be connected, but is not included. SAML later |
| Files | Disk, or S3-compatible storage | Disk | |
| Git hosts | GitHub first, GitLab second | GitHub | |
| Watching | OpenTelemetry, Prometheus figures; Jaeger as an option | Yes | |
| Installing | Docker Compose, Helm | Compose, partly | |
| Images | GitHub Actions, GitHub's registry, signed with cosign | No | Companies check where images come from |
| Tests | Node's own test runner, Playwright, a test cluster with kind | First two | |

Exact versions are fixed in the first release and moved on purpose, one at a time.

## 18. Sources

[Prefect: scaling a self-hosted server](https://docs.prefect.io/v3/advanced/self-hosted) ·
[Prefect: own workers](https://docs.prefect.io/v3/advanced/developing-a-custom-worker) ·
[Kubernetes: network policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/) ·
[Prefect's Redis part](https://docs.prefect.io/integrations/prefect-redis) ·
[Kata's fix for Docker networking](https://github.com/kata-containers/kata-containers/pull/12754) ·
[Python versions](https://devguide.python.org/versions/) ·
[Agent Sandbox](https://agent-sandbox.sigs.k8s.io/docs/getting_started/overview/) ·
[Claude Code: legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) ·
[Codex sign-in](https://developers.openai.com/codex/cli/reference) ·
[OpenBao, a fork of Vault](https://thenewstack.io/meet-openbao-an-open-source-fork-of-hashicorp-vault/).
Measurements: the branch `homebot/worker-trials` and section 3 of the earlier design.
