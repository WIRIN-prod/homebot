// Two organisations, two teams and six people against a real server: what the ownership tests start from.
// Needs TEST_DATABASE_URL, like auth.test.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { mayWork } from '../access.js';
import { createAppOwners } from '../app-owners.js';
import { fakeApps } from '../fake-apps.js';
import { createGate } from '../gate.js';
import { createAuth, hashPassword } from '../auth.js';
import { createDb } from '../db.js';
import { fakeProvider } from '../fake.js';
import { createHub } from '../hub.js';
import { createNotices } from '../notices.js';
import { createPipelines } from '../pipelines.js';
import { createServer } from '../server.js';
import { createStore } from '../store.js';
import { createTables } from '../tables.js';
import { createTasks } from '../tasks.js';
import { createTeams } from '../teams.js';
import { createTicketDrafts } from '../ticket-drafts.js';
import { createDrafts } from '../workflow-drafts.js';
import { createWorkspace } from '../workspace.js';

export const url = process.env.TEST_DATABASE_URL;
export const PASSWORD = 'a long enough password';
const KEY = 'k'.repeat(16), cost = { N: 2 ** 10, r: 8, p: 1 };
export const run = async (at, sql, values) => { const c = new pg.Client({ connectionString: at }); await c.connect(); try { return (await c.query(sql, values)).rows; } finally { await c.end(); } };

export async function fresh(t) {
  const name = `o${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await run(url, `create database ${name}`);
  const at = new URL(url);
  at.pathname = `/${name}`;
  return { at: at.href, drop: () => run(url, `drop database ${name} with (force)`) };
}

// organisation one: its admin, ann and dave in team Red, bob in team Blue, vic who views Red. Another organisation: eve, its admin.
export async function setup(t, { board = false, apps: withApps = false, providers, server: more = {}, onServer = {} } = {}) {
  const { at, drop } = await fresh();
  const db = createDb(at);
  await db.ready();
  const sql = (text, values) => run(at, text, values);
  const person = async (org, email, role) => {
    const [{ id }] = await sql('insert into users (org_id, email) values ($1, $2) returning id', [org, email]);
    await sql('insert into memberships (org_id, user_id, role) values ($1, $2, $3)', [org, id, role]);
    await sql("insert into identities (org_id, user_id, provider, subject, secret) values ($1, $2, 'password', $3, $4)", [org, id, email, await hashPassword(PASSWORD, cost)]);
    return { id, email, who: { org, user: id } };
  };
  const [{ id: one }] = await sql('select id from orgs');
  const [{ id: two }] = await sql("insert into orgs (name) values ('Other') returning id");
  const people = {};
  for (const [name, org, role] of [['admin', one, 'admin'], ['ann', one, 'member'], ['bob', one, 'member'], ['dave', one, 'member'], ['vic', one, 'member'], ['eve', two, 'admin']]) {
    people[name] = await person(org, `${name}@example.test`, role);
  }
  const teams = createTeams(db);
  const red = (await teams.create(people.admin.who, { name: 'Red' })).id, blue = (await teams.create(people.admin.who, { name: 'Blue' })).id;
  for (const [name, team, role] of [['ann', red, 'member'], ['dave', red, 'member'], ['vic', red, 'viewer'], ['bob', blue, 'member']]) {
    await teams.setMember(people.admin.who, { team, person: people[name].id, role });
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-'));
  const folder = (name) => { const f = path.join(dir, name); fs.mkdirSync(f); return f; };
  const store = createStore(db), tables = createTables(db, dir), notices = createNotices({ keep: tables.keepNotices });
  const apps = withApps ? fakeApps({ notices }) : null;
  const hub = createHub(providers || { claude: fakeProvider('claude') }, { store, apps });
  let owners = null;
  const workspace = createWorkspace({ hub, file: path.join(dir, 'workspace.json'), every: 0, notices, tables, record: store.own, appOwner: (id) => owners?.of(id) });
  const auth = createAuth(db, { cost, site: 'https://home.test' });
  // the real app platform, with docker and the old apps' Prefect pretended
  let platform = {};
  if (apps) {
    owners = createAppOwners(db, apps.ids);
    platform = { apps, owners, gate: createGate({ box: apps.box, key: KEY, auth, may: owners.mayOpen, sites: 'https://home.test' }) };
  }
  const uploads = folder('uploads');
  // the board's two chats beside a form, as workflow-drafts.js and ticket-drafts.js open them
  const draft = () => workspace.createSession({ provider: 'claude', cwd: dir, workflow: 'w', name: 'draft' });
  let kept = { drafts: { chat: draft, owns: () => false }, ticketDrafts: { chat: draft, owns: () => false } };
  const runs = [];
  if (board) { // the real board, kept in the tables as the service keeps it
    const [{ user_id: first }] = await sql('select * from homebot_first_owner()');
    workspace.setFirst(first);
    await workspace.saved(); // the workspace first: what is on the board is filed as its project is
    const file = async (name) => ({ file: path.join(dir, name), keep: tables.keeper(name), initial: await tables.load(name) });
    const addWorktree = async (cwd, name) => { const d = path.join(dir, `wt-${name.replace(/\W+/g, '-')}`); fs.mkdirSync(d, { recursive: true }); return d; };
    const apps = { runTask: async (...a) => { runs.push(a); return { run: 'r' }; } };
    const tasks = createTasks({ workspace, hub, apps, addWorktree, reach: mayWork(db, workspace), notices, homebot: 'http://gw', key: 'k'.repeat(20), ...await file('tasks.json') });
    const helpers = { agent: () => 'claude', ready: () => ['claude'] };
    kept = { tasks, drafts: createDrafts({ workspace, hub, tasks, helpers, home: dir, ...await file('workflow-drafts.json') }),
      ticketDrafts: createTicketDrafts({ workspace, hub, tasks, helpers, ...await file('ticket-drafts.json') }),
      pipelines: createPipelines({ projects: () => workspace.view().projects, server: onServer, apps, notices, homebot: 'http://gw', key: 'k'.repeat(20), ...await file('pipelines.json') }) };
  }
  const server = createServer({ keyFile: path.join(dir, 'master.key'), hub, workspace, notices, key: KEY, auth, db, teams, identityKey: 'i'.repeat(32), library: folder('library'), uploads, ...kept,
    ...(platform.apps ? { apps: platform.apps, gate: platform.gate, appOwners: platform.owners } : {}), ...more });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(async () => { server.closeAllConnections(); server.close(); hub.close(); await workspace.saved(); await db.close(); await drop(); });
  const own = { origin: 'https://home.test', 'x-forwarded-host': 'home.test' };
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const p of Object.values(people)) {
    const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { authorization: `Bearer ${KEY}`, ...own }, body: JSON.stringify({ email: p.email, password: PASSWORD }) });
    p.cookie = r.headers.get('set-cookie')?.split(';')[0];
    assert.ok(p.cookie, `${p.email} signs in`);
  }
  const ask = (p, route, body) => fetch(base + route, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${KEY}`, ...own, cookie: p.cookie }, body: body && JSON.stringify(body) });
  const json = async (p, route, body) => (await ask(p, route, body)).json();
  const status = async (p, route, body) => { const r = await ask(p, route, body); await r.body?.cancel(); return r.status; };
  // an agent's tool call: that chat's own key, and no person's cookie
  const tool = async (chatId, route, body, key = hub.toolKey(chatId)) => {
    const r = await fetch(base + route, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  // a chat in a project, with a reply in the copy that search reads
  const chat = async (p, project, cwd, text) => {
    const made = await json(p, '/api/sessions', { provider: 'claude', cwd, project });
    const sent = await json(p, `/api/sessions/${made.session.id}/send`, { text });
    await workspace.saved();
    await store.save(sent.chat, { provider: 'claude', cwd, title: text, created: Date.now() }, 'v1', [{ id: 'u', kind: 'user', text }]);
    return { sid: made.session.id, id: sent.chat };
  };
  return { ...people, ...kept, ...platform, server, teams, uploads, base, dbUrl: at, tables, runs, red, blue, people, db, sql, ask, json, status, chat, tool, folder, dir, workspace, notices, store, hub };
}

export const project = (id, cwd, team) => ({ id, label: id, cwd, ...(team === undefined ? {} : { team }) });
