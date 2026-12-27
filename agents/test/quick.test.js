// Quick commands: what may be saved, and whose each one is. The server tests need TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';
import { FILES } from '../mover.js';
import { handOver, owned } from '../removal.js';
import { quickProblem } from '../../lib/quick.js';
import { project, run, setup, url } from './two-orgs.js';

const entry = (more) => ({ label: 'Logs', kind: 'terminal', text: 'docker compose logs -f', ...more });

test('a terminal command is one line, without control characters', () => {
  assert.equal(quickProblem(entry()), '');
  for (const bad of ['a\nb', 'a\r', 'a\tb', 'ls\x1b[201~', 'a\x00', 'a\x7f', 'a\x9b', 'a\u2028b', 'a\u202eb']) assert.match(quickProblem(entry({ text: bad })), /one line/, JSON.stringify(bad));
  assert.equal(quickProblem(entry({ kind: 'chat', text: 'two\nlines\twide' })), '', 'a chat message may have lines');
  assert.match(quickProblem(entry({ kind: 'chat', text: 'a\x1bb' })), /control characters/);
});

test('labels, kinds and texts have limits', () => {
  for (const bad of [{ label: '' }, { label: '  ' }, { label: 'x'.repeat(41) }, { label: 'a\nb' }, { kind: 'shell' }, { text: '' }, { text: ' ' }, { text: 'x'.repeat(1001) }, { text: 5 }]) assert.ok(quickProblem(entry(bad)), JSON.stringify(bad));
});

test('commands are kept per person and per project, and saving the project list keeps them', (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'quick-')), 'workspace.json');
  const make = () => { const hub = createHub({ claude: fakeProvider('claude') }, { cacheMs: 0 }); t.after(() => hub.close()); return createWorkspace({ hub, file, every: 0 }); };
  const ws = make(), cwd = os.tmpdir();
  ws.saveProjects([{ id: 'p', label: 'P', cwd }]);
  ws.saveQuick({ user: 'ann', ...entry() });
  ws.saveQuick({ user: 'ann', project: 'p', ...entry({ label: 'Tests', text: 'npm test' }) });
  assert.throws(() => ws.saveQuick({ user: 'ann', ...entry({ text: 'a\nb' }) }), /one line/);
  assert.deepEqual(ws.quickOf('bob'), []);
  // a list sent back by a screen that does not know them, or knows an old copy, changes none
  ws.saveProjects([{ id: 'p', label: 'Renamed', cwd, commands: [] }]);
  const again = make();
  assert.deepEqual(again.quickOf('ann').map((c) => c.label), ['Logs']);
  assert.deepEqual(again.projects()[0].commands.map((c) => c.text), ['npm test']);
  const [{ id }] = again.quickOf('ann');
  again.saveQuick({ user: 'ann', id, ...entry({ label: 'Edited' }) });
  assert.deepEqual(again.quickOf('ann').map((c) => c.label), ['Edited']);
  assert.throws(() => again.saveQuick({ user: 'bob', id, ...entry() }), /not there any more/);
  assert.throws(() => again.removeQuick({ user: 'bob', id }), /not there any more/);
  again.removeQuick({ user: 'ann', id });
  assert.deepEqual(again.quickOf('ann'), []);
  for (let i = 0; i < 30; i += 1) again.saveQuick({ user: 'ann', ...entry() });
  assert.throws(() => again.saveQuick({ user: 'ann', ...entry() }), /at most 30/);
});

test('a person’s commands are handed over and purged with them', (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'quick-')), 'workspace.json');
  const hub = createHub({ claude: fakeProvider('claude') }, { cacheMs: 0 });
  t.after(() => hub.close());
  const ws = createWorkspace({ hub, file, every: 0 });
  ws.saveQuick({ user: 'ann', ...entry() });
  assert.equal(owned('ann', { workspace: ws }), 1);
  handOver('ann', 'bob', { workspace: ws });
  assert.deepEqual([ws.quickOf('ann').length, ws.quickOf('bob').length], [0, 1]);
  ws.purge({ user: 'bob', projects: new Set() });
  assert.deepEqual(ws.quickOf('bob'), []);
});

test('the settings table holds them beside the usage waits', () => {
  const file = FILES.find((f) => f.name === 'workspace.json');
  const state = { projects: [], sessions: [], quick: { u1: [{ id: 'q', ...entry() }] } };
  const { settings } = file.rows(state);
  assert.deepEqual([settings[0].user_id, settings[0].id], ['u1', 'quick:u1']);
  const back = file.json({ projects: [], open_chats: [], schedules: [], settings: settings.map((r) => ({ pos: r.pos, body: r.body })) });
  assert.deepEqual(back.quick, state.quick);
  assert.equal(back.limits, undefined);
});

test('one person’s commands are hidden from another, and a viewer cannot edit', { skip: !url }, async (t) => {
  const s = await setup(t);
  await run(s.dbUrl, "update memberships set role = 'viewer' where user_id = $1", [s.vic.id]);
  const cwd = s.folder('red');
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [project('red-app', cwd, s.red)] }), 200);
  assert.equal(await s.status(s.ann, '/api/quick', entry({ label: 'Mine' })), 200);
  assert.equal(await s.status(s.ann, '/api/quick', entry({ label: 'Ours', project: 'red-app' })), 200);
  const seen = async (p) => s.json(p, `/api/quick?cwd=${encodeURIComponent(path.join(cwd, 'sub'))}`);
  const ann = await seen(s.ann), dave = await seen(s.dave), vic = await seen(s.vic), bob = await seen(s.bob);
  assert.deepEqual(ann.mine.map((c) => c.label), ['Mine']);
  assert.deepEqual([dave.mine, dave.project.commands.map((c) => c.label), dave.project.canEdit], [[], ['Ours'], true]);
  assert.deepEqual([vic.project.commands.length, vic.project.canEdit], [1, false]);
  assert.equal(bob.project, null, 'another team does not see the project');
  const [{ id }] = dave.project.commands;
  for (const body of [entry({ project: 'red-app' }), { remove: id, project: 'red-app' }]) assert.equal(await s.status(s.vic, '/api/quick', body), 403);
  assert.equal(await s.status(s.bob, '/api/quick', { remove: id, project: 'red-app' }), 404);
  assert.equal(await s.status(s.dave, '/api/quick', { remove: ann.mine[0].id }), 404, 'not theirs');
  assert.equal(await s.status(s.ann, '/api/quick', entry({ text: 'a\nb' })), 400);
  await s.workspace.saved();
  const rows = await s.sql("select user_id, body from settings where id like 'quick:%'");
  assert.deepEqual(rows.map((r) => r.user_id), [s.ann.id]);
  assert.equal(await s.status(s.dave, '/api/quick', { remove: id, project: 'red-app' }), 200);
});
