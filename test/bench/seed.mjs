// Made-up data for the benchmark copy, written straight to its database and disk before its agent service starts.
import crypto from 'node:crypto';
import fs from 'node:fs';
import pg from '/node_modules/pg/lib/index.js';
import { hashPassword } from '/src/agents/auth.js';
import { migrate } from '/src/agents/db.js';
import { BOARD, DEFAULT } from '/src/agents/tasks.js';

const [USERS, CHATS, ITEMS, TICKETS] = ['USERS', 'CHATS', 'ITEMS', 'TICKETS'].map((k) => Number(process.env[`SCALE_${k}`]));
const TEAMS = 8, PASSWORD = 'bench-passphrase-0123';
const url = process.env.DATABASE_URL;
await migrate(url);
const db = new pg.Client({ connectionString: url });
await db.connect();
const q = async (sql, values) => (await db.query(sql, values)).rows;
if (Number((await q('select count(*) as n from users'))[0].n)) { await db.end(); process.exit(0); } // already seeded

const [{ id: org }] = await q('select id from orgs');
const secret = await hashPassword(PASSWORD); // the real cost, one hash for all
const users = [];
await q('begin');
for (let i = 0; i < USERS; i++) {
  const email = `u${i}@bench.test`;
  const [{ id }] = await q("insert into users (org_id, email, name, created) values ($1, $2, $3, now() + make_interval(secs => $4)) returning id", [org, email, `Person ${i}`, i]);
  await q('insert into memberships (org_id, user_id, role, created) values ($1, $2, $3, now() + make_interval(secs => $4))', [org, id, i < 5 ? 'admin' : 'member', i]);
  await q("insert into identities (org_id, user_id, provider, subject, secret) values ($1, $2, 'password', $3, $4)", [org, id, email, secret]);
  users.push(id);
}
const teams = [];
for (let t = 0; t < TEAMS; t++) {
  const [{ id }] = await q('insert into teams (org_id, name) values ($1, $2) returning id', [org, `Team ${t}`]);
  teams.push(id);
}
for (let i = 0; i < USERS; i++) await q('insert into team_members (org_id, team_id, user_id, role) values ($1, $2, $3, $4)', [org, teams[i % TEAMS], users[i], i < TEAMS ? 'admin' : 'member']);

const record = (table, id, user, team, pos, body) => q(`insert into ${table} (id, org_id, user_id, team_id, pos, body) values ($1, $2, $3, $4, $5, $6)`, [id, org, user, team, pos, JSON.stringify(body)]);
// three projects for each team and one private one for each person
const projects = [];
const addProject = async (id, user, team) => {
  const cwd = `/data/docs/projects/${id}`;
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(`${cwd}/README.md`, `# ${id}\n`);
  const p = { id, label: id, cwd, by: user, ...(team ? { team } : {}) };
  await record('projects', id, user, team, projects.length, p);
  projects.push(p);
};
for (let t = 0; t < TEAMS; t++) for (let n = 0; n < 3; n++) await addProject(`t${t}-p${n}`, users[t], teams[t]);
for (let i = 0; i < USERS; i++) await addProject(`own${i}`, users[i], null);

// tickets, on the team boards
const numbers = teams.map(() => 1);
for (let n = 0; n < TICKETS; n++) {
  const t = n % TEAMS, p = projects[t * 3 + (Math.floor(n / TEAMS) % 3)], id = `t_${crypto.randomBytes(5).toString('hex')}`, at = Date.now() - n * 60_000;
  await record('tickets', id, p.by, teams[t], n, { id, n: numbers[t]++, author: 'you', by: p.by, created: at, updated: at, type: 'story', priority: 'medium', labels: ['bench'], points: 3,
    title: `Ticket ${n}: tidy the report`, text: 'The report should show totals by month. '.repeat(6), project: p.id, parent: '', after: [], column: n % 5 ? 'done' : 'backlog' });
}
await record('boards', 'main', users[0], null, 0, { scope: '', board: BOARD, next: 1, v: 4 });
await record('workflows', `/${DEFAULT.id}`, users[0], null, 0, { scope: '', workflow: DEFAULT });
for (let t = 0; t < TEAMS; t++) {
  await record('boards', teams[t], users[t], teams[t], t + 1, { scope: teams[t], board: BOARD, next: numbers[t], team: true });
  await record('workflows', `${teams[t]}/${DEFAULT.id}`, users[t], teams[t], 0, { scope: teams[t], workflow: DEFAULT });
}

// past chats and what was said in them: CHATS each, ITEMS messages each
await q(`insert into chats (key, provider, cwd, title, created, version, user_id, org_id)
  select 'claude:seed-' || u.i || '-' || c, 'claude', '/data/docs/projects/own' || u.i, 'Chat ' || c || ' of person ' || u.i,
    (extract(epoch from now()) * 1000)::bigint - (c * ${USERS} + u.i) * 60000, 'kept', u.id, $2
  from unnest($1::uuid[]) with ordinality as x(id, n), lateral (select x.id, x.n - 1 as i) u, generate_series(0, ${CHATS - 1}) c`, [users, org]);
await q(`insert into items (chat, seq, id, parent, body)
  select c.key, s, 'm' || s, '', json_build_object('id', 'm' || s, 'kind', case when s % 2 = 0 then 'user' else 'assistant' end,
    'text', 'Please look at the ' || (array['parser','report','invoice','login','export','backup','chart','queue'])[1 + (s + length(c.key)) % 8] || ' module. ' || md5(c.key || s) || repeat(' It reads the file and checks each line.', 4)
      || case when s = 7 and right(c.key, 2) = '-3' then ' zebrafish' else '' end)
  from chats c, generate_series(0, ${ITEMS - 1}) s`);
// three open sessions each, a schedule for every fourth person, some notices
for (let i = 0; i < USERS; i++) {
  for (let n = 0; n < 3; n++) {
    const id = `s_${crypto.randomBytes(6).toString('hex')}`, p = projects[TEAMS * 3 + i];
    await record('open_chats', id, users[i], null, i * 3 + n, { id, project: p.id, mode: 'ask', model: '', effort: '', chat: `claude:seed-${i}-${n}`, named: true, created: Date.now(), provider: 'claude', cwd: p.cwd, name: `Open chat ${n}`, by: users[i] });
  }
  if (i % 4 === 0) await record('schedules', `sc_${i}`, users[i], null, i, { id: `sc_${i}`, by: users[i], project: `own${i}`, provider: 'claude', chat: '', text: 'Summarise the day', at: Date.now() + 30 * 86_400_000, repeat: '', mode: 'ask' });
}
await q('commit');
await db.query('analyze');
await db.end();

// the file library
for (let d = 0; d < 20; d++) {
  fs.mkdirSync(`/data/docs/library/area${d}`, { recursive: true });
  for (let f = 0; f < 100; f++) fs.writeFileSync(`/data/docs/library/area${d}/note-${f}.md`, `# Note ${d}.${f}\n\n${'Some words about the work.\n'.repeat(20)}`);
}
fs.mkdirSync('/data/home', { recursive: true });
console.log(`seeded: ${USERS} people, ${TEAMS} teams, ${projects.length} projects, ${TICKETS} tickets, ${USERS * CHATS} chats, ${USERS * CHATS * ITEMS} messages, 2000 files`);
