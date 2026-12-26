# Enterprise Homebot: design and threat model

2026-12-23. One Homebot for a whole company: many people, each with an account, private work and a spending limit,
and no way into anyone else's. One organisation now, many later without reworking the data.

This note is what the building tickets follow. It wins over a ticket's text. Correct it, in the same commit, when
something turns out different. **Built** says what exists; the rest is the plan.

## Decisions

- One server. Caddy, the reader (web pages), the agent service, a workspace manager, Postgres, and one container per
  workspace.
- Postgres is the source of truth for identity, ownership, audit, usage and secrets. Row-level security backs up the
  service's own checks.
- Agents, terminals, board steps and pipelines run in **gVisor** containers: one workspace per person, one per team
  project.
- Only the workspace manager can use Docker. A workspace can reach the public internet and nothing of Homebot's.
- Shared model keys never enter a workspace: the agent service adds them on the way out.
- Model access is by API key by default. A personal subscription serves only its owner and is off until an admin
  turns it on.
- Organisation admins can read any chat in the organisation, team admins the chats in their team's projects. Read-only,
  recorded every time, and members are told.
- A one-person Homebot upgrades in place and can keep running on the host for its owner alone. While it does, nobody
  else can be invited.

## Words

- **Organisation**: a company. Every record belongs to one.
- **Team**: a group inside an organisation, with its own projects, members, keys and budget.
- **Workspace**: a container with its own files, agent sign-ins and limits, where commands run.
- **Person**: whoever a request, chat, run or job is for. Everything that runs has exactly one, and a workspace or none.

## Threat model

### Who attacks, and what they want

| Who | Wants | Held back by |
|---|---|---|
| Outsider on the network | to get in, or guess a password | sign-in on every route, rate limits, two-step sign-in, the rule against foreign pages; only webhooks are open, each with a long token |
| Member or viewer | others' chats, files, keys; more rights; other teams' budget | permission on every route, live connection and tool; row-level security; isolated workspaces; budgets and queues |
| Team admin | other teams, organisation settings | the same, scoped to their team |
| Hostile repository, web page or message steering an agent | run commands, take keys, reach other work, publish | the workspace boundary and network fence; shared keys kept outside; approvals; deploy is its own permission |
| Hostile or broken app | Homebot's cookie, other apps, the home network | the app platform's containers, addresses and fence (2026-12-22 note); app cookies tied to one person and app |
| Removed person | to keep working | removal ends sessions, live connections, runs and schedules at once |

### Trust boundaries

1. **Browser or Android app → Caddy.** Nothing a client sends about who it is, is believed. Caddy strips identity headers.
2. **Caddy → reader and agent service.** Both listen on loopback and also require proof (a key, a signature), since
   other programs on the host can reach loopback.
3. **Agent service → workspace.** The service dials in. Everything a workspace sends back is untrusted input.
4. **Workspace → workspace, host, home network.** Closed by gVisor, a network per workspace and the fence.
5. **Agent service → workspace manager.** A Unix socket with a fixed list of operations; no caller supplies images,
   mounts or Docker options.
6. **Service → Postgres.** As a role that cannot switch row-level security off or change the audit log.
7. **App → Homebot.** As before: its own key, its own limits.

### Not defended

- Root on the server, anyone with the server's files or backups *and* the master key, and whoever can change the
  installed code.
- A flaw that breaks out of gVisor, or in the kernel, Docker or a base image.
- An agent sending out what its own person may read. Workspaces have the internet, so a steered agent can leak that
  person's files and whatever secrets its workspace was given.
- A member reading a secret that was handed to a workspace they can run commands in (see Secrets).
- What model providers do with prompts.
- An organisation admin who misuses their rights. The audit log records it; it cannot stop it.
- Floods of traffic from outside, and timing side channels between workspaces.
- Apps share Homebot's host name, and so its cookie jar, unless `HOMEBOT_APP_DOMAIN` gives them a domain of their own.

What the first security audit found is covered by part 1 and is not described here.

## Shape

    browser ─→ Caddy ─→ reader (pages; no data of its own)
                  │
                  └──→ agent service ──→ Postgres
                          │    │
                          │    └─(unix socket)─→ workspace manager ─→ Docker
                          │
                          └─(one connection each, dialled by the service)─→ runner inside each workspace
                                                                             agents, terminals, git, files, pipelines

The manager is a second small host service from `agents/`, so the part that takes requests from people never holds the
Docker socket. The runner is the only Homebot code in a workspace; agent tool calls and model calls go back over the
connection the service opened, so a workspace never dials Homebot.

## Data

Every table has `org_id` (not null). Owned records also have `user_id` (the person) and `team_id` (null = private to
the person). What is inside a project takes the project's team.

| Table | Holds | Owner |
|---|---|---|
| `orgs`, `teams`, `team_members` | organisations, teams, team roles | organisation / team |
| `users`, `memberships`, `identities` | people (email unique in the install), organisation role, sign-in methods | person |
| `auth_sessions`, `invitations`, `resets`, `recovery_codes` | token hashes only | person |
| `projects` | name, folder inside a workspace, build and test commands | person or team |
| `chats`, `items` | the existing copy, plus the owner | person; board chats: the project's team |
| `open_chats`, `schedules` | open tabs, scheduled and resumed messages | person |
| `tickets`, `workflows`, `boards` | the board, one for each team and person | project's owner |
| `workflow_drafts`, `ticket_drafts` | drafts | person |
| `pipelines`, `pipeline_runs` | steps and run records (logs stay as files in the workspace) | project's owner |
| `apps` | id (unique in the install), owner, shared with the organisation or not; code, data and address stay in the folders | person or team |
| `uploads`, `notices`, `settings` | each uploaded file's owner, notices, the service's stored settings | as named |
| `secrets` | encrypted values, each with its own wrapped data key | person, team, project, app or organisation |
| `workspaces` | container, state, limits, runner key | person or team project |
| `audit` | who did what | organisation |
| `usage`, `prices`, `budgets` | tokens and cost, price list, limits | organisation, with team, person, project |

**Row-level security** is on for every table with an owner. The service connects as `homebot_app`: not the tables'
owner, no `BYPASSRLS`. Each transaction starts with `set_config('homebot.user', …, true)` and `homebot.org`; policies
read those, so a query that forgets its `where` still returns only what that person may see. A background job acts as
the record's owner. The few lookups that happen before anyone is known (sign-in, session, invitation, webhook) are
`security definer` functions that return one row for one token. Migrations run as the owner role, numbered SQL files in
`agents/migrations/`, forward only.

**What moves out of files** (imported once; the files are left as they were):

| File under `~/.config/homebot/` | Goes to |
|---|---|
| `workspace.json` | `projects`, `open_chats`, `schedules`, `settings` |
| `tasks.json`, `workflow-drafts.json`, `ticket-drafts.json` | `tickets`, `workflows`, `boards`, `workflow_drafts`, `ticket_drafts` |
| `pipelines.json` | `pipelines`, `pipeline_runs` |
| `webapps/<id>/app.json`, `apps/<id>/app.json` (old) | gains a row in `apps`, the first administrator's; the files stay as they are |
| `webapps/<id>/secrets.json` (part 7) | `secrets`; written again for the container at start |
| `webapps/<id>/usage.json`, `.signed-out.json` (part 9, #104) | `usage`, `auth_sessions` |
| notices (in memory) | `notices` |

Agent sign-ins and settings (`~/.claude`, `~/.codex`, OpenCode's) are not database records: they live in the
workspace's home folder.

### Every kind of stored data, and whose it is

| Kind | Where | Owner |
|---|---|---|
| Accounts, teams, sessions, invitations, resets | Postgres | organisation, team, person |
| Projects, chats (copy), open tabs, schedules, notices, usage-limit waits | Postgres | person or team |
| Tickets, boards, workflows, drafts, pipelines and runs | Postgres | person or team |
| Apps | Postgres `apps`; code, data, versions, runs, secrets in `webapps/<id>/` (old: `apps/<id>/`) | person or team |
| Uploaded files | Postgres `uploads`; the files in `~/homebot-uploads` | person |
| Old apps' runs and secrets, run keys | Prefect's own database | organisation (administrators) |
| Master key, `agents.env`, `.env`, Android build, backups, audit reports | files | server |

**Settings, memory and provider setup** are each workspace's own where workspaces are on (#121), and files shared by everyone where they are not.

| Kind | Where today | Marked |
|---|---|---|
| Claude, Codex, OpenCode sign-ins | `~/.claude`, `~/.codex`, OpenCode's data folder | personal |
| Own agent settings, MCP servers, plugins, skills, rules (`CLAUDE.md`, `AGENTS.md`) | the same folders | personal |
| Claude's memory of a folder; a project's rules and settings | `~/.claude/projects/…`; in the project's folder | the project's: personal or team |
| Folders trusted for OpenCode | `opencode-trusted.json` | personal or team: the workspace's |
| Model providers and keys set up in OpenCode | OpenCode's config and data | organisation (team and personal keys: secret store, part 7) |
| ntfy topic (tmuxlab's setting) | tmuxlab's data folder | personal: each workspace has its own tmuxlab |

**More organisations later** needs no new columns: everything already carries `org_id`, names are unique per
organisation (app ids and emails per install, since they are addresses), each organisation has its own data key, and
policies compare the organisation first. One server is the design limit; several servers are not designed for.

## Identity

- **Sign-in**: email and password (`scrypt` N=2^17, r=8, p=1), then TOTP if the person has it. Company sign-in later adds
  a row in `identities` and changes nothing else.
- **Session**: 32 random bytes in the `__Host-` cookie; Postgres keeps the SHA-256. Ends after 7 days unused or 14 days,
  on sign-out, by the person from their list, by an admin, or on removal.
- **One question, one answer**: the agent service's `/auth` replaces the reader's `/api/tmux-auth` and the session check
  in `gate.js`. Caddy deletes any `X-Homebot-Identity` a client sent, asks `/auth`, and passes on the one it gets:
  person, organisation, session and a 60-second expiry, signed (HMAC-SHA256).
- **Reader**: believes only a signed, unexpired header. It has no user database.
- **Agent service**: looks up the cookie itself; Caddy's key still required.
- **Terminals**: `/tmux/*` goes to the agent service, which checks the permission and passes HTTP and WebSocket to the
  tmux server in that person's workspace. No shared terminal key.
- **Apps**: the app cookie also names the session; the gate checks that it still lives and that this person may use this
  app. "Anyone on my network" stays, per app, for organisation admins and the app's team admin.
- **Agent tools**: a call arrives on a workspace's connection, so the workspace is known; its chat token (issued per
  chat) says which chat, and both must belong together. Nothing the tool sends about itself is enough alone.
- **Webhooks**: the token names the app, the app names the owner, the run is charged and recorded to them.
- **Live connections** are checked when opened and closed the moment the session or the right ends.

It cannot be forged because the cookie is random and checked against the database, the header is signed with a key only
Caddy's two neighbours hold, and a workspace's identity is the connection the service opened itself.

## Permissions

Organisation role: admin, member or viewer. In each team: team admin, member or viewer. Everything not listed as
allowed is refused. "Own" means the person's private things; "team" means a team they belong to in that role; "all" the
whole organisation. A person alone in an organisation is its admin.

| Permission | Organisation admin | Team admin | Member | Viewer |
|---|---|---|---|---|
| See projects, tickets, pipelines, apps | all | team | own and team | team |
| Use an app's page | all | team | own and team | team |
| Chat with agents; files, git, commit, push, pull request | own and all teams | own and team | own and team | no |
| Read other people's chats (read-only, recorded) | all | team's projects | no | no |
| Read board chats | all | team | team | team |
| Create and change tickets, workflows; start and stop runs | all | team | own and team | no |
| Create and change apps, their switches and secrets | all | team | own and team | no |
| Open an app to the network or home devices | all | team | own | no |
| Terminal and `!` commands | own and all teams' workspaces | own and team | own and team | no |
| Auto mode (no approvals) | own and all teams | own and team | own and team | no |
| Merge a pull request; edit a pipeline; approve a deploy | all | team | own | no |
| Own secrets and sign-ins | own | own | own | no |
| Team secrets and team keys | all | team | no | no |
| Organisation keys, model providers, MCP servers and plugins for everyone | yes | no | no | no |
| Own MCP servers, plugins, skills, settings, memory | yes | yes | yes | no |
| Invite and remove people, set organisation roles, make teams | yes | no | no | no |
| Add and remove team members, set team roles | all | team | no | no |
| Set budgets | all | people and projects in team | no | no |
| See cost | all | team | own | own |
| See and export the audit log, set retention | yes | no | no | no |
| Backups, export or delete a person's data | yes | no | no | no |
| Export own data | yes | yes | yes | yes |
| Host workspace | owner of an upgraded one-person install | no | no | no |
| Prefect's screens and apps not moved off it | yes | no | no | no |

The table lives in one module, `agents/permissions.js`. Every route is registered with its permission (the agent service
in `server.js`, the reader with `route()` from `lib/auth.js`, tmuxlab in its route list); a test fails for a route without one. An organisation admin can switch Auto mode and terminals off for everyone. Admins act on
other people's work only as listed: they read chats but cannot send in them.

## Isolation

### Compared

Measured on this server on 2026-12-23 (16 cores, 22 GB, kernel 7.0, Docker with runc) in throwaway containers. gVisor
was run with `runsc do` *inside* a throwaway container, so the live Docker's runtimes were not touched; a registered
runtime may differ somewhat. The host was busy (load 4 to 8), so treat times as rough: medians of 3 runs, starts of 7
to 10.

| | Hardened container (runc) | Container with gVisor | Small virtual machine |
|---|---|---|---|
| Safety | shares the kernel: one kernel flaw is a way out | its own kernel in user space; host kernel barely reachable | own kernel and virtual hardware; strongest |
| Start | 2.6 s `docker run`, 1.1 s `docker start` (measured) | the same plus about 0.07 s (measured) | about 0.1–1 s to boot plus image and network set-up (documentation) |
| Memory, idle Node server | 11 MB (measured) | 24 MB (measured) | the guest's kernel and reserved memory, typically 100 MB+ (documentation) |
| 20 starts of `node` | 0.7 s (measured) | 2.0 s (measured) | near native (documentation) |
| 1000 short processes | 0.8 s (measured) | 4.5 s (measured) | near native (documentation) |
| Writing 2000 files | 0.18 s (measured) | 0.24 s (measured) | near native to slower, by disk setup (documentation) |
| git add, commit, 5 × status | 0.6 s (measured) | 1.6 s (measured) | near native (documentation) |
| Pure computing | same | same (measured, noisy) | near native (documentation) |
| Codex's own sandbox | **fails** (no user namespaces) | works (measured) | works (documentation) |
| Runs on this server | yes | yes, after installing `runsc` | **no: no `/dev/kvm`** (measured) |

Claude Code 2.1.347, Codex 0.179.0 and OpenCode 2.6.6 each ran one real shell command, asked for by a stand-in model
on a local port, in both the hardened container and gVisor (measured). Codex ran with its own sandbox in gVisor, and
had to run without it in the hardened container: there its `bubblewrap` needs `seccomp` and AppArmor switched off.
Peak memory for that one short turn (measured, hardened container): Claude 144 MB, Codex 207 MB, OpenCode 621 MB.
Real work, with builds and tests, needs far more.

### Choice: gVisor

It is a real second boundary on a machine that cannot run virtual machines, and the only tried option where Codex's
read-only and workspace sandboxes keep working without weakening Docker's own. The price is slower process and git
work and about 14 MB a workspace.

- Installing: `runsc` added to Docker's `runtimes`, then a reload, not a restart. A step in the upgrade guide, done by
  the server's owner.
- Without `runsc` the manager refuses to start workspaces. `HOMEBOT_WORKSPACE_RUNTIME=runc` allows the hardened
  container, for tests, stages and a benchmark copy; the admin screen then warns, and Codex's sandbox is off.
- Virtual machines are not built. The manager takes the runtime's name, so a Kata runtime could be used on a server
  that has KVM.

### A workspace

- One image for all: git, the three agent tools at the versions Homebot pins, the runner, tmux with tmuxlab.
- One per person; one per team project for its board steps and pipelines. A private project's board runs in its owner's.
- Read-only root, `--cap-drop ALL`, `no-new-privileges`, an unprivileged user, a named volume for home and projects.
  The fence adds `NET_ADMIN` only while it sets the rules, as apps do.
- Defaults: 2 CPUs, 4 GB memory, 512 processes, 10 GB disk. Set per organisation.
- **Disk**: the manager first asks Docker for a volume with a quota (`--opt size=`), which holds where Docker's data is
  on XFS with project quotas. Elsewhere (ext4 refuses it) the limit is **soft**: the manager measures running
  workspaces every 5 minutes, warns, and refuses new work (`start` with `work`) in one that is over. It still starts,
  so it can be cleared. A soft limit does not stop a running process from filling the disk. `status` says which it is.
- Network: its own `/28` under `10.215.0.0/16`; the fence (`iptables-legacy`, which gVisor's network takes; it has no
  connection tracking, so under gVisor the fence has no rule for answers to inbound connections, and nothing can dial
  into a workspace over TCP) drops private, link-local, host and other workspaces' addresses. Public internet is open. An organisation
  admin can allow single home-network addresses and ports. A team admin can restrict a workspace to a list of IPv4
  addresses and ranges (names would need a proxy); DNS stays open.
- DNS: a `resolv.conf` the manager writes, naming the host's own servers (`HOMEBOT_WORKSPACE_DNS`), mounted
  read-only, since gVisor cannot reach Docker's resolver at 127.0.0.11. Port 53 is opened to those servers only.
- Never mounted: the Docker socket, any host folder, another workspace's volume.
- What runs as root, and what the manager runs for itself, is named by full path or found on a system-only `PATH`:
  the home volume is the user's to write. The user's own `PATH` returns once the fence has dropped to their user.
- A team project's workspace is shared, so it is stopped (files kept) when someone loses the right to run things in
  it: removal, suspension, a lower role, leaving a team, or the team being archived.
- Whatever a workspace sends the service is bounded in size and treated as data: a terminal server's answers reach
  the browser only as JSON or a download, under a sandbox policy.
- Sleeps after 30 minutes with nothing running; wakes on use. A limit on workspaces awake at once queues the rest.

## Secrets

- AES-256-GCM (`node:crypto`). Each secret has its own data key, stored beside it wrapped by the master key.
  Organisation, owner kind, owner, name and row id are bound into both as authenticated data, so a row copied elsewhere
  does not open.
- Master key: 32 random bytes, in base64, in `master.key` beside the service's other state (mode 600), made when the
  first secret is saved; or `HOMEBOT_MASTER_KEY`, or a file named by `HOMEBOT_MASTER_KEY_FILE`. Never in the database,
  in a database backup or in a workspace. The owner keeps a copy elsewhere; without it the secrets are gone.
- Rotation: `agents/rotate-key.js` puts a new key in front of the old one in the file (the running service reads it at
  each use), gives every row a new data key under it, then drops the old one, keeping a `.old` copy for older backups.
  It can be run again after stopping halfway, and is audited. It needs the key in a file. A replaced secret is a new
  value, the old one gone.
- Values are write-only in the UI: set, replaced or removed, never shown. Log and trace output passes through the
  existing `hider`.
- **Shared model keys** (team or organisation) never enter a workspace. The agent gets a base URL on the runner; the
  request travels back to the agent service, which checks the budget, adds the key, forwards it and counts the tokens.
  All three agents accept a base URL (tried above with the stand-in).
- **Everything else** a workspace needs (git token, a pipeline's variables, a personal key) is sent by the service when
  a process starts, into that process's environment. Not in the image, the volume or `docker inspect`. Anyone who can
  run commands in that workspace can read it, so a team project's secrets go only to that project's workspace, where
  only its board and pipelines run. A terminal there needs the team admin role.

## Agent accounts

Terms read on 2026-12-23. This is a reading, not legal advice.

**Anthropic.** [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) (no date
shown): third-party developers may not "offer Claude.ai login into their own applications" or "route requests through
Free, Pro, Max, or Ultra plan credentials on behalf of their users", nor collect those credentials; products using the
Agent SDK "should use API key authentication". It adds that nothing prevents a user "signing in to the unmodified
Claude Code binary with their own Claude subscription".
[Consumer terms](https://www.anthropic.com/legal/consumer-terms) (effective 8 October 2025): no sharing an account or
key. [Commercial terms](https://www.anthropic.com/legal/commercial-terms) (effective 17 June 2025): API keys may power
products for the customer's own users.

**OpenAI.** [Terms of use](https://openai.com/policies/row-terms-of-use/) (1 January 2026): no sharing credentials or
making an account available to others. [Services agreement](https://openai.com/policies/services-agreement/)
(1 January 2026): one account, one user; API keys not transferred to third parties.
[Codex sign-in](https://learn.chatgpt.com/docs/auth) (no date shown): API keys for automation. Nothing says whether a
company server may hold many people's ChatGPT sign-ins: **unclear**.

**OpenCode.** [Terms](https://opencode.ai/legal/terms-of-service) (25 November 2026): no making an account or key
available to third parties, own internal use only; other providers' own terms apply.
[Providers](https://opencode.ai/docs/providers) (no date shown) offers ChatGPT and Claude plan sign-ins, which changes
nothing about those providers' terms.

So:

- **Default: API keys** (personal, team or organisation), used as under Secrets. A company paying for its own staff's
  use with its own key is the documented route.
- A person can sign in to their own subscription, or their seat on a Team, Enterprise or Business plan, by running the
  agent's own unmodified sign-in in their workspace. Homebot offers no Claude login of its own and never stores or
  copies a Claude credential into the secret store.
- **Their own chats only.** Never board steps or pipelines of a team, another person, or a shared workspace.
- Using that sign-in from Homebot's chats (which drive the Agent SDK) is **off by default** in an organisation with
  more than one person. The switch shows the text above and says Anthropic's wording is against it for the Agent SDK;
  ask Anthropic first. Their terminal, running Claude Code itself, is allowed either way.
- A one-person install keeps working as today, with the same notice.
- Admins add team and enterprise access as API keys, Codex access tokens or cloud-provider keys. A seat belongs to one
  person, who signs in to it; there is no shared seat.
- OpenCode Zen and other per-account keys are personal unless the provider's terms allow organisation use.
- Cloud providers that sign each request (Bedrock, Vertex) are not proxied in the first release.

## Accounts, audit, cost, tracing, reliability

- **Invitations and resets**: one-use tokens, 7 days and 1 hour. Without SMTP the admin copies the link.
- **Removing a person**: sessions end, live connections close, their runs and schedules stop, their workspace stops.
  Their data stays until an admin exports or deletes it.
- **Audit**: time, person, address, action, object, outcome. Sign-ins, roles, members, secrets (set and use), terminal
  opens and `!` commands, Auto mode, deploys, merges, admin actions, chat reads, exports and deletions. No message text
  or secret values. `homebot_app` may only insert and read; clearing is a database function honouring the retention.
  Export as JSON lines or CSV.
- **Cost**: a `usage` row per model turn: organisation, team, person, project, ticket, agent, model, tokens (input,
  output, cache read and write, reasoning), cost, and `exact` (the provider said so), `estimate` (tokens × the price
  list; with a subscription, what it would have cost, told apart by the row's account) or `unknown` (no price). Budgets are per month for an organisation, team, project or person: warn at 80%, start no
  new work at 100%; a running turn finishes, but the key proxy refuses further calls above 110%.
- **Tracing**: OpenTelemetry over OTLP, off until an endpoint is set. One trace from Caddy's request through the service
  and runner to the model proxy, database and app. No message text, secrets or file contents. Metrics for requests,
  errors, queue, workspaces and agents, on `127.0.0.1:9464/metrics`; `/healthz` and `/readyz` per service; admins get a notice
  and an ntfy message on the alerts, and the workspace manager watches the agent service. A backup job says how it went in
  `~/.config/homebot/backup-status.json` (`{"at": ms, "ok": true}`).
- **Fairness**: one queue, taking teams in turn; limits on running agents per person, team and server. `ponytail`: in
  the agent service's memory and Postgres, no queue product.
- **Backups**: nightly `pg_dump`, workspace volumes and app folders, 14 kept. A restore command, tried into a separate
  Docker copy. The master key is kept apart.
- **Upgrades**: back up, migrate, start; a failed migration leaves the old database untouched (one transaction each).

## Upgrade and way back

For a Homebot that is one person today:

1. Before updating, the database, `~/.config/homebot`, `.env` and the version in use are copied by hand (the old version
   has no command for it; the steps are in the guide). Moving to a workspace (step 5) makes a checked backup itself.
2. Migrations add owners to `chats` and `items`; the files above are imported. Nothing is edited or removed.
3. The owner gets an account: the old passphrase works once, to set an email and password.
4. Their **host workspace** stays on: agents, terminals and pipelines run on the server as the service user, with the
   same folders, sign-ins and Docker, so pipelines that deploy on the host keep working. Only the owner has it, and
   while it is on, invitations are refused, since it can read everything.
5. To invite people: install `runsc`, move to a workspace (projects and agent settings are copied, the originals left),
   give pipelines what they deploy with as secrets and allowed addresses, then switch the host workspace off. Steps that
   need the host itself cannot run after that.

**Way back**: stop the services, check out the old version, restore the backup. The old files were never changed. Work
done after the upgrade is not carried back.

## Targets

Design size: **200 people, 50 agents running at once**. This server cannot hold 50 real agents (50 × the peaks above
is 7 to 31 GB before any build), so the benchmark runs in a separate Docker copy with stand-in agents, and a real
install sets its own limit on running agents (default: free memory ÷ 1.5 GB).

Pass or fail, with 200 signed-in users each asking once every 5 seconds, 50 stand-in agents running, 1 million stored
messages, for 30 minutes:

| Measure | Pass |
|---|---|
| Read requests, p95 / p99 | ≤ 300 ms / 1 s |
| Write requests, p95 | ≤ 500 ms |
| Sign-in, p95 | ≤ 1.5 s |
| Live event, agent to browser, p95 | ≤ 500 ms |
| Chat search, p95 | ≤ 2 s |
| Permission and ownership check added, p95 | ≤ 20 ms |
| Server errors | < 0.1% of requests |
| 50 agents at once | all finish; the 51st waits, visibly, and then runs |
| One team asking for 50 while another asks for 1 | the 1 starts within 10 s of a slot |
| Workspace wake / first creation, p95 | ≤ 5 s / 20 s |
| Agent service / Postgres memory | ≤ 1 GB each |

Measured with stand-in agents in [benchmark results](../../benchmark.md): read and write times are not yet met.

## Retention defaults

| Data | Kept |
|---|---|
| Chats, tickets, apps, files | until deleted; clearing by age is off until an admin turns it on |
| Audit log | 365 days (settable, 90 at least) |
| Usage and cost | 24 months |
| Ended sessions, used invitations | 30 days |
| Backups | 14 |
| Traces and metrics | as the collector keeps them |

## Later phases

- **SSO** (Okta, Microsoft Entra, Google): OpenID Connect adds `identities` rows; automatic removal (SCIM) calls the
  same removal as the admin screen. Sessions, roles and data do not change.
- **Many organisations on one Homebot**: add an installation operator who creates organisations and cannot read their
  data, a host name per organisation, and per-organisation limits. The data is ready. Before strangers share a server:
  virtual machines or servers per organisation, and a fresh security audit.

## Who builds what

What this note settles beyond the ticket titles, so no part is left between two tickets:

| Ticket | Also builds |
|---|---|
| #103 | numbered migrations; the `homebot_app` role |
| #104 | `/auth` and the signed identity header |
| #116 | data keys, master key, rotation |
| #117 | the manager as its own service; `runsc` by default, `HOMEBOT_WORKSPACE_RUNTIME=runc` for tests and stages; the fence with `iptables-legacy` |
| #118 | the service dials the runner; tool and model calls come back over that connection |
| #119 | the model proxy for shared keys; the personal sign-in switch |
| #120 | `/tmux/*` through the agent service |
| #123 | escape tests (run with `runsc` where installed, and say which runtime ran) |
| #125 | token counts from the model proxy |
| #133 | the targets above |
| #139 | the upgrade guide's `runsc` step and master-key copy |

## Built

- #129: `lib/trace.js`, a small OTLP/HTTP JSON exporter with no SDK: attributes are an allowed list. The trace id is the
  request id (as a uuid) in error answers, log lines and audit rows. Every request starts its own trace; Caddy drops a
  client's `traceparent`. A tool call joins its chat's turn by the chat's key, and `/task/*` takes the id a board run was
  started with, after the run's key. The runner and app containers cannot reach the collector and send no spans: the
  service records theirs from their timings. There is no model proxy span inside a turn (the workspace's server is
  shared by its chats); a request from it is traced on its own.
- #103: `agents/db.js` (migrations under a lock, one transaction each; `db.as({ org, user }, work)` sets who a
  transaction is for and refuses with 503 without a database) and `agents/migrations/`. The service makes
  `homebot_app` itself, with a password derived from the one in `DATABASE_URL`, so nothing new is set up. Row-level
  security is on for the account tables; `chats` and `items` get it with their owners (#109). `recovery_codes` and the
  other tables above come with the tickets that use them.
- #104: `agents/auth.js` (the password sign-in method, sessions, attempt limits: 5 per address and 20 per account in
  15 minutes) and migration 003. The agent service answers `/auth` and `/api/auth/*`; `lib/auth.js` signs and reads the
  identity header, which only the reader is sent: the agent service reads the cookie itself, and the terminal server
  and Prefect have no use for it. The service takes `AUTH_SECRET` and `DOCS_PASSWORD` from `.env`, and refuses to
  start without the first. `agents/admin-password.js` is the way back in. Chat streams and terminal connections end with
  their session (#107).
- #106: `agents/totp.js`, migration 005. A sign-in that still owes a code, or the setup an organisation requires, is
  not a session to `homebot_session` or `homebot_session_alive`, so every way in refuses it. A **fresh sign-in** (made
  in the last 15 minutes) is needed to set two-step up, require it, reset another person's, invite an administrator or
  make a password reset link; turning on roles and budgets (#112, #126) uses the same check. TOTP secrets are stored
  as they are until #124 moves them into the secret store.
- #108: `agents/teams.js` and migration 007. A table of owned records is given to `homebot_protect` in the migration
  that makes it: it adds the foreign keys to the person and team and the row-level policies (private: its person;
  team: its members, viewers reading only; the organisation's administrator: all). `agents/owned.js` is the way to
  such a table, for the person asking. `agents/mover.js` takes the JSON files in once each (noted in `moved_files`) and
  writes them back; its list of files is empty until #109 to #111, which also call it. Memberships, teams and team
  members can only be written by who may manage them.
- #107: the account page and `agents/removal.js`, migration 006. Removing or suspending a person goes through
  `stopPerson` there; later parts add what they start (workspaces, secrets) to it. A suspended person is a removed one
  with `users.suspended`, so every sign-in lookup refuses both. Until records have owners (#108 to #111), a chat, a
  schedule and a ticket's run carry whoever last set them going (`by`, `startedBy` in the files); older ones have none.
  A terminal's WebSocket already goes through the agent service (`agents/terminal-proxy.js`), which closes it with the
  session; #120 changes where it leads. Still to come: an app's own open WebSocket is not closed at once (Caddy ends it
  within five minutes, as for Prefect).
- #109: `agents/access.js` (who sees and writes projects, chats, scheduled messages and notices), `agents/tables.js` and
  migration 008. The service still works from memory and writes each change to `projects`, `open_chats`, `schedules`,
  `notices` and `settings` (usage-limit waits); until there is an account it keeps to `workspace.json`, which
  `mover.js` then takes in once. `chats` got `org_id`, `user_id` and `team_id` (no person: the owner's), `items`
  follows its chat. Both checks must pass: the rules in the service, and what row-level security lists for the person.
  The service's own writing is not for anybody: `db.service()`, which the policies let through (this replaces "a
  background job acts as the record's owner" for these tables). A shared chat is read-only for the team; a ticket's
  chats are its project team's. **Organisation and team administrators do not yet read others' chats**: #128 adds that
  with its record. ntfy stays one topic, the owner's; a person's own topic comes with their workspace's tmuxlab (part 6). Way back:
  `agents/move-back.js`. Still to come: tickets, workflows and pipelines themselves (#110), and a project's `cwd` is not
  held to its people until workspaces (part 6).
- #110: migration 009; `mover.js` takes the board's four files in once and writes them back, and the service keeps
  them as the other records (`tables.keeper`). A board belongs to a team, or to a person for their own projects; the
  first owner's is the one that was there before. A ticket is on its project's board and cannot be moved to another
  board's project. A run acts as whoever started or last set it going: `homebot_may_work` is asked at each of the
  flow's calls, and it stops when they may no longer work in the project. A pipeline's steps and deploy are for whose
  project it is, or who leads its team. Each Prefect run has its own key (Secret block `homebot-run-<id>`); the old
  shared keys open only runs started before the upgrade. **Way back** keeps every ticket, but the version before knows
  one board: team and personal boards' columns and workflows are kept in `tasks.json` and not used by it. Still to
  come: a project's `cwd` and the pull request checks use the server's own git and `gh` until workspaces (part 6).
- #111: `agents/app-owners.js` and migration 010. `apps` and `uploads` hold whose each app and file is; apps made before
  are taken in as the first administrator's, their folders untouched. `appsFor` is the one check for the Apps routes and
  for agents' app tools (which act as the chat's person), and `homebot_may_open` for the gate, at every request. An app
  may be shared with the organisation (its page only). Its notices are its owner's. Prefect's screens and unmoved apps
  are for the organisation's administrators. Removing a person pauses their own apps; a team's stay. Still to come: apps'
  open connections are not closed at once (#113), an app's Claude switch uses the server's sign-in (part 9), and agents
  can read the whole upload folder and file library until workspaces (part 6).
- #112: `agents/permissions.js` and migration 011. The agent service's routes are one list, each with its permission;
  an unlisted path is refused. `/auth` puts what the role may do into the signed identity, which the reader checks, and
  Caddy asks `/auth?terminal` for the terminals. An organisation's viewer is a viewer in every team. Team admin is the
  member's column plus the team rows; `access.js` says which team. tmuxlab has no Homebot roles: its routes are marked
  `watch` (a view link may) or `full`. MCP servers, plugins and agent settings are one shared set until part 6, so a
  change not held to one project takes `providers`. `POST /api/people/role` changes an organisation role (fresh
  sign-in, never your own). Still to come: agent tool routes, live connections and app addresses (#113); the switch that
  turns Auto mode and terminals off for everyone (#136).
- #113: each running chat has its own random key (`hub.js`); it is the only thing the tool routes accept, the chat is
  the key's whatever id is sent, and it goes when the chat stops running (closed, or idle and not open). It has no clock
  of its own. OpenCode's one server reads each chat's key from `opencode-bridge/chats/<session>`: its rules keep its
  file tools out, but its shell runs as the same user, so that wall comes with workspaces (part 6). A tool is checked
  against the chat's person at every call, and so is the person at everything that starts an agent by itself (scheduled
  and queued messages, usage-limit waits, board steps), and whoever gave a pipeline's OK at each deploy step
  (`actingAs` in `access.js`). Chat streams and terminals are asked again every 5 seconds whether their session and
  right still hold. The ask endpoint's shared key opens `/ask` only while an app not yet moved off Prefect exists, and
  `/task/*` only for runs started before runs had keys. Still to come: an app's own open WebSocket is not closed at
  once (Caddy ends it within five minutes, as for Prefect).
- #114: `agents/audit.js` (the list of every agent service route and what it is recorded as; a route missing from it
  cannot be registered), migration 012 and `agents/audit-check.js`. The row is written **before** the change, as
  `allowed`, and a second row says `failed` or `refused` if it then was; signing in writes its row once the password,
  code or link has proved good. Command text is not recorded, only that one was run, by whom and where. A chain of
  hashes per organisation, so each can keep its own time (`orgs.audit_days`, 365, 90 at least; the service purges once
  a day). The check finds changed and missing rows, not a rewrite by the database's owner. Terminal requests over HTTP
  are recorded where Caddy asks `/auth?terminal`; typing in an open terminal is not. Still to come: **use** of secrets
  (#116, #124: call `record` where one is handed out), exports (#128, #134), the screen, export and retention setting,
  and administrators reading unshared chats (#128; `access.byRank` already records any reading by rank alone). The
  reader changes nothing, so it records nothing.
- #116: `agents/secrets.js`, `agents/hide.js`, `agents/rotate-key.js` and migration 013. `createSecrets().read(who,
  secret, { actor })` is the one way to a value: it checks, records `secret.use`, then hands it out. A person's secrets
  are only theirs, also to an administrator; a team's are set by its administrators and used by its members; a
  project's and an app's follow who may run or change it, and are deleted with it (keep that in mind when #124 moves
  app secrets in, as a removed app goes to a trash folder). `/api/secrets` sets, lists and removes; screens come with
  #124, as does a read for the server itself, with nobody signed in (mail). `hide()` cleans errors, the service's error
  log, notices and pipeline output; agents' tool answers lose only values read from the store.
- #115: `agents/test/boundaries.test.js` tries every route of the list as the wrong person (two organisations, two teams,
  each role), and `test/stage.sh boundaries` does it through Caddy. What is the server's own (terminals, the file library
  and project files, the shared agent settings and sign-ins, whole-server figures, Prefect; `SERVER_WIDE` in
  `permissions.js`) is the first organisation's only, until workspaces divide it. Still open until part 6: whoever may
  chat or use a terminal reaches any folder on the server, and a project may name any folder.
- #117: `agents/workspace-manager.js`, a service of its own (`homebot-workspaces`) on `manager.sock` (mode 600), with
  `agents/workspaces.js` (make, start, stop, sleep, remove, status) and `agents/app-ops.js` (what apps need). The agent
  service no longer runs `docker`; it is still the same server user, so this is a wall in the code and not one the
  operating system holds until workspaces replace that user's commands (and never for the host workspace). Image:
  `workspaces/Dockerfile`; workspaces use the apps' fence (`apps-runtime/fence.sh`). Docker is the only record of
  workspaces: the `workspaces` table comes with the ticket that first gives one to a person. Whoever has something
  running in one calls `start` now and then; unused for 30 minutes with only its idle processes, it is stopped.
  Anything run in one must use `docker exec --user 1000:1000` (#118's runner is a child of the entrypoint instead,
  and counts as idle: the manager's count has to take it in). The fence's rules were loaded under gVisor's own
  network (`runsc do --network=none` in a throwaway container, release 20261224); a workspace under `runsc` as a
  Docker runtime has not been run, as it is not installed on the build machine. **For #118:** under gVisor the service
  cannot reach a runner over TCP: connect through the manager (`docker exec`'s stdin and stdout) or open the runner's
  source port in the fence. Still to come: the runner and tmuxlab in the image (#118, #120), the limit on
  workspaces awake at once (#131), per-organisation defaults and the screens for limits and lists (#136).
- #118: `agents/runner.js` (in the image; the workspace's process, on a Unix socket in its `/tmp`) and `agents/places.js`
  (the service's side, and whose workspace a request is for). The service connects through the manager, which runs
  `docker exec`; nothing uses TCP, and a workspace never dials out to Homebot. Each side proves it holds the
  workspace's key (HMAC of `AUTH_SECRET` and the workspace id), which the manager writes on the exec's stdin. One
  connection for each request, so a sleeping workspace is not held awake. `!` commands are jobs on the home volume:
  a lost connection or a runner that starts again picks them up; no other change is ever asked twice. Every answer is
  checked for size, type and path (`places.js`), and a merge a workspace reports moves only tickets its person could.
  Workspaces are `u-…` (a person) and `p-…` (a team project: what its board made apart from the project's folder;
  commands of one's own there need the team's administrator). GitHub: that owner's `gh` sign-in in the workspace, or
  the secret `GH_TOKEN`. **Off unless `HOMEBOT_WORKSPACES=on`**: until agents, terminals and files have moved (#119 to
  #122), everything runs in the host workspace, the same functions called in the service. A test lists every module of
  the service that still runs a program or git, with the ticket that moves it. Still to come: tickets' worktrees and
  joins, pipelines and branch checks (#122); downloading a build from a workspace (#121); the host workspace kept for
  its owner alone (#123).
- #119: agents run in the workspace. `agents/space-agents.js` (the three providers), `agents/pipe.js` (one connection
  per agent process or server: its input and output, its local port, and its calls back to the service) and
  `agents/agent-accounts.js` (which account a chat uses, the model proxy for shared keys, tool calls checked against
  the workspace's own chats); migration 014 adds a chat's work and the organisation's personal sign-in switch. Claude
  is started with the SDK's `spawnClaudeCodeProcess`. Keys are secrets named `ANTHROPIC_API_KEY` and
  `OPENAI_API_KEY`, added through `/api/secrets` until #124 gives them screens. Claude and Codex are signed in under
  **Account**; OpenCode's sign-in is a terminal program, so it takes a key there. Under `runc` Codex's sandbox is off.
  A replaced shared key counts for processes started after it. Not yet: chats begun in a workspace terminal are not
  listed (nor since #120; no ticket yet), older chats are read only (#123), and
  project commands and settings changes are not noticed in a chat already open.
- #120: `agents/terminal-proxy.js` is every way to a terminal: Caddy passes all of `/tmux/*` to the agent service, which
  asks who, checks `terminal`, records, refuses tmuxlab's device keys, share links and proof, and picks the server.
  With workspaces on it is tmuxlab inside the workspace, started by the runner (`terminals` hands the runner's
  connection over to it) with a key derived from the workspace's; `/tmux/p/<project>/…` is a team project's, for who
  leads the team (no screen links to it yet). The session list, asked for every few seconds, neither wakes a workspace
  nor keeps one awake; an open terminal does both. A workspace is busy when anything runs besides Homebot's own
  processes, tmux and shells at their prompt. A sleep closes idle terminals, which are then offered back. Removing a
  person stops their workspace. A typed terminal is not given stored secrets: sign in with `gh auth login` there.
- #121: `agents/library.js` is the file library, read by the agent service (`/api/files`, `raw`, `asset`, `page`, `read`
  and `search`, which Caddy hands to it) as the service's user, or by the runner in the workspace asked for
  (`?space=`, a team project's for who leads the team). The reader mounts only the app download. Uploads, memory,
  rules, skills, MCP servers, plugins and OpenCode's settings are the workspace's; OpenCode's provider test is not
  offered there. Shared defaults (`agents/defaults.js`, migration 015) are rules and MCP servers, from the organisation
  and teams: handed to agents in workspaces at start, not to agents typed into a terminal, and they do not cover skills
  or plugins. Still to come: pictures a chat shows from its workspace (`show_image`), and recent files and open tabs
  kept for each workspace (no ticket yet).
- #122: with workspaces on, a ticket's worktrees, joins and branch check (`tasks.js`) and a pipeline's clean copy,
  commands and logs (`pipelines.js`, `pipeline-git.js`, `pipeline-run.js`) run through the runner; a team project's in
  its `p-…` workspace, any other in its owner's (a ticket: whoever first started it, and only they continue it). A step
  cannot reach another team project's files, which are in another container; the private projects of one person share
  that person's workspace, and so can reach each other. A pipeline's commands are given the project's own secrets
  (never model keys) in their environment. The project's folder has to be cloned into the workspace first; no screen
  does it yet (#123 copies an upgraded install's). A report left in `.task/` notes is not read from a workspace, only
  `ticket_report`. A command naming Docker, systemd or sudo is marked on the pipeline screen. There is no runner an
  admin can register and no allowed-address screen yet, so a deploy from a workspace reaches public addresses only;
  Homebot's own deploy needs the host workspace (the guide). Apps were already handed over as files: the app tools
  take a map of names to text, and the manager builds by app id.
- #125: `agents/spend.js`, `agents/prices.js` (list prices read from Anthropic's and OpenAI's pages on 2026-12-24) and
  migration 016 (`usage`, `usage_marks`, `prices` for corrections). A row is one turn and model (Claude, Codex), one
  model step (OpenCode) or one request (a shared key: the model proxy counts, and what the agent says of that provider
  is left out). `source` is unique, and Claude's running totals are held in `usage_marks`, so a replay, resume or fork
  adds nothing twice; where the two cannot be told apart the turn is counted low. Nothing is `exact` yet: no provider
  here says what it charged. `createSpend().totals()` is what budgets (#126) and screens (#127) read. Still to come:
  removing rows after 24 months (#134), long-request prices for whole turns, and fast or regional rates.
- #124: apps' secrets are secrets of kind `app`. `agents/app-secrets.js` moves `secrets.json` into the store (at the
  agent service's start, and whenever the box writes one), checks it comes back the same and removes the plain file;
  the file an app mounts is on memory-backed storage (`agents/secrets-file.js`), mounted with `--mount` so that a
  restart of the machine leaves the app stopped until the service has written it again. `move-back.js` puts the files
  back. Values of shared MCP servers' `env` and `headers` are one secret, `mcp-defaults`, for the organisation and for
  each team; `shared_defaults` keeps their names. Two-step keys are organisation secrets `two-step.<person>`, reserved
  names that nobody lists, sets or removes, so `rotate-key.js` covers them. `SMTP_URL` may be an organisation secret.
  `mcpAdd` gives the CLIs stand-ins and writes the values into their files. `/api/secrets` also says where the person
  may add one and who can use each; the screen is `app/ui/secrets.js`. GitHub access and pipeline secrets were already
  secrets (`GH_TOKEN`, a project's own). **An agent or program that is given a secret can read it and send it to any
  public address, or print it changed so that it is not hidden;** only shared model keys stay out of its reach. Left in
  their own files: the agent programs' sign-ins, MCP and OpenCode provider settings, and old apps' Prefect secrets.
- #126: `agents/budgets.js` and migration 017 (`budgets`); `GET` and `POST /api/budgets`, screens in #127. Budgets are
  by the **day or month** (UTC), in money, tokens or both, for the organisation, a team, a person (all their use, or
  their use in one team) or a project. Every one that applies must have room. Asked at `hub.js` (new chat, message,
  queued message, steer, compact, a turn an agent starts by itself), `helpers.js` (commit messages, apps that ask) and
  the model proxy; a refused schedule waits, a refused board step pauses the run for **Continue**. A turn that is let
  through holds an estimate (the average of the last 100 rows, at least $0.25 and 50,000 tokens) until its use is
  written; the holds are in the service's memory. So a budget can be passed by what the running turns use above their
  estimates. The proxy (shared keys) refuses above 110%, or 100% where `stopRunning` is set, leaving only requests in
  flight; a subscription or own key has no such stop, and Claude and Codex report a turn's use at its end, so
  `stopRunning` cannot cut such a turn short on its own use. `unknown`: `count` (the default) counts work of unknown
  cost in tokens only, so a money-only budget does not see it; `refuse` refuses under a money budget that holds any.
  A warning is sent once a period, and again after the budget is changed. Terminals are not counted or stopped.
- #158: the model proxy passes on only requests it can count (no background ones, no `chat/completions` for Anthropic,
  reads only of the model list), and estimates a reply that does not say its use (the request's length and the output
  asked for). It asks for the shared key again at each request. A request is billed to the team and project the key was
  picked for, and to whoever sent the message. An unlisted model on a shared key is priced at the dearest listed. A
  workspace's own report is capped per kind, and one for an unlisted model counts only against that person's own
  budgets. A project's budget follows its project (migration 025). Only an organisation administrator sets a command
  for a team's MCP servers. Claude leaves out a folder's settings, hooks, MCP servers, skills and `CLAUDE.md` when it
  brings any of the first four, until the folder is trusted (the same list and button as OpenCode).
- #127: `app/ui/costs.js` over `GET /api/usage/report` (`agents/usage-report.js`, JSON or CSV) and `/api/budgets`, which
  now also names each budget and lists what the person may set one for. A member gets their team projects' rows from
  `homebot_team_usage()` (migration 018), without who made them and without the chat unless it is a ticket's; a viewer
  sees their own only. The old Token history stays for the server's administrators, as it also counts terminals.
- #131: `agents/queue.js`, one queue for agents, check runs, app builds and, in the manager, awake workspaces. A chat
  goes before background work, then teams take turns (the one running least, then served longest ago; private work
  counts as its person's). Limits are `server,team,person` in `HOMEBOT_LIMIT_AGENTS`, `_PIPELINES` and `_BUILDS`
  (agents: server is memory ÷ 1.5 GB, at least 4; team ¾ and person ½ of it). The queue is in memory; what waits is kept
  by its chat (`waiting`), ticket step or pipeline run, which asks again under the same id after a restart. A waiting
  message is removed from its chat before it is sent, so a crash then loses it rather than sends it twice. Not gated:
  messages into a running turn, chats in a ticket or draft (a step is let in as it starts), deploys and terminals. A
  build waits inside its request, at most 5 minutes, so a restart ends it. Workspaces: at most
  `HOMEBOT_WORKSPACES_AWAKE` (and `_AWAKE_TEAM` of one team's projects), and `HOMEBOT_WORKSPACE_ROOM_MB` of free memory
  to wake one; idle ones are put to sleep first, and a wait is given up after 2 minutes. Requests a minute per person:
  search 30, history 120, files 600, CSV exports 10, then 429 with `Retry-After`.
- #128: `agents/audit-log.js` (list and export), `access.readsOthers` with migration 020, **Audit log** and **Members’
  chats** in Customize and phone Settings. A chat keeps its project and whose team's that was; a team's lead reads it
  while both still hold, so chats closed before this version are the organisation administrator's only. Each request
  that returns another's words records one `chat.read` (`whose=`, and `via=search` for a result), so opening one chat
  on screen is several rows. The list of other people's chats has no titles and records nothing; in the ordinary lists,
  another's chat that only rank opens is shown without its title or last line. The export records itself; a longer or
  shorter time takes a fresh sign-in; the purge writes an `audit.purge` row. **For #134:** an export of somebody's
  chats must record the same way.
- #123: `agents/host-workspace.js`, `agents/upgrade.js`, migration 019. Which side a Homebot is on is `orgs.host_workspace`,
  said once at the first start: kept where `workspace.json` was already there and at most one person has an account,
  else off (`HOMEBOT_WORKSPACES=on` still forces workspaces). While it is on, invitations, joining and restoring are
  refused. **This changes step 1 to 5 of "Upgrade and way back":** the move is one command, `upgrade.js run`, with the
  agent service stopped, and `upgrade.js back` returns to the host workspace (a version before accounts is still
  `move-back.js` and the backup). It copies with `docker exec` as the server's owner, not through the manager, which
  takes no host folders from anyone. Folders keep their place under the workspace's home (others under `outside/`);
  settings files, git's worktree pointers, Claude's per-folder names and the database's folders follow. `GET /api/busy`
  (the service's key, never by way of Caddy) says what is working. Escape tries: `test/escapes.mjs`, run by the
  `workspaces` and `agents-real` stages. Not tried: a real OpenCode or Codex chat continued after the move (their
  history is copied as it is, with the old folder names inside).
- #132: `agents/backup.js` and `agents/update.js` (`upgrade.js` stays the workspace move), `release.json` (the oldest
  database version a version updates from). A set is encrypted with a key derived (HKDF) from the master key, so there is
  no second key to keep. The database dump and its row counts come from one exported snapshot; files are copied after it,
  and copied again if an app in the dump has gone. A volume's containers are paused while it is copied. Project folders
  in the host workspace are not in a set.
- #134: `agents/data-export.js`, `agents/data-delete.js`, `archive.js`, `forget.js`, migration 021. A deletion waits 7
  days; "delete" when removing a person now schedules one instead of deleting at once. A deleted person's account row
  stays, empty. Finished deletions are kept in a signed ledger outside the database, which a restore replays. Retention
  by age is off until an admin turns it on; "logs" are pipeline step logs. Not reached: the host workspace's files,
  OpenCode's own transcript database, apps still on Prefect.
- #135: `docs/soc2.md` (controls, evidence, gaps; no claim of compliance). The access list is `GET /api/people/access`
  (CSV, permission `people`, recorded), downloaded from **People**. Migration 022 keeps `users.seen`, the last use,
  because sessions are deleted at sign-out.
- #137: `test/company-e2e.mjs` (a company from its first account to a removal, on the stage's addresses, with real
  workspaces and apps and a stand-in model and Prefect), `test/upgrade-e2e.mjs` (a one-person Homebot made by `main`,
  upgraded, compared, turned back with `agents/move-back.js` and compared) and `test/all.sh` (every check, twice). The
  turn back by restoring a backup, above, is checked by the backup tests; the upgrade check covers `move-back.js`.
- #139: the fixes of both audits were read against the code once more. The guide has a new company install, the upgrade
  and its way back, and getting back in; `SECURITY.md` describes the company version. Settled differently from above: a
  separate app domain is optional, and the first upgrade's backup is made by hand.
