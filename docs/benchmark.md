# Benchmark results

Measured on 2026-12-27 on commit `3e65a9b`, with three full runs of `test/bench.sh`, against the targets in the
[design note](superpowers/specs/2026-12-23-enterprise-design.md#targets). The two workspace times are from
`node test/bench/memory.mjs` on 2026-12-26 and were not measured again.

**Writes now have room: p95 was 374, 186 and 188 ms against a target of 500 ms (495 ms before).** Not every target was
met in any of the three runs, with stand-in agents. The machine was not quiet: another ticket's test stage was running
beside most of each run.

| Run | Load average, median / highest | Write p95 | Write: send p95 | Targets missed |
|---|---|---|---|---|
| 1 | 6.8 / 18.6 | 374 ms | 755 ms | read p95 347 ms, read p99 3.0 s, sign-in p95 2.5 s, server errors 0.22% |
| 2 | 8.1 / 12.7 | 186 ms | 265 ms | sign-in p95 2.2 s |
| 3 | 5.1 / 12.0 | 188 ms | 293 ms | sign-in p95 2.6 s, read p99 1.2 s |

In run 1 the load average jumped from 6 to 18 and, in the same minute, the agent service could not get a database
connection within 10 s: 998 such log lines, all within two minutes, then none. The stand-in agents whose live streams
were lost did not report their replies again. Runs 2 and 3 had no server errors. The jump is the likely cause, but
this was not proven. The run before these changes (2026-12-26, load 1.7 over 1 minute at its end) met every target,
with sign-in at 1.2 s: sign-in is mostly password hashing and slows with a busy processor.

The numbers below are from run 2 unless they say otherwise.

## Machine and limits

16 × AMD Ryzen 7 2700, 23 GB of memory, Docker with runc. The benchmark shared the machine with the live Homebot, the
load generator and other work, so times include that noise.

| Container | CPU limit | Memory limit | Peak memory | CPU, mean / peak (100% = one core) |
|---|---|---|---|---|
| Agent service | 4 | 2 GB | 440 MB | 60% / 284% |
| Postgres | 4 | 2 GB | 275 MB | 151% / 376% |
| Caddy | 2 | 512 MB | 106 MB | 8% / 17% |
| Terminals | 2 | 1 GB | 53 MB | 3% / 20% |
| Web pages | 1 | 512 MB | 65 MB | 1% / 15% |
| Load generator | 2 | 1 GB | not recorded | not recorded |

## Data and load

200 people (5 organisation admins) in 8 teams, 24 team projects and 200 private ones, 1,800 tickets, 10,000 chats with
1,000,000 messages, 600 open sessions, 50 schedules, 2,000 library files.

For 30 minutes: all 200 signed in with a live event stream open, each asking once every 5 seconds (75,897 requests),
10 terminals, a sign-in every 5 seconds, and 50 stand-in agents. Then one team asks for 75 agents while another asks
for one. The stand-in agents call no model and cost nothing.

## Targets

| Measure | Target | Measured | Met |
|---|---|---|---|
| Read requests, p95 | ≤ 300 ms | 172 ms | yes |
| Read requests, p99 | ≤ 1 s | 482 ms | yes |
| Write requests, p95 | ≤ 500 ms | 186 ms | yes |
| Sign-in, p95 | ≤ 1.5 s | 2.2 s | **no** |
| Live event, agent to browser, p95 | ≤ 500 ms | 1 ms | yes |
| Chat search, p95 | ≤ 2 s | 465 ms | yes |
| Permission and ownership check, p95 | ≤ 20 ms | 18 ms | yes |
| Server errors | < 0.1% | 0 of 75,897 | yes |
| 50 agents at once; more wait, visibly, then run | all finish | 50 at once, 25 waited, all ran | yes |
| One team floods, another asks for one | starts within 10 s of a free place | at once | yes |
| Agent service memory | ≤ 1 GB | 440 MB | yes |
| Postgres memory | ≤ 1 GB | 275 MB | yes |
| Workspace first creation, p95 (10 tries, image already built) | ≤ 20 s | 5.5 s | yes |
| Workspace wake, p95 (10 tries) | ≤ 5 s | 2.5 s | yes |

The two workspace times come from `memory.mjs`, one workspace at a time, not from the loaded run.

## Response times

| Request | Count | Middle | p95 | p99 |
|---|---|---|---|---|
| Live event | 179,944 | 0 ms | 1 ms | 3 ms |
| Read: board | 7,233 | 60 ms | 133 ms | 310 ms |
| Read: chat list | 8,703 | 51 ms | 118 ms | 305 ms |
| Read: file | 2,831 | 29 ms | 84 ms | 246 ms |
| Read: files | 5,758 | 43 ms | 113 ms | 269 ms |
| Read: notices | 5,793 | 38 ms | 251 ms | 695 ms |
| Read: older messages | 5,814 | 49 ms | 128 ms | 296 ms |
| Read: page | 1,417 | 19 ms | 72 ms | 320 ms |
| Read: terminals | 2,916 | 20 ms | 68 ms | 208 ms |
| Read: workspace | 25,140 | 38 ms | 245 ms | 671 ms |
| Search | 2,138 | 279 ms | 465 ms | 2.0 s |
| Sign-in | 560 | 738 ms | 2.2 s | 3.3 s |
| Stream opened | 250 | 184 ms | 351 ms | 705 ms |
| Terminal opened | 10 | 293 ms | 492 ms | 492 ms |
| Terminal, first output | 10 | 318 ms | 450 ms | 450 ms |
| Write: new chat | 126 | 80 ms | 563 ms | 565 ms |
| Write: send | 3,076 | 73 ms | 265 ms | 988 ms |
| Write: session | 2,145 | 38 ms | 93 ms | 293 ms |
| Write: ticket | 2,111 | 34 ms | 90 ms | 289 ms |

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
- permission checks no longer wait behind slow writes, which have connections of their own;
- permission checks no longer wait for the notices list to be written (2026-12-27). Only the two requests that list
  notices do. That wait was the largest part of "send" and "new chat". In a short instrumented run, "send" waited
  525 of its 843 ms on average in that step before the change, and 124 of 228 ms after it. What is left there is mostly
  chats being started many at once, whose owners are written one after another.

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
