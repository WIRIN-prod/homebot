# tmuxlab

Run Claude Code, Codex and other coding agents in parallel on your machine, and drive them from a browser or your phone. Each agent runs in its own tmux session, so it keeps working when you close the page. The sessions list shows which agents are working, idle or waiting for you, and a marker shows which one is asking you something.

Terminal tools such as [herdr](https://github.com/herdrdev/herdr) do this inside your terminal. tmuxlab does it from a web page and an Android app, so you can check on your agents, jump to the ones that need you and start new ones when you're away from the machine.

Shells, tests and dev servers work the same way. One web app in `public/` is served by the server and also ships, unchanged, inside the Android APK (Capacitor).

It gives whoever holds a key a shell as your user, so read [Security](#security) before you expose it to anything.

## Requirements

- Linux (it reads `/proc` for stats and restore), tmux 3.2 or newer, Node.js 20 or newer
- A C/C++ toolchain and Python for `node-pty` (`build-essential python3` on Debian/Ubuntu)
- Optional: `git` and `gh` for Changes & PR, Tailscale for phone access away from home, Docker to build the Android app

## Run it

    git clone https://github.com/WIRIN-prod/tmuxlab && cd tmuxlab
    npm install
    npm start                      # prints links with your token, e.g. http://192.168.1.20:7681/#token=…

Open a printed link on any device. That server token only signs devices in: each device then gets its own key, listed in Settings › Devices, where you can remove one without signing out the rest. The server token lives in `~/.config/tmuxlab/token`; Settings › Devices › New server token replaces it (signed-in devices stay signed in).

### Or in a container

The image runs its own tmux, so sessions live in the container, not on your machine. Your home folder (`/home/dev`: config, keys, repos, and tools you install) is on a volume; tmux sessions end when the container stops, and the sessions list offers to restore them when it starts again.

    docker run -d --name tmuxlab -p 7681:7681 -v tmuxlab-home:/home/dev ghcr.io/wirin-prod/tmuxlab
    docker logs tmuxlab              # the sign-in links (use your machine's address, not the container's)

Or with Compose: download [`compose.yaml`](compose.yaml), then `docker compose up -d` and `docker compose logs tmuxlab`.

On Kubernetes, with Helm:

    helm install tmuxlab oci://ghcr.io/wirin-prod/charts/tmuxlab
    # then follow the printed notes: port-forward, and read the token from the pod

See [`charts/tmuxlab/values.yaml`](charts/tmuxlab/values.yaml) for the token, ingress and storage settings. It runs one pod, never more. The image has git, ssh, curl and Node; add your agents inside a session, e.g. `npm i -g @anthropic-ai/claude-code` (it installs into the home volume, so it survives upgrades), or build your own image `FROM ghcr.io/wirin-prod/tmuxlab`.

Keep it running at boot:

    scripts/install-service.sh     # systemd user service; restarting it never kills your tmux sessions

### From your phone, anywhere

Use [Tailscale](https://tailscale.com). Either open `http://<tailscale-ip>:7681/#token=…` from the startup links, or get HTTPS, which also lets Chrome install the web app:

    tailscale serve --bg 7681      # then https://<machine>.<tailnet>.ts.net/#token=…

Don't expose the port to the public internet. The token gives full shell access as your user.

### Android app

Download the APK from [Releases](https://github.com/WIRIN-prod/tmuxlab/releases), or build your own:

    npm run build:android          # signed APK in dist/tmuxlab.apk (Docker, no local Java/SDK)

Install it, then paste a startup link (or address and token) on the connect screen. After that the app updates itself from the machine: `npm run build:android` leaves the new APK in `dist/`, and the next time the app connects it offers **Update** (Android asks once to allow installs from your browser, then before each install). The first build creates your own signing key, `android/release.jks`, with its password in `.env`; it signs every later build, so keep copies somewhere other than this machine. Android only installs an update signed with the same key as the installed app, so to switch between the Releases APK and your own build, uninstall the app first.

## Using it

- **Sessions list**: one row per session with a status tile, what it runs, its repo, branch, worktree and folder, and its CPU and memory use. The grid button switches to cards with a live tail of each session's active window. The search box filters by session, folder, repo or branch, and the filter tabs show counts. The sidebar (a drawer behind ☰ on phones) lists your saved machines with how many sessions each runs, plus Schedules and Settings; the machine's CPU, RAM and disk sit at its foot. On phones the round + button starts a new session. Cyan means a program (claude, codex, a test run) is running, grey means an idle shell, and amber means an agent is asking you something. If the machine stops answering, a banner says so and keeps the last known state on screen. Ctrl+K jumps to any session or window (Ctrl+Shift+K inside a terminal, where Ctrl+K belongs to the shell); N starts a new one.
- **Where each session runs**: every card and the terminal show the program running (claude, codex, …), the git repository, the worktree if it isn't the main checkout, and the folder. Ctrl+K searches these too, so typing a repo or worktree name finds its sessions. Sessions started without a name are named after their folder (`tmuxlab`, `tmuxlab-2`) instead of a number.
- **Questions**: when an agent asks something (an arrow-key menu such as "Do you want to proceed? ❯ 1. Yes", a y/n check), the session shows an amber marker with the question and a Go button that opens the session; you answer in the terminal, by keyboard or by clicking the menu. "Needs you" filters to sessions that are waiting.
- **Phone alerts**: Settings › Phone alerts. Tap New topic, subscribe to that topic in the [ntfy](https://ntfy.sh) app, and the server pushes when an agent asks a question, goes quiet after working, or a launched command exits. This works with tmuxlab closed. It can also warn when the machine's disk or memory is over 90% full or its CPU has been busy for 5 minutes (once per episode). ntfy.sh topics are public to anyone who knows the name, so keep the random one, or point it at your own ntfy server. A question alert has one Open button that jumps to that session (it needs the address saved with the alert settings).
- **Agents**: tmuxlab recognises the common coding agents (Claude Code, Codex, Gemini, Aider, OpenCode, Cursor, Copilot, Amp, Qwen, Goose and more; add your own in `settings.json` › `agents`) and marks each one **working**, **blocked** (waiting for an answer), **done** (finished since you last looked) or **idle**. The Agents button in the terminal opens a list of every agent across all sessions, the ones that need you first; tap one to jump to it. On wide screens it stays open as a sidebar.
- **Agents working together**: the `tmuxlab` command lets an agent (or you) use the other terminals: `tmuxlab agents` lists them with their state, `tmuxlab split -- npm run dev` opens a pane beside you, `tmuxlab new review -- claude` starts a helper agent, `tmuxlab send %4 "review src/auth"` prompts it, `tmuxlab wait %4` waits until it's done (or exits 2 if it's blocked on a question), `tmuxlab read %4` shows its output and `tmuxlab notify` sends a phone alert. Run `npm link` once to put `tmuxlab` on your PATH (the container image already has it), then `tmuxlab skill --install` teaches Claude Code to use it. It talks to the local server with the token in `~/.config/tmuxlab/token`, so it works for the user who runs tmuxlab.
- **Projects**: folders for sessions. **New project** (folder icon) adds one with an optional default folder; each project is a collapsible section on the wall with its own **+ Session** button. Move a session with ⋯ › Move to project, or drag its card onto a project heading on desktop. The project is stored on the tmux session (`@tl_project`), so every device sees the same grouping and it survives renames. Deleting a project keeps its sessions running under No project.
- **New session**: pick a launcher or a stack and a folder. In a git repo, "Work on a new branch in its own folder" creates a git worktree (`<repo>.worktrees/<branch>`), so several agents can work on the same repo without colliding.
- **Stacks**: a stack opens several windows and splits at once, e.g. dev server + tests + claude, or claude and codex side by side. Edit them in Settings › Stacks.
- **Snippets**: in the terminal, Snippets (toolbar on desktop, first extra key on phones) runs a saved command in the focused pane. Add, rename and delete them in Settings > Snippets; every device on that machine shares the list. Write `{{name}}` in a snippet for a value it asks for each time, e.g. `git checkout -b {{branch}}`.
- **Changes & PR**: the ⎇ branch button in the terminal (or ⋯ › Changes on a card) lists changed files with diffs, then commits, pushes and opens a pull request with `gh`. In a worktree it can also remove the worktree. Git hooks do not run here, and a repository whose own `.git/config` names a program (a filter, SSH command or credential helper) can be read but not committed or pushed from the page: use a terminal for that. The same goes for fetch, pull and push when that config changes how connections are made (proxy or TLS settings), and for a push to a repository on this machine that names a hook in its config.
- **Start / Stop**: Stop sends Ctrl+C twice (what Claude and Codex need to exit). Start reruns the pane's launcher command. Restart does both. The session and its shell stay alive either way.
- **Session tabs**: sessions you open stay as tabs along the top of the terminal, with a dot for running (cyan) or waiting for you (amber) and a mark when there's output you haven't seen. Tap to switch, + to open another, ✕ to close the tab (the session keeps running). Right-click or long-press a tab to rename the session, open it beside the current one, or close other tabs. On a keyboard, Alt+1…9 jumps to a tab and Alt+[ / Alt+] steps through them.
- **Claude Code and Codex**: Run… (or + › Claude Code… / Codex…, or ⋯ on an idle session) opens a launcher: start a new conversation, continue the latest, or pick an earlier conversation from that folder by its title; choose the permission mode and model; for Claude, turn on Remote Control (`--remote-control`) or start a copy of an old conversation (`--fork-session`); for Codex, web search. Run it in this window, a new window, or beside this one as a new view, and give it a first message to start working on. It shows the exact command before running it. While an agent runs, the Claude / Codex button in the terminal sends its controls: interrupt, switch mode (Shift+Tab), rewind, compact, context, model, resume, remote control, status and clear for Claude; interrupt, model, permissions, diff, review, compact, resume, status and new for Codex. The sessions list shows each agent's latest step and its mode (plan, accept edits, auto…).
- **Dev server preview**: when a program in a session listens on a port (a dev server on 5173, say), a :5173 button appears in the terminal and ⋯ › Open :5173 on its row. It opens through tmuxlab, so it works from a phone even if the server only listens on localhost. Each forwarded port gets its own key, set as a cookie on first visit; the forward closes when the port does.
- **Terminal**: each view carries its own header with its state (working, needs you, done), where it runs and its tools; when the view is narrow the less-used tools fold into ⋯. A question from an agent shows inside its view with the command it asks about (e.g. `git push origin main`). On phones, tap the session's name for a list of every session and window. The window tabs appear when a session has more than one window; + › New window adds one. Tabs are tmux windows. A dot on a tab means output you haven't seen. Double-click a tab to rename it; right-click or long-press it to move or close it, or open it beside the current one. Panes splits the window right or down, zooms, cycles the layout, or types into all panes at once; chips switch between panes. Find searches the last 3000 lines and copies them. Pinch or A−/A+ changes the text size.
- **Layout** (the ⊞ button): Add a view beside shows up to four windows side by side, from any session (tablets and desktop), as a big view and a stack or as columns. Each view's header is a menu: show something else there (picking a window that's already in another view swaps the two), move it left or right, zoom it (or double-click its header), or close it. On desktop you can also drag a session from the tabs or the Agents panel onto a view: the middle shows it there, the left or right edge adds a view on that side. Opening a session that's already on screen just focuses its view, and the layout comes back when you return to the terminal. Hide the toolbars (focus mode) leaves only the terminals and any question waiting for you.
- **Phones**: the key bar has Esc, Tab, Shift+Tab (Claude mode switch), sticky Ctrl/Alt, arrows (hold to repeat), Paste, ^C, ^B (tmux prefix) and symbols. Tap the terminal to type. Dictate (browsers with speech recognition, e.g. Chrome) types what you say into the terminal; in the Android app, use the keyboard's mic. Attach uploads files or photos into `.tmuxlab-uploads/` in the pane's folder (git-ignored) and types the path, ready for the agent.
- **Scrolling back**: swipe down (with momentum) or scroll the wheel. In a shell this pages through tmux history and exits when you reach the bottom or tap Exit. Full-screen programs that keep their own history, such as Claude Code and Codex, get the swipe as mouse-wheel scrolling, so you read their transcript the way you would on a desktop.
- **Back button**: on Android, Back closes the open dialog or menu first, then leaves the terminal. Esc does the same on desktop, and tapping outside a dialog closes it.
- **Schedules**: the clock button runs a launcher or command on a schedule (every hour, daily, weekdays, weekly or a cron expression) in a session, e.g. nightly tests or a morning review by Claude. Run now tries it immediately.
- **Multiple machines**: tap the machine name to switch between machines, add one, or see which are online. Each machine runs its own tmuxlab server.
- **Restore after a reboot**: tmuxlab saves the layout of every session every 30 seconds. After the machine restarts, the sessions list offers to bring them back: same names, windows, splits and folders, with launched commands started again and Claude Code / Codex continuing their last conversation (`claude --continue`, `codex resume --last`). Programs you typed yourself come back as a shell in the right folder.
- **Send to several**: menu › Send to several types one message into many sessions at once (the agent's pane, if one runs there). Agent sessions are ticked by default; multi-line text goes in as one paste.
- **Repos**: menu › Repos lists every git repo your sessions work in, with each worktree's branch, uncommitted files, ahead/behind and last commit, and which sessions are there. New task… makes a branch in its own worktree folder, opens a session there and the Claude/Codex launcher.
- **Search output**: menu › Search output searches what every session printed (the last 5,000 lines of each pane), including sessions that ended or were lost in a reboot. The output is saved every minute to `~/.config/tmuxlab/logs/` (owner-only, kept 7 days), so it holds whatever your terminals showed.
- **Watch links**: ⋯ › Share a watch link on a session makes a link (1 hour to 1 week) that shows that one session live, read-only, without your sign-in. It can't type, see other sessions or change the window size. Remove it early in Settings › Devices.
- **Pairing**: Settings › Pair a phone shows a QR code with a new device key (treat it like a password; it appears in Settings › Devices once used). On the server, `npm run pair` prints the same QR in the terminal, using the Tailscale address when there is one. Scan it with the phone's camera, or with Scan QR code on the app's connect screen where the device supports it.
- **Launchers**: Settings › Launchers edits them as JSON (`id`, `label`, `cmd`, optional `icon`).

Config lives in `~/.config/tmuxlab/` (`presets.json`, `projects.json`, `stacks.json`, `schedules.json`, `settings.json`, `token`, `devices.json` with hashed device keys, `snapshot.json` for restore, and `logs/`).

Your existing tmux sessions show up too. Sessions whose names contain characters other than letters, digits, `-`, `_` and `.` are listed but can't be controlled. Rename them first.

## Security

- **One key, full shell.** The server token and every device key run commands as the user running tmuxlab. Device keys are stored hashed; remove a lost phone in Settings › Devices.
- **Plain HTTP by default.** On a network you don't trust, anyone watching can read the key. Use Tailscale (traffic is encrypted) or `tailscale serve` for HTTPS, or set `HOST=127.0.0.1` and put your own HTTPS proxy in front. The app and the web page ask before adding a plain-HTTP address that isn't Tailscale or this device. When a machine stops answering, they only move to an HTTPS or Tailscale address, and only after it proves it is the same server; a LAN address that changed has to be added again. A plain-HTTP address saved without your confirmation is asked about the next time you open it. The `tmuxlab` command also asks for that proof before it sends the token. Over plain HTTP the proof names the address the server was reached on, so set `TMUXLAB_URL` to an IP address, an HTTPS URL or a `ts.net` name. Behind a port mapping (Docker's `ports:`) the server sees another address than the one you dialled, so automatic moves to another address need HTTPS there.
- **Never forward the port to the internet.**
- **Saved output.** Search output keeps terminal output on disk for 7 days (owner-only), including any secrets your terminals printed.
- **ntfy.sh topics are public** to anyone who knows the name; keep the random one or run your own ntfy server.
- **Public endpoints:** the web page, `/tmuxlab.apk` (no secrets inside) only. Everything else needs a key.

Found a vulnerability? Report it privately through [GitHub security advisories](https://github.com/WIRIN-prod/tmuxlab/security/advisories/new), not in a public issue.

## Develop

    npm test                       # end-to-end against real tmux on a private socket; never touches your sessions

Settings: `PORT` (7681), `HOST` (0.0.0.0), `TMUXLAB_HOME` (~/.config/tmuxlab), `TMUXLAB_TOKEN` (16 or more random characters, or the server does not start), `TMUXLAB_SOCKET` (tmux -L name).

Layout: `server.js` (REST + WebSocket, one `tmux attach` pty per viewer through a grouped "view" session, so each device keeps its own window), `lib/` (tmux, git, cron, stats, alert watcher), `public/` (the whole UI as ES modules in `public/js/`, no build step), `scripts/` (vendor copy, icons, APK build, service install), `android/` (Capacitor shell).

## License

[MIT](LICENSE)
