# Benchmark results

Measured on 2026-12-26 on commit `85b7dc2`, with `test/bench.sh` (full run) and `node test/bench/memory.mjs`, against
the targets in the [design note](superpowers/specs/2026-12-23-enterprise-design.md#targets).

**Every target is met, with stand-in agents.** Write requests pass narrowly (p95 495 ms against 500 ms), so a busier
machine could miss that one. This is one full run.

## Machine and limits

16 × AMD Ryzen 7 2700, 23 GB of memory, Docker with runc. The benchmark shared the machine with the live Homebot and
with the load generator, so times include that noise (load average at the end: 1.7 over 1 minute, 3.3 over 15). The
machine was quieter than during the earlier runs.

| Container | CPU limit | Memory limit | Peak memory | CPU, mean / peak (100% = one core) |
|---|---|---|---|---|
| Agent service | 4 | 2 GB | 566 MB | 61% / 269% |
| Postgres | 4 | 2 GB | 284 MB | 154% / 359% |
| Caddy | 2 | 512 MB | 108 MB | 9% / 25% |
| Terminals | 2 | 1 GB | 57 MB | 3% / 15% |
| Web pages | 1 | 512 MB | 63 MB | 1% / 60% |
| Load generator | 2 | 1 GB | not recorded | not recorded |

## Data and load

200 people (5 organisation admins) in 8 teams, 24 team projects and 200 private ones, 1,800 tickets, 10,000 chats with
1,000,000 messages, 600 open sessions, 50 schedules, 2,000 library files.

For 30 minutes: all 200 signed in with a live event stream open, each asking once every 5 seconds (75,871 requests),
10 terminals, a sign-in every 5 seconds, and 50 stand-in agents. Then one team asks for 75 agents while another asks
for one. The stand-in agents call no model and cost nothing.

## Targets

| Measure | Target | Measured | Met |
|---|---|---|---|
| Read requests, p95 | ≤ 300 ms | 141 ms | yes |
| Read requests, p99 | ≤ 1 s | 274 ms | yes |
| Write requests, p95 | ≤ 500 ms | 495 ms | yes |
| Sign-in, p95 | ≤ 1.5 s | 1.2 s | yes |
| Live event, agent to browser, p95 | ≤ 500 ms | 1 ms | yes |
| Chat search, p95 | ≤ 2 s | 469 ms | yes |
| Permission and ownership check, p95 | ≤ 20 ms | 16 ms | yes |
| Server errors | < 0.1% | 0 of 75,871 | yes |
| 50 agents at once; more wait, visibly, then run | all finish | 50 at once, 25 waited, all ran | yes |
| One team floods, another asks for one | starts within 10 s of a free place | at once | yes |
| Agent service memory | ≤ 1 GB | 566 MB | yes |
| Postgres memory | ≤ 1 GB | 284 MB | yes |
| Workspace first creation, p95 (10 tries, image already built) | ≤ 20 s | 5.5 s | yes |
| Workspace wake, p95 (10 tries) | ≤ 5 s | 2.5 s | yes |

The two workspace times come from `memory.mjs`, one workspace at a time, not from the loaded run.

## Response times

| Request | Count | Middle | p95 | p99 |
|---|---|---|---|---|
| Live event | 178,385 | 0 ms | 1 ms | 3 ms |
| Read: board | 7,236 | 64 ms | 183 ms | 307 ms |
| Read: chat list | 8,679 | 54 ms | 150 ms | 278 ms |
| Read: file | 2,877 | 30 ms | 123 ms | 260 ms |
| Read: files | 5,809 | 46 ms | 146 ms | 312 ms |
| Read: notices | 5,710 | 38 ms | 140 ms | 257 ms |
| Read: older messages | 5,806 | 52 ms | 168 ms | 302 ms |
| Read: page | 1,439 | 19 ms | 58 ms | 141 ms |
| Read: terminals | 2,916 | 21 ms | 61 ms | 136 ms |
| Read: workspace | 25,094 | 38 ms | 133 ms | 261 ms |
| Search | 2,113 | 255 ms | 469 ms | 2.0 s |
| Sign-in | 560 | 709 ms | 1.2 s | 2.6 s |
| Stream opened | 250 | 180 ms | 341 ms | 914 ms |
| Terminal opened | 10 | 59 ms | 236 ms | 236 ms |
| Terminal, first output | 10 | 95 ms | 173 ms | 173 ms |
| Write: new chat | 126 | 81 ms | 676 ms | 769 ms |
| Write: send | 3,050 | 231 ms | 604 ms | 1.1 s |
| Write: session | 2,141 | 41 ms | 139 ms | 249 ms |
| Write: ticket | 2,179 | 36 ms | 143 ms | 251 ms |

## What the benchmark led to fixing

The first runs did not meet most targets, and until 2026-12-26 read and write times still missed. The numbers above
include these changes:

- the agent service stopped when a project chat ran while another waited;
- the database pool was too small for this many people;
- the permission checks now take fewer database queries;
- database just-in-time compiling is off (it added about half a second to some queries);
- message search by people who are not admins uses a cheaper row-level rule (migration 023);
- lists that were rebuilt in full for every request are now read directly, and repeated file writes are combined;
- the queries asked on nearly every request are planned once for each connection (migration 027);
- an open chat stream asks only about its own chat;
- permission checks no longer wait behind slow writes, which have connections of their own.

## Size of a server for 50 real agents

**Worked out, not tested.** Measured: an idle workspace takes 18 MB, and an agent process waiting for its first message
adds 201 MB (Claude Code), 287 MB (Codex) or 203 MB (OpenCode). No model was asked.
These figures are from 2026-12-24. On 2026-12-26 the same script gave 91, 279 and 260 MB; the table keeps the higher
Claude Code figure.

| 50 agents | Memory for the agents | Plus Homebot itself (about 1 GB) |
|---|---|---|
| Idle | 11 to 15 GB | 12 to 16 GB |
| During a short turn (the design note's peaks, 144 to 621 MB) | 8 to 32 GB | 9 to 33 GB |

Idle memory was measured here and the turn peaks earlier, in a different set-up, which is why a Claude turn comes out
lower than an idle Claude process. Read the two together: allow **at least 32 GB, and 48 to 64 GB** for work that
builds or runs tests, which this does not measure. The default limit on running agents (free memory ÷ 1.5 GB) allows
50 only with about 75 GB free; on a smaller server the limit has to be set by hand. CPU was not estimated.

## Running it

- `test/bench.sh quick`, before each release: less data (2,000 chats, 100,000 messages), 2 minutes of load; about 10
  minutes in all when images have to be built.
- `test/bench.sh`: the full run above, about 45 minutes. `test/bench.sh down` removes what a stopped run left.
- It needs 10 GB of free memory, stops itself if free memory drops below 3 GB, and exits with an error when a target is
  missed.
