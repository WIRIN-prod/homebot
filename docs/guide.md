# Homebot guide

A self-hosted web OS for your home server: browse your files, chat with Claude Code, Codex and OpenCode, run terminals, and have small web apps built and hosted for you, all from one signed-in page on your own network. It is a Next.js app behind Caddy (HTTPS), run with Docker Compose, plus a small agent service on the host.

| Folder | What it is |
|---|---|
| `app/`, `components/`, `lib/` | The web app |
| `agents/` | The host service that runs Claude Code, Codex, OpenCode and the Apps |
| `prefect/` | The Prefect stack that runs the Board's flow, and apps not moved yet |
| `android/` | The Android app (build it yourself, see [`android/README.md`](../android/README.md)) |
| `tmuxlab/` | The terminal server Homebot's terminals run on |

**Install and upgrade:** [Install](#install) · [Upgrade a one-person Homebot](#upgrade-a-one-person-homebot) · [Getting back in when locked out](#getting-back-in-when-locked-out) · [HTTPS setup](#https-setup) · [Backups and updates](#backups-and-updates)

**User guide:** [Your account](#your-account) · [Look and motion](#look-and-motion) · [Getting around](#getting-around) · [Needs you and Finished](#needs-you-and-finished) · [Files](#files) · [Chats](#chats) · [OpenCode: your own key or model](#opencode-your-own-key-or-model) · [Terminal](#terminal) · [Apps](#apps) · [Board](#board) · [Pipelines](#pipelines) · [Android](#android) · [Supported previews](#supported-previews)

**Admin guide:** [Admin](#admin) · [Workspaces](#workspaces) · [Export, deletion and retention](#export-deletion-and-retention) · [Waiting in line](#waiting-in-line) · [Health, metrics and alerts](#health-metrics-and-alerts) · [Tracing](#tracing) · [Security notes](#security-notes)

## Install

A new company install, from an empty Linux server to the first people. Every command is run on the server, as the user Homebot will run as.

### Server

- Linux with systemd, Docker Engine with Compose v2 (your user in the `docker` group), Node.js 20.9 or newer at `/usr/bin/node`, `git`, `curl`, `openssl`, tmux 3.2 or newer, and a C/C++ toolchain with Python (`build-essential python3` on Debian and Ubuntu) for the terminal server.
- **Size:** Homebot itself needs about 1 GB of memory. Add about 1.5 GB for each agent that runs at the same time (more wait in line) and 10 GB of disk for each person's workspace. 8 cores and 16 GB suit a handful of people; [the benchmark](benchmark.md) ran 200 people's pages with stand-in agents on 16 cores and 23 GB, and met every target there.
- A name for the server, `homebot.local` below, that your network's DNS (or each device's hosts file) points at it. See [HTTPS setup](#https-setup).
- **gVisor**, which keeps each person's workspace apart from the server. On Debian and Ubuntu, from [gVisor's apt repository](https://gvisor.dev/docs/user_guide/install/):

  ```sh
  sudo apt-get update && sudo apt-get install -y apt-transport-https ca-certificates curl gnupg
  curl -fsSL https://gvisor.dev/archive.key | sudo gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" | sudo tee /etc/apt/sources.list.d/gvisor.list > /dev/null
  sudo apt-get update && sudo apt-get install -y runsc
  ```

  The package adds `runsc` to Docker's runtimes and reloads Docker by itself. Installed some other way, run `sudo runsc install && sudo systemctl reload docker`. **Reload Docker, never restart it:** without live restore a restart stops every container on the server. It works when `docker info | grep -i runtimes` lists `runsc` and `docker run --rm --runtime=runsc hello-world` prints its greeting. See [Workspaces](#workspaces).

### 1. Get Homebot and set its secrets

The service files expect the checkout at `~/homebot-library`.

```sh
git clone https://github.com/WIRIN-prod/homebot.git ~/homebot-library
cd ~/homebot-library
cp .env.example .env && chmod 600 .env
for key in DOCS_PASSWORD AUTH_SECRET AGENTS_KEY DB_PASSWORD; do sed -i "s|^$key=.*|$key=$(openssl rand -hex 32)|" .env; done
sed -i "s|^HOMEBOT_SITES=.*|HOMEBOT_SITES=https://homebot.local:18443|" .env
echo "DOCS_DIR=$HOME" >> .env
node --env-file=.env scripts/app-sites.mjs >> .env
```

`HOMEBOT_SITES` lists every address you will open Homebot by, comma separated (name, LAN address, Tailscale address). After changing it, run the last line again, after removing the old `HOMEBOT_APP_SITES` line.

### 2. The terminal server

```sh
cd ~/homebot-library/tmuxlab
npm ci
HOST=127.0.0.1 scripts/install-service.sh
sleep 2
key=$(curl -s -X POST http://127.0.0.1:7681/api/devices -H "Authorization: Bearer $(cat ~/.config/tmuxlab/token)" -H 'content-type: application/json' -d '{"name":"Homebot"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
sed -i "s|^TMUXLAB_KEY=.*|TMUXLAB_KEY=$key|" ../.env
```

### 3. Start Homebot

```sh
cd ~/homebot-library
docker compose up -d --build
(cd agents && npm ci)
mkdir -p ~/.config/homebot
( umask 077
  { grep -E '^(AGENTS_KEY|HOMEBOT_SITES)=' .env
    echo "DATABASE_URL=postgres://homebot:$(sed -n 's/^DB_PASSWORD=//p' .env)@127.0.0.1:15433/homebot"
    echo "ASK_BIND=172.27.0.1"
    echo "ASK_KEY=$(openssl rand -hex 32)"
    echo "PREFECT_API_AUTH_STRING=homebot:$(openssl rand -hex 24)"
  } > ~/.config/homebot/agents.env )
mkdir -p ~/.config/homebot/apps
docker compose --env-file ~/.config/homebot/agents.env -f prefect/docker-compose.yml up -d
mkdir -p ~/.config/systemd/user
cp agents/homebot-agents.service agents/homebot-workspaces.service agents/homebot-backup.service agents/homebot-backup.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now homebot-workspaces homebot-agents homebot-backup.timer
loginctl enable-linger "$USER" || sudo loginctl enable-linger "$USER"
```

`homebot-workspaces` is the one part of Homebot that talks to Docker. Prefect runs the [Board](#board) and [pipelines](#pipelines); `ASK_BIND`, its network’s gateway, is where they and [apps](#apps) report.

### 4. The first administrator

Open **https://homebot.local:18443** (your browser asks you to trust Homebot's certificate, see [HTTPS setup](#https-setup)). Enter the `DOCS_PASSWORD` value from `.env`, then your name, email and a password of at least 12 characters. That account is the organisation's administrator, and from then on `DOCS_PASSWORD` signs nothing in. Set up [two-step sign-in](#two-step-sign-in) now.

### 5. Mail

Invitations and password resets are mailed when `.env` has these, after `systemctl --user restart homebot-agents`. Without them an administrator copies each link.

```
SMTP_URL=smtps://user:password@smtp.example.com:465
SMTP_FROM=Homebot <homebot@example.com>
```

### 6. Agent accounts

People need an account for the agents before their chats answer. Any of:

- an API key for everyone: **Settings** → **Secrets**, a secret called `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` for the organisation or a team;
- each person's own Claude or Codex sign-in, under **Settings** → **Account** → **Agent accounts** (an administrator allows it first);
- [OpenCode](#opencode-your-own-key-or-model) with your own provider or a local model.

See [Workspaces](#workspaces). Set a [budget](#budgets-and-costs) before inviting people who share a key.

### 7. Backups and the master key

```sh
cd ~/homebot-library
node --env-file="$HOME/.config/homebot/agents.env" agents/backup.js
cat ~/.config/homebot/master.key
```

**Keep a copy of `master.key` somewhere that is not this server** (a password manager). Stored secrets and every backup are encrypted with it: without it both are lost. Sets are in `~/.config/homebot/backups`; copy them off the server too, or point `HOMEBOT_BACKUP_DIR` at a mounted folder. See [Backups and updates](#backups-and-updates).

Then invite people under **Settings** → **People**, and check **Settings** → **Status**.

## Upgrade a one-person Homebot

For a Homebot that one person used with the shared passphrase or one account. Nothing is moved into a workspace until you ask (step 8), so your chats, terminals and pipelines work on the server as before. Do it over SSH, not from a Homebot chat, when no chat, ticket or pipeline is running.

1. **Keep the old version and its data**, outside the checkout:

   ```sh
   cd ~/homebot-library
   git rev-parse HEAD > ~/homebot-before.commit
   docker exec homebot-db pg_dump -U homebot homebot | gzip > ~/homebot-before.sql.gz
   tar -czf ~/homebot-before.tar.gz --exclude=.config/homebot/backups --exclude=.config/homebot/webapps/*/node_modules -C ~ .config/homebot homebot-library/.env
   chmod 600 ~/homebot-before.*
   ```

   If you never set up the database, there is nothing to dump: skip that line and do steps 3 and 4 of [Install](#install) for `DB_PASSWORD`, `AGENTS_KEY` and `DATABASE_URL`.
2. **Get the new version:** `git pull --ff-only && (cd agents && npm ci) && (cd tmuxlab && npm ci)`.
3. **Settings:** `.env` needs `AGENTS_KEY` and `DB_PASSWORD`, `agents.env` needs `AGENTS_KEY` and `DATABASE_URL`. If you use apps or the board, give `ASK_KEY` a new value, and if you use Prefect, see [Apps](#apps) for `PREFECT_API_AUTH_STRING`.
4. **gVisor:** install it as under [Server](#server).
5. **Services:**

   ```sh
   cp agents/homebot-agents.service agents/homebot-workspaces.service agents/homebot-backup.service agents/homebot-backup.timer ~/.config/systemd/user/
   systemctl --user daemon-reload
   docker compose up -d --build && docker compose up -d --force-recreate caddy
   systemctl --user restart tmuxlab
   systemctl --user enable homebot-workspaces homebot-backup.timer
   systemctl --user restart homebot-workspaces homebot-agents
   systemctl --user start homebot-backup.timer
   ```

   Restarting tmuxlab keeps your tmux sessions.
6. **Sign in.** If you used the passphrase, it now only makes your account: enter it once, then your email and a new password.
7. **Back up** and copy the master key, as in [step 7](#7-backups-and-the-master-key). Rebuild the [Android app](#android) if you use it, and check **Settings** → **Status**. Later updates are one command: see [Backups and updates](#backups-and-updates).
8. **Before inviting anyone**, [move into a workspace](#moving-into-a-workspace).

### The way back

If you moved into a workspace, run `agents/upgrade.js back` first ([how](#moving-into-a-workspace)). Then this returns to the old version and the data of step 1. What was done since is lost.

```sh
cd ~/homebot-library
systemctl --user stop homebot-agents homebot-workspaces homebot-backup.timer
git checkout "$(cat ~/homebot-before.commit)"
docker compose up -d db
docker exec homebot-db psql -U homebot -d postgres -c 'drop database homebot with (force)' -c 'create database homebot'
gunzip -c ~/homebot-before.sql.gz | docker exec -i homebot-db psql -q -U homebot -d homebot
tar -xzf ~/homebot-before.tar.gz -C ~
(cd agents && npm ci) && (cd tmuxlab && npm ci)
docker compose up -d --build && docker compose up -d --force-recreate caddy
systemctl --user restart tmuxlab
systemctl --user start homebot-workspaces homebot-agents
```

## Getting back in when locked out

- **You know your email and mail works:** **Forgot your password?** on the sign-in page.
- **Another administrator can sign in:** they open **Settings** → **People** and use **Reset link**, or **Reset two-step** if your phone is lost.
- **Nobody can:** on the server, this prints a new password for an administrator, turns their two-step sign-in off and ends their sessions. Run it with the database up:

  ```sh
  cd ~/homebot-library
  node --env-file="$HOME/.config/homebot/agents.env" agents/admin-password.js you@example.com
  ```

- **Too many wrong tries** stop sign-in from that address or account for 15 minutes. The command above clears that too.
- **The sign-in page shows an error:** the agent service or database is down. `systemctl --user status homebot-agents`, `journalctl --user -u homebot-agents -n 50`, `docker compose ps`.

## HTTPS setup

Point `homebot.local` to the server's LAN IP in router DNS, or add an equivalent hosts-file entry on each client. To export Caddy's local CA certificate:

```sh
docker compose exec caddy cat /data/caddy/pki/authorities/local/root.crt > homebot-root.crt
```

Install `homebot-root.crt` in the trusted root certificate store on each browser device. Keep the private CA key in Caddy's data volume private; only distribute the root certificate.

The Compose stack listens on port `18443` for HTTPS.

Useful commands:

```sh
docker compose logs -f reader  # follow app logs
docker compose restart reader # restart the app
docker compose down            # stop the stack; named Caddy data is retained
```

To serve a different folder, change `DOCS_DIR` in `.env` and run `docker compose up -d` again.

## Backups and updates

**Back up:** `agents/backup.js` makes one dated set while Homebot runs: the database, `~/.config/homebot` (app data and settings), `.env`, uploads, the agents' own folders (not Codex's program releases in `.codex/packages`; its installer brings them back), every workspace's volume and Prefect's data. Each part is encrypted and has a checksum.

```bash
node --env-file="$HOME/.config/homebot/agents.env" agents/backup.js                  # make a set
node --env-file="$HOME/.config/homebot/agents.env" agents/backup.js verify <set>     # check that it opens
```

- **Keep the master key apart.** The set is encrypted with a key made from `~/.config/homebot/master.key` (made by the first backup if there is none) and does not contain it. Without a copy of that key the set cannot be opened. After `rotate-key.js`, older sets need the old key: `HOMEBOT_MASTER_KEY_FILE=<the .old file>`, with the current key file still beside it, since the list of deletions made since is checked with it. A restore stops, naming the key it needs, if a line of that list cannot be checked.
- **Where and how many:** `HOMEBOT_BACKUP_DIR` in `agents.env` names a folder you mounted (default `~/.config/homebot/backups`; a named folder that is not there is an error, not made). `HOMEBOT_BACKUP_KEEP` sets are kept (14).
- **Daily:** copy `agents/homebot-backup.service` and `.timer` to `~/.config/systemd/user/`, then `systemctl --user daemon-reload && systemctl --user enable --now homebot-backup.timer`. Administrators are told when a backup fails or is more than a day old.
- **While it runs:** each workspace is paused while its own files are copied (Prefect too), so they are as of one moment; whatever runs in it waits.
- **Not in a set:** project folders on the server itself (the host workspace's), which are your own repositories; `node_modules`; pipeline checkouts; Caddy's certificates.

**Restore** into an empty Homebot: a new install with its database running, the agent service stopped, and the master key in place. It refuses anything that has accounts, chats, apps, uploads or workspaces. It works from a private copy of the set, so Homebot's folder needs that much room for the time being. Everyone signs in again afterwards, and unused invitations and reset links are gone.

```bash
docker compose up -d db
node --env-file="$HOME/.config/homebot/agents.env" agents/backup.js restore <set>
```

Every part is checked before anything is written, and the database's row counts are compared afterwards. The new install's `.env` and `agents.env` stay; the backed-up ones are put beside them as `*.from-backup`. Chats and projects name folders under the old home folder, so use the same user name.

**Time and size**, measured on 2026-12-24 on a 16-core server with its SSD: 1,000,000 messages in 5,000 chats (a 503 MB database) and 1 GB of files that do not compress gave a 1.03 GB set. Backup took 8 s, the check 2 s, restore 36 s. Workspaces add about their size on disk, uncompressed.

**Update** (over SSH, not from a Homebot chat, as it stops the agent service):

```bash
node --env-file="$HOME/.config/homebot/agents.env" agents/update.js            # to origin/main; or name a tag
node --env-file="$HOME/.config/homebot/agents.env" agents/update.js back       # undo the last update, data included; everyone signs in again
```

It checks that Homebot is healthy, waits for working chats as a deploy does (`--now` does not), stops the services, backs up, updates, migrates, starts and checks again. If any step after the backup fails it goes back to the old version and data by itself. `back` loses what was done since. A version that cannot be reached in one step says which to install first. Restarting Prefect after a change to its compose file is still yours to do.

**App flows' secrets:** from this version each app's own Prefect encrypts them with a key kept outside the app's data, and moves what it already holds the first time the app starts. An older version cannot read them afterwards: if you go back by hand, delete the app's `data/.homebot/prefect` and `data/.homebot/seeded.json` so the typed secrets are stored again (values the app renewed itself, and its flow history, are lost). Reload Caddy too, for the shorter limit on open connections.

## Your account

### Two-step sign-in

**Settings** → **Account**, press **Set it up**, scan the QR code with an authenticator app, type the code it shows, and save the ten recovery codes. From then on signing in asks for a code after the password; each recovery code works once instead. Turning it off or making new codes takes your password and a code. An administrator can **Require it for everyone** (people without it must set it up before they can do anything else) and, under **People**, **Reset two-step** for someone who lost their phone. Setting it up, requiring it, resetting it, inviting an administrator and making a reset link need a sign-in from the last 15 minutes. If the only administrator loses both phone and codes, the server command above turns theirs off too.

### Password and sessions

the same **Account** screen changes your name and password (which signs out your other sessions) and lists where you are signed in, with **End** for one and **End all others**.

## Look and motion

Homebot has two looks: **VS Code** (the default) and **Graphite**, with neutral greys, near-black or near-white main buttons and colour kept mostly for state. Each comes in light and dark, which you still switch on its own. The layout is the same in both.

- **Choose it:** **Settings** → **Appearance** → **Look**. Each device keeps its own choice.
- The look covers the terminal (light in Graphite light), code, diagrams, the live view and the phone browser's bar.
- **Motion** is the same in both looks. If your device asks for reduced motion, nothing moves.

## Getting around

On a computer the rail on the far left has **Home**, **Chats**, **Files**, **Apps**, **Board**, **Connectors** and **Settings**. Each opens its page together with its list beside it, and the marked button is always the page you are on. **Chats** opens the chat or terminal you had open last, or a new chat; [Past chats](#chats) are at the bottom of its list. **Ctrl+B** hides the rail and the list. A phone has the same pages behind five tabs.

- **Every page has an address**, so a link, a reload, **Back** and **Forward** return to it, and the same link opens on a computer and a phone. `?app=_tasks` is the Board (with `view=workflows`, `pipelines`, `settings` or `new`, and `bproject=` for one project), `?set=` a [Settings](#settings) or [Connectors](#connectors-mcp-servers-skills-plugins) screen, `?path=` files and `?s=` a chat. Old links to History still work.
- **Your place is kept** in this browser tab: where the Board, a list, a folder or an app was scrolled to, and the filters.
- **The browser's tab** is named after the page, with the number of agents waiting for you in front.
- **Unsaved text** is never dropped without asking, whichever way you leave.
- **If a screen breaks**, the rail and the list stay, and **Try again** reads it again.

## Needs you and Finished

Home shows the same list on a computer and a phone:

- **Needs you:** chats, tickets and terminals waiting for you, with their answer buttons. A failed ticket stays here while its card is in **Needs you** on the board; one you stopped yourself does not.
- **Finished:** chats and tickets that finished in the last day, newest first, **bold until you open them**. Which ones you have opened is kept per device. Settled, snoozed and queued chats are left out, and a restart of the agent service forgets which chats finished.
- **Running:** what is at work now.

Home also shows **Recent chats**; the phone shows **Idle**. The state is a shape as well as a colour: an open ring is running, a diamond is asking, a tick is finished, a cross is failed.

## Files

- Browse folders on demand and search names across the mounted library.
- Read Markdown with tables, task lists, local images, links, syntax-highlighted code blocks, and Mermaid diagrams.
- Read common source and configuration files with syntax highlighting; preview images, PDFs, HTML, CSV/TSV, audio, and video in their native viewers.
- Browse other file types and download them even when the browser cannot render them natively.
- Copy or download files, switch between dark (the default) and light in either [look](#look-and-motion), and revisit recently opened files.
- Sign in with your own account before anything can be read.
- The file browser only reads: it cannot write or delete. The terminal can. In [workspaces](#workspaces) it shows your workspace’s home; with the host workspace, the folder `DOCS_DIR` names on the server (`/` shows the whole server, keys and `.env` files that your user can read included).
- Paths are checked against the library root, and links through symlinks outside that root are rejected.

## Chats

Talk to Claude Code, Codex and [OpenCode](#opencode-your-own-key-or-model) as chats beside your files: live replies, questions and stop. Claude and OpenCode have Allow/Deny buttons; Codex never asks: it edits in its folder inside its own sandbox, or only reads in **Read only / plan**, and its replies arrive whole. In a chat's message box you can move to another agent: that starts a new chat with the recent conversation in it. When a ticket step's Claude usage runs out, Codex carries on in the same folder; when Codex's runs out too, the ticket asks you whether OpenCode may. If the next agent cannot start, the step waits for the reset. Homebot stores no conversations itself. None of the three has to be set up for the others to work.

- **Projects** are folders. Make one from the folder you are browsing, or with **New project** and the folder browser. Opening a project shows its files.
- **A project in git** shows, on its row on Home (on a phone, at the top of the project's page), its branch, its main branch, how many commits it is ahead of and behind the main branch (and, named apart, its own remote copy), what is not committed, and its open pull requests on GitHub as links (up to 20, drafts marked). The pull requests are read when the project is shown and when you come back to the page. If GitHub cannot be asked (such as `gh` not signed in), it says they could not be read. A folder without git shows nothing extra.
- **Sessions** (Claude, Codex, OpenCode or terminal) are opened in a project or a folder and stay until you close them. A chat's agent keeps running meanwhile.
- **Past chats**, the folding section at the bottom of the chat list (on a phone, at the bottom of **Chats**), holds past conversations from all agents. Find one by its title or by what was said, read it, and reopen it as a session. It stays open or folded as you left it on that device, and opens by itself while a past chat is on show. The search palette has **Past chats** too.
- **On a phone** the tabs at the bottom are **Home**, **Chats**, **Board**, **Apps** and **More** (swipe to move between them); the app opens on **Chats**, which lists the chats at work or waiting above your projects. **More** has Files, Scheduled, Search and the settings. **Home** shows what is left of your plans, then the [Needs you, Finished and Running](#needs-you-and-finished) list, **Idle** and **Scheduled**. Tap a row to open it. A project's page has a box at the bottom that starts a chat in its folder: pick the agent from the list, then its model, effort and permissions, before you send. The same list has **Terminal**, which opens one in the project's folder straight away.
- **Composer:** model, effort and permissions (Auto is for Claude, which checks what it runs, and OpenCode, which [does not](#opencode-your-own-key-or-model); Codex has no Auto), `/` commands, `@` files, attachments, and messages queued while a reply runs. A changed setting applies from the next message; a permission mode also reaches the reply under way (Codex is stopped when it is tightened).
- **Unsent text stays:** what you type in a chat's message box (the side chat and the Board's chats too) is kept for that chat when you go to another page or reload, until you send it or close the chat. It is kept in this browser only.
- **Chat menu:** context and compact, MCP servers, changes in the folder (git), fork, side chat, and **Restart**, which reloads skills, plugins, MCP servers and settings.
- **Usage limits:** a small card shows what is left of your plan's 5-hour and weekly limits. A chat stopped by a limit carries on by itself a minute after it resets (it is told to continue, not to start over); you can continue at once or call it off. Either way one notification says when the usage is back. OpenCode has no plan, so no limit card.
- **On a message:** copy, edit and resend (in a fork, the original is kept), and for Claude restore the files to before it. Restoring covers Claude's editing tools only, not what a command changed.
- **Uploads** are written to `~/homebot-uploads` (`AGENTS_UPLOADS` to change), 20 MB a file. Nothing removes them; delete them when you no longer need them.
- Projects and open sessions are kept in `~/.config/homebot/workspace.json`. On first start, tmuxlab's projects are copied there.

A small service on the host (`agents/`) runs the agents, each in its owner’s [workspace](#workspaces). With the [host workspace](#the-host-workspace) they run on the server itself, with the sign-ins `claude` and `codex` already have there.

[Install](#install) sets the service up.

- Git details, diffs and `!commands` work in the folders of your projects, chats and tickets. The agent service also accepts the top folder of the library itself: `DOCS_DIR`, which it reads from the repository's `.env`.
- Sign-in needs this service and its database. Besides `agents.env`, it reads `AUTH_SECRET` and `DOCS_PASSWORD` from the repository's `.env`.
- Restarting the service stops replies in progress. Conversations can be continued.
- Close a conversation in the terminal before continuing it in a chat.
- **Database:** accounts live in Postgres. The service updates the tables itself at start, and connects as its own user, `homebot_app`, which it makes. With `DATABASE_URL` set, new and changed chats are copied into Postgres a few minutes after they go quiet, so they open without re-reading their files. A chat whose file Claude later deletes stays in Past chats, read-only. The copy holds everything said in your chats, secrets included; it listens on this machine only and is not backed up. Without it, or when it is down, chats are read from the agents' files, and nothing to do with accounts works.
- Claude: SDK use with a Claude plan signed in on your own machine is billed as Anthropic's help pages describe, and that can change. Do not offer your plan to other people; anyone else running this should use their own sign-in or API key, within Anthropic's terms.

### Scheduled messages

**Schedule a message** (under **Scheduled**, and in a project’s menu) sends a message at a time you choose, to the project's latest chat or a new one. **Repeat** is **Once**, **Every day**, **Weekdays** or **Every week**. Weekday and weekly messages keep their time of day when the clocks change, and a weekday message never goes out on a weekend: it waits for Monday.

**Check command (optional)** saves usage when there is nothing to do. Just before sending, it runs in the project's folder; only if it succeeds (exit code 0) is the message sent. If it fails, or takes more than 60 seconds, that run is skipped and the list says **Skipped**, when and why. Its output is not shown. It runs unattended with your rights and without Homebot's own keys, so only someone who may use terminals can set one.

The list under **Scheduled** shows what is waiting; its **✕** cancels one.

### Worktrees

A ticket, and a chat started with **Own branch**, each work in a git worktree: a folder of its own beside the project (`<project>-worktrees/`), on a `homebot/…` branch.

**Set up a new one:** a fresh worktree has no local settings and no installed dependencies. In the project's **Edit project** form:

- **Files to copy:** one path per line, from the project's folder, such as `.env`. Only files git ignores are copied, never over a file the branch already has. Links are not followed or copied, and 1 GB is the limit.
- **Setup command:** such as `npm ci`, run once in the new folder, before any work there. It has 15 minutes, your rights and none of Homebot's own keys.

Both are empty unless you fill them in, and are kept by Homebot, never read from the repository. **Copied files may hold secrets, and every agent working in the new folder can read them** (and so can whoever may open that folder). Copy only what the work needs.

If setting up fails, a ticket stops with the end of the output in the step's report, and **Continue** tries again; for a chat, the half-made folder and its branch are removed (unless the command changed tracked files). Links inside a copied folder are skipped, so a copied `node_modules` does not work: install with the setup command instead.

**Remove one:** a project's **⋯** menu → **Worktrees** (on a phone, open the project first) lists each one, its size, and either **Remove** or why it stays. Removing deletes the folder and keeps the branch. It is refused while:

- anything is uncommitted or untracked, or a commit is neither pushed nor in the main branch;
- a project, chat, terminal or running ticket uses it, or its ticket is not finished, or its pull request is still open;
- Homebot cannot check one of these.

**Ignored files** (a copied `.env`, local data, `node_modules/`) are deleted for good with the folder, so they are listed before you confirm. Nothing is removed by itself. A program started outside tmux and running in the folder is not noticed.

### Subagents and the session panel

A subagent appears as a card with its type, task, tool count, time and current activity; open it to see its instructions, steps and answer, or stop it while it runs. The panel button in a chat's header shows tasks, the plan, uncommitted changes and context use beside the chat (a sheet on a phone).

### Settings

On a computer the gear at the bottom of the left rail lists the settings screens beside the page, in the groups **Agents**, **You**, **Admin** and **This server** (with **Lock** at the end), and opens the first one. On a phone it is the **More** tab. Every screen has an address (`?set=providers`, `?set=appearance` and so on) that works by link, reload and Back.

### Connectors: MCP servers, skills, plugins

On a computer the **Connectors** button (the plug above the gear) lists **MCP servers**, **Skills** and **Plugins** beside the page. On a phone it is the **Connectors** row in **Settings**, with the three as a switch at the top. Their addresses are `?set=connectors`, `?set=skills` and `?set=plugins`; `/mcp` and `/plugin` in a chat, and the command palette, open them.

The page lists and changes what the agents can use. It runs `claude mcp`, `claude plugin` and `codex mcp`, so the app and a terminal share one set of settings. MCP servers and skills have a search box (name, address or command, description) and a filter by agent; plugins, which are Claude's only, have the search box. Variable values, header values and address paths are never sent to the browser. Open chats restart on the same conversation at their next message when MCP or plugin settings have changed (not while a background task runs). Note that `claude mcp add` without `-s user` applies only to the folder you run it in. Adding a server or installing a plugin runs code on this machine, with your rights. Claude's browser sign-ins (OAuth) are still done in a terminal.

Each server says **Connected**, **Failed** (with the reason), **Sign-in needed** or **Not checked**. They are checked once, in the background, when the page is first opened in a browser session, and again with **Check connections**; there is no timer, because a check starts the servers' commands. Claude servers that belong to one folder are checked only by the button. Codex has no check, and its rows say so.

**Add server** opens a form at the top. OpenCode's servers are on the same **MCP servers** list: **Edit** and **Sign in** open under the server's row, and it can be switched off there. Everything else of OpenCode's is under its [own settings](#opencode-your-own-key-or-model).

**Memory and rules** (a project's ⋯ menu, the chat panel, or **Show memory** in the command palette) shows what the agents read for that project, and lets you edit it: your `~/.claude/CLAUDE.md` and `~/.claude/rules/*.md`, the project's `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/*.md` and `AGENTS.md` (Claude Code reads it too), your `~/.codex/AGENTS.md`, your `~/.config/opencode/AGENTS.md`, and Claude's auto memory for the project. **+** starts a new rule file or memory. Files are written only by name from that list, never through a symlink, and their text never goes into the browser's storage. Running chats keep what they read when they started.

## OpenCode: your own key or model

OpenCode is the third agent, for an API key of your own, a company gateway or a local model. It needs no Claude or Codex sign-in, and no terminal once the agent service runs.

**OpenCode has no sandbox and no safety check of its own.** In **Auto** it runs every command without asking, with everything its workspace can reach (with the [host workspace](#the-host-workspace), your full user rights on this server), except what your OpenCode settings deny. Nothing else looks at the commands. The first time you choose Auto for OpenCode, Homebot asks you to confirm it with **Use Auto**.

**Set it up:** **Settings** → **OpenCode providers** → **Set up OpenCode**. Homebot already has OpenCode's official client package, `@opencode/client`, but that package only talks to a running OpenCode server. The download is that server: the pinned version, about 270 MB, once, checked against a known hash. It is kept in `~/.local/share/homebot/opencode` on this server, and Homebot starts, restarts and stops it by itself. Its server listens on `127.0.0.1` only, behind a password made at each start. OpenCode's free models are switched off, so a chat cannot end up on an outside service nobody chose. If the page does not show the providers by itself after the download, press **Show providers**.

**Add a known provider:** **Add provider** → **Known provider**, pick it from the search, type the **Key** (and whatever else it asks for), press **Test**, then **Save**.

**Add your own address** (a gateway, or a local model with an OpenAI-compatible or Anthropic-compatible API): **Add provider** → **Own address**. Give a **Name**, choose **OpenAI-compatible** or **Anthropic-compatible**, fill **API address** (such as `http://127.0.0.1:11434/v1`), **Key** if it needs one, **Extra headers (optional)** and **Models**: one id per line, or `id = Shown name`, or press **Read from the address**. Then **Test** and **Save**. **Test** says whether the address, the key or the model is wrong; it sends one short request, which can cost a very small amount.

**Sign in with an account** instead of a key, where OpenCode supports it: pick the provider, choose **Sign in** (shown beside **API key** when both work), press **Sign in** and open the sign-in page it gives you. If you use Homebot from another computer than the server, the page you end on will not load: copy its whole address into **Address the browser ended on** and press **Finish**. A provider with several accounts lists them; **Use** switches between them.

Then pick **Default model** on the same page, and choose **OpenCode** wherever you choose an agent. A provider's pencil edits it and its bin removes it, with its keys and sign-ins.

### Where keys and settings are kept

| What | Where |
|---|---|
| Keys and account sign-ins | OpenCode's own store, under `~/.local/share/opencode`. Homebot never sends a saved key back to the browser. |
| Settings for all projects | `~/.config/opencode/opencode.jsonc` (or `.json`), with agents, commands, skills and `AGENTS.md` beside it |
| Settings for one project | `opencode.jsonc` in the project or its `.opencode/` folder, which may be committed with the project. See [trusting a folder](#trusting-a-folder) |
| The previous version of a file saved in the editor | `~/.local/share/homebot/opencode-config-backups` |

OpenCode in a terminal on this server, run as the same user, uses the same files, keys and sign-ins. A key is readable by that user only, and so by anything that runs commands as that user, an agent included.

### Settings and the config editor

**Settings** → **OpenCode settings**. Choose **All projects** or one project, then:

- **Forms:** default and small model, permissions, agents, commands, skills, skill folders, instructions and plugins. MCP servers are on the **Connectors** page. Forms keep settings they do not know about.
- **Config file:** the whole file, for every other setting. **All settings** lists them; choosing one adds it to the text or jumps to it. It checks as you type and will not **Save** a file with a mistake. Saved keys show as dots and are kept. **Undo last save** puts the previous file back.

Open chats pick up changes at your next message. Where one may need more, the editor offers **Restart OpenCode**.

**Deny a command:** **Permissions** → **Add rule**, **Action** `shell`, **What it applies to** such as `git push *`, **Effect** **Deny**, **Save**. The last matching rule wins, so keep general rules above it. A deny holds in every permission mode, Auto included. A rule matches the text of a command, so it guards against accidents, not against a model that writes the same thing another way.

### Chats

Live replies, tool steps, file changes, **Allow**, **Deny** and **Allow for session** (for that chat only), questions, stop, images, model and effort, compact, fork, side chat, history, resuming after a restart, and Homebot's own tools. The permission modes are **Ask before acting**, **Allow edits**, **Read only / plan** and **Auto (no safety check)**. A command for the shared terminal is refused if it holds control characters, and `sudo`, `su` and `doas` are asked about in every mode. OpenCode's own shell refuses them in **Auto**, by patterns that a determined command can be written around. OpenCode's search leaves `.env` files out of what it finds. In Claude chats, your Bash deny rules and a board step's blocked Bash commands cover the shared terminal too. Testing an app is refused in a read-only chat, and a test never gets the app's real secrets or its devices. The `/` menu loads nothing from the folder that could run: its project commands and skills are listed from their files.

Not in OpenCode chats: restoring files to before a message (Claude only), a plan limit bar, and **Restart** or **Reload** in the chat menu (OpenCode reads changed settings by itself). Deny rules apply to OpenCode's shell and to Homebot's terminal tool.

### Without Claude

On a server where Claude is not set up, these use OpenCode: the chat beside the New ticket form, the chat beside the workflow editor, suggested commit messages, and the short AI answers apps ask for (your small model where one is set, else the default). Board workflows start with Claude steps: open the workflow under **Workflows**, press **Switch all to OpenCode**, then **Save workflow**.

### Trusting a folder

A folder's own OpenCode files can run code (plugins, MCP servers, command shells) and can send a provider's saved key to another address. So when a project, or a folder above it, has more than permission rules in them, OpenCode is off there until you read them and press **Trust this folder** under **Settings** → **OpenCode settings** with that project chosen. The trust is for the folder and its linked worktrees, and is kept in `~/.config/homebot/opencode-trusted.json`; remove a line there to take it back. It is not asked again when the files change, so look at what you pull.

Whether trusted or not, a project's settings only add **ask** and **deny** rules: its **allow** rules are ignored. Outside **Auto**, a command (`/name`) is asked about before it runs, because its template can run shell commands, and it is not run in **Read only**.

### Moving to a newer OpenCode

The version is fixed, and Homebot relies on parts of OpenCode's API that it marks experimental. To move:

1. In `agents/opencode-server.js`, set `VERSION` and every entry of `HASHES` (`npm view @opencode/cli-<name>@<version> dist.integrity`).
2. In `agents/`, `npm install @opencode/client@<the same version> --save-exact`.
3. Replace `agents/opencode-config.schema.json` with that version's schema, from <https://opencode.ai/config.json>. That address serves the newest one, so check it matches.
4. Download it into a throwaway folder and run the tests against the real program. Do not deploy unless they pass:

```sh
cd agents
export OPENCODE_DIR=$(mktemp -d)
node -e "import('./opencode-server.js').then((m) => m.createOpencode({ dir: process.env.OPENCODE_DIR, home: process.env.OPENCODE_DIR }).install())"
node --test test/opencode*-real.test.js
```

## Terminal

Homebot also runs terminals on the server, through a tmuxlab server (`tmuxlab/` in this repository) on the same machine:

- tmux sessions appear under their projects: start, rename, move and close them. They keep running when the page is closed.
- **Terminal** on any folder, and a file beside a terminal on screens 1000px and wider. Drag the divider or focus it and use the arrow keys.
- Drag to select and copy, right-click to paste, wheel or swipe to scroll history. Inside a terminal, Ctrl+K belongs to the shell; Ctrl+Shift+K searches.
- A session with an agent in it says who is working, done or needs you. A question shows above the terminal, with **Go** when it is in another window.
- Notices when an agent needs you or finishes, when a used-up limit is back, when a ticket is done, when an app run fails and when an app has something to tell you. The bell turns them all off; Settings (on a phone, Settings → Notifications) also has a switch for each kind: **Finished**, **Needs you**, **Usage restored**, **Ticket done** and **Apps**. All are on by default, and each device keeps its own choice. The browser can show them while you are in another tab. In a browser nothing arrives once the page is closed; the Android app keeps telling you (except about agents in terminals) until you tap **Disconnect** on its "Homebot is connected" notification.
- **Tabs** for the sessions you have open (Alt+1–9, Alt+[ and Alt+]), and for the windows of a session.
- On phones, a key bar under the terminal adds Esc, Tab, Ctrl, Alt, arrows, Paste and more. Ctrl and Alt apply to the next key you type.

### Quick commands

Commands you type often, saved on the server, so phone and computer share them.

- Open them with **Commands** above a terminal, or on a phone with the **⚡** key at the start of the key bar. Add, edit and remove them there.
- **A tap types the command and does not press Enter**, so you can read or change it first. A terminal command is one line without control characters.
- A command is for **This project** (seen by everyone who sees the project, changed by whoever may change it) or for **All my projects** (only yours).
- A **Chat message** can be saved there too; type `/` in a chat to find it, and it goes into the message box, unsent.
- Up to 30 in each list. **Do not store passwords or keys in them.**

**Your account opens everything.** Whoever signs in can run commands as the user who runs tmuxlab, not just read the library.
Sessions end after 14 days, or 7 without use, and signing out ends one at once, along with every app opened from it.
Five wrong tries from one address, or 20 for one account, stop sign-in there for 15 minutes; someone who knows your email can use that to keep you out.
Locking the library in one tab does not cut a terminal already open on another device until that page next checks (within seconds while visible).
Never expose Homebot to the internet.

Through Homebot, tmuxlab’s own device keys and share links are refused: they know nothing about accounts. tmuxlab opened directly keeps them.

Setup: add to `.env`

- `TMUXLAB_KEY`: a device key from tmuxlab, made with `POST /api/devices` using its server token. Revoke it in tmuxlab to cut Homebot off.
- `HOMEBOT_SITES`: every address you open Homebot by, comma separated, e.g. `https://homebot.local:18443, https://192.0.2.10:18443`.

Caddy uses the host's network so each address gets its own certificate from the same local authority; Homebot itself listens only on `127.0.0.1:13000`.

## Apps

Small web apps that the agents write for you: each has its own page, backend, saved data and address, and runs in a container of its own. Describe one in a chat ("a to-do list I can open on my phone", "every morning, fetch the weather and tell me"). The agent builds it, tries it in a throwaway container and asks you before keeping it, or before changing, running or deleting it. Apps live in `~/.config/homebot/webapps`.

### Setting up Apps

Once, on top of [Chats](#chats) (the agent service must run):

1. **Docker** for the user the services run as (in the `docker` group), and the workspace manager running (`systemctl --user enable --now homebot-workspaces`, see [Chats](#chats)). The app image is built by itself the first time an app is tried, which takes a few minutes.
2. **The agent service's settings**, `~/.config/homebot/agents.env`: `HOMEBOT_SITES` with every address you use (the same value as in `.env`), and `ASK_BIND` with `ASK_KEY` (16 or more random characters). `ASK_BIND` is where apps report their runs and send notifications: a Docker gateway, the Prefect network's if you use the [Board](#board), else `172.17.0.1`. Restart the service afterwards.
3. **Caddy** has to be told the apps' addresses (see [App addresses](#app-addresses)).
4. **DNS**, one wildcard entry, for the addresses by name. The plain links work without it.

### Making an app

**Apps** in the sidebar (a tab on a phone) shows a card for each app: its state (Ready, Sleeping, Starting, Failed or Off), what starts it, when it last ran, and **Open**. A failed app says what is wrong and has **Fix with agent**. **Dashboard** (an overview of all runs), **Runs** and **Schedule** sit above the cards.

**New app** asks "What should it do?" and opens a chat that builds it. Above **Build it** you choose the agent, model, effort and permissions for that chat. It starts with the agent you used last (or the first one that is set up), its default model and effort, and permissions on Ask. An agent that is not set up is listed but cannot be chosen. The chat shows the build in plain words, then a card to approve: what it does, its page, when it runs, and the secrets and access it needs. After your yes you type any secrets on the card that follows, then **Open**.

Opened from its card, an app shows its **Canvas**: what starts it (page clicks, the schedule, the webhook) and the steps each one leads to, left to right, with what the latest run or an earlier one did to each. Above it are **Open**, **Run** and **Change with agent**, which opens a chat about it.

The canvas zooms and moves like a ticket’s live view: with a mouse, the wheel zooms around the pointer and dragging moves it; on a phone one finger scrolls the page until you zoom in. It has the same buttons (zoom in, zoom out, **Fit**, **Full view**). Click a trigger or a step to open it (beside the canvas on a computer, as a sheet on a phone). Choosing one in full view closes full view first. A step shows what went in and came out in the run on the canvas, its error and time, its settings, its secrets and its code, and has its own **Change with agent**. A trigger shows the schedule, the webhook or the page's address; a flow's own settings are there too. **Save** checks each value's type and applies it from the next run or click. A secret shows only as set or missing. If an update drops a setting you had saved, the app's page says which.
 Beside the canvas, **Runs** has each run’s output, **Settings** its addresses, switches, schedule, webhook, settings and secrets, and **Versions** its kept versions and code. Deleting moves the app and its data aside; nothing is erased.

- **Secrets** belong to one app. You type the values on the app's page; the agents see only the names.
- **Run history and notifications** need the ask endpoint: set `ASK_BIND` and `ASK_KEY` (see [Board](#board)). Each app gets a key of its own that works for that app only. Without it apps still run, but show no runs.
- **Notifications:** an app sends at most 10 an hour. A tap opens the app or the Homebot page it links to. The **Notifications** switch on an app's page turns off what that app sends and the notices about its failed runs, on every device.
- **What it can reach:** the internet, but not Homebot's services or the devices on your network.

### App addresses

Each app has two addresses:

- `https://<app>.<your Homebot name>`, for example `https://todo.homebot.local:18443`. It needs one wildcard DNS entry on your network (`*.homebot.local` pointing where `homebot.local` does).
- a plain link: your usual Homebot address with a port of the app's own, which also works by IP address and over Tailscale. The ports are 18500 to 18539; `HOMEBOT_APP_PORTS` changes them.

The wildcard entry is made where your network's DNS lives, often the router. With dnsmasq, for a server at `192.0.2.10`:

```
address=/homebot.local/192.0.2.10
```

That answers `homebot.local` and every `<app>.homebot.local`. A hosts file cannot hold a wildcard. Some devices do not ask DNS for names ending in `.local`; use the plain link there.

Caddy has to be told every address. In the project folder, after setting `HOMEBOT_SITES`:

```sh
sed -i '/^HOMEBOT_APP_SITES=/d' .env && node --env-file=.env scripts/app-sites.mjs >> .env && docker compose up -d caddy
```

**A domain of their own for apps.** By default apps share Homebot's host name, on another port or a name under it. Browsers keep one set of cookies for a host name, so an app's script can set cookies that Homebot receives. If other people make apps, give them a separate domain: set `HOMEBOT_APP_DOMAIN` (for example `homebot-apps.local:18443`) in `.env` and `agents.env`, point `*.` that domain at the server, run the command above again and restart the agent service. Apps are then reached only as `<app>.<that domain>`; the port links stop. It must not be Homebot's name, above it or below it, and preferably not under the same registered domain.

Do it again when `HOMEBOT_SITES`, the domain or the ports change; adding an app needs nothing. The agent service reads `HOMEBOT_SITES` and `HOMEBOT_APP_PORTS` too, so put the same values in `~/.config/homebot/agents.env`.

An old link to `/apps/<app>/` leads to the app's plain link.

An app opens only for someone signed in to Homebot. It gets a cookie of its own for that; it never sees Homebot's, and signing out of Homebot ends it too. If the agent service cannot be reached to do that, you stay signed in and are told; **Lock anyway** signs out all the same.

### Access

An app's **Settings** tab has an **Access** part. No agent tool changes it, in Auto mode either: an agent that needs
something asks you in words.

With accounts, an app is one person's or a team's. Only they (a team's viewers read only) and the organisation's
administrators see it, and its address opens only for them. A name is taken for everyone. Apps made before there were
accounts are the first administrator's. Apps not yet moved from Prefect, and Prefect's own screens, are for
administrators only. Removing a person pauses their own apps; hand them over or delete them on the People screen.

- **Everyone in my organisation** (off at first): anyone signed in there can open the app's page, and nothing else of it.
  This and the next two switches are for whose app it is, or who leads its team.

- **Anyone on my network** (off at first): the app opens without signing in, for everyone who can reach its address, also
  over Tailscale. They can do whatever its page does. Its canvas, settings and runs stay behind your sign-in. Turning it
  off ends visits by signed-out people at their next request.
- **Devices at home**: the app reaches the internet but nothing on your home network, except the addresses and ports
  listed here. A change restarts the app.
- **Use Claude** (off at first): lets the app's steps ask Claude, up to the daily limit (20 unless you set another). The
  screen shows how many were used today. Each counts towards your Claude plan's usage limits.
- **Notifications** and **Keep awake**.

### Versions and going back

Every change you approve is a version, with its date, a one-line reason and the chat it came from. The last 10 are kept. Before an update Homebot also copies the app's data, and keeps the last 3 copies.

**Go back** on the **Versions** tab runs an earlier version. It keeps today's data unless you choose the copy from before that update; the dialog says what would be replaced, and today's data is copied first. Secrets and Keep awake stay as they are, and so do schedules, the webhook and settings that the older code still has.

### Sleep and wake

An app unused for 30 minutes (no visit, run or open connection) is stopped to save memory. The next visit starts it: the page waits a moment, or shows "Starting…" and reloads by itself. A webhook starts it too and is not lost. A scheduled app is woken a minute before its run, so it runs on time. After Homebot or the machine was off, one missed run of each schedule is made up, not all of them.

Waking takes about 3 seconds for an app that is only a page, and about 11 seconds for one with a schedule or webhook (measured on one home server; the first wake after Homebot restarts takes a few seconds longer). Turn on **Keep awake** on the app's page for a webhook that must answer at once, or for an app that does something on a timer of its own. An app you stopped, or one stopped for having too much data, is not woken.

### Schedules and webhooks

An app with a schedule, webhook or background job runs a Prefect of its own inside its container. An app can be started by another program or device, such as Home Assistant, n8n or a script: turn on **Webhook** under **Settings** on the app's page and send a POST to the address it shows.

```sh
curl -X POST https://homebot.local:18443/hooks/my-app/THE_TOKEN -H 'content-type: application/json' -d '{"door":"open"}'
```

- **What the app gets:** a flow with an argument called `payload` gets the JSON object that was sent (anything else comes as `{"text": "…"}`), up to 200 kB. A caller cannot change the app's settings.
- **The answer:** 202 with the run's id once it is queued. 409 when the app is turned off, not running or still busy, so the caller can try again; 429 after 30 calls in a minute; 404 for a wrong address.
- **Keep the address private:** it needs no sign-in, so whoever has it can start the app, and nothing else. **New address** ends the old one at once.
- **Only from your network:** a service on the internet cannot reach Homebot, and Homebot should not be opened to it. The caller must also trust Homebot's certificate (see [HTTPS setup](#https-setup)).

### Limits

- One app gets 512 MB of memory (1 GB with a schedule, webhook or background job), one CPU core and 256 processes. An app that uses more is slowed or ended, and the others carry on. One that crashes is started again and answers about 10 seconds later.
- 1 GB of saved data. It is checked every minute, and an app over it is stopped until you delete or shrink it: this is not a disk quota.
- 40 apps with the default ports. An app's code is at most 100 text files of 2 MB each, 10 MB in all.
- 10 notifications an hour, 30 webhook calls a minute, and the Claude limit you set.
- What keeps apps apart, and what does not, is in [SECURITY.md](../SECURITY.md).

### Apps made before (not moved yet)

Older apps, which all run in one shared Prefect worker (`~/.config/homebot/apps`), are listed as **Not moved yet**. They keep running as before, including their webhooks and notifications. Their own page is no longer served. You can run, pause and delete them, but not change them until they are moved (below). The same Prefect stack runs the Board's flow, so keep it running, also after every app is moved:

Prefect's API has a password of its own. Before you start the stack, add it to `~/.config/homebot/agents.env` as `user:password` and restart the agent service:

```sh
echo "PREFECT_API_AUTH_STRING=homebot:$(openssl rand -hex 24)" >> ~/.config/homebot/agents.env
```

Prefect's own screens under `/prefect/` ask for that `user:password` once. The command below reads it from the same file:

```sh
docker compose --env-file ~/.config/homebot/agents.env -f prefect/docker-compose.yml up -d
```

### Going live, and moving old apps

Do this once, when updating from a Homebot with the old Apps. Restarting the agent service stops running chats and Board steps, so pick a quiet moment.

1. **Get the code:** in the project folder, `git pull`, then `(cd agents && npm install)`.
2. **Settings:** have `HOMEBOT_SITES` in `.env` and `~/.config/homebot/agents.env` list every address you use, and have `ASK_BIND` and `ASK_KEY` in `agents.env` (see [Board](#board)). Give Caddy the apps' addresses (see [App addresses](#app-addresses)):
   ```sh
   sed -i '/^HOMEBOT_APP_SITES=/d' .env && node --env-file=.env scripts/app-sites.mjs >> .env
   ```
3. **DNS:** add the wildcard entry, `*.homebot.local` pointing where `homebot.local` does. The plain links work without it.
4. **Restart:**
   ```sh
   docker compose up -d --build && docker compose up -d --force-recreate caddy
   systemctl --user restart homebot-agents
   ```
   Then sign in once more on each device.
5. **Move each old app**, as the user the agent service runs as, with Prefect running. First see what would happen; `--check` changes nothing:
   ```sh
   node --env-file="$HOME/.config/homebot/agents.env" agents/move-apps.js my-app --check
   node --env-file="$HOME/.config/homebot/agents.env" agents/move-apps.js my-app
   ```
   The command pauses the old app, waits for a running run to end, copies its code, settings, schedule, time zone, webhook (the address stays the same), muted state and its own secrets, tests it in a container without running its flow, starts it, and only then removes the old deployment. A paused app stays paused. A schedule that falls due meanwhile runs once. The master key `homebot-ask-key` is not copied: the app gets a key of its own and **Use Claude** is switched on for it. If a step fails, the old app is put back as it was; if the command is interrupted, run it again.
   - It does not move an app whose page calls `homebot.call`: have an agent make that one again under a new name. Such a page does not open in the meantime.
   - A moved app reaches no device on your home network until you allow it under [Access](#access).
6. **Look at the app** on the Apps screen. Renew an expired sign-in or key there, then turn it on if it was paused.
7. **Remove the old secrets** from the shared Prefect once you will not go back. The move command prints the commands. Never remove a `homebot-run-…` block while its ticket or run is going: it is the Board's, and goes when the run ends. Homebot removes the old `homebot-task-key` block itself when it starts; if your install had one, change `ASK_KEY` once no run is in progress, since apps of the shared worker could read it.
8. **Android:** build the app again (`android/build.sh`) and install it.

**Going back**, for one moved app:

1. Delete it on the Apps screen. What it saved since the move goes to `~/.config/homebot/webapps/.trash`.
2. Put the old folder back and deploy it:
   ```sh
   mv ~/.config/homebot/apps/.trash/my-app-* ~/.config/homebot/apps/my-app   # one folder; pick the newest if there are more
   docker exec -w /apps/my-app homebot-apps-worker prefect --no-prompt deploy --all
   ```
3. Deploying turns its schedule on. If it should be off, press **Pause** on its page at once.

The old app gets the settings it was created with, so check any you changed later. Its secrets are still in the shared Prefect unless you removed them, but one the new app renewed itself has to be renewed again.

## Board

The **Board** (its own button in the rail, its own tab on the phone) is a software factory on a kanban board. Start a ticket, answer what its plan step asks, and come back for its pull request.

- **Beside the board** on a desktop: **Board**, **Workflows**, **Pipelines** and **Board settings**, then **Projects** to filter by. With the side panel closed, and on the phone, the same are in the board's header. Each screen and the chosen project have an address, so a link, a reload and **Back** return to them, and **Back** or **Back to the board** from one stays on the board.
- **On the phone** the board is one list: every column in turn, a heading with its count and its tickets below. Tap a heading to fold it; it stays as you left it on that device. The project choice and the filter work as on the desktop.
- **Start one:** **New ticket**, say what you want and what done looks like, **Add and start**. **Keep for later** puts it in the Backlog instead; start it from the ticket or by dragging its card into a working column.
- **Talk it through:** not sure how to put it? On the New ticket screen press **Talk it through**. A chat opens beside the form (on the phone, a **Chat** tab next to **Form**), working in the chosen project's folder. It asks what is unclear, may read the project's code (it can only read: it changes nothing), and then fills in the form. The bar above the form says what it changed. Edit anything; nothing is added until you press **Add and start** or **Keep for later**, which also closes the chat. The chat and the form stay if you go to another page or the service restarts. **Start over** empties both. These chats stay out of the chat lists, Past chats and search.
- **Which workflow:** a ticket runs its type's workflow unless you choose another in **Workflow** on the New ticket form, or **None** to have it worked inside its parent. Until it has run, the ticket shows the workflow beside **Start**, and you can change it there.
- **What happens:** *Plan* (Opus) reads the code, asks you everything it needs to know in one go, and splits the work into tickets inside yours. *Implement* (Sonnet) builds those, each in a fresh chat: at once where they do not wait for each other. *Review* (Haiku) checks the whole branch without changing it; what it finds goes back to Implement, which fixes it in a fresh chat, and Review checks again: up to three rounds, then the ticket needs you. *Publish* (Haiku) pushes the branch and opens the pull request. While a fix runs, the live view shows Implement **Working** and Review **Waiting**; a line on the open ticket says who is fixing, the round and what it is doing, with **Open chat** for the fix (also under *Review sent it back*); and the card says the same. Then Review is shown checking again. The ticket shows each round: what was found, what was fixed, and both chats. Before it publishes, Homebot checks the branch itself (next point). One ticket is one run, one git worktree (branch `homebot/<n>-<title>`, next to the project) and one pull request.
- **Homebot checks the branch itself**, whatever the agents report. When a step that sends work back (Review) says the branch is ready, Homebot runs the project's **test command** in the ticket's worktree and looks for secrets in every new commit and in what is not committed yet: private keys, `.env` files, and AWS, GitHub, Anthropic, OpenAI, Slack, Google and Stripe keys. What it finds goes back to Implement like any other finding, and counts as a round. It looks once more right before the last step of a workflow, the one that publishes; if it finds something there, the ticket needs you and nothing is pushed.
  - Set the test command in the project's **Edit project** form (such as `npm test`). It runs with your rights, for up to 15 minutes, without Homebot's own keys. Without one, only the search for secrets is done, and the report says so.
  - It is a safety net, not a wall: it knows the common kinds of keys, and a workflow of a single step that pushes by itself is not checked. If it is wrong about a "secret", push the branch yourself from its folder.
- **When it needs you**, the card sits in **Needs you**, the Board button shows a count, and you get a notice: once for the questions, and once if a step cannot finish. Every ticket that reaches **Done** sends one too, whether its run finished, you moved it or an agent did; tickets worked inside a running one stay quiet. Answer on the ticket. A ticket that failed or was stopped has **Continue**, with room for a word of advice; what is done stays done.
- **Starting a ticket is your OK** for the agents to push that ticket's own branch and open its pull request, even where a project's rules say to ask before pushing. They are told that nothing else is approved: no other branch, merge, release or deploy. Steps run in **Auto** mode. To be asked first, turn on **Wait for my OK** for Publish under **Workflows**.
- **An open ticket** shows what needs you first (questions, permissions, an OK to start, errors and **Continue**), then the progress bar and the live view. The rest is below, closed until you press it: each step’s report, rounds of fixes, what was built and what you decided. A long description of a started ticket shows its first lines.
- **Live view:** an open ticket that has started shows its steps, and the tickets built inside it, as connected nodes, left to right (top to bottom on a phone). Each node has the agent's mark, what it works on and its state as an icon and a word: **Waiting** (and for what), **Working**, **Needs you**, **Done** or **Failed**. While Review’s findings are being fixed, Implement is one node again, **Working** (the tickets built in it stay listed under **Inside**), with the round and what the agent is doing, and Review is **Waiting** for the fixes. Press a node to open its chat; Tab goes from node to node the way the work flows. **Zoom and move:** with a mouse, the wheel zooms around the pointer and dragging moves the graph; on a phone one finger scrolls the page until you zoom in (two fingers, or the buttons), then it moves the graph. A graph too big to read starts on the steps at work; **Fit** shows all of it, and **Full view** opens it over the whole window (Esc or **Close** leaves). On a desktop, drag the bar under it (or use the arrow keys) to change its height, which this device remembers.
- **The ticket holds everything**: your answers, each step's report (the plan first), the tickets inside it, the branch, the pull request link, and the chat of every step and sub-ticket. These chats are opened from the ticket and do not show in the chat lists or Past chats.
- **Tickets** have a type, a title, a description (Markdown), story points, a priority and labels. By default an **Epic** holds **Features**, a Feature holds **Stories** and **Bugs**, and a Story or Bug holds **Tasks**. What is inside a ticket shows in it, and a bar on its card and above the list shows how far it is, such as “13 of 21 points”. It counts the first ticket down each branch that has points (or has nothing inside); if any of those has no points, it counts tickets instead. While agents work, the card shows one mark for each (three, then “+2”), with a “!” on one that needs you; with several at once its line sums them up, such as “Implement: 3 working, 1 needs you”. **Run on its own** gives an inside ticket its own worktree and pull request; the ticket around it then leaves it alone.
- **Waits for:** a ticket inside another can name tickets it must wait for, from the same outermost ticket: **Waits for** on its form or under **Edit**, until it has started. The plan step fills this in. Waiting for a Feature means waiting for everything in it, and what is inside a ticket also waits for what that ticket waits for. A circle is refused, naming the tickets in it, and **Run on its own** is refused while the ticket still waits. The running ticket starts, in number order, every ticket inside that waits for nothing unfinished, and a waiting one only once what it waits for is done.
- **Built at once:** each ticket built this way has its own git worktree and branch (`<ticket's branch>--<n>`, in a folder next to the ticket's). When its session reports, its commits are added to the ticket's branch without a merge commit, and only then is it done; its folder then goes, so its chat can be read but not continued. **Sessions at once** in **Board settings** (1 to 20, default 6) caps the running sessions on the whole board; a column's limit caps those in that column (**Building** starts with a limit of 3, so raise it to build more than three at once). With a limit of 1, in a workflow without worktrees, and in runs started before this existed, tickets are built one after another in the ticket's own folder. If its work clashes with what is already there, its own chat is asked to resolve it (up to three times), and then it counts as failed. If one fails, you hear at once which; the others carry on, what waits for it is not built, and the step fails once nothing else can be, listing what failed and what waits. **Continue** starts those again, in the same folders; finished ones stay done. If something waited for is being built by a run of its own, the step waits for that run; if nothing will finish it, the step says so. **Stop** throws nothing away, and after a restart of Homebot every open session is carried on. A change to **Waits for** during a run counts from the next start.
- **Agents add tickets too.** Every chat in a project gets `ticket_list`, `ticket_create` and `ticket_update`. In your own chats `ticket_create` first shows you the whole ticket (type, title, description, points, priority, labels, parent, workflow), and you answer **Create** or **No**. In Auto mode it is created without asking. The agent can also choose a workflow and ask to start the ticket at once. Your Create, or Auto mode, is the OK for that. These tickets land in the Backlog, marked with a robot. Tickets from a step go inside its ticket, without asking, and a step changes only tickets inside its own. Outside Auto mode `ticket_update` shows you the change first. A ticket under a running one counts as running, and the card for a new one there says the run may build it at once.
- **From a chat:** type `/ticket` (New ticket) in a chat that is in a project. Its agent turns the conversation into one ticket, which you then answer Create or No to. Words after `/ticket` go along too, such as `/ticket keep it small`. In a chat outside every project it says so and sends nothing.
- **If something breaks:** a step that stops without a report is sent back once, then fails. After a restart of Homebot a running step carries on. A used-up plan limit pauses it until the limit resets.
- **Everything is a setting.** **Board settings** changes the columns (name, kind, order, a limit on how many sessions work there at once, and whether the AI picks up what lands in a To-do or Backlog column), the ticket types (name, colour, which types they go inside, their workflow, whether they have points), the point scale and **Sessions at once**. **Workflows** opens the editor: each step has its own agent, model, effort, permissions, skills and instructions, picked from what its agent offers here (a value no longer offered is shown as such and kept), the column its card sits in, which earlier step it **sends work back to**, and whether it waits for your OK, may ask you questions, and gets a fresh chat for each ticket inside. Drag from a step's right edge to another step to make it wait for the first; steps with nothing between them run at the same time.
- **A step is a whole agent.** **Advanced** in a step's form sets it up like a chat of its own: **extra instructions** added to its system prompt, **tools it may use without asking** and **tools it may not use** (Claude's tools, an MCP server's tools, or a narrowed one such as `Bash(npm test:*)`; Homebot's own tools, which it reports with, always stay), **only the MCP servers you pick** (by name, from those set up under Settings; off means all of yours), a **turn limit**, whether **your own settings and hooks** load (the project's always do), and **subagents** it may hand work to (name, when to use it, instructions, tools, model). Codex steps show only the extra instructions, which is what Codex takes; OpenCode steps show the extra instructions and the two tool lists, in OpenCode's names (such as `shell(npm test *)`). A step without these runs as before. An MCP server picked by name is the one set up for the ticket's folder; one that is not set up there is left out.
- **OpenCode steps** start in **Auto**, unless the step only reads: every command runs with your full rights and [nothing checks it](#opencode-your-own-key-or-model). Only your OpenCode deny rules and the step's blocked tools hold it back. What would need a person, such as `sudo`, is refused. A refused key, a spending limit or a provider error shows as the ticket's problem, never as a finished step.
- **Changes:** a ticket with a branch has a **Changes** button that shows its diff, the whole branch first, without leaving Homebot. There is no commit or push there. Tap a line to comment (**Remove** takes a comment back). On a failed or stopped ticket the comments are added to **Continue**'s note (4,000 characters); on a finished one with an open pull request they go to **Send back**. While it runs, the diff is only for reading.
- **Send back:** a finished ticket with an open pull request has **Send back**. It lists the failing checks, the unresolved review threads, the reviews that ask for changes and your own notes from **Changes**, with a box for anything else. **Your notes start ticked; everything from GitHub starts unticked**, and only what is ticked goes to the agent, marked as quoted material from others. Read it first: on a public repository anyone can write a comment, and the steps run in Auto. **Send** reads GitHub again and asks you to look again if a ticked item changed. Implement then fixes it, Review checks it, and Publish updates the same pull request. Nothing is ever sent by itself. It needs `gh` signed in and a workflow with a step that sends work back, and is refused for a pull request from a fork or another branch. At most the latest 100 review threads are listed, long text is cut and marked, and a check shows its name and link, not its log.
- **Its folder:** a ticket's worktree can be [set up and removed](#worktrees). Once removed, the ticket keeps its reports and branch, and says so instead of showing changes; **Send back** is no longer offered.
- **Merge from Homebot.** An open pull request has **Merge** beside it: on a ticket next to its **Pull request** link, and in a chat's git bar next to **PR #n**. It shows the pull request, the branch it goes into, its checks, its review, whether GitHub says it can merge (and why not), and only the ways the repository allows; **Squash and merge** is chosen when allowed. **Delete the branch afterwards** deletes it on GitHub only; your folder keeps its branch. Nothing happens until you press the button that names the action, such as **Squash and merge into main**. When GitHub refuses (failing checks, a required review, a straight-line history), its own words are shown. A ticket whose pull request was merged, here or on GitHub, says **Merged** and goes to Done: Homebot checks when you open the ticket, and every few minutes for tickets with an open pull request.
- **The workflow graph** zooms and moves like the live view (wheel and drag with a mouse; on a phone the steps stand top to bottom, and one finger scrolls the page until you zoom in) and has the same buttons: zoom in, zoom out, **Fit** and **Full view**. Tab goes from step to step and Enter chooses one. In full view the chosen step’s form is beside the graph (under it on a phone), and dragging, linking and Delete work as before. On a desktop, drag the bar under the graph to change its height, shared with the live view.
- **Set a workflow up by chat.** Beside the graph (on the phone, the **Chat** tab) is a chat about that workflow (Claude, or OpenCode [where Claude is not set up](#without-claude)). Say what you want; it sees the real models, skills and columns, and each change shows on the graph as a draft with **Undo**. It cannot touch files, run commands or save: only your **Save workflow** keeps a change, and **Discard** goes back to what is saved. Your own edits and the chat's go into the same draft, which is kept until you save or discard it. **New chat** starts the conversation over. These chats do not show in the chat lists or Past chats.

Prefect runs each ticket's workflow as the `homebot-task` flow, which Homebot deploys itself. The flow reaches Homebot through the ask endpoint, so add these to `~/.config/homebot/agents.env` and restart the agent service:

```sh
ASK_BIND=172.27.0.1   # the Prefect network's gateway
ASK_KEY=…             # 16 or more random characters
```

In Prefect, each step of a run is a task run named after the step, and while a step builds the tickets inside one, after what it is building (`Implement · #12 Add login`, or `Implement · #12, #13`). When a step is over, its report is on its task run as a markdown artifact (**Artifacts**). Why Prefect and not agents calling each other: [orchestration](superpowers/specs/2026-12-21-orchestration.md).

## Pipelines

A project can have a build and deploy pipeline: once a ticket's pull request is merged, from Homebot or on GitHub, Homebot builds and tests merged `main`, waits for your OK, and deploys. A project without one works as before.

- **Set it up** under **Board** → **Pipelines**, for each project: **Build and test** steps, run by themselves in a clean copy of merged `main`, and **Deploy** steps, run in the project's own folder on `main` after your OK. Every command runs on this machine with your rights. Nothing counts until **Save**; **Run now** starts a run by hand, and the last runs are listed below.
- **One run for each merged pull request.** A newer merge replaces a run still waiting for your OK, as it contains the older work. Only one deploy of a project runs at a time. A failed build or test never deploys: you get a notice, and nothing is rolled back.
- **A run** shows in the merged ticket (its card in Done says where it is) and under Pipelines' last runs, as connected steps: Merged, each check, **Your OK**, each deploy step, with the time each took. Choose a step to read its log; a failed step shows the end of its log at once. **Deploy…** names the project, the commit, the pull requests since the last deploy, the commands, and warns about uncommitted work in other worktrees. **Stop** ends a running one (stopping a deploy asks first) and **Run again** starts a failed or stopped one from the newest `main`. The Merge dialog says when merging will start a pipeline.
- **A step that restarts Homebot:** mark it **This restarts Homebot**. The **Deploy…** dialog then names the chats and ticket steps working now, which the restart would stop, and offers **Deploy when they are quiet** and **Deploy now**. Quiet means no chat is working, waiting for an answer or busy in the background. While it waits, the run says for which chats (here and in the dialog, only chats you may see are named; the rest are counted), takes no place in Prefect, and can still be switched to **Deploy now** or stopped. Homebot looks again right before the restarting step, as a chat may have started since. Commands run outside the agent service, so the restart does not cut off its own deploy: the run carries on, and you are told **Deployed**. After any deploy the run says whether the project's folder is on the deployed commit. Terminals and the agents in them are not waited for.
- **Secrets in logs** are hidden as far as they can be recognised ([what is and is not caught](../SECURITY.md)).

Prefect runs each half of a run (before and after your OK) with the same `homebot-task` flow as a ticket, so it needs `ASK_BIND` and `ASK_KEY` as the [Board](#board) does.

### Once, after updating to the version with pipelines

1. Restart the Prefect stack, so it can run 8 flows at once (tickets, apps and pipelines share them) with 2 GB of memory: `docker compose --env-file ~/.config/homebot/agents.env -f prefect/docker-compose.yml up -d`. Do it when nothing is running there.
2. Enter Homebot's own pipeline, below.

### A pipeline for Homebot itself

Enter these under **Pipelines** for the project whose folder Homebot runs from (the one `homebot-agents` and Compose start in). Keep that folder clean and on `main`.

**Build and test:**

| Step | Command |
|---|---|
| Web app tests | `npm install --no-audit --no-fund --no-package-lock && npm test` |
| Agent tests | `cd agents && npm ci && ../test/agent-tests.sh` (with a database of its own, removed afterwards) |
| Web image | `docker build -t homebot-check . && docker image rm homebot-check` |

**Deploy (after your OK)**, in this order:

| Step | Command | This restarts Homebot |
|---|---|---|
| Web app and Caddy | `docker compose up -d --build --remove-orphans` | off |
| Agent packages | `cd agents && { [ node_modules/.package-lock.json -nt package-lock.json ] \|\| npm ci; }` (installs only when the lock file changed) | off |
| Workspace manager | `systemctl --user restart homebot-workspaces` | off |
| Terminal server | `cd tmuxlab && { [ node_modules/.package-lock.json -nt package-lock.json ] \|\| npm ci; } && systemctl --user restart tmuxlab` | off |
| Agent service | `systemctl --user restart homebot-agents` | **on**, and always the last step |

Optional, as its own step before the agent service:

- **Android app:** `android/build.sh`. It puts the new APK in `dist/`, where Homebot offers it.

Restarting the terminal server cuts open terminals off for a moment, and they reconnect by themselves. tmux sessions and what runs in them keep going, as long as the unit has `KillMode=process`.

The Prefect stack (`prefect/docker-compose.yml`) is not in these steps: restarting it would end the run that is deploying. After a change to it, restart it yourself.

**These steps need the server itself** (Docker and `systemctl`). Without workspaces, or in the [host workspace](#the-host-workspace), that is where they run. A workspace has neither, so to keep this pipeline, its project is named on the server. [`agents/upgrade.js move`](#moving-into-a-workspace) does that; by hand:

1. Read its steps under **Pipelines**: they are what will run on the server.
2. Add `HOMEBOT_SERVER_PIPELINE=<project id>` to `~/.config/homebot/agents.env`. The id is in the pipeline screen's request (`/api/pipelines?project=<id>`), and `docker exec homebot-db psql -U homebot -d homebot -tAc "select body->>'project', body->'steps' from pipelines where body ? 'project'"` lists the ids with their steps.
3. `systemctl --user restart homebot-agents`.

Then, for that one project:

- Its pipeline runs on the server, in the folder the agent service runs from, whatever the project's folder is set to. The server fetches `main` with its own git sign-in, and takes nothing from the workspace's copy of the repository. Every other project's pipeline stays in its workspace.
- **The steps are locked**, and the Pipelines screen shows them read-only with **Runs on the server**. To change them: take the setting out, restart, save, and put it back. A run that was not over when the setting changed is stopped.
- Only an organisation administrator can start a run, run it again, give the OK or stop it, and the project must be private to an administrator, not a team's. This is asked again before every step.

Without the setting, remove its deploy steps and run those commands on the server yourself after a merge, from the folder Homebot runs from:

```bash
git pull --ff-only && docker compose up -d --build --remove-orphans && (cd agents && npm ci) && (cd tmuxlab && npm ci) && systemctl --user restart homebot-workspaces && systemctl --user restart tmuxlab && systemctl --user restart homebot-agents
```

### With workspaces

In [workspaces](#workspaces), the board and pipelines run in one too (but for [Homebot's own](#a-pipeline-for-homebot-itself), if named on the server): a team project's in that project's own workspace, any other in the workspace of the project's owner (a ticket: of whoever started it, and only they can continue it).

- **The project's folder must be in that workspace.** Clone it there, under `/home/homebot`, with a terminal; for a team project a team administrator does it at `/tmux/p/<project id>/`. The folder's path on the project must be the one in the workspace.
- A ticket's worktrees, its steps, Homebot's own branch check, and a pipeline's clean copy, commands and logs are all there.
- **A pipeline's commands get the project's stored secrets as environment variables**, by name, and their values are hidden in the logs. Model keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) are never given. Git uses the project's or the team's `GH_TOKEN`.
- A workspace has no Docker, systemd or sudo and cannot reach this server. To deploy, have a step send the work to a machine that does the rest, with a deploy secret, for example over SSH to a public address or through your host's deploy command.
- A ticket made on one side of [the move](#moving-into-a-workspace) is carried over by it; one begun in a workspace cannot be continued on the server.

## Android

An Android app that opens your Homebot and your apps, with notifications, share-to-chat and file picking. Build it yourself with `android/build.sh`: the APK contains your server's addresses and certificate, so it is never published. See [`android/README.md`](../android/README.md).

## Supported previews

Markdown (`.md`, `.mdx`, `.rst`, and related formats), Mermaid diagrams, common programming and configuration languages, diffs, images, PDFs, HTML, CSV/TSV, audio, and video. Text previews are limited to 2 MB and inline image previews to 12 MB. Other files remain visible with size information and a download action. Generated and dependency folders such as `.git`, `node_modules`, `dist`, and `build` are skipped. Hidden files can be shown from the interface.

## Admin

Once a second person or a team exists, administrators and team admins get an **Admin** group under **Settings**: People, Teams, Organisation, Workspaces, and links to cost, the audit log, members' chats and status. A team admin sees only their team. Before an action that cuts something off, the screen says what it will end. Saving a workspace's limits or network rules restarts the running workspaces it affects. Alone, none of this is shown, and there is no **Admin** group.

### Roles

![Admin, People: each person with their role and teams](screenshots/guide/roles.png)

an **Administrator** can do everything. A **Member** works in their own and their teams' projects: chats, terminals, tickets, apps and files. A **Viewer** only looks: they read what their teams have and their own earlier work, and change nothing, whatever a team makes them. A **Team admin** (set under **Teams**) also manages that team. Only an administrator invites people, makes teams, changes model providers, and changes MCP servers, plugins and settings that apply to everyone. Pick another role beside a person under **People**; it counts from their next action, and what a new viewer had running stops. With the [host workspace](#the-host-workspace) on, nobody can be invited.

### Inviting people and resetting passwords

an administrator opens **Settings** → **People**, writes an email address, picks a role and presses **Invite**. The link works once, for 7 days, and can be cancelled. **Forgot your password?** on the sign-in page mails a link that works once, for an hour, and using it ends that person's sessions. Mail needs `SMTP_URL` (and `SMTP_FROM`) in `.env`, then a restart of the agent service; links start with the first address in `HOMEBOT_SITES`, or `HOMEBOT_URL`. Without mail, **Invite** and **Reset link** show a link to copy and pass on.

### Teams

![Admin, Teams](screenshots/guide/teams.png)

**Settings** → **Teams**. An organisation administrator creates, renames and archives teams; they and each team's own **Team admin** add and remove its members and set their role (team admin, member or viewer). An archived team's members still read what it has but cannot change it. Removing a person takes them out of their teams.

### Suspending and removing people

under **People**, an administrator can **Suspend** someone (until **Restore**) or **Remove** them. Either signs them out, closes their chat streams and terminal connections, stops the agents and tickets they set going, and stops their scheduled messages. Removing asks what becomes of their open chats, schedules and tickets: keep them with the organisation, hand them to someone, or delete them; what is kept stays listed there until you hand it over or delete it. Chats and tickets from before this have no recorded owner. A terminal's tmux session, and what runs in it, stays on the server, and an app or Prefect page already open may keep a WebSocket for up to five minutes. Scheduled messages that are handed over stay off: the new owner cancels each and schedules it again to use it. The last administrator cannot be removed.

### A team’s projects

only its team’s administrator, or the organisation’s, can move one to another team, make it private or remove it, and its stored secrets have to be removed before it changes hands. A removed project’s name can be used again only by the same team or person.

### Who sees what

a project is your own, or a team’s (**Edit project** → **Who sees it**). A chat is private to whoever started it, also inside a team’s project, until they switch on **Share with the team, to read** (in its rename dialog); teammates can then read it, not write in it. Lists, search, notices and the Android app’s notices show only what you may see. An administrator sees every project but not other people’s chats. Chats started outside Homebot, known only from the agents’ own files, are the first administrator’s. The phone topic (ntfy) is the first administrator’s too; other people get their notices in the page and the Android app. Each team has its own [board](#board), and so has each person for their own projects: columns, types, limits, workflows and ticket numbers. A board's tickets and pipelines are seen by who sees their project; drafts in the workflow editor and the New ticket form are one person's. A run acts as whoever started or last set it going, and stops when they can no longer work in its project; only whose project it is, or who leads its team, edits its pipeline or gives the OK to deploy. An app is its maker’s, or the team’s when a chat in a team’s project made it; its runs, logs, versions, secrets and notices follow it (see [Access](#access)). A chat can be given only files the person sending uploaded. With the [host workspace](#the-host-workspace) on there is only its owner.

### What administrators can read

![Admin, Members’ chats: read only, and each opening is recorded](screenshots/guide/members-chats.png)

an organisation administrator can read any chat in the organisation, and a team administrator the chats in their team’s projects, both read only, under **Settings** → **Members’ chats**. Each opening and each search result is recorded with who, whose, which chat and when; if that cannot be written, the chat does not open. Everyone is told this at their first sign-in and on their account page. A chat from before this version counts as in a team’s project only if it is still open; the organisation administrator sees all of them.

### Audit log

![Admin, Audit log](screenshots/guide/audit.png)

sign-ins, changes to people, teams and access, commands, terminals, Auto mode, merges, deploys, secrets and provider settings are written to the database, without message text or secret values. Homebot can add and read these rows but not change them; rows older than a year are removed (**Audit log** screen: 90 days at least; a row records each clearing). An organisation administrator filters and reads it there and exports it as CSV or JSON lines, and the export is itself recorded. To check that none was changed or removed:

### Secrets

![A team’s secrets: values are never shown again](screenshots/guide/secrets.png)

**Settings** → **Secrets** lists yours, and those of the teams, projects, apps and organisation you look after: who can use each and when it was last used. A value can be replaced or removed, never shown. A replaced one reaches a running app at its next use, and chats, runs and commands started after it. Values are encrypted in the database with `master.key` (in `~/.config/homebot`, or `HOMEBOT_MASTER_KEY` / `HOMEBOT_MASTER_KEY_FILE`). **Keep a copy of that key somewhere else: without it the stored secrets are lost.** An organisation secret called `SMTP_URL` is the mail account when `.env` has none (restart the agent service after adding it).

- **Apps' secrets** move from `webapps/<app>/secrets.json` into the store when the agent service starts, and each app is restarted once. The copy an app reads is kept in memory only (`$XDG_RUNTIME_DIR` or `/dev/shm`), so after a restart of the machine apps start once the agent service has written it again. A removed app's secrets are removed with it: they are not in the folder moved aside.
- **What an agent or program that is given a secret can still do:** read it, send it to any public address, write it into a file, or print it in a changed form that Homebot does not recognise and hide. That goes for a project's secrets in its runs, a token in your workspace, an app's secrets in the app, and MCP values in everyone's workspace they apply to. Team and organisation model keys are the exception: they stay in the service.
- **Not in the store:** what the agents' own programs keep for themselves (their sign-ins, MCP servers and OpenCode providers you set up), and the secrets of apps not moved off Prefect.

**Going back to the version before:** stop the agent service, then `node --env-file="$HOME/.config/homebot/agents.env" agents/move-back.js`. It writes `workspace.json` from the database, puts apps' secrets back into their folders (it needs the master key; restart those apps afterwards) and lets the older version read the copied chats again.

### Budgets and costs

![Usage and costs, Budgets](screenshots/guide/budgets.png)

- **Usage and costs:** a screen in **Settings**, under **Admin** (under **This server** for members and when you are alone). The **Usage and costs** button under **Usage left** on Home (on a phone where plan limits show, tap them first) and on each team in **Teams** opens it too. It shows tokens and cost over a chosen period by person, team, project, ticket, agent or model, with a CSV file. A member sees their own use and their team projects' totals, a team administrator their team, an administrator all. Estimated cost (≈) and work of unknown cost are written apart, never added into one sum. A ticket shows its own cost, a chat in its **Session panel**.
- **Token history:** for the server's administrators, terminals included. Under **Usage left** on Home (on a phone where plan limits show, tap them first): tokens per day for each agent, cached reads left out. OpenCode also shows the cost it works out from model prices; a model without a price says **cost not known**.
- **What it cost:** each agent turn and question is recorded with whose it was (person, team, project, ticket, chat), the agent, model and account, its tokens and its cost. The cost is an **estimate** from the providers' list prices (with a subscription, what it would have cost), or **unknown** for a model with no listed price, never 0. An administrator can correct a price (`/api/prices`); what was already recorded keeps its price. The days before this are brought in for the owner as token totals, marked as brought in.
- **Budgets:** a limit by the day or month (UTC), in dollars, tokens or both, for the organisation, a team, a person or a project (**Settings** → **Usage and costs** → **Budgets**). The organisation's administrators set any; a team's set them for people and projects in the team. At 80% (can be changed) the person and the administrators get a notice. At the limit no new turn starts: a message is refused, queued and scheduled ones wait, and a board run pauses until you press **Continue**. A reply already running may finish unless the budget says to stop it, so a budget can be passed by what is running. Agents typed into a terminal are not counted.

### Traces

See [Tracing](#tracing): one request can be followed through every part, without any message text.

## Workspaces

![Admin, Workspaces: what each uses, with Stop](screenshots/guide/workspaces.png)

A workspace is a container where one person's (or one team project's) commands run, with files, limits and network rules of its own. Agents, terminals, `!` commands, git, builds, pipelines, files and settings all run in them. A new Homebot uses them from the start, so install gVisor first (see **Runtime** below). A Homebot that was in use before there were accounts keeps the [host workspace](#the-host-workspace) until you move out of it.

- **Agent accounts in a workspace:** connect your own Claude or Codex account under **Account → Agent accounts**. The sign-in stays in your workspace and is used only for your chats; where there is more than one person it is off until an administrator allows it. Otherwise chats use an API key: a secret called `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, your own, your team's or the organisation's. Team and organisation keys never enter a workspace. OpenCode takes a key, not a sign-in. The chat says which account it uses. Chats from before accounts can be continued only after [moving into a workspace](#moving-into-a-workspace).
- **Files and uploads:** the file browser and search show your workspace’s home, and a chat’s uploads land in `homebot-uploads` there. If you lead a team with projects, a list at the top of the file browser and of the settings screens switches between your workspace and each project’s.
- **Set-up:** memory, rules, skills, MCP servers, plugins and OpenCode’s settings are each workspace’s own. An administrator (for everyone) or a team admin (for a team) can give shared rules and MCP servers under **Shared** (on a phone, **Shared with agents**). People see them and cannot change them; they reach agents in workspaces, and chats already open after a restart. Put no personal key in them: everyone they apply to can read the values.
- **GitHub in a workspace:** its owner's own: `gh auth login` there, or a secret called `GH_TOKEN` (a person's; for a team project's board, the project's, else the team's). The server's own `gh` sign-in is never used.

- **Runtime:** workspaces run under [gVisor](https://gvisor.dev/docs/user_guide/install/). Install it as under [Server](#server). Without it the manager starts none. `HOMEBOT_WORKSPACE_RUNTIME=runc` in `agents.env` allows a plain hardened container instead, which shares the server's kernel; Codex's own sandbox does not work there, so it is off and the chat says so: the workspace's walls are what protect you.
- **Checking real chats:** `test/stage.sh agents-real` runs all three agents in throwaway workspaces against a stand-in model.
- **Disk:** 10 GB each. On XFS with project quotas the limit is hard. Elsewhere (ext4 too) it is measured every 5 minutes, and a workspace over it gets no new work.
- **Other settings**, in `agents.env`: `HOMEBOT_WORKSPACE_NET` (default `10.215`, the first half of a /16 for their networks) and `HOMEBOT_WORKSPACE_DNS` (default: the DNS servers this machine uses).
- **Checking the walls:** `test/stage.sh workspaces` and `test/stage.sh agents-real` also try to get out, from a terminal and from an agent in Auto: other workspaces' files, processes, keys and ports, the server, Docker, the database, the manager and Homebot's ports. Where gVisor is installed, `export STAGE_WORKSPACE_RUNTIME=runsc` first, so every stage command uses it.

### The host workspace

If your Homebot was in use before accounts, the update keeps the **host workspace** on: agents, terminals and pipelines run on the server as before, with its folders, sign-ins and Docker. **Whatever runs there can read everything on the server**, so it is for one person only: nobody can be invited, restored or join while it is on. The update says so in the agent service's log, under **People**, and in the audit log.

### Moving into a workspace

To invite people, move your own work into a workspace. It is one command, run over SSH in the folder Homebot runs from, with that folder's `main` up to date:

```sh
cd ~/homebot-library
node --env-file="$HOME/.config/homebot/agents.env" agents/upgrade.js move
```

**It checks first, and changes nothing if something is in the way:** gVisor is a Docker runtime (or `HOMEBOT_WORKSPACE_RUNTIME=runc` is in `agents.env` on purpose), there is room, you are the only person, Homebot is healthy, no ticket or pipeline run is unfinished, your services keep running after you sign out (`loginctl enable-linger`), and exactly one private project has the folder Homebot runs from (its [pipeline](#a-pipeline-for-homebot-itself) stays on the server). It lists what will not carry over.

**Then it goes on by itself**, as a `systemd --user` job of its own, so a lost SSH connection does not stop it. It waits for working chats, stops the agent service, backs up, copies, switches the host workspace off, adds `HOMEBOT_SERVER_PIPELINE=<that project>` to `agents.env`, starts the service and checks it: ready, the web app, the counts of projects, chats and tickets, a command in the workspace, and the setting. If anything fails after the stop, it goes back by itself.

**Read the log** it names (`~/.config/homebot/move-….log`) with `tail -f`. The last line starts with `RESULT:` and says whether Homebot moved, is back as it was, or needs you. No `RESULT:` line and `systemctl --user status homebot-move` finding nothing means the job was cut off (a restart of the server, say): run the command again.

**By hand, afterwards:**

1. In a workspace terminal, `gh auth login`.
2. Under **Account → Agent accounts**, connect your agent accounts if a chat asks: the copied sign-ins are not always accepted from a new place.
3. In a workspace terminal, `npm ci` in each project that needs its `node_modules`.

**What it does:** the backup (the database, `~/.config/homebot`, `.env` and the version in use) is in `~/.config/homebot/backups/`. It copies your project folders, Claude, Codex and OpenCode sign-ins, chats, memory, skills, settings and uploads into your workspace and checks that every file arrived. Nothing on the server is changed or removed, but the one line in `agents.env`. It does not copy `node_modules`, SSH keys, the GitHub CLI's sign-in or programs installed on the server, and other projects' pipeline steps that use Docker or `systemctl` cannot run afterwards.

**The way back,** by hand:

```sh
cd ~/homebot-library
systemctl --user stop homebot-agents
node --env-file="$HOME/.config/homebot/agents.env" agents/upgrade.js back
systemctl --user start homebot-agents
```

It also takes out the line `move` added. It only works while you are the only person. If others have had accounts, it first lists the commands and messages that would now run on the server; read them, then run it again with `--commands-read`. Starting with `HOMEBOT_WORKSPACES=on`, or a second account, also switches the host workspace off for good: `back` is what switches it on again. What you did in the workspace meanwhile stays in the workspace. Moving again copies the server's files over once more; project folders the workspace already had are set aside under `before-upgrade-…` there, and the whole workspace is in the backup.

The steps can still be run one by one: `agents/upgrade.js` (what it would do), then with the agent service stopped `agents/upgrade.js run` or `back`. `run` does not add the pipeline setting.

## Export, deletion and retention

Under **Settings → Data**.

For an access review, **Settings → People → Access list (CSV)** lists everyone with their role, teams, two-step sign-in and last use. What Homebot can show a SOC 2 auditor, and what it cannot, is in [SOC 2 readiness](soc2.md).

- **Export.** Everyone can export their own data; an organisation admin also a person's, a team's or the whole organisation's. It is made in the background as a `.tar.gz` whose `README.md` describes the files: one JSON line per record, uploads, apps and workspaces. Secrets are named, not included; `.env` files, dot files at the top of a workspace and `node_modules` are left out. Only who asked can download it, for 7 days (1 to 30), and one of someone else's data only while they are still an administrator. A person's own export holds a team's things only while they are in the team, and never an app's keys or webhook address. A newer export of the same thing replaces the older, and three at most are kept for each person. Reading someone else's chats this way is recorded like opening them.
- **Delete for good.** Only for a removed person or an archived team. It happens after 7 days and can be undone until then. The screen lists what stays. The account of a deleted person stays as an empty row (no name, no address), because the audit log, cost totals and team records point at it.
- **After a restore.** Each finished deletion is also written to `deletions.jsonl` (ids only, signed with the master key) in the service's state folder and the backup folder. Restoring an older backup reads it and deletes the same data again. Keep that file with your backups.
- **How long things are kept.** Chats, pipeline runs, step logs and uploads are kept until deleted; usage 24 months, ended sessions and used invitations 30 days, exports 7 days. Nothing is cleared by age until an admin turns on **Clear old data every day**; the screen first shows what that would remove. The audit log and backups have their own settings.

## Waiting in line

Only so many agents, check runs and app builds run at once, for the server, each team and each person. What does not fit waits: a chat or ticket shows its place and why, a waiting message can be cancelled, and teams take turns. To change a limit, set `server,team,person` in `agents.env`, for example `HOMEBOT_LIMIT_AGENTS=20,12,6` (also `HOMEBOT_LIMIT_PIPELINES`, `HOMEBOT_LIMIT_BUILDS`). Agents default to one for each 1.5 GB of memory. For workspaces, `HOMEBOT_WORKSPACES_AWAKE`, `HOMEBOT_WORKSPACES_AWAKE_TEAM` and `HOMEBOT_WORKSPACE_ROOM_MB` go in the workspace manager's environment.

## Health, metrics and alerts

- **Health:** `/healthz` says the agent service answers. `/readyz` says whether what it needs does too: the database, the workspace manager, Prefect and disk space (200 `{"ok":true}`, else 503). Anyone may ask, and is told nothing more, through Caddy only: it adds the service key. Asked directly, the agent service wants that key (`Authorization: Bearer $AGENTS_KEY`) for these too. The manager has the same two on its socket, and the web app's `/api/health` is both of its own.
- **Status:** administrators see each check, with what to do, under **Settings → Status**.
- **Alerts:** administrators get one notice, and the phone one ntfy message, when something fails, and one more when it is over: the database, manager, Prefect, web app or terminal server is down, the disk is nearly full, a backup failed or is late, the audit log does not add up, many requests fail, or many sign-ins are refused. The workspace manager watches the agent service, which cannot report that itself. For that, copy `agents/homebot-workspaces.service` again, then `systemctl --user daemon-reload && systemctl --user restart homebot-workspaces`. If the whole server is down, nothing on it can say so: point an outside monitor at `/readyz`.
- **Metrics:** Prometheus form at `http://127.0.0.1:9464/metrics`, from this server only (`HOMEBOT_METRICS_PORT` in `agents.env` changes the port; 0 turns it off). With `OTEL_EXPORTER_OTLP_ENDPOINT` set they are also sent there every minute (Jaeger, below, takes traces only). Requests are labelled by route pattern; nothing is labelled by person, chat or path.

## Tracing

![Traces of the agent service in Jaeger](screenshots/guide/traces.png)

Off until an address to send traces to is set, and then one request can be followed from the agent service through the workspace manager, the runner, the agent's turn and tools, the database and an app. Traces hold ids, routes and timings: never message text, prompts, tool input or output, folders, email addresses, query strings or secrets. A trace id a browser sends is ignored.

Every error Homebot shows carries a **request** id. It is the trace's id, and the same one is on the service's log lines (one JSON object a line) and on the audit log's row.

To try it, with a collector and viewer reachable from this server only:

```bash
echo 'READER_OTLP_ENDPOINT=http://traces:4318' >> .env
docker compose --profile tracing up -d --build
docker compose up -d --force-recreate caddy
# the services on the host: add this line to ~/.config/homebot/agents.env, then restart them when no chat is running
echo 'OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318' >> ~/.config/homebot/agents.env
systemctl --user restart homebot-workspaces homebot-agents
```

Open `http://127.0.0.1:16686` on the server (or through `ssh -L 16686:127.0.0.1:16686`). It has no sign-in, so do not publish it. Any OTLP/HTTP receiver works in its place. If it is down, traces are dropped and nothing waits. Both host services read that file.

The browser itself sends no spans. A runner and an app cannot reach the collector, so the agent service records their part from how long they took.

## Security notes

Run Homebot on a network you trust and do not expose it to the internet. What it protects and what it does not is in [`SECURITY.md`](../SECURITY.md), with how to report a vulnerability.

`.env`, runtime data, dependencies, and build output are excluded from Git. Do not commit secrets or private files.

## Benchmark

Run `test/bench.sh quick` before each release. It starts a second Homebot in Docker with made-up data (200 people) and stand-in agents, loads it for two minutes and removes it; no model is asked, and the live Homebot is not touched. It prints each target from the design note, met or not, and fails if one is missed. It needs about 10 GB of free memory and stops by itself if free memory falls under 3 GB. `test/bench.sh` alone is the full 30-minute run, and `node test/bench/memory.mjs` measures what a workspace and an idle agent take. The last results are in [benchmark.md](benchmark.md).

## Development

Requires Node.js 20.9 or newer.

```sh
npm install
npm run dev
```

The development server serves the pages only: files are read by the agent service. Signing in goes through Caddy and the agent service, so to try the app signed in, use `test/stage.sh up` (account `stage@example.test`, password `stage-passphrase-0123`).

Tests:

```sh
npm test                      # the web app
test/agent-tests.sh           # agents/, with a throwaway Postgres in Docker (without one, its database tests are skipped)
CHROME_PATH=… test/all.sh     # everything, twice, each time from a clean stage that is taken down again
test/stage.sh up && test/stage.sh company   # one company from its first account to a removal, on a phone and a desktop
test/stage.sh up && test/stage.sh upgrade   # a one-person Homebot made by `UPGRADE_FROM` (the last version without accounts), upgraded, compared and taken back
```

`test/all.sh` needs `npm ci` in the root, `agents/` and `tmuxlab/`, Docker, and about an hour a round. The real-OpenCode suite is skipped unless `OPENCODE_DOWNLOAD=1` or `OPENCODE_DIR` is set.

## License

MIT, see [`LICENSE`](../LICENSE).
