# Homebot guide

A self-hosted web OS for your home server: browse your files, chat with Claude Code, Codex and OpenCode, run terminals, and schedule small apps, all from one signed-in page on your own network. It is a Next.js app behind Caddy (HTTPS), run with Docker Compose, plus a small agent service on the host.

| Folder | What it is |
|---|---|
| `app/`, `components/`, `lib/` | The web app |
| `agents/` | The host service that runs Claude Code, Codex, OpenCode and the Apps |
| `prefect/` | The Prefect stack that runs and schedules the Apps |
| `android/` | The Android app (build it yourself, see [`android/README.md`](../android/README.md)) |
| `tmuxlab/` | The terminal server Homebot's terminals run on |

## Files

- Browse folders on demand and search names across the mounted library.
- Read Markdown with tables, task lists, local images, links, syntax-highlighted code blocks, and Mermaid diagrams.
- Read common source and configuration files with syntax highlighting; preview images, PDFs, HTML, CSV/TSV, audio, and video in their native viewers.
- Browse other file types and download them even when the browser cannot render them natively.
- Copy or download files, switch between VS Code-style dark (the default) and light themes, and revisit recently opened files.
- Sign in with a shared passphrase before the file APIs are available.
- The source folder is mounted read-only: the file browser cannot write or delete. The terminal can.
- Paths are checked against the library root, and links through symlinks outside that root are rejected.

## Chats

Talk to Claude Code, Codex and [OpenCode](#opencode-your-own-key-or-model) as chats beside your files: live replies, Allow/Deny buttons, questions and stop. Homebot stores no conversations itself. None of the three has to be set up for the others to work.

- **Projects** are folders. Make one from the folder you are browsing, or with **New project** and the folder browser. Opening a project shows its files.
- **Sessions** (Claude, Codex, OpenCode or terminal) are opened in a project or a folder and stay until you close them. A chat's agent keeps running meanwhile.
- **History** holds past conversations from all agents; any of them can be reopened as a session.
- **Composer:** model, effort and permissions (Auto is for Claude, which checks what it runs, and OpenCode, which [does not](#opencode-your-own-key-or-model); Codex has no Auto), `/` commands, `@` files, attachments, and messages queued while a reply runs. A changed setting applies from the next message.
- **Unsent text stays:** what you type in a chat's message box (the side chat and the Board's chats too) is kept for that chat when you go to another page or reload, until you send it or close the chat. It is kept in this browser only.
- **Chat menu:** context and compact, MCP servers, changes in the folder (git), fork, side chat, and **Restart**, which reloads skills, plugins, MCP servers and settings.
- **Usage limits:** a small card shows what is left of your plan's 5-hour and weekly limits. A chat stopped by a limit carries on by itself a minute after it resets (it is told to continue, not to start over); you can continue at once or call it off. Either way one notification says when the usage is back. OpenCode has no plan, so no limit card.
- **Token history:** **Token history**, under **Usage left** on Home (on a phone, **Overview**; where plan limits show there, tap them first): tokens per day for each agent, cached reads left out. OpenCode also shows the cost it works out from model prices; a model without a price says **cost not known**.
- **On a message:** copy, edit and resend (in a fork, the original is kept), and for Claude restore the files to before it. Restoring covers Claude's editing tools only, not what a command changed.
- **Uploads** are written to `~/homebot-uploads` (`AGENTS_UPLOADS` to change), 20 MB a file. Nothing removes them; delete them when you no longer need them.
- Projects and open sessions are kept in `~/.config/homebot/workspace.json`. On first start, tmuxlab's projects are copied there.

The agents run on the host in a small service (`agents/`), outside Docker. Claude and Codex use the sign-ins `claude` and `codex` already have there; OpenCode needs neither.

```sh
cd agents && npm install
mkdir -p ~/.config/homebot
printf 'AGENTS_KEY=%s\n' "$(openssl rand -hex 32)" > ~/.config/homebot/agents.env
chmod 600 ~/.config/homebot/agents.env      # put the same AGENTS_KEY line in .env
# optional, recommended: the database copy of the chats (the `db` service). Add DB_PASSWORD to .env, then:
echo 'DATABASE_URL=postgres://homebot:THE_SAME_DB_PASSWORD@127.0.0.1:15433/homebot' >> ~/.config/homebot/agents.env
cp homebot-agents.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now homebot-agents
```

- Sign-in to Homebot unlocks the agents, which can run commands on this machine. The passphrase must be at least 16 characters.
- Restarting the service stops replies in progress. Conversations can be continued.
- Close a conversation in the terminal before continuing it in a chat.
- **Database copy:** with `DATABASE_URL` set, new and changed chats are copied into Postgres a few minutes after they go quiet, so they open without re-reading their files. A chat whose file Claude later deletes stays in History, read-only. The copy holds everything said in your chats, secrets included; it listens on this machine only and is not backed up. Without it, or when it is down, chats are read from the agents' files.
- Claude: SDK use with a Claude plan signed in on your own machine is billed as Anthropic's help pages describe, and that can change. Do not offer your plan to other people; anyone else running this should use their own sign-in or API key, within Anthropic's terms.

### Subagents and the session panel

A subagent appears as a card with its type, task, tool count, time and current activity; open it to see its instructions, steps and answer, or stop it while it runs. The panel button in a chat's header shows tasks, the plan, uncommitted changes and context use beside the chat (a sheet on a phone).

### Customize: MCP servers, skills, plugins

**Customize** in the sidebar lists and changes what Claude and Codex can use. It runs `claude mcp`, `claude plugin` and `codex mcp`, so the app and a terminal share one set of settings. Variable values, header values and address paths are never sent to the browser. Open chats restart on the same conversation at their next message when MCP or plugin settings have changed (not while a background task runs). Note that `claude mcp add` without `-s user` applies only to the folder you run it in. Adding a server or installing a plugin runs code on this machine, with your rights. Browser sign-ins (OAuth) are still done in a terminal.

OpenCode's MCP servers are on the same **MCP servers** tab; its sign-ins are done there, after **Check connections**. Everything else of OpenCode's is under its [own tabs](#opencode-your-own-key-or-model).

**Memory and rules** (a project's ⋯ menu, the chat panel, or **Show memory** in the command palette) shows what the agents read for that project, and lets you edit it: your `~/.claude/CLAUDE.md` and `~/.claude/rules/*.md`, the project's `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/*.md` and `AGENTS.md` (Claude Code reads it too), your `~/.codex/AGENTS.md`, your `~/.config/opencode/AGENTS.md`, and Claude's auto memory for the project. **+** starts a new rule file or memory. Files are written only by name from that list, never through a symlink, and their text never goes into the browser's storage. Running chats keep what they read when they started.

## OpenCode: your own key or model

OpenCode is the third agent, for an API key of your own, a company gateway or a local model. It needs no Claude or Codex sign-in, and no terminal once the agent service runs.

**OpenCode has no sandbox and no safety check.** In **Auto** it runs every command with your full user rights on this server, without asking, except what your OpenCode settings deny. Nothing else looks at the commands. The first time you choose Auto for OpenCode, Homebot asks you to confirm it with **Use Auto**.

**Set it up:** **Customize** → **Providers** (on a phone, **Settings** → **OpenCode providers**) → **Set up OpenCode**. Homebot downloads the pinned version (about 270 MB, checked against a known hash) to `~/.local/share/homebot/opencode`, and starts, restarts and stops it by itself. Its server listens on `127.0.0.1` only, behind a password made at each start. OpenCode's free models are switched off, so a chat cannot end up on an outside service nobody chose. If the page does not show the providers by itself after the download, press **Show providers**.

**Add a known provider:** **Add provider** → **Known provider**, pick it from the search, type the **Key** (and whatever else it asks for), press **Test**, then **Save**.

**Add your own address** (a gateway, or a local model with an OpenAI-compatible or Anthropic-compatible API): **Add provider** → **Own address**. Give a **Name**, choose **OpenAI-compatible** or **Anthropic-compatible**, fill **API address** (such as `http://127.0.0.1:11434/v1`), **Key** if it needs one, **Extra headers (optional)** and **Models**: one id per line, or `id = Shown name`, or press **Read from the address**. Then **Test** and **Save**. **Test** says whether the address, the key or the model is wrong; it sends one short request, which can cost a very small amount.

**Sign in with an account** instead of a key, where OpenCode supports it: pick the provider, choose **Sign in** (shown beside **API key** when both work), press **Sign in** and open the sign-in page it gives you. If you use Homebot from another computer than the server, the page you end on will not load: copy its whole address into **Address the browser ended on** and press **Finish**. A provider with several accounts lists them; **Use** switches between them.

Then pick **Default model** on the same page, and choose **OpenCode** wherever you choose an agent. A provider's pencil edits it and its bin removes it, with its keys and sign-ins.

### Where keys and settings are kept

| What | Where |
|---|---|
| Keys and account sign-ins | OpenCode's own store, under `~/.local/share/opencode`. Homebot never sends a saved key back to the browser. |
| Settings for all projects | `~/.config/opencode/opencode.jsonc` (or `.json`), with agents, commands, skills and `AGENTS.md` beside it |
| Settings for one project | `opencode.jsonc` in the project or its `.opencode/` folder, which may be committed with the project |
| The previous version of a file saved in the editor | `~/.local/share/homebot/opencode-config-backups` |

OpenCode in a terminal on this server, run as the same user, uses the same files, keys and sign-ins. A key is readable by that user only, and so by anything that runs commands as that user, an agent included.

### Settings and the config editor

**Customize** → **OpenCode** (on a phone, **Settings** → **OpenCode settings**). Choose **All projects** or one project, then:

- **Forms:** default and small model, permissions, agents, commands, skills, skill folders, instructions and plugins. MCP servers are under **Customize** → **MCP servers**. Forms keep settings they do not know about.
- **Config file:** the whole file, for every other setting. **All settings** lists them; choosing one adds it to the text or jumps to it. It checks as you type and will not **Save** a file with a mistake. Saved keys show as dots and are kept. **Undo last save** puts the previous file back.

Open chats pick up changes at your next message. Where one may need more, the editor offers **Restart OpenCode**.

**Deny a command:** **Permissions** → **Add rule**, **Action** `shell`, **What it applies to** such as `git push *`, **Effect** **Deny**, **Save**. The last matching rule wins, so keep general rules above it. A deny holds in every permission mode, Auto included. A rule matches the text of a command, so it guards against accidents, not against a model that writes the same thing another way.

### Chats

Live replies, tool steps, file changes, **Allow**, **Deny** and **Allow for session** (for that chat only), questions, stop, images, model and effort, compact, fork, side chat, history, resuming after a restart, and Homebot's own tools. The permission modes are **Ask before acting**, **Allow edits**, **Read only / plan** and **Auto (no safety check)**.

Not in OpenCode chats: restoring files to before a message (Claude only), a plan limit bar, and **Restart** or **Reload** in the chat menu (OpenCode reads changed settings by itself). Deny rules apply to OpenCode's shell and to Homebot's terminal tool.

### Without Claude

On a server where Claude is not set up, these use OpenCode: the chat beside the New ticket form, the chat beside the workflow editor, suggested commit messages, and the short AI answers apps ask for (your small model where one is set, else the default). Board workflows start with Claude steps: open the workflow under **Workflows**, press **Switch all to OpenCode**, then **Save workflow**.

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

**One passphrase opens everything.** Whoever signs in can run commands as the user who runs tmuxlab, not just read the library.
`DOCS_PASSWORD` must be at least 16 characters for the terminal to work, and sign-in locks after 5 wrong tries.
Sessions last 14 days and cannot be removed one by one: if a device is lost, change `AUTH_SECRET` in `.env` and restart, which signs everyone out.
Anyone who can reach the sign-in page can lock it for 15 minutes by guessing wrong repeatedly.
Locking the library in one tab does not cut a terminal already open on another device until that page next checks (within seconds while visible).
Never expose Homebot to the internet.

Setup: add to `.env`

- `TMUXLAB_KEY`: a device key from tmuxlab, made with `POST /api/devices` using its server token. Revoke it in tmuxlab to cut Homebot off.
- `HOMEBOT_SITES`: every address you open Homebot by, comma separated, e.g. `https://homebot.local:18443, https://192.0.2.10:18443`.

Caddy uses the host's network so each address gets its own certificate from the same local authority; Homebot itself listens only on `127.0.0.1:13000`.

## Apps

Small Python programs that the agents write for you, tested in a throwaway container before they are kept, then run on demand or on a schedule by Prefect. Their run history and logs show under **Apps** in the sidebar. Apps live in `~/.config/homebot/apps`. Start the Prefect stack with:

```sh
docker compose -f prefect/docker-compose.yml up -d
```

An app can tell you something itself: ask for one that does ("tell me when gold falls below 70,000"). Its notification carries the app's name, and a tap opens the app's page or the Homebot page it links to. An app sends at most 10 an hour. The **Notifications** switch on an app's page turns off what that app sends and the notices about its failed runs, on every device. This needs `ASK_BIND` and `ASK_KEY` (see [Board](#board)); the app gets a key of its own that can only send its notifications.

An app can be started by another program or device, such as Home Assistant, n8n or a script: turn on **Webhook** under **Settings** on the app's page and send a POST to the address it shows.

```sh
curl -X POST https://homebot.local:18443/hooks/my-app/THE_TOKEN -H 'content-type: application/json' -d '{"door":"open"}'
```

- **What the app gets:** an app whose `run()` has an argument called `payload` gets the JSON object that was sent (anything else comes as `{"text": "…"}`), up to 200 kB. Other apps just start. A caller cannot change the app's settings.
- **The answer:** 202 with the run's id once it is queued. 409 when the app is turned off or still running, so the caller can try again; 429 after 30 calls in a minute; 404 for a wrong address.
- **Keep the address private:** it needs no sign-in, so whoever has it can start the app, and nothing else. **New address** ends the old one at once.
- **Only from your network:** a service on the internet cannot reach Homebot, and Homebot should not be opened to it. The caller must also trust Homebot's certificate (see [HTTPS setup](#https-setup)).

An app can also have its own page: ask for one ("…and give it a page where I type a city and see the forecast"). The agent writes plain HTML, CSS and JavaScript into the app's `ui/` folder (`index.html` required; up to 40 files, 500 kB each, 2 MB in all), tests it with the program, and asks you before keeping it, like any app change. Such apps are marked **Page** in the Apps list, and their page in Homebot has **Open**, which opens the app's page at `/apps/<id>/` in a new tab, on a phone too.

- **Only you see it:** the page is served to signed-in people only, through the same sign-in check as chats. Signed out, it answers 401.
- **It is kept in its box:** a strict content security policy lets it load only its own files and talk only to its own app. No scripts, styles or connections from other sites, no inline scripts, and no other site may show it in a frame. Nothing outside its `ui/` folder is served, and never through a symlink.
- **How it reaches its program:** the page loads `homebot.js` (Homebot's helper) and calls `homebot.call({ city: "Paris" })`. Homebot runs the app with those settings, like **Run now**, and waits up to a minute. The page gets back the value the program passed to `result()` (`from homebot import result`; JSON, up to 100 kB), or the run's error. A longer run is waited for by asking again. A program that never calls `result()` gives back its final state and last log lines. Prefect does not keep a flow's return value, so `result()` writes it to the run's log, and Homebot reads it from there.
- **Limits:** a page may call its app 30 times a minute. An app runs one run at a time, so a call made while another run is going fails with "cancelled".
- **Setup:** Caddy sends `/apps/*` to the agent service, as it already does for `/agents/*`. Nothing else is needed.

## Board

The **Board** (its own button in the rail, its own tab on the phone) is a software factory on a kanban board. Start a ticket, answer what its plan step asks, and come back for its pull request.

- **Start one:** **New ticket**, say what you want and what done looks like, **Add and start**. **Keep for later** puts it in the Backlog instead; start it from the ticket or by dragging its card into a working column.
- **Talk it through:** not sure how to put it? On the New ticket screen press **Talk it through**. A chat opens beside the form (on the phone, a **Chat** tab next to **Form**), working in the chosen project's folder. It asks what is unclear, may read the project's code (it can only read: it changes nothing), and then fills in the form. The bar above the form says what it changed. Edit anything; nothing is added until you press **Add and start** or **Keep for later**, which also closes the chat. The chat and the form stay if you go to another page or the service restarts. **Start over** empties both. These chats stay out of the chat lists, History and search.
- **Which workflow:** a ticket runs its type's workflow unless you choose another in **Workflow** on the New ticket form, or **None** to have it worked inside its parent. Until it has run, the ticket shows the workflow beside **Start**, and you can change it there.
- **What happens:** *Plan* (Opus) reads the code, asks you everything it needs to know in one go, and splits the work into tickets inside yours. *Implement* (Sonnet) builds those, each in a fresh chat: at once where they do not wait for each other. *Review* (Haiku) checks the whole branch without changing it; what it finds goes back to Implement, which fixes it in a fresh chat, and Review checks again: up to three rounds, then the ticket needs you. *Publish* (Haiku) pushes the branch and opens the pull request. The ticket shows each round: what was found, what was fixed, and both chats. Before it publishes, Homebot checks the branch itself (next point). One ticket is one run, one git worktree (branch `homebot/<n>-<title>`, next to the project) and one pull request.
- **Homebot checks the branch itself**, whatever the agents report. When a step that sends work back (Review) says the branch is ready, Homebot runs the project's **test command** in the ticket's worktree and looks for secrets in every new commit and in what is not committed yet: private keys, `.env` files, and AWS, GitHub, Anthropic, OpenAI, Slack, Google and Stripe keys. What it finds goes back to Implement like any other finding, and counts as a round. It looks once more right before the last step of a workflow, the one that publishes; if it finds something there, the ticket needs you and nothing is pushed.
  - Set the test command in the project's **Edit project** form (such as `npm test`). It runs with your rights, for up to 15 minutes, without Homebot's own keys. Without one, only the search for secrets is done, and the report says so.
  - It is a safety net, not a wall: it knows the common kinds of keys, and a workflow of a single step that pushes by itself is not checked. If it is wrong about a "secret", push the branch yourself from its folder.
- **When it needs you**, the card sits in **Needs you**, the Board button shows a count, and you get a notice: once for the questions, and once if a step cannot finish. Every ticket that reaches **Done** sends one too, whether its run finished, you moved it or an agent did; tickets worked inside a running one stay quiet. Answer on the ticket. A ticket that failed or was stopped has **Continue**, with room for a word of advice; what is done stays done.
- **Starting a ticket is your OK** for the agents to push that ticket's own branch and open its pull request, even where a project's rules say to ask before pushing. They are told that nothing else is approved: no other branch, merge, release or deploy. Steps run in **Auto** mode. To be asked first, turn on **Wait for my OK** for Publish under **Workflows**.
- **An open ticket** shows what needs you first (questions, permissions, an OK to start, errors and **Continue**), then the progress bar and the live view. The rest is below, closed until you press it: each step’s report, rounds of fixes, what was built and what you decided. A long description of a started ticket shows its first lines.
- **Live view:** an open ticket that has started shows its steps, and the tickets built inside it, as connected nodes, left to right (top to bottom on a phone). Each node has the agent's mark, what it works on and its state as an icon and a word: **Waiting** (and for what), **Working**, **Needs you**, **Done** or **Failed**. Press a node to open its chat; Tab goes from node to node the way the work flows. The zoom buttons zoom in, and then you can drag.
- **The ticket holds everything**: your answers, each step's report (the plan first), the tickets inside it, the branch, the pull request link, and the chat of every step and sub-ticket. These chats are opened from the ticket and do not show in the chat lists or History.
- **Tickets** have a type, a title, a description (Markdown), story points, a priority and labels. By default an **Epic** holds **Features**, a Feature holds **Stories** and **Bugs**, and a Story or Bug holds **Tasks**. What is inside a ticket shows in it, and a bar on its card and above the list shows how far it is, such as “13 of 21 points”. It counts the first ticket down each branch that has points (or has nothing inside); if any of those has no points, it counts tickets instead. While agents work, the card shows one mark for each (three, then “+2”), with a “!” on one that needs you; with several at once its line sums them up, such as “Implement: 3 working, 1 needs you”. **Run on its own** gives an inside ticket its own worktree and pull request; the ticket around it then leaves it alone.
- **Waits for:** a ticket inside another can name tickets it must wait for, from the same outermost ticket: **Waits for** on its form or under **Edit**, until it has started. The plan step fills this in. Waiting for a Feature means waiting for everything in it, and what is inside a ticket also waits for what that ticket waits for. A circle is refused, naming the tickets in it, and **Run on its own** is refused while the ticket still waits. The running ticket starts, in number order, every ticket inside that waits for nothing unfinished, and a waiting one only once what it waits for is done.
- **Built at once:** each ticket built this way has its own git worktree and branch (`<ticket's branch>--<n>`, in a folder next to the ticket's). When its session reports, its commits are added to the ticket's branch without a merge commit, and only then is it done; its folder then goes, so its chat can be read but not continued. **Sessions at once** in **Board settings** (1 to 20, default 6) caps the running sessions on the whole board; a column's limit caps those in that column (**Building** starts with a limit of 3, so raise it to build more than three at once). With a limit of 1, in a workflow without worktrees, and in runs started before this existed, tickets are built one after another in the ticket's own folder. If its work clashes with what is already there, its own chat is asked to resolve it (up to three times), and then it counts as failed. If one fails, you hear at once which; the others carry on, what waits for it is not built, and the step fails once nothing else can be, listing what failed and what waits. **Continue** starts those again, in the same folders; finished ones stay done. If something waited for is being built by a run of its own, the step waits for that run; if nothing will finish it, the step says so. **Stop** throws nothing away, and after a restart of Homebot every open session is carried on. A change to **Waits for** during a run counts from the next start.
- **Agents add tickets too.** Every chat in a project gets `ticket_list`, `ticket_create` and `ticket_update`. In your own chats `ticket_create` first shows you the whole ticket (type, title, description, points, priority, labels, parent, workflow), and you answer **Create** or **No**. In Auto mode it is created without asking. The agent can also choose a workflow and ask to start the ticket at once. Your Create, or Auto mode, is the OK for that. These tickets land in the Backlog, marked with a robot. Tickets from a step go inside its ticket, without asking.
- **From a chat:** type `/ticket` (New ticket) in a chat that is in a project. Its agent turns the conversation into one ticket, which you then answer Create or No to. Words after `/ticket` go along too, such as `/ticket keep it small`. In a chat outside every project it says so and sends nothing.
- **If something breaks:** a step that stops without a report is sent back once, then fails. After a restart of Homebot a running step carries on. A used-up plan limit pauses it until the limit resets.
- **Everything is a setting.** **Board settings** changes the columns (name, kind, order, a limit on how many sessions work there at once, and whether the AI picks up what lands in a To-do or Backlog column), the ticket types (name, colour, which types they go inside, their workflow, whether they have points), the point scale and **Sessions at once**. **Workflows** opens the editor: each step has its own agent, model, effort, permissions, skills and instructions, picked from what its agent offers here (a value no longer offered is shown as such and kept), the column its card sits in, which earlier step it **sends work back to**, and whether it waits for your OK, may ask you questions, and gets a fresh chat for each ticket inside. Drag from a step's right edge to another step to make it wait for the first; steps with nothing between them run at the same time.
- **A step is a whole agent.** **Advanced** in a step's form sets it up like a chat of its own: **extra instructions** added to its system prompt, **tools it may use without asking** and **tools it may not use** (Claude's tools, an MCP server's tools, or a narrowed one such as `Bash(npm test:*)`; Homebot's own tools, which it reports with, always stay), **only the MCP servers you pick** (by name, from those set up under Settings; off means all of yours), a **turn limit**, whether **your own settings and hooks** load (the project's always do), and **subagents** it may hand work to (name, when to use it, instructions, tools, model). Codex steps show only the extra instructions, which is what Codex takes; OpenCode steps show the extra instructions and the two tool lists, in OpenCode's names (such as `shell(npm test *)`). A step without these runs as before. An MCP server picked by name is the one set up for the ticket's folder; one that is not set up there is left out.
- **OpenCode steps** start in **Auto**, unless the step only reads: every command runs with your full rights and [nothing checks it](#opencode-your-own-key-or-model). Only your OpenCode deny rules and the step's blocked tools hold it back. What would need a person, such as `sudo`, is refused. A refused key, a spending limit or a provider error shows as the ticket's problem, never as a finished step.
- **Merge from Homebot.** An open pull request has **Merge** beside it: on a ticket next to its **Pull request** link, and in a chat's git bar next to **PR #n**. It shows the pull request, the branch it goes into, its checks, its review, whether GitHub says it can merge (and why not), and only the ways the repository allows; **Squash and merge** is chosen when allowed. **Delete the branch afterwards** deletes it on GitHub only; your folder keeps its branch. Nothing happens until you press the button that names the action, such as **Squash and merge into main**. When GitHub refuses (failing checks, a required review, a straight-line history), its own words are shown. A ticket whose pull request was merged, here or on GitHub, says **Merged** and goes to Done: Homebot checks when you open the ticket, and every few minutes for tickets with an open pull request.
- **Set a workflow up by chat.** Beside the graph (on the phone, the **Chat** tab) is a chat about that workflow (Claude, or OpenCode [where Claude is not set up](#without-claude)). Say what you want; it sees the real models, skills and columns, and each change shows on the graph as a draft with **Undo**. It cannot touch files, run commands or save: only your **Save workflow** keeps a change, and **Discard** goes back to what is saved. Your own edits and the chat's go into the same draft, which is kept until you save or discard it. **New chat** starts the conversation over. These chats do not show in the chat lists or History.

Prefect runs each ticket's workflow as the `homebot-task` flow, which Homebot deploys itself. The flow reaches Homebot through the ask endpoint, so add these to `~/.config/homebot/agents.env` and restart the agent service:

```sh
ASK_BIND=172.27.0.1   # the Prefect network's gateway
ASK_KEY=…             # 16 or more random characters
```

In Prefect, each step of a run is a task run named after the step, and while a step builds the tickets inside one, after what it is building (`Implement · #12 Add login`, or `Implement · #12, #13`). When a step is over, its report is on its task run as a markdown artifact (**Artifacts**). Why Prefect and not agents calling each other: [orchestration](superpowers/specs/2026-12-21-orchestration.md).

## Pipelines

A project can have a build and deploy pipeline: once a ticket's pull request is merged, from Homebot or on GitHub, Homebot builds and tests merged `main`, waits for your OK, and deploys. A project without one works as before.

- **Set it up** under **Board** → **Pipelines** (beside Workflows), for each project: **Build and test** steps, run by themselves in a clean copy of merged `main`, and **Deploy** steps, run in the project's own folder on `main` after your OK. Every command runs on this machine with your rights. Nothing counts until **Save**; **Run now** starts a run by hand, and the last runs are listed below.
- **One run for each merged pull request.** A newer merge replaces a run still waiting for your OK, as it contains the older work. Only one deploy of a project runs at a time. A failed build or test never deploys: you get a notice, and nothing is rolled back.
- **A run** shows in the merged ticket (its card in Done says where it is) and under Pipelines' last runs, as connected steps: Merged, each check, **Your OK**, each deploy step, with the time each took. Choose a step to read its log; a failed step shows the end of its log at once. **Deploy…** names the project, the commit, the pull requests since the last deploy, the commands, and warns about uncommitted work in other worktrees. **Stop** ends a running one (stopping a deploy asks first) and **Run again** starts a failed or stopped one from the newest `main`. The Merge dialog says when merging will start a pipeline.
- **A step that restarts Homebot:** mark it **This restarts Homebot**. The **Deploy…** dialog then names the chats and ticket steps working now, which the restart would stop, and offers **Deploy when they are quiet** and **Deploy now**. Quiet means no chat is working, waiting for an answer or busy in the background. While it waits, the run says for which chats, takes no place in Prefect, and can still be switched to **Deploy now** or stopped. Homebot looks again right before the restarting step, as a chat may have started since. Commands run outside the agent service, so the restart does not cut off its own deploy: the run carries on, and you are told **Deployed**. After any deploy the run says whether the project's folder is on the deployed commit. Terminals and the agents in them are not waited for.
- **Secrets in logs** are hidden as far as they can be recognised ([what is and is not caught](../SECURITY.md)).

Prefect runs each half of a run (before and after your OK) with the same `homebot-task` flow as a ticket, so it needs `ASK_BIND` and `ASK_KEY` as the [Board](#board) does.

### Once, after updating to the version with pipelines

1. Restart the Prefect stack, so it can run 8 flows at once (tickets, apps and pipelines share them) with 2 GB of memory: `docker compose -f prefect/docker-compose.yml up -d`. Do it when nothing is running there.
2. Enter Homebot's own pipeline, below.

### A pipeline for Homebot itself

Enter these under **Pipelines** for the project whose folder Homebot runs from (the one `homebot-agents` and Compose start in). Keep that folder clean and on `main`.

**Build and test:**

| Step | Command |
|---|---|
| Web app tests | `npm install --no-audit --no-fund --no-package-lock && npm test` |
| Agent tests | `cd agents && npm ci && npm test` |
| Web image | `docker build -t homebot-check . && docker image rm homebot-check` |

**Deploy (after your OK)**, in this order:

| Step | Command | This restarts Homebot |
|---|---|---|
| Web app and Caddy | `docker compose up -d --build --remove-orphans` | off |
| Agent packages | `cd agents && { [ node_modules/.package-lock.json -nt package-lock.json ] \|\| npm ci; }` (installs only when the lock file changed) | off |
| Agent service | `systemctl --user restart homebot-agents` | **on**, and always the last step |

Optional, as their own steps before the agent service:

- **Android app:** `android/build.sh`. It puts the new APK in `dist/`, where Homebot offers it.
- **Terminal server:** `cd tmuxlab && { [ node_modules/.package-lock.json -nt package-lock.json ] || npm ci; } && systemctl --user restart tmuxlab`. Open terminals lose their connection for a moment and reconnect by themselves. tmux sessions and what runs in them keep going, as long as the unit has `KillMode=process`.

The Prefect stack (`prefect/docker-compose.yml`) is not in these steps: restarting it would end the run that is deploying. After a change to it, restart it yourself.

## Android

An Android app that opens your Homebot, with notifications, share-to-chat and file picking. Build it yourself with `android/build.sh`: the APK contains your server's addresses and certificate, so it is never published. See [`android/README.md`](../android/README.md).

## Requirements

- Docker Engine and Docker Compose v2
- A host directory to browse, set with `DOCS_DIR` in `.env`. `DOCS_DIR=/` shows the whole server, read-only, except `/proc`, `/sys` and `/dev`. The reader runs as user id 1000, so anything that user can read, including keys and `.env` files, is then visible to whoever signs in
- A local DNS or hosts-file entry for `homebot.local` pointing to the Docker host

The Compose stack listens on port `18443` for HTTPS. Caddy creates a private local CA certificate, so clients must trust its root certificate to avoid browser certificate warnings. The first build downloads Node packages from npm.

## Start

Clone the repository and enter it:

```sh
git clone https://github.com/WIRIN-prod/homebot.git
cd homebot
```

Create local credentials, then start the stack:

```sh
cp .env.example .env
DOCS_PASSWORD="$(openssl rand -hex 24)"
AUTH_SECRET="$(openssl rand -hex 32)"
printf 'DOCS_PASSWORD=%s\nAUTH_SECRET=%s\nDOCS_DIR=%s\n' "$DOCS_PASSWORD" "$AUTH_SECRET" "$HOME" > .env
chmod 600 .env
docker compose up -d --build --remove-orphans
```

Open **https://homebot.local:18443** and sign in with the `DOCS_PASSWORD` value from `.env`.

Useful commands:

```sh
docker compose logs -f reader  # follow app logs
docker compose restart reader # restart the app
docker compose down            # stop the stack; named Caddy data is retained
```

To serve a different folder, change `DOCS_DIR` in `.env` and run `docker compose up -d` again.

## HTTPS setup

Point `homebot.local` to the server's LAN IP in router DNS, or add an equivalent hosts-file entry on each client. To export Caddy's local CA certificate:

```sh
docker compose exec caddy cat /data/caddy/pki/authorities/local/root.crt > homebot-root.crt
```

Install `homebot-root.crt` in the trusted root certificate store on each browser device. Keep the private CA key in Caddy's data volume private; only distribute the root certificate.

## Supported previews

Markdown (`.md`, `.mdx`, `.rst`, and related formats), Mermaid diagrams, common programming and configuration languages, diffs, images, PDFs, HTML, CSV/TSV, audio, and video. Text previews are limited to 2 MB and inline image previews to 12 MB. Other files remain visible with size information and a download action. Generated and dependency folders such as `.git`, `node_modules`, `dist`, and `build` are skipped. Hidden files can be shown from the interface.

## Security notes

Homebot is meant for a trusted home network. Anyone who knows the shared passphrase can read every file under `DOCS_DIR` and, through the terminal and the agents, run commands on the host. The browser session is signed and stored in an HTTP-only, secure cookie that expires after 14 days. Use a unique passphrase and never expose Homebot to the internet. Report vulnerabilities as described in [`SECURITY.md`](../SECURITY.md).

`.env`, runtime data, dependencies, and build output are excluded from Git. Do not commit secrets or private files.

## Development

Requires Node.js 20.9 or newer.

```sh
npm install
npm run dev
```

The development server uses `/docs` as its library root; create a local `docs` directory or set `DOCS_ROOT` to a directory you own. Set `DOCS_PASSWORD` and `AUTH_SECRET` in the environment before opening the app.

## License

MIT, see [`LICENSE`](../LICENSE).
