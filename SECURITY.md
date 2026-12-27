# Security policy

## Reporting a vulnerability

Report it privately through GitHub: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue for security problems.

Homebot is built for one organisation on a network it trusts. Keep it behind its HTTPS proxy, do not expose it to the internet, and use long random values for every secret in `.env` (see `.env.example`).

## The boundaries

- **Accounts.** Everyone signs in with their own email and password, with optional or required two-step sign-in. Sessions end after 14 days, or 7 without use. Roles (administrator, team admin, member, viewer) and ownership are checked by the service on every request, and the database has row-level rules under them.
- **Workspaces.** Each person, and each team project, runs agents, terminals, commands, builds and pipelines in a container of its own under gVisor, with its own files and network rules. It cannot reach the server, Docker, the database, Homebot's services or other workspaces.
- **Secrets** are encrypted in the database with a master key kept outside it, and are never shown again. Team and organisation model keys stay in the service and do not enter a workspace.
- **Chats** are private to whoever started them until they are shared. Administrators can read members' chats, read only; each time is written to the audit log, and everyone is told so.
- **Apps** each run in a container of their own, with their own network and secrets, and cannot see Homebot's cookie or act on Homebot from their pages.
- **Audit log.** Homebot can add and read its rows but not change them, and each row is chained to the one before, so a change or removal is found by `agents/audit-check.js`. Whoever owns the database can rewrite the whole chain.

## What is not defended

- **One kernel.** All containers share the server's. gVisor puts a second kernel in front of workspaces; apps, and workspaces run with `HOMEBOT_WORKSPACE_RUNTIME=runc`, have no such layer. A kernel or Docker flaw can get a program out. This is **not a safe place to run hostile software**.
- **The server's user.** The workspace manager's user is in the `docker` group, which amounts to root. Whoever controls that user, or the server, has everything, the master key included.
- **The host workspace.** A Homebot upgraded from the one-person version runs agents, terminals and pipelines on the server itself until its owner [moves into a workspace](docs/guide.md#moving-into-a-workspace). Whatever runs there can read and change everything that user can. Nobody else can be invited while it is on.
- **An agent or program given a secret** can read it, send it to any public address, write it to a file, or print it in a changed form that is not recognised and hidden. The same goes for a token in a workspace, an app's secrets in its app, and MCP values shared with a workspace.
- **Administrators** are trusted: they can read members' chats, reset sign-ins and change what everyone's agents load.
- **What agents decide to do.** In **Auto**, commands run without asking; OpenCode has no sandbox or safety check of its own there. Deny rules match the text of a command: they guard against accidents and are not a wall. A folder's own agent settings can run code once you trust the folder.
- **The open internet.** Workspaces and apps can send anything they hold to public addresses. Read what an agent built before you give it a secret that matters.
- **Apps' addresses** share Homebot's host name unless you set `HOMEBOT_APP_DOMAIN` to a domain of their own ([App addresses](docs/guide.md#app-addresses)). Set it if the apps are made by people you would not give your session.
- **Apps made before apps had containers of their own** share one worker and one Prefect: each can read the others' files and secrets. Move or delete them, then remove their secrets from that Prefect.
- **Anyone on my network** (off unless turned on for an app) removes the sign-in for that app, for everyone who can reach the address.
- **Previews.** An HTML file is shown cut off from Homebot, but do not treat that as a way to open a file you distrust.
- **Disk limits** are hard only on XFS with project quotas. Elsewhere they are measured now and then, and an app or workspace can fill the disk faster than that.
- **What is already open.** After access is taken away, an app or Prefect page may keep a connection for up to five minutes, and a program left running in a server terminal stays running.

## Webhooks

An app's webhook is the one address of an app that works without signing in. It is off until you turn it on, and its long random token can only start that app. Treat it like a password.

## Pipelines and logs

A pipeline's commands (build, test and deploy) run in the project's workspace with the project's secrets, or on the server with the host workspace. They run the code of the branch that was merged; only the deploy waits for an OK. Homebot's own keys are not passed to them.

One project can be named on the server (`HOMEBOT_SERVER_PIPELINE`, for Homebot's own) to keep its pipeline on the server after the move into a workspace. Its commands cannot be changed through Homebot while it is named, and only an organisation administrator can run it, in a project private to an administrator. **Whoever can merge to that repository's `main` can run code on the server**: the merged code's tests run there before the OK.

Their logs are cleaned before they are written. Hidden are: the values, of 8 characters or more, in the project's `.env` files (up to three folders deep), its stored secrets and Homebot's own keys; private keys; and AWS, GitHub, Anthropic, OpenAI, Slack, Google and Stripe keys in their known formats. A line over 100,000 characters is left out. **Not** caught: any other secret a command prints, a shorter one, or one that was encoded, split or changed on the way. Do not print secrets in a command.
