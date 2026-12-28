# Worker Trials (Stage 0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Answer, with real containers and real agents, the six questions the new architecture depends on, before any of Homebot changes.

**Architecture:** Each question gets one small script in `trials/` that starts its own throwaway containers, prints one JSON line for each check, and removes what it made. A shared helper holds the container options. Results go into the design document. Only Task 1 changes code of Homebot.

**Tech Stack:** Node 24, Docker 29 with gVisor (`runsc` release-20261228.0), `@connectrpc/connect-node`, `@anthropic-ai/claude-agent-sdk` 0.3, Codex 0.179, OpenCode 2.6.

**Spec:** `docs/superpowers/specs/2026-12-28-microservices-design.md`, sections 3, 7, 9 and 10.

Later stages each get their own plan, written with these results: 1 worker, 2 Compose, 3 a worker for each project, 4 models and apps, 5 clean-up.

## Global Constraints

- Work on branch `homebot/worker-trials` in its own worktree. Push every commit. Nothing is deployed, and `trials/` is not merged into `main`.
- Never touch the live Homebot, its database, its tmux sessions, real project folders, or containers not named `hbtrial-*`.
- In every shell: `unset DATABASE_URL AGENTS_KEY ASK_KEY ASK_BIND HOMEBOT_SITES HOMEBOT_APP_SITES; export PREFECT_API=http://127.0.0.1:1`.
- Do not restart Docker. `/etc/docker/daemon.json` changes only in Task 6, after the owner says yes; then `systemctl reload docker`.
- Containers run with `--runtime runsc`, user 1000, `--cap-drop ALL`, `--security-opt no-new-privileges`, unless the trial is about that option. Total memory of trial containers at one time: 6 GB at most.
- Every trial prints `{"check": string, "ok": boolean, "detail": string}` for each check and exits 1 when one fails. A failed check is a result, not something to work around.
- No key or token is printed, committed or put on a command line.

## Review Focus

1. A connection that drops halfway through an event: the event arrives once, whole. (Task 3)
2. An approval answered twice, from phone and computer: the first counts, the second is told so. (Task 3)
3. A project folder with spaces and non-English letters in its name. (Task 2)
4. A program that starts many small processes quickly, not one big one. (Task 5)
5. A worker that went to sleep while a program still held a file open: the file is whole after waking. (Task 2)

## Files

| File | For |
|---|---|
| `trials/box.mjs` | `box()`, `check()`, clean-up; used by all |
| `trials/folder.mjs` | Task 2 |
| `trials/host.mjs`, `trials/survive.mjs` | Task 3: the small worker program, and the trial |
| `trials/proto/worker.proto`, `trials/line.mjs` | Task 4 |
| `trials/limits.mjs` | Task 5 |
| `trials/docker-inside.mjs` | Task 6 |
| `trials/signin.mjs` | Task 7 |

---

### Task 1: Finish the network fence under gVisor

**Files:**
- Modify: `agents/workspaces.js` (`wanted`), `apps-runtime/fence.sh`, `docs/guide.md`, `test/workspace-real.mjs`
- Test: `agents/test/workspace-manager.test.js`

**Interfaces:**
- Consumes: commits `a477a08` and `eb932e4` of branch `homebot/gvisor-fence-net-raw`.
- Produces: workspaces that start fenced under `runsc`; the process limit held by `--ulimit nproc`.

- [ ] **Step 1:** Cherry-pick the two commits onto `homebot/worker-trials`. Leave `69b29fd`, which is only a note.
- [ ] **Step 2: Write the failing test** in `agents/test/workspace-manager.test.js`: `under gVisor the process limit is the user's, with room above it`. For `processes: 300` and runtime `runsc`, assert the arguments hold `--ulimit nproc=300:300` and `--pids-limit 2048`; under `runc`, `--pids-limit 300` and no `--ulimit`.
- [ ] **Step 3:** `cd agents && node --require ../test/tmp-dir.js --test test/workspace-manager.test.js`. Expected: the new test fails.
- [ ] **Step 4: Implement** in `wanted`: under `runsc`, `--pids-limit` is the larger of 2048 and `processes + 1024`.
- [ ] **Step 5:** Run it again. Expected: all pass.
- [ ] **Step 6:** In `test/workspace-real.mjs`, make an empty answer to the process count a failure, since a dead container now passes. Split the memory check off under the name `limits: memory`.
- [ ] **Step 7:** Run `test/stage.sh workspaces`, `test/stage.sh agents-real` and `test/stage.sh apps`, one after another (they share ports). Expected: all pass but `limits: memory`, which Task 5 answers. Record every other failure as it is.
- [ ] **Step 8: Commit** `Workspaces: hold the process limit under gVisor` and push.

### Task 2: A mounted project folder

**Files:** Create `trials/box.mjs`, `trials/folder.mjs`

**Interfaces:**
- Produces: `box({ name, image = 'homebot-stage-workspace', runtime = 'runsc', memoryMb = 1024, mounts = [], args = [], cmd }): Promise<{ name, exec(cmd: string[], opts?: { input?: string, ms?: number }): Promise<{ code, out, err }>, stop(), start(), remove() }>`; `check(name: string, ok: boolean, detail = ''): void`; `cleanUp(): Promise<void>`, also run on exit and Ctrl+C. `mounts` are `{ from, to, readOnly? }`.

The project is a repository made for the trial under `/tmp/hbtrial-project/`, with a second one beside it.

- [ ] **Step 1: Write the checks** in `folder.mjs`:
  - `same path: git status and commit work in the folder and in a worktree made on the server`
  - `owner: a file made in the box belongs to user 1000 on the server`
  - `other project: its path does not exist in the box`
  - `link out: a link to /etc/hostname of the server shows the box's own file`
  - `name: a folder called "Prøve og test" works the same`
  - `sleep: 200 lines appended with fsync, box stopped halfway and started, no line is cut`
  - `sqlite: two programs in one box, 3000 writes each, 6000 rows`
  - `hook: a git hook written in the box runs on the server when git commit is used there` (expected true: it proves the warning in section 9)
- [ ] **Step 2:** `node trials/folder.mjs`. Expected: fails, `box` is not defined.
- [ ] **Step 3: Implement `box.mjs`** with `docker run -d`, `docker exec -i` and the options in Global Constraints.
- [ ] **Step 4:** Run it. Expected: exit 0 in under a minute. `docker ps -a --filter name=hbtrial` prints nothing afterwards.
- [ ] **Step 5: Commit** `Trial: a mounted project folder` and push.

### Task 3: Agents outlive Homebot

**Files:** Create `trials/host.mjs` (runs in the box), `trials/survive.mjs`

**Interfaces:**
- Consumes: `box`, `check`.
- Produces, on `/tmp/host.sock` in the box, one JSON object a line:
  - in: `{ id, open: { chat, agent: 'claude'|'codex'|'opencode', cwd } }`, `{ id, send: { chat, text } }`, `{ id, answer: { chat, ask, allow } }`, `{ id, after: { chat, n } }`
  - out: `{ re: id, ok, error? }` and `{ chat, n, event }`, with `event` as the providers in `agents/claude.js`, `agents/codex.js` and `agents/opencode.js` give it, or `{ ask }`
  - events of a chat are appended to `$HOME/.homebot/events/<chat>.jsonl` before they are sent. An `id` already handled gets its first answer again.

The host imports the three providers of `agents/` unchanged. Models are answered by the stand-in that `test/workspace-agents-real.mjs` uses, so nothing is spent.

- [ ] **Step 1: Write the checks** in `survive.mjs`, each for all three agents:
  - `reply: the line is cut after event 3; on return with after 3 the rest comes in order, none twice, none missing`
  - `half event: the line is cut in the middle of an event; it then arrives once, whole`
  - `approval: asked while the line is down, still open after it, and "allow" runs the command`
  - `answered twice: the second answer gets ok false and "already answered"`
  - `sent twice: the same id sent twice reaches the agent once`
  - `restart of the box: the chat resumes and knows what was said`
- [ ] **Step 2:** `node trials/survive.mjs`. Expected: every check fails, there is no host.
- [ ] **Step 3: Implement `host.mjs`.** The socket carries no life of the agent: closing it stops nothing.
- [ ] **Step 4:** Run it. Expected: exit 0. Any agent that cannot do a check is written down with the reason.
- [ ] **Step 5:** Once by hand with a real Claude sign-in in a box (Task 7 gives the token): one approval through a cut line.
- [ ] **Step 6: Commit** `Trial: agents outlive the connection` and push.

### Task 4: One gRPC line

**Files:** Create `trials/proto/worker.proto`, `trials/line.mjs`, `trials/package.json` (`@connectrpc/connect`, `@connectrpc/connect-node`, `@bufbuild/protobuf`, and `@bufbuild/buf`, `@bufbuild/protoc-gen-es` for development)

**Interfaces:**
- Produces: package `homebot.worker.v1`, `service Worker { rpc Chat(stream ToChat) returns (stream FromChat); rpc Run(RunRequest) returns (RunReply); rpc Read(ReadRequest) returns (stream Piece); }`. The server listens on a socket file in the box; the client reaches it through one `docker exec -i` whose input and output are given to `http2.connect` by `createConnection`.

- [ ] **Step 1: Write the checks** in `line.mjs`:
  - `both ways: 1000 messages each way on one Chat, in order`
  - `beside: Run p95 under 20 ms while Read sends 50 MB`
  - `slow reader: a Chat nobody reads for 5 s does not hold up Run, and the box grows by less than 64 MB`
  - `cut: the exec is killed; the client says so within 2 s and a new line works`
  - `old and new: a server without the field RunRequest.limit answers a client that sends it`
  - `contract: buf breaking refuses a removed field and accepts an added one`
  - `size: a message over 4 MB is refused, and the line lives`
- [ ] **Step 2:** Run it. Expected: fails, no server.
- [ ] **Step 3: Implement** server and client with `connectNodeAdapter` and `createGrpcTransport`. If `createGrpcTransport` cannot take a connection of ours, try `@grpc/grpc-js` and record which one worked and why.
- [ ] **Step 4:** Run it. Expected: exit 0 in under a minute.
- [ ] **Step 5: Commit** `Trial: one gRPC line into a gVisor box` and push.

### Task 5: Limits for each chat

**Files:** Create `trials/limits.mjs`

**Interfaces:**
- Produces: `watch({ limitMb, processes, every = 100, onOver(group, why) })` in `trials/host.mjs`, going over `/proc` by process group.

- [ ] **Step 1: Write the checks**, in a box of 2 GB with a limit of 700 MB and 100 processes for each group, 5 runs each. A neighbour group must live and answer in all of them:
  - `one big program`
  - `many small: 60 programs of 30 MB started within a second`
  - `files in /tmp: 900 MB written` (expected to be missed; then record what does catch it)
  - `fork bomb`
  - `a real build is left alone: npm ci and npm run build of a copy of this repository, limit 2.5 GB in a box of 4 GB`
  - `cost: the watcher uses under 3% of a core with 200 processes`
- [ ] **Step 2:** Run it. Expected: fails, no `watch`.
- [ ] **Step 3: Implement `watch`.**
- [ ] **Step 4:** Run it. Expected: each check has an answer in under three minutes; a miss is recorded.
- [ ] **Step 5: Commit** `Trial: limits for each chat` and push.

### Task 6: Docker inside a worker

**Files:** Create `trials/docker-inside.mjs`, `trials/docker-inside.Dockerfile`

- [ ] **Step 1: Ask the owner** before changing the server: a second runtime, `runsc-docker`, in `/etc/docker/daemon.json` with `--net-raw` and `--allow-packet-socket-write`, then a reload. The present `runsc` stays as it is. No answer means this task is skipped.
- [ ] **Step 2: Write the checks:**
  - `docker run hello-world works in the box`
  - `docker compose up starts Postgres and a small web server, and one reaches the other`
  - `a program in the box reaches the web server`
  - `docker build of a two-line Dockerfile works`
  - `fence: from a container in the box, the server's own addresses and the home network cannot be reached`
  - `server: docker ps on the server does not show the inner containers`
  - `limits: inner containers count towards the box's memory`
- [ ] **Step 3: Implement**, following gVisor's guide (`https://gvisor.dev/docs/tutorials/docker-in-gvisor/`): `dockerd --iptables=false --ip6tables=false`, storage without the containerd snapshotter. List every capability it needed beyond Task 1.
- [ ] **Step 4:** Run it. The `fence` check decides: when it fails, the answer is no.
- [ ] **Step 5: Commit** `Trial: Docker inside a worker` and push.

### Task 7: Your own sign-in in several workers

**Files:** Create `trials/signin.mjs`

- [ ] **Step 1: The owner** runs `claude setup-token` in their own terminal and puts the token into `~/.config/homebot/trial-claude-token`, readable only by them. For Codex, they sign in once in each of the two boxes. No answer means only API keys are recorded as working.
- [ ] **Step 2: Write the checks**, with the token given through the environment of `docker exec`, never as an argument: `claude: two boxes answer at the same time`, `claude: the first still answers after the second was used`, `codex: both boxes still answer after one hour`, `opencode: the same with its own sign-in`.
- [ ] **Step 3:** Run it. It uses a few short answers of the owner's plan.
- [ ] **Step 4:** Delete the token file. Tell the owner how to revoke the token.
- [ ] **Step 5: Commit** `Trial: one sign-in in two workers` and push.

### Task 8: Write the answers down

**Files:** Modify `docs/superpowers/specs/2026-12-28-microservices-design.md`

- [ ] **Step 1:** Add a table `Results of stage 0` to section 3: question, yes or no, figures, what it changes.
- [ ] **Step 2:** Correct sections 7, 9 and 10 wherever an answer was no. A change to what the owner decided is put to them first.
- [ ] **Step 3:** `docker ps -a --filter name=hbtrial` prints nothing, `/tmp/hbtrial-*` is gone, and `https://homebot.local:18443/healthz` answers 200.
- [ ] **Step 4: Commit** `Design: results of the trials` and push. Then write the plan for stage 1.
