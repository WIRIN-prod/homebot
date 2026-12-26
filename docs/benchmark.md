# Benchmark results

Measured on 2026-12-24 with `test/bench.sh` (full run) and `node test/bench/memory.mjs`, against the targets in the
[design note](superpowers/specs/2026-12-23-enterprise-design.md#targets).

The full run was made before the audit screen, backups and data deletion (#128, #132) were merged in. A quick run of
the merged code missed the same three targets and met the rest, with slower reads: p95 788 ms, p99 2.6 s, write p95
1.3 s. One short run cannot tell how much of that is the added permission query and how much is noise.

A quick run on 2026-12-26, after the audit fixes: the same three targets missed and every other one met, with no server
errors; read p95 938 ms, p99 2.9 s, write p95 2.1 s. That is slower than the runs above. It was one two-minute run on a
machine also running the live Homebot and others, so it does not say how much is noise.

**Read and write times miss their targets. Every other target measured is met, with stand-in agents.**

## Machine and limits

16 × AMD Ryzen 7 2700, 23 GB of memory, Docker with runc. The benchmark shared the machine with the live Homebot and
with the load generator, so times include that noise (load average at the end: 3.0 over 1 minute, 6.4 over 5).

| Container | CPU limit | Memory limit | Peak memory | CPU, mean / peak (100% = one core) |
|---|---|---|---|---|
| Agent service | 4 | 2 GB | 450 MB | 63% / 304% |
| Postgres | 4 | 2 GB | 301 MB | 264% / 420% |
| Caddy | 2 | 512 MB | 122 MB | 8% / 17% |
| Terminals | 2 | 1 GB | 55 MB | 3% / 66% |
| Web pages | 1 | 512 MB | 66 MB | 1% / 16% |
| Load generator | 2 | 1 GB | not recorded | not recorded |

## Data and load

200 people (5 organisation admins) in 8 teams, 24 team projects and 200 private ones, 1,800 tickets, 10,000 chats with
1,000,000 messages, 600 open sessions, 50 schedules, 2,000 library files.

For 30 minutes: all 200 signed in with a live event stream open, each asking once every 5 seconds (75,846 requests),
10 terminals, a sign-in every 5 seconds, and 50 stand-in agents. Then one team asks for 75 agents while another asks
for one. The stand-in agents call no model and cost nothing.

## Targets

| Measure | Target | Measured | Met |
|---|---|---|---|
| Read requests, p95 | ≤ 300 ms | 562 ms | **no** |
| Read requests, p99 | ≤ 1 s | 1.5 s | **no** |
| Write requests, p95 | ≤ 500 ms | 1.2 s | **no** |
| Sign-in, p95 | ≤ 1.5 s | 1.1 s | yes |
| Live event, agent to browser, p95 | ≤ 500 ms | 1 ms | yes |
| Chat search, p95 | ≤ 2 s | 1.5 s | yes |
| Permission and ownership check, p95 | ≤ 20 ms | 16 ms | yes |
| Server errors | < 0.1% | 0 of 75,846 | yes |
| 50 agents at once; more wait, visibly, then run | all finish | 50 at once, 25 waited, all ran | yes |
| One team floods, another asks for one | starts within 10 s of a free place | at once | yes |
| Agent service memory | ≤ 1 GB | 450 MB | yes |
| Postgres memory | ≤ 1 GB | 301 MB | yes |
| Workspace first creation, p95 (10 tries, image already built) | ≤ 20 s | 4 s | yes |
| Workspace wake, p95 (10 tries) | ≤ 5 s | 1.2 s | yes |

The two workspace times come from `memory.mjs`, one workspace at a time, not from the loaded run.

## Response times

| Request | Count | Middle | p95 | p99 |
|---|---|---|---|---|
| Live event | 176,957 | 0 ms | 1 ms | 3 ms |
| Read: board | 7,144 | 90 ms | 727 ms | 1.8 s |
| Read: chat list | 8,659 | 74 ms | 585 ms | 1.5 s |
| Read: file | 2,852 | 45 ms | 517 ms | 1.5 s |
| Read: files | 5,793 | 64 ms | 568 ms | 1.6 s |
| Read: notices | 5,896 | 56 ms | 562 ms | 1.5 s |
| Read: older messages | 5,830 | 73 ms | 743 ms | 1.8 s |
| Read: page | 1,476 | 22 ms | 150 ms | 435 ms |
| Read: terminals | 2,963 | 25 ms | 152 ms | 337 ms |
| Read: workspace | 25,019 | 55 ms | 534 ms | 1.5 s |
| Search | 2,162 | 267 ms | 1.5 s | 3.8 s |
| Sign-in | 560 | 597 ms | 1.1 s | 1.9 s |
| Stream opened | 250 | 131 ms | 1.1 s | 1.1 s |
| Terminal opened | 10 | 54 ms | 81 ms | 81 ms |
| Terminal, first output | 10 | 82 ms | 113 ms | 113 ms |
| Write: new chat | 126 | 86 ms | 365 ms | 387 ms |
| Write: send | 3,027 | 316 ms | 2.1 s | 4.3 s |
| Write: session | 2,072 | 59 ms | 573 ms | 1.8 s |
| Write: ticket | 2,130 | 78 ms | 566 ms | 1.5 s |

## Why reads and writes are slow

Postgres is the busy part (2.6 of its 4 cores on average). The largest single cost is the query that works out what
each request's person may see: 17 ms on average at this size, under row-level security, on nearly every request. New
indexes did not shorten it when tried. The next step would be to keep its answer for a short time, which changes how
soon a removed permission takes effect, so it needs its own decision.

The middle times are all well under the targets; the misses are in the slowest 5%.

## What the benchmark led to fixing

The first runs did not meet most targets. The numbers above include these changes:

- the agent service stopped when a project chat ran while another waited;
- the database pool was too small for this many people;
- the permission checks now take fewer database queries;
- database just-in-time compiling is off (it added about half a second to some queries);
- message search by people who are not admins uses a cheaper row-level rule (migration 023);
- lists that were rebuilt in full for every request are now read directly, and repeated file writes are combined.

## Size of a server for 50 real agents

**Worked out, not tested.** Measured: an idle workspace takes 18 MB, and an agent process waiting for its first message
adds 201 MB (Claude Code), 287 MB (Codex) or 203 MB (OpenCode). No model was asked.

| 50 agents | Memory for the agents | Plus Homebot itself (about 1 GB) |
|---|---|---|
| Idle | 11 to 15 GB | 12 to 16 GB |
| During a short turn (the design note's peaks, 144 to 621 MB) | 8 to 32 GB | 9 to 33 GB |

Idle memory was measured here and the turn peaks earlier, in a different set-up, which is why a Claude turn comes out
lower than an idle Claude process. Read the two together: allow **at least 32 GB, and 48 to 64 GB** for work that
builds or runs tests, which this does not measure. The default limit on running agents (free memory ÷ 1.5 GB) allows
50 only with about 75 GB free; on a smaller server the limit has to be set by hand. CPU was not estimated.

## Running it

- `test/bench.sh quick`, before each release: less data (2,000 chats, 100,000 messages), 2 minutes of load; about 10 minutes in
  all when images have to be built. Its run on the same day missed the same three targets (read p95 550 ms, p99 2.5 s,
  write p95 1.1 s) and met the rest.
- `test/bench.sh`: the full run above, about 45 minutes. `test/bench.sh down` removes what a stopped run left.
- It needs 10 GB of free memory, stops itself if free memory drops below 3 GB, and exits with an error when a target is
  missed, so while reads and writes miss, check which targets the report marks.
