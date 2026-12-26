// Ownership, roles and removal of people: what is checked is what is acted on, and one person's use is their own.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { targetOf } from '../audit.js';
import { fakeProvider } from '../fake.js';
import { createHub } from '../hub.js';
import { createNotices } from '../notices.js';
import { createDrafts } from '../workflow-drafts.js';
import { createWorkspace } from '../workspace.js';
import { PASSWORD, project, setup, url } from './two-orgs.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hard-'));

function alone(t) {
  const dir = tmp(), hub = createHub({ claude: fakeProvider('claude') });
  t.after(() => hub.close());
  const workspace = createWorkspace({ hub, file: path.join(dir, 'w.json'), every: 0 });
  return { dir, hub, workspace };
}

test('an audit record keeps every field, and a value cannot pose as another field', () => {
  const long = 'x'.repeat(120);
  const line = targetOf({ model: long, person: long, team: long, role: long, project: long, name: 'a on=false', on: true });
  assert.ok(line.length <= 1500, line.length);
  const all = Object.fromEntries(['id', 'model', 'person', 'team', 'role', 'to', 'data', 'project', 'name', 'kind', 'owner', 'app', 'tool', 'agent', 'scope', 'cwd', 'chat', 'sid', 'pr', 'branch', 'action', 'step', 'run', 'decision', 'on', 'archived', 'shared', 'email', 'period', 'money', 'tokens', 'warnAt', 'stopRunning', 'unknown', 'remove', 'days', 'whose', 'via'].map((n) => [n, `"${long}`]));
  assert.ok(targetOf(all).length <= 1500);
  assert.match(targetOf(all), / via=/);
  assert.match(line, /name="a on=false" /);
  assert.match(line, / on=true$/);
  assert.equal(targetOf({ cwd: '/srv/app', on: true }), 'cwd=/srv/app on=true');
});

test('notices are kept for each recipient on their own', () => {
  const notices = createNotices({ limit: 2 });
  notices.add({ kind: 'done', title: 'ann', to: 'ann' });
  for (let i = 0; i < 5; i++) notices.add({ kind: 'done', title: `bo ${i}`, to: 'bo' });
  assert.deepEqual(notices.list().map((n) => n.title), ['ann', 'bo 3', 'bo 4']);
});

test('scheduled messages are counted and handed over one person at a time', async (t) => {
  const { dir, workspace } = alone(t);
  workspace.saveProjects([project('p', dir)]);
  const add = (by) => workspace.addSchedule({ by, project: 'p', provider: 'claude', text: 'x', at: Date.now() + 100_000, repeat: 'once', mode: 'auto' });
  for (let i = 0; i < 50; i++) await add('ann');
  await assert.rejects(add('ann'), /a lot of scheduled/);
  await add('bo');
  workspace.stopFor('ann');
  workspace.handOver('ann', 'bo');
  workspace.resumeFor('bo');
  const handed = workspace.view().schedules.filter((s) => s.mode === 'ask' && s.failed);
  assert.equal(handed.length, 50, 'none runs as its new owner until they set it again');
});

test('project ids are strings, and a removed one is only for whose it was', (t) => {
  const { dir, workspace } = alone(t);
  assert.throws(() => workspace.saveProjects([{ ...project('p', dir), id: ['p'] }]), { status: 400 });
  workspace.saveProjects([{ ...project('p', dir), by: 'ann', team: 'red' }]);
  workspace.saveProjects([]);
  assert.throws(() => workspace.saveProjects([{ ...project('p', dir), by: 'bo', team: 'blue' }]), /taken/);
  assert.throws(() => workspace.saveProjects([{ ...project('p', dir), by: 'bo' }]), /taken/);
  workspace.saveProjects([{ ...project('p', dir), by: 'ann', team: 'red' }]);
});

test('an agent cannot name a new chat or a copy after one that exists', async (t) => {
  const real = fakeProvider('claude');
  const hub = createHub({ claude: { ...real, fork: async () => 'theirs' } });
  t.after(() => hub.close());
  hub.taken((key) => key === 'claude:theirs');
  const chat = await hub.create({ provider: 'claude', cwd: tmp(), text: 'hi', mode: 'ask' });
  while (hub.state(chat).state === 'working') await new Promise((ok) => setTimeout(ok, 20));
  await assert.rejects(hub.fork(chat), /another chat/);
});

test('a chat keeps its project, and is filed only under one its owner may use', { skip: !url }, async (t) => {
  const s = await setup(t);
  const cwd = s.folder('shared'), deeper = path.join(cwd, 'deeper');
  fs.mkdirSync(deeper);
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [project('anns', cwd)] }), 200);
  const chat = await s.chat(s.ann, 'anns', deeper, 'hello');
  assert.equal(await s.status(s.bob, '/api/projects', { projects: [project('wide', deeper, s.blue)] }), 200);
  assert.equal(await s.status(s.ann, `/api/sessions/${chat.sid}/close`, {}), 200);
  const { session } = await s.json(s.ann, '/api/sessions', { chat: chat.id });
  assert.equal(session.project, 'anns');
  // an id that is an array names nothing
  assert.equal(await s.status(s.bob, '/api/projects', { projects: [{ ...project('x', cwd), id: ['anns'] }] }), 400);
  assert.equal(await s.status(s.bob, '/api/schedules', { project: ['anns'], provider: 'claude', text: 'x', at: Date.now() + 100_000, repeat: 'once' }), 400);
  const { schedule } = await s.json(s.ann, '/api/schedules', { project: 'anns', provider: 'claude', text: 'x', at: Date.now() + 100_000, repeat: 'once' });
  assert.equal(await s.status(s.bob, '/api/schedules', { remove: [schedule.id] }), 404);
  assert.equal(s.workspace.view().schedules.length, 1);
  // another's chat keeps its owner whatever is written for it
  await assert.rejects(s.store.own(chat.id, { by: s.bob.id }, { provider: 'claude', cwd, title: 't', created: 0 }), /somebody else/);
});

test('a team project with stored secrets does not change hands', { skip: !url }, async (t) => {
  const s = await setup(t);
  const cwd = s.folder('red');
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [project('red', cwd, s.red)] }), 200);
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'admin' });
  assert.equal(await s.status(s.dave, '/api/secrets', { kind: 'project', owner: 'red', name: 'K', value: 'v' }), 200);
  const moved = { projects: s.workspace.projects().map((p) => ({ ...p, team: '' })) };
  assert.equal(await s.status(s.dave, '/api/projects', moved), 409);
  assert.equal(await s.status(s.dave, '/api/secrets/remove', { kind: 'project', owner: 'red', name: 'K' }), 200);
  assert.equal(await s.status(s.dave, '/api/projects', moved), 200);
});

test('a draft’s id is a workflow id, never a way to another person’s draft', (t) => {
  const { dir, hub, workspace } = alone(t);
  const drafts = createDrafts({ workspace, hub, tasks: {}, file: path.join(dir, 'd.json') });
  assert.throws(() => drafts.view('ann|ann|build'), /No such workflow/);
});

test('signing in forgets your own tries, not the address’s tries at others', { skip: !url }, async (t) => {
  const s = await setup(t);
  const login = (email, password) => s.ask(s.ann, '/api/auth/login', { email, password }).then((r) => r.status);
  const count = async () => (await s.sql("select count(*)::int as n from auth_attempts where key like 'address:%'"))[0].n;
  const before = await count();
  assert.equal(await login(s.bob.email, 'wrong password here'), 401);
  assert.equal(await login(s.ann.email, PASSWORD), 200);
  assert.equal(await count(), before + 1);
});

test('a side chat replaces only your own, and a scheduled message asks again for the chat it goes into', async (t) => {
  const { dir, hub, workspace } = alone(t);
  workspace.saveProjects([project('p', dir)]);
  const made = workspace.createSession({ provider: 'claude', cwd: dir, project: 'p', by: 'ann' });
  const { chat } = await workspace.send(made.id, { text: 'hi' });
  while (hub.state(chat).state === 'working') await new Promise((ok) => setTimeout(ok, 20));
  const sides = () => workspace.sessions().filter((s) => s.side === made.id).map((s) => s.by).sort();
  for (const by of ['ann', 'bo', 'ann']) await workspace.fork(made.id, { side: true, by });
  assert.deepEqual(sides(), ['ann', 'bo']);
  const asked = [];
  workspace.guard(async (sc) => { asked.push(sc.into); if (sc.into) throw Object.assign(new Error('not yours now'), { status: 403 }); });
  const sc = await workspace.addSchedule({ by: 'ann', chat, text: 'x', at: Date.now(), repeat: 'once' });
  await workspace.tick();
  assert.deepEqual(asked, [chat]);
  assert.equal(sc.error, 'not yours now');
});
