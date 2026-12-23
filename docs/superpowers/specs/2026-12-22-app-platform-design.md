# App platform: design

2026-12-22. Apps become small web apps with their own page, backend, saved data and address, each in a container of its
own, shown on an n8n-style canvas. An agent builds them; the user sees and adjusts.

This note is what the building tickets follow. Correct it when something turns out different. **Built** says what
exists; the rest is the plan.

## Decisions

- One container per app: page, backend, saved data. One image for all apps.
- Backends in Python and Node.js. The page is any HTML, CSS and JavaScript. Prefect flows stay Python, so a Node app
  with a schedule or webhook has a small `flows.py` beside its `server.js`.
- Page clicks call steps directly. Prefect starts only in apps that have a schedule, webhook or background flow.
- The canvas is read from the code of the running version, without running it. Code that cannot be read clearly fails
  the app's test. Hand-building by drag and drop is not the goal.
- Home network devices are off by default and allowed one by one (address and port). Every app can use the internet.
- Claude inside an app is a switch per app, off at first, with a daily limit (20 calls). On for the app moved over, which used it before.
- Secrets belong to one app. Each app gets a limited key of its own, never the master key.
- Apps sleep after 30 minutes without use, with a "keep awake" switch per app.
- Only people signed in to Homebot open an app, with a per-app switch for "anyone on my network" (which includes people
  on the Tailscale network). Nothing is opened to the internet.

## Folders

    ~/.config/homebot/webapps/<id>/
      app.json          name, settings, declared secrets, switches
      secrets.json      {"name": "value"}, readable by the owner only
      versions/<n>/     main.py or server.js, requirements.txt or package.json, packages, ui/
      versions.json     what each kept version was: date, reason, chat, backend, flows, secrets
      copies/<v>-<ms>/  data/ as it was when version v was left (before an update or going back)
      graphs/<n>.json   the canvas's graph of that version
      data/             the only thing the app can write; kept over restarts and updates

Never inside `~/.config/homebot/apps`: the old shared worker has that folder mounted writable.

`<id>` is lowercase letters, digits and dashes, starting with a letter, 2 to 41 characters (as today).

`app.json` so far:

    { "id": "todo", "name": "To-do", "backend": "main.py", "settings": { "<step name>": { "<argument>": value } }, "secrets": ["name"] }

## The image and the container (built: `apps-runtime/`)

`apps-runtime/Dockerfile` is the Prefect image plus `iptables` and Node.js 24. Packages an app needs go into its
version folder (`packages/`), never into the image. Check it with `apps-runtime/test.sh` (needs Docker).

| In the container | From | Access |
|---|---|---|
| `/app` | `versions/<n>/` | read-only |
| `/data` | `data/` | read and write |
| `/homebot/app.json`, `/homebot/secrets.json` | the two files above | read-only |
| `/tmp` | tmpfs | read and write |

The container runs with a read-only root file system, no capabilities, `no-new-privileges`, limits on memory and
processes. It starts as root for the fence (below), and the app runs as the agent service's user id. Homebot writes `app.json` and `secrets.json` **in place**
(never by renaming a new file over them: a mounted single file would keep showing the old one). Both are read on every
use, so a change needs no restart.

The environment can override the folders (`HOMEBOT_APP`, `HOMEBOT_DATA`, `HOMEBOT_CONFIG`) and the port
(`HOMEBOT_PORT`, 8000).

## Folders and containers (built: `agents/app-box.js`)

The agent service uses it for the gate, webhooks, the ask endpoint and notices. The screens and the agents' tools reach it
through `agents/app-api.js`, which also lists the old apps (`agents/apps.js`) not moved yet: those run, pause, mute
and delete as before, and cannot be changed; their pages are no longer served. Caddy sends an old `/apps/<id>/` link to
`/open-app`, so it ends at the app's plain link. The stand-in (`agents/fake-apps.js`) is this platform with docker pretended.

- `createAppBox()`: `test({id, files, calls, schedules, webhook})`, `create` / `update({id, name, files, secrets, schedules,
  webhook})`, `start` (also restart), `setDevices`, `stop`, `remove`, `get`, `list`, `logs`, `setSecret`, `pause`, `mute`,
  `setHook`, `setSchedule`, `setSettings`, `setClaude`, `runFlow`, `upcoming`, `files`, `checkData` / `checkFailed` / `watch`. `files` is a map of file name to text.
- A test builds `.tests/<hash>/app` (files and packages) and starts it on empty data with the app's settings and
  secrets. `create` and `update` move that very folder to `versions/<n>/`, so what was tested is what runs.
- An update starts beside the running container, on the same data, and takes its name only once healthy. A new version
  that fails may still have changed the data (a migration, say).
- Containers and networks are `<prefix>-<id>`, labelled `homebot.app=<prefix>`. Each network is a /28 of
  `<net>.0.0/16`. The environment sets `HOMEBOT_WEBAPPS`, `HOMEBOT_APP_PREFIX`, `HOMEBOT_APP_NET` (10.213),
  `HOMEBOT_APP_IMAGE`. No host port is published: the host reaches the container's own address on port 8000.
- After a crash Docker starts the container again; it counts as running once it has stayed up 10 s.
- Limits: 512 MB (1 GB with flows), 1 CPU, 256 processes, 10 MB of log, 1 GB of data (checked every minute by `watch`).
- Real containers: `test/stage.sh apps`.

## What a runner does (both languages)

One port, 8000:

- `GET /_homebot/health` answers `{"ok": true}`. `/_homebot/` belongs to Homebot.
- The app's routes, by convention under `/api/`.
- `ui/` at `/`, `index.html` for folders. Nothing outside it: no `..`, no links that lead out, and not `ui` itself
  being a link.
- Every failure is JSON `{"error": "..."}` with a fitting status; the app keeps running. Secret values are replaced by
  `•••` in the message (the container's own log is not filtered).

## An app in Python (built)

    from homebot import app, step, secret, data_dir

    @step
    def summarise(rows, *, limit=10):      # keyword-only arguments with plain defaults are the step's settings
        ...

    @app.get("/api/summary")               # what the page calls; app is a FastAPI app
    def summary():
        return summarise(load())

- A setting's value is what the caller passes, else the value saved under `settings.<function name>` in `app.json`,
  else the default. So step names are unique in an app.
- A route calls steps; it is not itself a `@step`.
- `secret("name")` raises a clear error when the secret is missing or empty.
- `data_dir` is the kept folder. SQLite from the standard library works there.
- Sample: `apps-runtime/examples/todo/`.
- Memory with FastAPI and uvicorn serving the sample: about 36 MiB. No Prefect process runs.

The old format (`run()` with `@flow`, `@task`, `Secret.load`, and `from homebot import notify, result`) keeps working,
so the existing scheduled app moves without a code change. Not carried over: the old page helper (`homebot.js`, `homebot.call`), which
the move command refuses.

## An app in Node.js (built)

Plain ES modules in `server.js`; no TypeScript, no build step, no web framework. `"backend": "server.js"` in
`app.json` picks it (default `main.py`). Packages go in `node_modules/` in the version folder.

    import { app, step, secret, dataDir, HttpError } from 'homebot';

    const summarise = step('summarise', (rows, { limit }) => ..., { settings: { limit: 10 } });

    app.get('/api/summary/{id}', ({ params, query, body, headers }) => summarise(load(params.id)));

- A step is `fn(input, settings)`: one input, and the settings (saved, else default; a second argument to the call
  wins). The first argument of `step` is its name and the key under `settings` in `app.json`.
- What a route returns is the JSON answer. `throw new HttpError(403, '...')` answers with that status.
- `body` is parsed JSON, or a `Buffer` for another content type. `node:sqlite` works in `dataDir`.
- Sample: `apps-runtime/examples/todo-node/`. `apps-runtime/test/shared.test.mjs` holds both languages to the same
  behaviour.

## Flows: schedules, webhooks, background jobs (built: `apps-runtime/python/homebot_flows.py`)

An app has flows when `main.py` has a `@flow`, or it has a `flows.py` (Node). Homebot then writes `"flows": true` in
`app.json`, gives the container 1 GB, and the runner starts `homebot_flows.py` beside the page (again if it ends).

- It runs Prefect's server and a runner on 127.0.0.1, with their database in `data/.homebot/`, and port 8001, which only
  Homebot and the app itself reach (Caddy passes visitors to 8000 only): `GET /health`, `POST /run/<flow>[?wait=s]`,
  `GET /runs/<id>`, `GET /upcoming`, `GET /failed?since=`, `POST /hook`. `/health` also names the flows, which the test
  keeps in `app.json` as `flowNames`.
- A flow is known by its function's name. `app.json`: `"schedules": {"run": {"cron", "timezone"}}`, `"webhook": "<flow>"`
  (else `run`), `"hook": "<token>"` when on, `"paused"`, `"muted"`, `"claude"`, `"claudeLimit"`, and
  `settings.<flow>` for its arguments. Changes are applied within a second or two, without a restart.
- One run of a flow at a time; the one left out is kept as cancelled. A webhook gets 409 instead.
- One container at a time runs the flows (a lock in `data/`): during an update the new version serves pages at once and
  takes over the flows when the old one is gone. A test container runs no schedule.
- A run cut off by a restart is marked crashed at the next start, or it would hold its flow's place for good.
- Registering the flows at a start, or changing a schedule, drops their coming runs. The app lays them out again itself
  (`POST /deployments/<id>/schedule`) before it says it is ready, from the moment *before* the change, so a run that fell
  due in between is made too. A run is not made twice. That moment is kept in `data/.homebot/since` until the runs are
  laid out, so a container stopped in between uses it at its next start. A mark can be old (Prefect failing for a long
  time), so a lay-out never starts before the latest time the schedule was due: at most one past run is made. At a
  start, the runner takes nothing until the lay-out is done and the older missed runs are cancelled.
- `test_9` in `python/test_flows.py` was flaky for two reasons. First it stopped the app before the run had been laid
  out. After that was fixed it passed 5 times in a row, but failed once in a later review. The cause, reproduced: its
  restarts crossed the due minute, where (1) the lay-out started from "now", so a run due in the gap was really lost (a
  fault in the app, fixed as above; `test_9b` and `test_9c` hold the app in such a gap and failed before the fix), and (2) a run that
  had already fired was no longer "scheduled" (a fault in the test: its run is now at least two minutes off, and it
  checks the restarts ended before it).
- A typed secret is copied into the app's own Prefect once; what the app saves later stays until another is typed.
- A route starts a job with `start("flow", **arguments)` and reads it with `run_state(id)` (`start`, `runState` in Node).
  A route calls steps, never a flow or task directly.
- Failed runs: Homebot asks each running app every minute, and tells once, unless the app is muted.
- The app's key (`ask.json`, mounted) opens `/notify/<app>`, `/ask/<app>` and `/record/<app>` only. `ask()` needs the app's Claude switch
  and counts against its daily limit (`usage.json` beside the app, out of its reach).
- Idle memory with flows: about 340 MB.

## The record of runs (built: `apps-runtime/python/record.py`, `node/record.js`, `agents/app-runs.js`)

What the run history reads now, and the canvas later.

- A run is one page request that runs a step or fails (other requests leave none), or one flow run. Its trigger is
  `page`, `schedule`, `webhook` or `hand`, and its name the route (`GET /api/items/{id}`) or the flow's function name.
- Its steps are the `@step` / `step()` calls, and in flows also `@task` and flows inside flows: name, status, start, end,
  input (without settings), output, error and printed lines (`print` in Python, `console` in Node; in a flow also what
  its logger gets). Flows are recorded by wrapping Prefect's engines (`record_flows.py`), so app code needs nothing.
- The runner reports the run **whole**, again after every change, with a rising `seq`; Homebot keeps the newest. So a
  report sent twice or late does no harm. It waits in `data/.homebot/outbox/` until Homebot has it (200 runs at most),
  and is sent beside the page by the page server, never by the request itself.
- It goes to `POST /record/<app>` on the ask endpoint with the app's key. Without the ask endpoint there is no history.
- A run that is going reports every 20 s. One still "running" and silent for 90 s reads as `cut` (a crash or a stop);
  a later report still replaces that.
- Homebot: `box.runs(id)` (newest first) and `box.runOf(id, run)`, one file each in `webapps/<id>/runs/`, never mounted.
  50 runs per trigger and name, 300 per app; values cut to about 4000 characters, 50 steps; 600 reports or 20 MB a
  minute per app.
- Secrets are replaced by `•••` in the runner and again in Homebot, before anything is cut. A secret the app renewed
  itself is known only inside its flow runs.
- All of it is what the app says: a screen shows it as text, never as HTML.

## The graph for the canvas (built: `apps-runtime/python/graph.py`, `node/graph.js`)

- `app_test` reads the code in the test container (`ast`, `acorn`; it is never run) and fails what it cannot show. Each
  language gives the same trees of calls; one walker makes the graph, so both give the same one.
- Kept as `graphs/<n>.json`, never mounted: `steps` (name, description, kind `web|data|claude|notification|code`,
  settings `{name, type, default}`, secrets, file, lines) and `paths`, one per route (`page`) and per flow (`flow`):
  `nodes` `{id, step, repeats?, groups?, loose?}` and `edges` `{from, to, label?}` from `start`. A step used twice is two
  nodes. A branch is its condition (`else`, `on error`) as the edge's label.
- `box.graph(id)` gives the running version's, each path with its `triggers` now (`page`, `schedule`, `webhook`, `job`,
  `hand`); null for a version kept before graphs.
- Refused: a step (or a helper that calls one) used other than by calling it by name, or called from a class or object;
  a step defined inside a function; two steps of one name; a path, step name or `start()` that is not a plain string.
- A run that reports a step or an order not in the graph sets `incomplete` (`canvasIncomplete` on the app).
- A loop or a helper is followed as written. A route added another way (`add_api_route`, `include_router(prefix=)`) is
  not seen; its runs mark the canvas incomplete.

## The canvas (built: `app/ui/app-canvas.js`, `lib/canvas.js`)

- `GET /api/apps/<id>/canvas[?run=<id>]` (`api.canvas`): the graph, the last 20 runs and one run's steps (status, time,
  error; no input or output), read from files only. Without `run` it is the newest run of the running version. A run of
  an older version brings that version's graph. The screen asks every 2 s, every 0.7 s while a run is going.
- `lib/canvas.js`: `layout` (one lane per path, a column by longest way from the trigger, long connections in rows of
  their own) and `runState` (the record names steps, not nodes: a step drawn twice is placed by what ran before it).
- A click or Enter on a trigger or step opens its panel (`app/ui/app-panel.js`; its forms, shared with the Settings tab,
  are `app/ui/app-forms.js`). Input and output come from `GET /api/apps/<id>/runs/<run>`; code is the step's lines of the
  running version's files, so a run of an older version shows neither code nor settings.
- `box.setSettings` refuses a changed value that does not fit the type in the running version's graph. An update drops
  saved values the new code no longer has or takes another type for, and names them in `app.json` `"dropped"` until the
  next save.
- **Change with agent** prefills a new chat with the app, the step and the failed run; `app_update` asks for approval
  unless the chat is in auto mode.

## Networks and the fence (built: `apps-runtime/fence.sh`, `agents/app-box.js`)

One Docker network per app with a small range set explicitly (such as a /28); Docker's default ranges are large and run
out after a few dozen networks.

Every container of an app, the install and test ones too, starts as root with only `NET_ADMIN`, `SETUID`, `SETGID` and
`SETPCAP`. The image's entrypoint sets the rules in the container's own network and then drops to the app's user with no
capability left, so the app cannot change them. A rule that cannot be set ends the start. The rules are set again on
every start, `docker restart` included.

- Open: answers to incoming requests, the container itself, the ask endpoint's address and port, the allowed devices,
  port 53 of a DNS server Docker asks from inside the container (a router, say), and the internet.
- Refused: private, Tailscale (100.64/10), link-local, multicast and reserved ranges, and every address of this machine,
  public ones too. All IPv6 except loopback.
- `app.json` `"devices": [{"address": "192.168.1.20", "port": 8123}]`, IPv4 only. Refused there: Homebot's own ports on
  this machine, loopback, Docker's networks and the apps' networks. `setDevices(id, devices)` checks the list, saves it
  and restarts a running app; the list is checked again at every start.
- The environment's ports are read for that check (`READER_PORT`, `AGENTS_PORT`, `DB_PORT`, `ASK_PORT`,
  `TMUXLAB_UPSTREAM`, `HOMEBOT_SITES`, plus 80, 443, 2019, 4200). A new port of Homebot's belongs in `homebotPorts`.
- The image's unit tests run without the fence by naming an `--entrypoint`.

## Addresses and sign-in

Browser → Caddy → `/gate` in the agent service (who is this, which app, wake it) → Caddy passes the request to the
container.

- Each app has `<app>.<Homebot name>` (one wildcard DNS entry) and a plain link: the usual Homebot address with a port of
  its own, which also works by IP address and over Tailscale. Ports are listed one by one in Caddy.
- The same host is **not** a boundary: browsers treat another port or a sub-name as the same site and send cookies.
  The protection is removing cookies both ways at Caddy, checking `Origin` and `Sec-Fetch-Site`, and `__Host-` cookies.
  The sign-in cookie changes, so everyone signs in once more.

## In the Android app (built: `android/.../Sites.java`, `MainActivity.java`)

- `Sites` says by the full address what a page is: Homebot, an app (a Homebot host with a pool port, or one label under a
  Homebot name on Homebot's port) or other. `build.sh` puts `HOMEBOT_APP_PORTS` into the APK.
- An app opens in a second WebView with no script bridge. The one Homebot page it may show is `/open-app`, for the
  sign-in. The bridge in Homebot's WebView answers only while its page is Homebot's.
- On a tailnet the built-in proxy also allows the pool's ports, and only tailnet hosts are sent through it.

## Access (built: `app/ui/app-forms.js`, `agents/gate.js`)

- The switches are fields of `app.json`: `anyone`, `devices`, `claude`, `claudeLimit`, beside `muted` and `awake`. Only
  `/api/apps/<id>/{anyone,devices,claude,mute,awake}` change them; no app tool does, and an update keeps them.
- `anyone` is read by the gate at every request: the app's address needs no cookie, the rule against foreign pages still
  holds, and such a visitor can wake a sleeping app. A connection already open (a WebSocket) lasts until it closes.

## Versions and going back (built: `agents/app-box.js`, `app/ui/app-versions.js`)

- Each update is a new `versions/<n>/` with an entry in `versions.json`. The newest 10 and the running one are kept.
- Before an update the container is paused and `data/` copied to `copies/`, the last 3 kept. `data/.homebot` (Prefect's
  database, the outbox) is left out of copies, so restoring one never runs anything again.
- `goBack` runs a kept version on today's data, or on the newest copy made when that version was left. Today's data then
  becomes a copy itself. Schedules and a webhook of flows that version does not have are dropped, as are settings its
  code does not take. A version that does not start changes nothing.

## Sleep and wake (built: `agents/app-box.js`, `agents/gate.js`)

- Every 10 s `box.tick()` stops apps unused for 30 minutes: no visit (the gate asking for the address), webhook, hand
  run or run record, no flow going or due (`GET :8001/busy`), and no open connection to port 8000 (`/proc/net/tcp`).
  `app.json` then says `"asleep": true`, and `"due"` holds the coming scheduled runs Prefect told.
- A scheduled app is woken 60 s before `due`. It does not sleep while the next run is under 2 minutes away or unknown.
  A change of schedule or switching it on again wakes it, so `due` is never stale.
- A wake starts a new container of the running version, once however many ask. The gate holds the request; a page visit
  longer than 2 s gets a "starting" page that reloads itself. A failed wake is not tried again for 30 s.
- `"awake": true` (Keep awake) never sleeps. An app with `"stopped"` (by the user, or over its data limit) is not woken.
- At the start of the flows, all but the latest missed scheduled run of each flow are cancelled.
- Homebot restarting counts every running app as just used.
- Time to wake, measured on the stage: page only 2.8 s (about 8 s the first time after a restart), with flows 11.4 s. Prefect adds about 290 MB.

## Moving old apps (built: `agents/move-apps.js`)

- `node agents/move-apps.js <app> [--check]`, run by the owner; steps and going back are in the guide.
- Progress is in `webapps/.moving/<app>.json`: `paused` (old one stopped, new one being made), `created`, `switched`
  (old deployment deleted). Before `switched` a failure puts the old app back; after it a rerun only finishes.
- The due time of the next scheduled run is read before pausing, since pausing drops it. It is run once on the new
  side unless the old worker had already taken it.
- The new app starts paused and is unpaused only after the old deployment is gone, so the two never both run.
- `box.create(args, seed)` and `box.discard(id)` are for this command only; no tool or route reaches them. `askSecret`
  in `app.json` names the secret that holds the app's own key, rewritten when `ASK_KEY` changes.
- A real run on a throwaway Prefect: `test/stage.sh move`.

## Run history

Kept by Homebot, so it shows while an app sleeps or is broken (built, above).

## Rules while building

- Never touch the live Prefect, its worker, `homebot-task`, the live agent service or a real app. Test
  against a stage with its own names, ports, networks and folders.
- `runTask` in `agents/apps.js` keeps behaving as it does now.
- The repository is public: only made-up apps, names and addresses.
- Desktop and phone change together.
- Containers share one kernel: strong separation for apps the user asked for, not a safe place for hostile software.

## The whole thing

One stage at a time: its folder, ports and container names are the same in every worktree, so `test/stage.sh` refuses
while another worktree's stage is running. Its compose project is named after the worktree.

`test/stage.sh whole` (after `up`): one app from a chat to asleep, woken, webhook, schedule and another app crashing, with
real containers, the stage's Caddy and a browser.
