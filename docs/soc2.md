# SOC 2 readiness: controls, evidence and gaps

This is a working list for a company preparing for a SOC 2 examination. **It is not a certification, an attestation or
a claim of compliance.** Only an independent auditor can report on that, and the report is about a company and its
running system, not about a piece of software.

The criteria are the AICPA's *2017 Trust Services Criteria (With Revised Points of Focus — 2022)*, read from
[the AICPA's published PDF](https://assets.ctfassets.net/rb9cdnjh59cm/5jT1narHNQNzt4JGlkd1gr/248661d08e42531329d147782a6f8854/Trust-services-criteria.pdf)
on 2026-12-24. The wording below is our own short summary; read the source for what each one asks. Covered: security
(CC1 to CC9), availability (A1) and confidentiality (C1). Processing integrity and privacy are left out, though a
company that holds personal data may have to add privacy.

"Company" means whoever runs this Homebot. "Homebot" means something this software could still do.

## Gaps, most important first

| # | Gap | Whose to close |
|---|---|---|
| 1 | No policies, risk assessment, named owners or management review. Most of CC1 to CC5 rests on these. | Company |
| 2 | No incident response plan: who decides, who is told, by when, and what is written down. | Company |
| 3 | No automatic vulnerability detection: no dependency, image or code scanning, and no patch schedule for the server, Docker, gVisor, base images or the agent programs. | Homebot (scans), company (patching) |
| 4 | The **host workspace** of an upgraded one-person install runs agents as the server's user, with no isolation. A company has to [move out of it](guide.md#moving-into-a-workspace) before inviting anyone. Workspaces under `runc` instead of gVisor share the server's kernel. | Company |
| 5 | Two-step sign-in is optional until an administrator requires it. There is no company sign-in (SSO) and no automatic removal when someone leaves: an administrator removes them by hand. | Company (require it, leaver process), Homebot (SSO) |
| 6 | Workspaces and apps can reach the public internet, so an agent or app can send out what it can read. There is no screen for a list of allowed addresses, and no switch that turns Auto mode off for everyone. | Homebot |
| 7 | The database, workspace volumes, app folders and uploads are not encrypted on disk by Homebot (stored secrets and backup sets are). | Company (disk encryption) |
| 8 | The audit log stays on the same server. Its check finds changed or missing rows, but not a rewrite by whoever owns the database. Webhook calls, and what is typed in an open terminal, are not in it. | Homebot (ship it elsewhere), company (export it) |
| 9 | No separation of duties is enforced: the person who makes a change can also merge it and approve its deploy. The Homebot repository itself runs no tests or review automatically. | Company (branch protection, reviewers), Homebot (checks on every change) |
| 10 | One server, no failover. Daily backups have to be switched on, copies off the server are not made, and restore drills leave no record unless someone writes one. | Company |
| 11 | Capacity is not measured against the [design targets](superpowers/specs/2026-12-23-enterprise-design.md#targets), and nothing forecasts it. | Homebot (benchmark), company (forecast) |
| 12 | No periodic access review or reminder for one, and no history of past access lists. | Company (keep each download) |
| 13 | Deletion does not reach the host workspace's files, OpenCode's own transcript database or apps still on Prefect. Copies held by model providers are outside Homebot. Nothing labels data as confidential. | Homebot, company (providers, classification) |
| 14 | No vendor reviews: model providers, GitHub, ntfy, the mail server, anyone holding backups. | Company |
| 15 | No security training, background checks or signed acceptable-use rules. No outside auditor engaged. | Company |

## Security (common criteria)

### CC1 to CC5: how the company is run

| Criteria | Asks, in short | What Homebot contributes | What is left (company) |
|---|---|---|---|
| CC1.1 to CC1.5 | integrity, oversight, structure, competent and accountable people | named accounts and roles (`agents/permissions.js`), and an audit log that ties actions to a person (`agents/audit.js`) | code of conduct, oversight, org chart, hiring, training |
| CC2.1 to CC2.3 | good information, shared inside and outside | **Status** screen and alerts (`app/ui/status.js`, `agents/health.js`); members are told administrators can read their chats (`app/ui/reads-notice.js`); [`SECURITY.md`](../SECURITY.md) says how to report a flaw; [the guide](guide.md) | policies, how staff and customers are told of duties and incidents |
| CC3.1 to CC3.4 | objectives, risks, fraud, changes that matter | a [threat model](superpowers/specs/2026-12-23-enterprise-design.md#threat-model) of the software, with what it does not defend against | the company's own risk assessment, repeated on change |
| CC4.1, CC4.2 | check that controls work, report what fails | tests of the boundaries (`agents/test/boundaries.test.js`), audit log check (`agents/audit-check.js`) | scheduled control reviews and a tracker for findings |
| CC5.1 to CC5.3 | choose controls and put them in policy | this list | the policies and procedures themselves |

### CC6: access

| Criterion | Asks, in short | What Homebot does, and what shows it |
|---|---|---|
| CC6.1 | logical access controls over data and systems | Email and password (`scrypt`, 12 characters at least), sign-in attempt limits, sessions that end after 7 days unused or 14 days (`agents/auth.js`, `agents/test/auth.test.js`). Optional two-step sign-in that can be required (`agents/totp.js`). A permission on every route, refused unless listed (`agents/permissions.js`, `agents/test/permissions.test.js`), and row-level security in the database (`agents/migrations/007_teams.sql`, `agents/test/ownership.test.js`). Secrets encrypted with AES-256-GCM (`agents/secrets.js`, `agents/test/secrets.test.js`). |
| CC6.2 | register and authorise users, remove their access | Accounts only by an administrator's one-use invitation (the first account aside); removing or suspending a person ends sessions, live connections, runs, schedules and their workspace (`agents/removal.js`, `agents/test/removal.test.js`). |
| CC6.3 | give and change access by role, least privilege | Organisation and team roles (`agents/permissions.js`, **Customize → People** and **Teams**); role changes, removals and invitations are recorded; the most sensitive ones need a sign-in from the last 15 minutes. |
| CC6.4 | physical access | Nothing. Company, or its hosting provider. |
| CC6.5 | protect hardware and data until they can no longer be read | Deletion of a removed person's or archived team's data (`agents/data-delete.js`). Disposal of disks and backup media is the company's. |
| CC6.6 | protect against threats from outside | HTTPS through Caddy (`Caddyfile`; its own certificate authority unless you change it), loopback-only services behind it, attempt limits, request limits (`agents/queue.js`). Firewall and network exposure are the company's. |
| CC6.7 | control data leaving or moving | Permissions on export and others' chats; export downloads only by who asked, for a limited time (`agents/data-export.js`, `agents/test/data.test.js`); encrypted backup sets (`agents/backup.js`). Outbound internet is open: gap 6. |
| CC6.8 | stop unauthorised or malicious software | Agents, terminals and pipelines in containers with no added rights, under gVisor, with a network fence (`agents/workspaces.js`, `test/escapes.mjs`); apps in their own containers (`agents/app-box.js`). Uploads are not scanned for malware. |

### CC7: watching and responding

| Criterion | Asks, in short | What Homebot does, and what shows it | Left |
|---|---|---|---|
| CC7.1 | find new weaknesses and risky configuration changes | settings and provider changes are recorded; dependency versions are locked (`package-lock.json`, `agents/package-lock.json`) | gap 3 |
| CC7.2 | watch for anomalies | metrics, health checks and alerts for failed or late backups, a full disk, an audit log that does not add up, many failed requests or sign-ins (`agents/health.js`, `agents/metrics.js`, `agents/test/health.test.js`); optional tracing (`lib/trace.js`) | someone to act on alerts; an outside monitor for a whole-server failure |
| CC7.3, CC7.4 | judge security events and respond to incidents | the audit log to investigate with; ending sessions, suspending people (`agents/removal.js`), rotating the master key (`agents/rotate-key.js`); private reporting (`SECURITY.md`) | the incident plan (gap 2) |
| CC7.5 | recover from incidents | tested restore (`agents/backup.js`), update that rolls itself back (`agents/update.js`) | post-incident review |

### CC8 and CC9: change and risk

| Criterion | Asks, in short | What Homebot does, and what shows it | Left |
|---|---|---|---|
| CC8.1 | authorise, test and approve changes | numbered database migrations; an update backs up first and goes back on failure (`agents/update.js`, `agents/test/upgrade.test.js`); pipelines that test and wait for an OK before deploying (`agents/pipelines.js`); tests run with `npm test` | written change process, required review (gap 9) |
| CC9.1 | reduce the risk of disruption | backups, restore, queues and budgets (`agents/queue.js`, `agents/budgets.js`) | continuity plan, insurance |
| CC9.2 | manage vendors and partners | the provider and subscription choices are written down in the [design note](superpowers/specs/2026-12-23-enterprise-design.md#agent-accounts) | vendor reviews and contracts (gap 14) |

## Availability

| Criterion | Asks, in short | What Homebot does, and what shows it | Left |
|---|---|---|---|
| A1.1 | watch and plan capacity | limits and fair queues for agents, builds, check runs and workspaces (`agents/queue.js`, `agents/test/queue.test.js`); disk and memory figures in the metrics; disk-full alert | measured targets and forecasting (gap 11) |
| A1.2 | backups and recovery arrangements | one encrypted set of database, files and volumes, with a daily timer to switch on (`agents/backup.js`, `agents/homebot-backup.timer`); administrators are told when one fails or is late; `/healthz` and `/readyz` | off-server copies, power and hardware, failover (gap 10) |
| A1.3 | test the recovery plan | `backup.js verify` checks a set opens; `backup.js restore` checks every part and compares row counts; automated tests (`agents/test/backup.test.js`) | scheduled drills on real data, written down |

## Confidentiality

| Criterion | Asks, in short | What Homebot does, and what shows it | Left |
|---|---|---|---|
| C1.1 | identify and protect confidential information | every record has an owner; private by default, with administrators' reading of chats recorded (`agents/test/admin-reads.test.js`); secrets hidden in logs and errors (`agents/hide.js`); traces carry no message text (`lib/trace.js`); shared model keys never enter a workspace (`agents/agent-accounts.js`) | classification and handling rules |
| C1.2 | dispose of it | delete a person or team's data after 7 days, replayed after a restore; optional clearing by age (`agents/data-delete.js`, **Customize → Data**, `agents/test/data.test.js`) | retention periods the company commits to; gap 13 |

## Evidence Homebot can produce

| Evidence | How | Limits |
|---|---|---|
| Access list: people, organisation role, teams and team roles, status, two-step sign-in, last use | **Customize → People → Access list (CSV)** (phone: **Settings → People**), administrators only; each download is recorded | As of now, not history: keep each download. Last use is the last request on a sign-in; webhooks and app pages do not count. Removed people are in the audit log, not the list. |
| Audit log: sign-ins, roles, people, secrets set and used, commands, deploys, merges, settings, chat reads, exports | **Customize → Audit log**: filter, then **CSV** or **JSON lines** | Kept 365 days unless set otherwise (90 at least) |
| Audit log integrity | `node --env-file="$HOME/.config/homebot/agents.env" agents/audit-check.js` | Gap 8 |
| Backup and restore record | the dated sets; `backup.create` and `backup.restore` rows in the audit log; `backup-status.json` (last run only); `agents/backup.js verify <set>` | A drill's result is not kept |
| Health and monitoring | **Customize → Status**; Prometheus metrics on `127.0.0.1:9464/metrics` | Homebot keeps no metric history |
| Data export and deletion | **Customize → Data**; deletions are listed there and in `deletions.jsonl` | |
| Cost and usage by person and team | **Usage** screens, CSV | |
| Test results | `npm test` in the root and in `agents/`; `test/stage.sh boundaries` and `test/stage.sh workspaces` | Run by hand; save the output |
| Scan and audit results | `npm audit` in the root, `agents/` and `tmuxlab/`, by hand. Security review reports are kept by the operator, outside this public repository. | Homebot runs no scans itself (gap 3) |

See [the guide](guide.md#export-deletion-and-retention) for export, deletion and retention, and
[Backups and updates](guide.md#backups-and-updates) for the commands.
