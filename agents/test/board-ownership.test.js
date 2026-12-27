// Whose the board is: tickets, workflows, drafts and pipelines, across two people, two teams and two organisations.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAskServer, runKey, taskKey } from '../ask.js';
import { goBack } from '../move-back.js';
import { createTables } from '../tables.js';
import { project, run, setup, url } from './two-orgs.js';

// ann's private project, team Red's and team Blue's
async function boards(t, more) {
  const s = await setup(t, { board: true, ...more });
  const cwd = { own: s.folder('own'), ann: s.folder('ann'), red: s.folder('red'), blue: s.folder('blue') };
  assert.equal(await s.status(s.admin, '/api/projects', { projects: [project('own', cwd.own), project('redp', cwd.red, s.red), project('bluep', cwd.blue, s.blue)] }), 200);
  const mine = (await s.json(s.ann, '/api/workspace')).projects;
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [...mine, project('annp', cwd.ann)] }), 200);
  const add = async (p, on, title) => (await s.json(p, '/api/tasks', { project: on, title })).task;
  return { ...s, cwd, add };
}
const titles = (v) => v.tasks.map((x) => x.title).sort();

test('each team and person has a board: its own numbers, and nobody else’s tickets', { skip: !url }, async (t) => {
  const s = await boards(t);
  const own = await s.add(s.admin, 'own', 'admin’s'), ann = await s.add(s.ann, 'annp', 'ann’s'), red = await s.add(s.ann, 'redp', 'red’s'), blue = await s.add(s.bob, 'bluep', 'blue’s');
  assert.deepEqual([own.n, ann.n, red.n, blue.n], [1, 1, 1, 1]);
  assert.equal(red.by, s.ann.id);

  assert.deepEqual(titles(await s.json(s.ann, '/api/tasks')), ['ann’s', 'red’s']);
  assert.deepEqual(titles(await s.json(s.dave, '/api/tasks')), ['red’s']);
  assert.deepEqual(titles(await s.json(s.bob, '/api/tasks')), ['blue’s']);
  assert.deepEqual(titles(await s.json(s.vic, '/api/tasks')), ['red’s']);
  assert.deepEqual(titles(await s.json(s.eve, '/api/tasks')), []);
  for (const p of [s.bob, s.eve]) {
    assert.equal(await s.status(p, `/api/tasks/${red.id}`), 404);
    for (const action of ['edit', 'move', 'approve', 'answer', 'continue', 'stop', 'remove']) assert.equal(await s.status(p, `/api/tasks/${red.id}/${action}`, { fields: {}, column: 'done' }), 404, action);
    assert.equal(await s.status(p, '/api/tasks', { project: 'redp', title: 'in' }), 400);
  }
  assert.equal(await s.status(s.vic, `/api/tasks/${red.id}`), 200);
  assert.equal(await s.status(s.vic, `/api/tasks/${red.id}/edit`, { fields: { title: 'vic was here' } }), 403);
  assert.equal(await s.status(s.vic, '/api/tasks', { project: 'redp', title: 'in' }), 400);
  assert.equal(await s.status(s.ann, `/api/tasks/${red.id}/edit`, { fields: { project: 'annp' } }), 409, 'a ticket stays on its board');
  assert.equal(await s.status(s.dave, `/api/tasks/${red.id}/edit`, { fields: { title: 'red’s, edited' } }), 200);
  // row-level security, whatever the service forgets
  await s.tables.saved();
  const rows = (p) => s.db.as(p.who, async (c) => (await c.query('select body from tickets')).rows.map((r) => r.body.title).sort());
  assert.deepEqual(await rows(s.ann), ['ann’s', 'red’s, edited']);
  assert.deepEqual(await rows(s.bob), ['blue’s']);
  assert.deepEqual(await rows(s.eve), []);
});

test('columns, types and workflows are a board’s own', { skip: !url }, async (t) => {
  const s = await boards(t);
  const view = await s.json(s.ann, '/api/tasks');
  assert.deepEqual(Object.keys(view.boards).sort(), [s.ann.id, s.red].sort());
  assert.equal(view.scopes.redp, s.red);
  const red = view.boards[s.red];
  assert.equal(await s.status(s.ann, '/api/tasks/board', { scope: s.red, board: { ...red.board, sessions: 2 } }), 200);
  assert.equal(await s.status(s.ann, '/api/tasks/workflows', { scope: s.red, workflow: { ...red.workflows[0], name: 'Red’s way' } }), 200);
  const after = await s.json(s.ann, '/api/tasks');
  assert.equal(after.boards[s.red].board.sessions, 2);
  assert.equal(after.board.sessions, 6, 'ann’s own board is as it was');
  assert.equal((await s.json(s.bob, '/api/tasks')).boards[s.blue].workflows[0].name, 'Software factory');
  for (const [p, scope, code] of [[s.bob, s.red, 404], [s.eve, s.red, 404], [s.ann, '', 404], [s.bob, s.ann.id, 404], [s.vic, s.red, 403]]) {
    assert.equal(await s.status(p, '/api/tasks/board', { scope, board: red.board }), code);
    assert.equal(await s.status(p, '/api/tasks/workflows', { scope, workflow: red.workflows[0] }), code);
    assert.equal(await s.status(p, `/api/workflows/software-factory/draft?board=${scope}`, { drop: true }), code);
  }
});

test('a draft is one person’s', { skip: !url }, async (t) => {
  const s = await boards(t);
  const at = `/api/workflows/software-factory/draft?board=${s.red}`;
  const view = await s.json(s.ann, at);
  const workflow = { ...(await s.json(s.ann, '/api/tasks')).boards[s.red].workflows[0], name: 'half done' };
  assert.equal(await s.status(s.ann, at, { workflow, rev: view.rev }), 200);
  assert.equal((await s.json(s.ann, at)).workflow.name, 'half done');
  assert.equal((await s.json(s.dave, at)).workflow, null);

  const form = await s.json(s.ann, '/api/ticket-draft');
  assert.equal(await s.status(s.ann, '/api/ticket-draft', { ticket: { title: 'mine' }, rev: form.rev }), 200);
  assert.equal((await s.json(s.dave, '/api/ticket-draft')).ticket, null);
  assert.equal(await s.status(s.bob, '/api/ticket-draft/chat', { project: 'redp' }), 400);
  const { session } = await s.json(s.ann, '/api/ticket-draft/chat', { project: 'redp' });
  assert.equal(session.by, s.ann.id);
  assert.equal(session.team, undefined, 'the team does not read a draft’s chat');
});

test('a pipeline is its project’s', { skip: !url }, async (t) => {
  const s = await boards(t);
  const steps = [{ id: 'test', name: 'Test', command: 'true', group: 'check' }];
  assert.equal(await s.status(s.admin, '/api/pipelines', { project: 'redp', steps }), 200);
  for (const [p, code] of [[s.bob, 404], [s.eve, 404], [s.ann, 403], [s.vic, 403]]) assert.equal(await s.status(p, '/api/pipelines', { project: 'redp', steps: [] }), code);
  assert.deepEqual((await s.json(s.ann, '/api/pipelines?project=redp')).steps.length, 1);
  assert.equal(await s.status(s.bob, '/api/pipelines?project=redp'), 404);
  assert.deepEqual((await s.json(s.bob, '/api/pipelines')).pipelines, {});
  assert.deepEqual(Object.keys((await s.json(s.ann, '/api/pipelines')).pipelines), ['redp']);
});

test('a pipeline that runs on the server is an organisation administrator’s alone, never a team’s', { skip: !url }, async (t) => {
  const onServer = { project: '', dir: fs.mkdtempSync(path.join(os.tmpdir(), 'served-')) }; // no repository: a run of it fails at once
  t.after(() => fs.rmSync(onServer.dir, { recursive: true, force: true }));
  const s = await boards(t, { onServer });
  assert.equal(await s.status(s.admin, '/api/teams/members', { team: s.red, person: s.ann.id, role: 'admin' }), 200);
  const steps = [{ id: 'test', name: 'Test', command: 'true', group: 'check' }];
  for (const project of ['own', 'redp', 'annp']) assert.equal(await s.status(s.admin, '/api/pipelines', { project, steps }), 200, project);
  const start = (p, project) => s.status(p, '/api/pipelines/start', { project });
  const act = async (p, run) => Promise.all(['again', 'ok', 'stop'].map((what) => s.status(p, `/api/pipelines/${run}/${what}`, {})));
  const failed = async (project) => { for (;;) { const r = (await s.json(s.admin, `/api/pipelines?project=${project}`)).runs[0]; if (r.state === 'failed') return r.id; await new Promise((ok) => setTimeout(ok, 30)); } };

  // a team project, though the team’s administrator runs its pipeline otherwise
  assert.equal(await start(s.ann, 'redp'), 200);
  const red = await failed('redp');
  onServer.project = 'redp';
  assert.equal(await s.status(s.admin, '/api/pipelines', { project: 'redp', steps }), 409);
  for (const p of [s.admin, s.ann, s.dave, s.vic]) {
    assert.equal(await start(p, 'redp'), 403);
    assert.deepEqual(await act(p, red), [403, 403, 403]);
  }
  // a member’s own project
  onServer.project = '';
  assert.equal(await start(s.ann, 'annp'), 200);
  const anns = await failed('annp');
  onServer.project = 'annp';
  for (const p of [s.ann, s.admin]) {
    assert.equal(await start(p, 'annp'), 403);
    assert.deepEqual(await act(p, anns), [403, 403, 403]);
  }
  // the administrator’s own
  onServer.project = 'own';
  assert.equal(await start(s.admin, 'own'), 200);
  const own = await failed('own');
  for (const p of [s.ann, s.dave, s.vic, s.eve]) assert.equal(await start(p, 'own'), 404);
  assert.equal(await s.status(s.admin, `/api/pipelines/${own}/again`, {}), 200);
  await s.tables.saved();
  const rows = await run(s.dbUrl, 'select action from audit');
  for (const want of ['pipeline.edit', 'pipeline.start', 'pipeline.stop', 'deploy.ok']) assert.ok(rows.some((r) => r.action === want), want);
});

test('a run has its starter’s reach and no more, and stops when they lose it', { skip: !url }, async (t) => {
  const s = await boards(t);
  const red = await s.add(s.ann, 'redp', 'build it'), next = await s.add(s.ann, 'redp', 'and this');
  assert.equal(await s.status(s.ann, `/api/tasks/${next.id}/move`, { column: 'planning' }), 200);
  assert.equal(await s.status(s.ann, `/api/tasks/${red.id}/move`, { column: 'planning' }), 200);
  await s.tasks.start(red.id, 'plan');
  const session = s.workspace.view().sessions.find((x) => x.ticket === red.id);
  assert.equal(session.by, s.ann.id);
  // an agent in a chat of bob's does not get at Red's board, though it works in Red's folder
  const bobs = { key: 'claude:none', cwd: s.cwd.red, mode: 'auto' };
  s.workspace.sessionOf = ((real) => (key) => (key === bobs.key ? { by: s.bob.id } : real(key)))(s.workspace.sessionOf);
  await assert.rejects(s.tasks.tool(bobs, 'ticket_list'), /not in a project/);

  assert.equal(await s.status(s.admin, '/api/teams/members/remove', { team: s.red, person: s.ann.id }), 200);
  await s.tasks.start(next.id, 'plan');
  const after = s.tasks.detail(next.id);
  assert.equal(after.state, 'stopped');
  assert.match(after.line, /no longer/);
  assert.equal(s.workspace.view().sessions.filter((x) => x.ticket === next.id).length, 0, 'nothing was started for it');
});

test('the board moves into the tables with nothing lost, and back', { skip: !url }, async (t) => {
  const s = await setup(t);
  const step = { state: 'done', notes: 'planned', chat: 'claude:a', session: 's_1' };
  const made = {
    'tasks.json': { v: 4, next: 4, board: { columns: [], types: [], points: [1], sessions: 3 }, workflows: [{ id: 'software-factory', name: 'Mine' }],
      tasks: ['running', 'failed', 'done'].map((state, i) => ({ id: `t_000000000${i}`, n: 3 - i, project: 'p', title: state, created: 10 - i, steps: { plan: { ...step, state } } })) },
    'pipelines.json': { pipelines: { p: [{ id: 'test', name: 'Test', command: 'true', group: 'check' }] }, runs: [{ id: 'p_2', project: 'p', state: 'built' }, { id: 'p_1', project: 'p', state: 'failed' }], seen: ['url'] },
    'workflow-drafts.json': { drafts: { 'software-factory': { rev: 2, at: 5, note: 'x' } } },
    'ticket-drafts.json': { rev: 3, at: 4, ticket: { title: 'half' }, note: '', session: '', project: '', chats: ['claude:b'] },
  };
  const at = (name) => path.join(s.dir, name), read = (name) => JSON.parse(fs.readFileSync(at(name), 'utf8'));
  fs.writeFileSync(at('workspace.json'), JSON.stringify({ projects: [{ id: 'p', label: 'P', cwd: s.dir }], sessions: [], schedules: [] }));
  for (const [name, json] of Object.entries(made)) fs.writeFileSync(at(name), JSON.stringify(json));
  const tables = createTables(s.db, s.dir);
  await tables.load('workspace.json');
  for (const [name, json] of Object.entries(made)) assert.deepEqual(await tables.load(name), json, name);
  for (const name of Object.keys(made)) assert.deepEqual(read(name), made[name], `${name} is left as it was`);

  for (const name of Object.keys(made)) fs.writeFileSync(at(name), '{}');
  assert.equal(await goBack(s.dbUrl, s.dir), true);
  for (const [name, json] of Object.entries(made)) assert.deepEqual(read(name), json, `${name} is back`);
});

test('each run’s key opens that run alone', async (t) => {
  const key = 'k'.repeat(20);
  const tasks = { runId: (id) => ({ t_a: 'one', t_b: 'two' })[id], order: () => 'o' };
  const server = createAskServer({ key, tasks, run: async () => '' });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const call = (task, k) => fetch(`http://127.0.0.1:${server.address().port}/task/order`, { method: 'POST', headers: { authorization: `Bearer ${k}` }, body: JSON.stringify({ task }) }).then((r) => r.status);
  assert.equal(await call('t_a', runKey(key, 't_a', 'one')), 200);
  assert.equal(await call('t_b', runKey(key, 't_a', 'one')), 401);
  assert.equal(await call('t_a', runKey(key, 't_a', 'before')), 401);
  assert.equal(await call('t_a', key), 401);
  assert.equal(await call('t_a', taskKey(key)), 401);
  assert.equal(await call('t_old', taskKey(key)), 200, 'a run started before keys were per run');
});
