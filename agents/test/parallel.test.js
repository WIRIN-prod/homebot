// Sub-tickets built at the same time: each in its own worktree and session, joined back before what waits for it starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';
import { createTasks, checkBoard, DEFAULT, BOARD } from '../tasks.js';
import { addWorktree } from '../git.js';

const wait = (ms = 100) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 1000; i++) { const v = await f(); if (v) return v; await wait(5); } throw new Error(`never: ${f}`); };
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-'));
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();

// the stand-in ends its turn at once; here each turn stays open until the test ends it, as a working agent's does
const turns = new Map(); // chat key: ends its turn
function held() {
  const real = fakeProvider('claude');
  return { ...real, open: (o) => {
    let id = o.id;
    return real.open({ ...o, emit: (e) => {
      if (e.type === 'id') id = e.id;
      if (e.type === 'state' && e.state === 'idle') turns.set(`claude:${id}`, () => o.emit(e));
      else o.emit(e);
    } });
  } };
}
// reports from a step's chat, then ends its turn
async function report(tasks, chat, args) {
  await tool(tasks, chat, 'ticket_report', args);
  (await until(() => turns.get(chat)))();
}

function setup(t, { at = dir() } = {}) {
  const hub = createHub({ claude: held() }, { idleMs: 30, cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(at, 'workspace.json'), every: 0 });
  if (!workspace.view().projects.length) {
    const repo = path.join(at, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 't@t'); git(repo, 'config', 'user.name', 't');
    fs.writeFileSync(path.join(repo, 'base'), 'base\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'first');
    workspace.saveProjects([{ id: 'p', label: 'P', cwd: repo }]);
  }
  const tasks = createTasks({ workspace, hub, apps: { runTask: async () => ({ run: 'r' }) }, addWorktree, file: path.join(at, 'tasks.json'), homebot: 'http://gw', key: 'k'.repeat(20) });
  t.after(() => hub.close());
  return { tasks, hub, workspace, at };
}
const card = (tasks, id) => tasks.view().tasks.find((x) => x.id === id);
const impl = (tasks, id) => card(tasks, id).steps.implement;
const tool = (tasks, chat, name, args) => tasks.tool({ key: chat, cwd: '/' }, name, args);
const said = async (hub, chat) => { let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))(); return snap.items.filter((i) => i.kind === 'user').map((i) => i.text); };
const sessionOf = (workspace, id) => workspace.view().sessions.find((s) => s.id === id);
// the open sessions of the Implement step, once there are `n` with a chat
const open = (tasks, id, n) => until(() => { const o = impl(tasks, id).open || []; return o.length === n && o.every((r) => r.chat) && o; });
// a sub-ticket's session commits a file in its folder and reports
async function build(tasks, workspace, r, file) {
  const { cwd } = sessionOf(workspace, r.session);
  fs.writeFileSync(path.join(cwd, file), `${file}\n`); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', file);
  await report(tasks, r.chat, { notes: `${file} built` });
  return cwd;
}
// a planned ticket with sub-tickets; `waits` maps a title to the titles it waits for
async function planned(tasks, titles, waits = {}, title = 'Parts') {
  const s = await tasks.add({ project: 'p', title });
  const made = {};
  for (const x of titles) made[x] = await tasks.add({ project: 'p', type: 'task', parent: s.id, title: x, after: (waits[x] || []).map((y) => made[y].id) });
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan');
  const { chat } = await until(() => { const p = card(tasks, s.id).steps.plan; return p.chat && p; });
  await report(tasks, chat, { notes: 'the plan' });
  await until(() => card(tasks, s.id).steps.plan.state === 'done');
  return { id: s.id, made };
}
const sessions = (tasks, n, wip = 0) => tasks.saveBoard({ ...BOARD, sessions: n, columns: BOARD.columns.map((c) => (c.id === 'building' ? { ...c, wip } : c)) });

test('independent sub-tickets build at once, each in its own worktree; a dependent one waits for both and sees their commits', async (t) => {
  const { tasks, workspace, hub } = setup(t);
  sessions(tasks, 6);
  const { id, made } = await planned(tasks, ['one', 'two', 'three'], { three: ['one', 'two'] });
  await tasks.start(id, 'implement');
  const [a, b] = await open(tasks, id, 2);
  assert.deepEqual([a.sub, b.sub], [made.one.id, made.two.id]);
  const root = card(tasks, id).cwd, branch = card(tasks, id).branch;
  const dirs = [a, b].map((r) => sessionOf(workspace, r.session).cwd);
  assert.equal(new Set([root, ...dirs]).size, 3);
  assert.equal(git(dirs[0], 'branch', '--show-current'), `${branch}--2`);
  const [text] = await said(hub, a.chat);
  assert.ok(text.includes(dirs[0]) && text.includes(`${branch}--2`) && /beside you/.test(text), text);
  assert.equal((await tasks.status(id, 'implement')).name, 'Implement · #2, #3');
  assert.equal(card(tasks, id).line, 'Implement: #2, #3');

  await build(tasks, workspace, a, 'one');
  await until(() => card(tasks, made.one.id).column === 'done');
  await open(tasks, id, 1); // three still waits for two
  await build(tasks, workspace, b, 'two');
  const [c] = await until(() => { const o = impl(tasks, id).open; return o.length === 1 && o[0].sub === made.three.id && o[0].chat && o; });
  const third = sessionOf(workspace, c.session).cwd;
  assert.ok(fs.existsSync(path.join(third, 'one')) && fs.existsSync(path.join(third, 'two')), 'it starts from a branch that has both');
  await until(() => !dirs.some((d) => fs.existsSync(d)));
  await build(tasks, workspace, c, 'three');
  await until(() => impl(tasks, id).state === 'done');
  for (const f of ['one', 'two', 'three']) assert.ok(fs.existsSync(path.join(root, f)));
  assert.equal(git(root, 'rev-list', '--merges', '--count', 'HEAD'), '0');
  assert.match(tasks.detail(id).steps.implement.notes, /one built[\s\S]*two built[\s\S]*three built/);
  // its chat stays readable; writing in it says why it cannot go on
  assert.ok((await said(hub, a.chat)).length);
  await assert.rejects(workspace.send(a.session, { text: 'more' }), /folder .* is gone/);
});

test('“Sessions at once” counts every running session on the board, and a column limit counts sessions', async (t) => {
  const { tasks, workspace } = setup(t);
  sessions(tasks, 2);
  const x = await planned(tasks, ['a', 'b', 'c']), y = await planned(tasks, ['d'], {}, 'Other');
  await tasks.start(x.id, 'implement');
  const [a] = await open(tasks, x.id, 2);
  const held = await tasks.start(y.id, 'implement');
  assert.deepEqual([held.state, held.line], ['waiting', 'Waiting for a free session.']);
  await build(tasks, workspace, a, 'a');
  await until(async () => { await tasks.status(x.id, 'implement'); return impl(tasks, x.id).open.some((r) => r.chat && r.chat !== a.chat && r.sub === x.made.c.id); });

  sessions(tasks, 6, 2); // the column is full with x's two
  assert.equal((await tasks.status(y.id, 'implement')).line, 'Waiting for room in its column.');
  sessions(tasks, 6, 3);
  assert.equal((await tasks.status(y.id, 'implement')).state, 'running');
});

test('a limit of one works one after another in the shared folder', async (t) => {
  const { tasks, workspace } = setup(t);
  sessions(tasks, 1);
  const { id } = await planned(tasks, ['a', 'b']);
  await tasks.start(id, 'implement');
  const s = await until(() => { const x = impl(tasks, id); return x.chat && x; });
  assert.equal(s.open, undefined);
  assert.equal(sessionOf(workspace, s.session).cwd, card(tasks, id).cwd);
});

test('a run already started when this is deployed stays one at a time', async (t) => {
  const at = dir(), one = setup(t, { at });
  const { id } = await planned(one.tasks, ['a', 'b']);
  one.hub.close();
  const file = path.join(at, 'tasks.json'), saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  saved.v = 3; delete saved.board.sessions;
  fs.writeFileSync(file, JSON.stringify(saved));
  const { tasks } = setup(t, { at });
  assert.equal(tasks.view().board.sessions, 6);
  await tasks.start(id, 'implement');
  const s = await until(() => { const x = impl(tasks, id); return x.chat && x; });
  assert.equal(s.open, undefined);
});

test('one that fails does not stop the others; what waits for it is not built and the step says so', async (t) => {
  const { tasks, workspace } = setup(t);
  const { id, made } = await planned(tasks, ['a', 'b', 'c'], { c: ['a'] });
  await tasks.start(id, 'implement');
  const [a, b] = await open(tasks, id, 2);
  await report(tasks, a.chat, { failed: true, notes: 'cannot' });
  await until(() => card(tasks, made.a.id).work?.state === 'failed');
  assert.equal(impl(tasks, id).state, 'running', 'b goes on');
  await build(tasks, workspace, b, 'b');
  await until(() => impl(tasks, id).state === 'failed');
  assert.match(impl(tasks, id).line, /#2 could not be built.*#4 still waits/);
  assert.equal(card(tasks, made.c.id).work, undefined);
  assert.equal(card(tasks, made.b.id).column, 'done');
});

test('stopping stops every session; Continue builds what is left in the same folders', async (t) => {
  const { tasks, workspace } = setup(t);
  const { id } = await planned(tasks, ['a', 'b']);
  await tasks.start(id, 'implement');
  const [a] = await open(tasks, id, 2);
  const { cwd } = sessionOf(workspace, a.session);
  tasks.stop(id);
  assert.equal(card(tasks, id).state, 'stopped');
  await tasks.resume(id);
  await tasks.start(id, 'implement');
  const [again] = await open(tasks, id, 2);
  assert.notEqual(again.chat, a.chat);
  assert.equal(sessionOf(workspace, again.session).cwd, cwd);
});

test('a restart carries every open session on', async (t) => {
  const at = dir(), one = setup(t, { at });
  const { id } = await planned(one.tasks, ['a', 'b']);
  await one.tasks.start(id, 'implement');
  const before = await open(one.tasks, id, 2);
  one.hub.close();
  const two = setup(t, { at });
  const sent = [];
  two.workspace.send = async (to, { text }) => { sent.push([to, /Carry on/.test(text)]); return { chat: 'x' }; };
  await two.tasks.status(id, 'implement');
  await wait(30);
  assert.deepEqual(sent.sort(), before.map((r) => [r.session, true]).sort());
});

test('the number of sessions at once is checked', () => {
  assert.equal(checkBoard({ ...BOARD, sessions: undefined }, [DEFAULT]).sessions, 6);
  for (const n of [0, 21, 1.5, 'x']) assert.throws(() => checkBoard({ ...BOARD, sessions: n }, [DEFAULT]), /Sessions at once/);
});
