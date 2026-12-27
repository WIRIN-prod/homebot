// Who may see and write projects, chats, schedules and notices: two people, two teams, two organisations, on every
// route that serves them. Needs TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ownersOnly } from '../access.js';
import { createDb } from '../db.js';
import { createStore } from '../store.js';
import { createHub } from '../hub.js';
import { goBack } from '../move-back.js';
import { createNotices } from '../notices.js';
import { createWorkspace } from '../workspace.js';
import { createTables } from '../tables.js';
import { fakeProvider } from '../fake.js';
import { fresh, project, run, setup, url } from './two-orgs.js';

const seen = async (s, p) => {
  const w = await s.json(p, '/api/workspace');
  return { projects: w.projects.map((x) => x.id).sort(), sessions: w.sessions.map((x) => x.id).sort(), schedules: w.schedules.length };
};

test('a private project, chat and schedule are there for their person only', { skip: !url }, async (t) => {
  const s = await setup(t);
  const cwd = s.folder('ann');
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [project('mine', cwd)] }), 200);
  const mine = await s.chat(s.ann, 'mine', cwd, 'zebra secret');
  assert.ok((await s.json(s.ann, '/api/schedules', { project: 'mine', provider: 'claude', text: 'later', at: Date.now() + 100_000, repeat: 'daily' })).schedule);
  const [schedule] = s.workspace.view().schedules;

  assert.deepEqual(await seen(s, s.ann), { projects: ['mine'], sessions: [mine.sid], schedules: 1 });
  assert.equal((await s.json(s.ann, '/api/chats/search?q=zebra')).chats.length, 1);
  assert.ok((await s.json(s.ann, '/api/chats')).chats.some((c) => c.id === mine.id));

  const reads = [`/api/chats/${mine.id}/events`, `/api/chats/${mine.id}/older`, `/api/chats/${mine.id}/inside`, `/api/chats/${mine.id}/last`,
    `/api/files?cwd=${encodeURIComponent(cwd)}`, `/api/changes?cwd=${encodeURIComponent(cwd)}`, `/api/memory?cwd=${encodeURIComponent(cwd)}`, `/api/diff?cwd=${encodeURIComponent(cwd)}`, `/api/catalog?provider=claude&cwd=${encodeURIComponent(cwd)}`];
  const writes = [
    ...['send', 'resume', 'unwait', 'fork', 'close'].map((a) => [`/api/sessions/${mine.sid}/${a}`, { text: 'hi', action: 'now' }]),
    [`/api/sessions/${mine.sid}`, { name: 'taken' }], [`/api/sessions/${mine.sid}`, { shared: true }],
    ['/api/sessions', { chat: mine.id }], ['/api/sessions', { provider: 'claude', cwd, project: 'mine' }],
    ...['stop', 'answer', 'unqueue', 'restart', 'control'].map((a) => [`/api/chats/${mine.id}/${a}`, { decision: 'allow', askId: 'x', action: 'compact' }]),
    ['/api/schedules', { remove: schedule.id }], ['/api/schedules', { chat: mine.id, text: 'x', at: Date.now() + 100_000, repeat: 'once' }],
    ['/api/schedules', { project: 'mine', provider: 'claude', text: 'x', at: Date.now() + 100_000, repeat: 'once' }],
    ['/api/shell', { cwd, command: 'id' }], ['/api/memory', { cwd, body: 'x' }],
  ];
  // another team's member, the same team's member (the project is private), and another organisation's administrator
  for (const other of [s.bob, s.dave, s.eve]) {
    assert.deepEqual(await seen(s, other), { projects: [], sessions: [], schedules: 0 }, other.email);
    assert.deepEqual((await s.json(other, '/api/chats')).chats, [], other.email);
    assert.deepEqual((await s.json(other, '/api/chats/search?q=zebra')).chats, [], other.email);
    assert.deepEqual(await s.json(other, '/api/build?project=mine'), { build: null });
    // another organisation is refused the server's files and settings outright, before any question of whose
    const elsewhere = other === s.eve, files = /^\/api\/(files|changes|memory|diff)\?/;
    if (elsewhere) assert.equal(await s.status(other, `/api/git?cwd=${encodeURIComponent(cwd)}`), 403);
    else assert.deepEqual(await s.json(other, `/api/git?cwd=${encodeURIComponent(cwd)}`), { repo: false });
    for (const route of reads) assert.equal(await s.status(other, route), elsewhere && files.test(route) ? 403 : 404, `${other.email} reads ${route}`);
    for (const [route, body] of writes) assert.ok([400, 403, 404].includes(await s.status(other, route, body)), `${other.email} writes ${route} ${JSON.stringify(body)}`);
    // saving their own list neither touches nor takes over hers
    assert.equal(await s.status(other, '/api/projects', { projects: [] }), 200);
    assert.equal(await s.status(other, '/api/projects', { projects: [project('mine', s.dir)] }), 409);
  }
  assert.equal(s.workspace.view().projects[0].cwd, cwd);
  assert.equal(s.workspace.view().sessions.length, 1);
  assert.equal(s.workspace.view().schedules.length, 1);
  // the administrator sees the project; the chat is not among theirs, and reading it is another matter (admin-reads.test.js)
  assert.deepEqual(await seen(s, s.admin), { projects: ['mine'], sessions: [], schedules: 0 });
  assert.deepEqual((await s.json(s.admin, '/api/chats/search?q=zebra')).chats, []);
  // closed, it is still hers alone
  await s.status(s.ann, `/api/sessions/${mine.sid}/close`, {});
  for (const other of [s.bob, s.eve]) assert.equal(await s.status(other, `/api/chats/${mine.id}/older`), 404);
  assert.equal(await s.status(s.ann, `/api/chats/${mine.id}/older`), 200);
  assert.equal(await s.status(s.ann, '/api/sessions', { chat: mine.id }), 200);
});

test('a chat in a team project is private until shared, and shared it is only read', { skip: !url }, async (t) => {
  const s = await setup(t);
  const cwd = s.folder('red');
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [project('red', cwd, s.red)] }), 200);
  for (const p of [s.ann, s.dave, s.vic, s.admin]) assert.deepEqual((await seen(s, p)).projects, ['red'], p.email);
  for (const p of [s.bob, s.eve]) assert.deepEqual((await seen(s, p)).projects, [], p.email);

  const hers = await s.chat(s.ann, 'red', cwd, 'walrus plan');
  assert.deepEqual((await seen(s, s.dave)).sessions, []);
  assert.equal(await s.status(s.dave, `/api/chats/${hers.id}/older`), 404);

  assert.equal(await s.status(s.ann, `/api/sessions/${hers.sid}`, { shared: true }), 200);
  for (const p of [s.dave, s.vic]) {
    const w = await s.json(p, '/api/workspace');
    assert.deepEqual(w.sessions.map((x) => [x.id, x.readOnly, x.canShare]), [[hers.sid, true, undefined]], p.email);
    assert.equal(await s.status(p, `/api/chats/${hers.id}/older`), 200);
    assert.equal((await s.json(p, '/api/chats/search?q=walrus')).chats[0].readOnly, true);
    for (const [route, body] of [[`/api/sessions/${hers.sid}/send`, { text: 'x' }], [`/api/sessions/${hers.sid}/close`, {}], [`/api/sessions/${hers.sid}`, { shared: false }], [`/api/chats/${hers.id}/stop`, {}], ['/api/sessions', { chat: hers.id }]]) {
      assert.equal(await s.status(p, route, body), 403, `${p.email} ${route}`);
    }
  }
  for (const p of [s.bob, s.eve]) assert.equal(await s.status(p, `/api/chats/${hers.id}/older`), 404);
  // the folder of a chat you may only read is one you may not change: a viewer has no other way to it
  for (const [route, body] of [['/api/shell', { cwd, command: 'id' }], ['/api/git/commit', { cwd, message: 'm' }], ['/api/git/push', { cwd }], ['/api/memory', { cwd, body: 'x' }]]) {
    assert.equal(await s.status(s.vic, route, body), 404, `viewer ${route}`);
  }

  // an open stream ends when the sharing does
  const stream = await s.ask(s.dave, `/api/chats/${hers.id}/events`);
  assert.equal(stream.status, 200);
  assert.equal(await s.status(s.ann, `/api/sessions/${hers.sid}`, { shared: false }), 200);
  await stream.text();
  assert.equal(await s.status(s.dave, `/api/chats/${hers.id}/older`), 404);

  // a viewer reads the team's project and changes nothing in it; neither may move it out of the team
  assert.equal(await s.status(s.vic, '/api/projects', { projects: [] }), 403);
  assert.equal(await s.status(s.vic, '/api/projects', { projects: [{ ...project('red', s.dir, s.red) }] }), 403);
  assert.equal(await s.status(s.vic, '/api/sessions', { provider: 'claude', cwd, project: 'red' }), 400);
  assert.equal(await s.status(s.dave, '/api/projects', { projects: [project('red', cwd)] }), 200);
  assert.equal(s.workspace.view().projects[0].team, s.red, 'no team named: it stays where it is');
});

test('a chat beside a board form is its opener’s', { skip: !url }, async (t) => {
  const s = await setup(t);
  for (const route of ['/api/workflows/w/chat', '/api/ticket-draft/chat']) {
    const { session } = await s.json(s.ann, route, {});
    assert.ok((await s.json(s.ann, '/api/workspace')).steps.some((x) => x.id === session.id), route);
    assert.ok(!(await s.json(s.bob, '/api/workspace')).steps.some((x) => x.id === session.id), route);
  }
});

test('only its person, or whoever leads its team, says who sees a project', { skip: !url }, async (t) => {
  const s = await setup(t);
  const cwd = s.folder('red');
  await s.status(s.ann, '/api/projects', { projects: [project('red', cwd, s.red)] });
  assert.equal(await s.status(s.dave, '/api/projects', { projects: [project('red', cwd, s.blue)] }), 403);
  assert.equal(await s.status(s.dave, '/api/projects', { projects: [project('red', cwd, '')] }), 403);
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [project('red', cwd, '')] }), 403, 'who made it, but not the team’s lead');
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [] }), 403, 'nor may a member remove it');
  const viewed = s.workspace.projects().map((p) => ({ ...p, fav: true }));
  assert.equal(await s.status(s.vic, '/api/projects', { projects: viewed }), 403, 'a viewer marks nothing for everyone');
  assert.equal(await s.status(s.admin, '/api/projects', { projects: s.workspace.projects().map((p) => ({ ...p, team: '' })) }), 200);
  assert.deepEqual((await seen(s, s.dave)).projects, []);
});

test('notices reach the person, or the team of the project, and nobody else', { skip: !url }, async (t) => {
  const s = await setup(t);
  await s.status(s.ann, '/api/projects', { projects: [project('red', s.folder('red'), s.red)] });
  await s.status(s.bob, '/api/projects', { projects: [project('bobs', s.folder('bobs'))] });
  s.notices.add({ kind: 'done', title: 'for ann', url: '/', to: s.ann.id });
  s.notices.add({ kind: 'board', title: 'for red', url: '/', project: 'red' });
  s.notices.add({ kind: 'board', title: 'bob alone', url: '/', project: 'bobs' });
  s.notices.add({ kind: 'failed', title: 'nobody named', url: '/' });
  const titles = async (p) => (await s.json(p, '/api/workspace')).notices.map((n) => n.title);
  const phone = async (p) => (await s.json(p, '/api/notices?after=0&off=')).notices.map((n) => n.title);
  for (const [p, want] of [[s.ann, ['for ann', 'for red']], [s.dave, ['for red']], [s.bob, ['bob alone']], [s.admin, ['nobody named']], [s.eve, []]]) {
    assert.deepEqual(await titles(p), want, p.email);
    assert.deepEqual(await phone(p), want, p.email);
  }
  // ntfy is the owner's topic
  const sent = [];
  const tell = ownersOnly((n) => sent.push(n.title), { workspace: s.workspace, owner: async () => s.admin.id });
  for (const n of [{ title: 'unnamed' }, { title: 'bobs', project: 'bobs' }]) await tell(n);
  assert.deepEqual(sent, ['unnamed']);
});

test('what only the agents’ own files know is the owner’s', { skip: !url }, async (t) => {
  const s = await setup(t);
  const id = await s.hub.create({ provider: 'claude', cwd: s.dir, text: 'from a terminal' });
  assert.equal(await s.status(s.admin, `/api/chats/${id}/older`), 200);
  assert.ok((await s.json(s.admin, '/api/chats')).chats.some((c) => c.id === id));
  for (const p of [s.ann, s.eve]) {
    assert.equal(await s.status(p, `/api/chats/${id}/older`), 404);
    assert.deepEqual((await s.json(p, '/api/chats')).chats, []);
  }
});

test('today’s workspace.json and chats move over with nothing lost, and back', { skip: !url }, async (t) => {
  const { at, drop } = await fresh();
  const db = createDb(at);
  t.after(async () => { await db.close(); await drop(); });
  await db.ready();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'move-')), file = path.join(dir, 'workspace.json');
  const before = {
    projects: [{ id: 'p2', label: 'Second', cwd: dir, fav: true }, { id: 'p1', label: 'First', cwd: '' }],
    sessions: [{ id: 's_1', project: 'p2', chat: 'claude:a', name: 'half an emoji \ud83d and \u0000', mode: 'ask', created: 1 }],
    schedules: [{ id: 'r_1', text: 'later', at: 5, repeat: 'once' }],
    limits: { claude: { at: 9, tries: 1 } },
  };
  fs.writeFileSync(file, JSON.stringify(before));
  const store = createStore(db);
  await store.save('claude:a', { provider: 'claude', cwd: dir, title: 'A', created: 1 }, 'v1', [{ id: 'u', kind: 'user', text: 'kept' }]);
  assert.equal(await createTables(db, dir).load('workspace.json'), undefined, 'nobody to own it yet: the file stays in use');

  const [{ id: org }] = await run(at, 'select id from orgs');
  const [{ id: user }] = await run(at, "insert into users (org_id, email) values ($1, 'a@example.test') returning id", [org]);
  await run(at, "insert into memberships (org_id, user_id, role) values ($1, $2, 'admin')", [org, user]);
  const tables = createTables(db, dir);
  assert.deepEqual(await tables.load('workspace.json'), before);
  assert.deepEqual(await store.load('claude:a', 'v1'), [{ id: 'u', kind: 'user', text: 'kept' }]);
  // a change goes to the tables, and the old file is left as it was
  const changed = { ...before, projects: [before.projects[1]] };
  tables.keeper('workspace.json')(changed, () => assert.fail('the file is no longer written'));
  await tables.saved();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), before);

  assert.equal(await goBack(at, dir), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), changed);
  assert.equal((await run(at, "select relrowsecurity as on from pg_class where relname = 'chats'"))[0].on, false, 'the version before reads the copies again');
  // and over once more, from the file as it now is
  assert.deepEqual(await createTables(db, dir).load('workspace.json'), changed);
});

test('many changes at once are written together, and the last one is what is kept', { skip: !url }, async (t) => {
  const s = await setup(t);
  const state = { projects: [], sessions: [], schedules: [] };
  const keep = s.tables.keeper('workspace.json'), save = () => keep(state, () => {});
  await s.tables.load('workspace.json');
  for (let n = 0; n < 50; n++) { state.projects = [{ id: 'many', label: `name ${n}`, cwd: s.dir }]; save(); }
  await s.tables.saved();
  assert.equal(s.tables.holds('workspace.json'), true);
  assert.deepEqual(await s.sql("select body->>'label' as label from projects where id = 'many'"), [{ label: 'name 49' }]);
});

test('a permission check waits only for a change of whose things are', { skip: !url }, async (t) => {
  const s = await setup(t);
  await s.tables.load('workspace.json');
  const state = { projects: [{ id: 'p', label: 'one', cwd: s.dir }], sessions: [], schedules: [] };
  const keep = s.tables.keeper('workspace.json'), save = () => keep(state, () => {});
  save();
  await s.tables.saved();
  const soon = (work) => Promise.race([work.then(() => true), new Promise((ok) => setTimeout(ok, 300, false))]);
  // while the projects cannot be written, a new name is not waited for and a new open chat is
  await s.db.service(async (c) => {
    await c.query('lock table projects in exclusive mode');
    state.projects[0].label = 'two'; save();
    assert.equal(await soon(s.tables.filed()), true);
    state.sessions = [{ id: 's1', project: 'p' }]; save();
    assert.equal(await soon(s.tables.filed()), false);
  });
  await s.tables.saved();
  // a notice being written is waited for by what lists notices, not by every permission check
  await s.db.service(async (c) => {
    await c.query('lock table notices in exclusive mode');
    for (let n = 0; n < 50; n++) s.tables.keepNotices([{ id: n + 1, title: `notice ${n}` }]);
    assert.equal(await soon(s.tables.filed()), true);
    assert.equal(await soon(s.tables.noticed()), false);
  });
  await s.tables.saved();
  assert.deepEqual(await s.sql("select body->>'title' as title from notices"), [{ title: 'notice 49' }]);
});

test('a schedule’s check is for those who may run commands, and is asked about again when it runs', { skip: !url }, async (t) => {
  const s = await setup(t);
  const cwd = s.folder('ann');
  await s.status(s.ann, '/api/projects', { projects: [project('mine', cwd)] });
  await s.status(s.eve, '/api/projects', { projects: [project('theirs', s.folder('eve'))] });
  const body = (id) => ({ project: id, provider: 'claude', text: 'later', at: Date.now() + 100_000, repeat: 'once', check: 'false' });
  // another organisation has no terminal on this server
  assert.equal(await s.status(s.eve, '/api/schedules', body('theirs')), 403);
  assert.equal(await s.status(s.ann, '/api/schedules', body('mine')), 200);
  const [sc] = s.workspace.view().schedules;
  sc.at = Date.now() - 1;
  await s.workspace.tick();
  assert.equal(sc.skipped.why, 'the check command failed');
  // handed to someone who has no terminal: it does not run
  Object.assign(sc, { by: s.eve.id, skipped: undefined, repeat: 'daily', at: Date.now() - 1 });
  await s.workspace.tick();
  assert.match(sc.error, /may no longer/);
  assert.equal(s.workspace.view().sessions.length, 0);
});
