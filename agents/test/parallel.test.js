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
import { addWorktree, away } from './via.js';

const wait = (ms = 100) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 1000; i++) { const v = await f(); if (v) return v; await wait(5); } throw new Error(`never: ${f}`); };
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-'));
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();

// the stand-in ends its turn at once; here each turn stays open until the test ends it, as a working agent's does
const turns = new Map(); // chat key: ends its turn
const limits = new Map(); // chat key: its usage runs out
function held(name = 'claude') {
  const real = fakeProvider(name);
  return { ...real, open: (o) => {
    let id = o.id;
    return real.open({ ...o, emit: (e) => {
      if (e.type === 'id') { id = e.id; limits.set(`${name}:${id}`, () => o.emit({ type: 'limit', resets: Date.now() + 3_600_000 })); }
      if (e.type === 'state' && e.state === 'idle') turns.set(`${name}:${id}`, () => o.emit(e));
      else o.emit(e);
    } });
  } };
}
const endTurn = async (chat) => { const end = await until(() => turns.get(chat)); turns.delete(chat); end(); };
// reports from a step's chat, then ends its turn
async function report(tasks, chat, args) {
  await tool(tasks, chat, 'ticket_report', args);
  await endTurn(chat);
}

function setup(t, { at = dir(), told = [], now, agents = ['claude'] } = {}) {
  const hub = createHub(Object.fromEntries(agents.map((a) => [a, held(a)])), { idleMs: 30, cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(at, 'workspace.json'), every: 0 });
  if (!workspace.view().projects.length) {
    const repo = path.join(at, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 't@t'); git(repo, 'config', 'user.name', 't');
    fs.writeFileSync(path.join(repo, 'base'), 'base\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'first');
    workspace.saveProjects([{ id: 'p', label: 'P', cwd: repo }]);
  }
  const tasks = createTasks({ workspace, hub, apps: { runTask: async () => ({ run: 'r' }) }, addWorktree, notify: (n) => told.push(n), ...(now ? { now } : {}), file: path.join(at, 'tasks.json'), homebot: 'http://gw', key: 'k'.repeat(20) });
  if (away) tasks.runIn(async () => away);
  t.after(() => hub.close());
  return { tasks, hub, workspace, at, told };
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
  assert.equal(card(tasks, id).line, 'Implement: 2 working');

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
  assert.match(impl(tasks, id).line, /#2 could not be built.*#4 waits for #2, which is not done/);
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

// a sub-ticket's session writes a file in its folder, commits it and reports
async function write(tasks, workspace, r, file, content) {
  const { cwd } = sessionOf(workspace, r.session);
  fs.writeFileSync(path.join(cwd, file), content); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', `${file}: ${content}`);
  await report(tasks, r.chat, { notes: `wrote ${content}` });
  return cwd;
}
// the next message that chat gets, after the first `seen`
const message = (hub, chat, seen) => until(async () => (await said(hub, chat))[seen]);

test('a failure is told at once and only once; Continue starts what failed and what waited, in the folders they had', async (t) => {
  const { tasks, workspace, told } = setup(t);
  const { id, made } = await planned(tasks, ['a', 'b', 'c'], { c: ['a'] });
  await tasks.start(id, 'implement');
  const [a, b] = await open(tasks, id, 2);
  const { cwd } = sessionOf(workspace, a.session);
  fs.writeFileSync(path.join(cwd, 'half'), 'half\n'); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', 'half');
  await report(tasks, a.chat, { failed: true, notes: 'cannot' });
  await until(() => told.length);
  assert.equal(impl(tasks, id).state, 'running');
  assert.match(`${told[0].title} ${told[0].text}`, /#2 a/);
  await build(tasks, workspace, b, 'b');
  await until(() => impl(tasks, id).state === 'failed');
  await wait(30);
  assert.equal(told.length, 1, 'the end of the step is not a second notice');
  tasks.news(); // nor is the page's list

  await tasks.resume(id);
  await tasks.start(id, 'implement');
  const [again] = await open(tasks, id, 1);
  assert.equal(again.sub, made.a.id, 'b stays done');
  assert.equal(sessionOf(workspace, again.session).cwd, cwd);
  assert.ok(fs.existsSync(path.join(cwd, 'half')));
});

test('a conflict goes back to the chat that did the work, then joins; others join meanwhile', async (t) => {
  const { tasks, workspace, hub } = setup(t);
  const { id, made } = await planned(tasks, ['a', 'b', 'c']);
  await tasks.start(id, 'implement');
  const [a, b, c] = await open(tasks, id, 3);
  const root = card(tasks, id).cwd;
  await write(tasks, workspace, a, 'same', 'from a\n');
  await until(() => card(tasks, made.a.id).column === 'done');
  const cwd = await write(tasks, workspace, b, 'same', 'from b\n');
  const text = await message(hub, b.chat, 1);
  assert.match(text, /same/);
  assert.match(text, /rebase/);
  assert.match(text, /both sides/);
  assert.match(text, /tests/);
  assert.match(text, /ticket_report/);
  await build(tasks, workspace, c, 'c'); // does not wait for the conflict
  await until(() => card(tasks, made.c.id).column === 'done');
  assert.equal(card(tasks, made.b.id).column !== 'done', true);
  fs.writeFileSync(path.join(cwd, 'same'), 'from a\nfrom b\n');
  git(cwd, 'add', 'same'); execFileSync('git', ['-C', cwd, 'rebase', '--continue'], { stdio: 'pipe', env: { ...process.env, GIT_EDITOR: 'true' } });
  await report(tasks, b.chat, { notes: 'resolved' });
  await until(() => impl(tasks, id).state === 'done');
  assert.equal(fs.readFileSync(path.join(root, 'same'), 'utf8'), 'from a\nfrom b\n');
  assert.ok(fs.existsSync(path.join(root, 'c')));
  assert.equal(git(root, 'rev-list', '--merges', '--count', 'HEAD'), '0');
  assert.match(tasks.detail(id).steps.implement.notes, /wrote from b[\s\S]*resolved/);
});

test('a conflict still there after three tries fails that ticket and keeps its work', async (t) => {
  const { tasks, workspace, hub, told } = setup(t);
  const { id, made } = await planned(tasks, ['a', 'b']);
  await tasks.start(id, 'implement');
  const [a, b] = await open(tasks, id, 2);
  await write(tasks, workspace, a, 'same', 'from a\n');
  await until(() => card(tasks, made.a.id).column === 'done');
  const cwd = await write(tasks, workspace, b, 'same', 'from b\n');
  for (let i = 1; i <= 3; i++) {
    await message(hub, b.chat, i);
    assert.equal(told.length, 0);
    await report(tasks, b.chat, { notes: 'I tried' });
  }
  await until(() => impl(tasks, id).state === 'failed');
  assert.equal((await said(hub, b.chat)).length, 4);
  assert.match(tasks.detail(made.b.id).work.notes, /conflicts[\s\S]*same/);
  assert.ok(fs.existsSync(cwd));
  assert.match(git(cwd, 'log', '--all', '--format=%s'), /same: from b/);
});

test('a restart between the report and the join still joins it', async (t) => {
  const at = dir(), one = setup(t, { at });
  const { id } = await planned(one.tasks, ['a', 'b']);
  await one.tasks.start(id, 'implement');
  const [a] = await open(one.tasks, id, 2);
  const { cwd } = sessionOf(one.workspace, a.session), root = card(one.tasks, id).cwd;
  fs.writeFileSync(path.join(cwd, 'a'), 'a\n'); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', 'a');
  one.hub.close();
  const file = path.join(at, 'tasks.json'), saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  Object.assign(saved.tasks.find((x) => x.id === id).steps.implement.open[0], { state: 'joining', notes: 'built' });
  fs.writeFileSync(file, JSON.stringify(saved));
  const { tasks } = setup(t, { at });
  await tasks.status(id, 'implement');
  await until(() => fs.existsSync(path.join(root, 'a')));
});

test('a restart during a conflict sends the chat the conflict again, not just “carry on”', async (t) => {
  const at = dir(), one = setup(t, { at });
  const { id, made } = await planned(one.tasks, ['a', 'b']);
  await one.tasks.start(id, 'implement');
  const [a, b] = await open(one.tasks, id, 2);
  await write(one.tasks, one.workspace, a, 'same', 'from a\n');
  await until(() => card(one.tasks, made.a.id).column === 'done');
  await write(one.tasks, one.workspace, b, 'same', 'from b\n');
  await message(one.hub, b.chat, 1);
  one.hub.close();
  const two = setup(t, { at });
  const sent = [];
  two.workspace.send = async (to, { text }) => { sent.push(text); return { chat: b.chat }; };
  await two.tasks.status(id, 'implement');
  await until(() => sent.length);
  assert.match(sent[0], /rebase[\s\S]*same|same[\s\S]*rebase/);
});

test('the usage limit pauses a session and nothing pushes it on', async (t) => {
  let clock = Date.now();
  const { tasks, workspace, hub } = setup(t, { now: () => clock });
  const { id } = await planned(tasks, ['a', 'b']);
  await tasks.start(id, 'implement');
  const [a, b] = await open(tasks, id, 2);
  turns.delete(a.chat); // the prompt's turn stays open as far as the board knows
  await workspace.send(a.session, { text: 'exhaust' });
  await endTurn(a.chat);
  await until(() => sessionOf(workspace, a.session).resume);
  for (let i = 0; i < 3; i++) { clock += 3_600_000; await tasks.status(id, 'implement'); await wait(20); }
  assert.equal((await said(hub, a.chat)).length, 2);
  assert.equal(impl(tasks, id).open.length, 2);
  assert.equal((await said(hub, b.chat)).length, 1);
});

test('with Claude’s usage gone Codex takes the step over; with both gone you are asked about OpenCode', async (t) => {
  const { tasks, workspace, hub } = setup(t, { agents: ['claude', 'codex', 'opencode'] });
  const { id } = await planned(tasks, ['a']);
  await tasks.start(id, 'implement');
  const one = async (provider) => until(() => { const [r] = records(impl(tasks, id)); return r?.chat?.startsWith(`${provider}:`) && { ...r }; });
  const records = (s) => s.open || [s];
  const exhaust = async (r) => { await until(() => turns.get(r.chat)); limits.get(r.chat)(); await endTurn(r.chat); };
  const first = await one('claude');
  await exhaust(first);
  const second = await one('codex');
  assert.match((await said(hub, second.chat))[0], /continued from claude/);
  await until(() => !sessionOf(workspace, first.session)?.resume);
  await exhaust(second);
  await until(() => records(impl(tasks, id))[0].state === 'asking');
  await tasks.answer(id, 'implement', ['Use OpenCode']);
  const third = await one('opencode');
  assert.equal(records(impl(tasks, id))[0].state, 'running');
  assert.ok(!sessionOf(workspace, second.session)?.resume);
  assert.notEqual(third.session, second.session);
});

test('waiting for a ticket whose own run is going: the step waits; once that run is not going, it ends and says so', async (t) => {
  const { tasks } = setup(t);
  const s = await tasks.add({ project: 'p', type: 'feature', title: 'Parts' });
  const a = await tasks.add({ project: 'p', type: 'story', parent: s.id, title: 'a' });
  const c = await tasks.add({ project: 'p', type: 'story', parent: s.id, title: 'c', after: [a.id] });
  await tasks.move(a.id, 'planning');
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan');
  const { chat } = await until(() => { const p = card(tasks, s.id).steps.plan; return p.chat && p; });
  await report(tasks, chat, { notes: 'the plan' });
  await until(() => card(tasks, s.id).steps.plan.state === 'done');
  const held = await tasks.start(s.id, 'implement');
  assert.deepEqual([held.state, held.line], ['waiting', `#${c.n} waits for #${a.n}, which is still running.`]);
  tasks.stop(a.id);
  const over = await tasks.status(s.id, 'implement');
  assert.deepEqual([over.state, over.line], ['failed', `#${c.n} waits for #${a.n}, which is not done.`]);
});

test('what a ticket waits for, changed during the run, counts from the next start', async (t) => {
  const { tasks } = setup(t);
  sessions(tasks, 2);
  const { id, made } = await planned(tasks, ['a', 'b', 'c']);
  await tasks.start(id, 'implement');
  const [a] = await open(tasks, id, 2);
  tasks.edit(made.c.id, { after: [made.b.id] });
  await report(tasks, a.chat, { notes: 'done' });
  await until(() => (impl(tasks, id).open || []).some((r) => r.sub === made.c.id));
});

test('a sub-ticket its own session marks done is done only once its work is joined', async (t) => {
  const { tasks } = setup(t);
  const { id, made } = await planned(tasks, ['a', 'b'], { b: ['a'] });
  await tasks.start(id, 'implement');
  const [a] = await open(tasks, id, 1);
  await tool(tasks, a.chat, 'ticket_update', { id: made.a.id, done: true });
  await tasks.status(id, 'implement');
  assert.notEqual(card(tasks, made.a.id).column, 'done');
  assert.equal(impl(tasks, id).open.length, 1);
});

test('the card lists the agents at work and sums several up; a question or an error comes first', async (t) => {
  const { tasks, workspace } = setup(t);
  const { id, made } = await planned(tasks, ['a', 'b', 'c']);
  const agents = () => card(tasks, id).agents;
  assert.deepEqual(agents(), [], 'nothing runs yet');
  await tasks.start(id, 'implement');
  const [a, b, c] = await open(tasks, id, 3);
  assert.deepEqual(agents()[0], { agent: 'claude', step: 'Implement', sub: { n: made.a.n, title: 'a' }, state: 'working', session: a.session });
  assert.equal(agents().length, 3);
  assert.equal(card(tasks, id).line, 'Implement: 3 working');

  await until(() => turns.get(c.chat));
  turns.delete(c.chat);
  await workspace.send(c.session, { text: 'run it' });
  await until(() => agents().some((x) => x.state === 'needs'));
  assert.equal(card(tasks, id).line, 'Implement: 2 working, 1 needs you');

  await report(tasks, a.chat, { failed: true, notes: 'cannot' });
  await until(() => agents().length === 2);
  assert.deepEqual(agents().map((x) => [x.session, x.state]), [[b.session, 'working'], [c.session, 'needs']]);
  assert.equal(card(tasks, id).line, `#${made.a.n} could not be built · Implement: 1 working, 1 needs you`);

  tasks.stop(id);
  assert.deepEqual(agents(), []);
});

test('one session is listed without a sum, and none once its step is over', async (t) => {
  const { tasks } = setup(t);
  const s = await tasks.add({ project: 'p', title: 'Alone' });
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan');
  const { chat, session } = await until(() => { const p = card(tasks, s.id).steps.plan; return p.chat && p; });
  assert.deepEqual(card(tasks, s.id).agents, [{ agent: 'claude', step: 'Plan', state: 'working', session }]);
  assert.equal(card(tasks, s.id).line, 'Plan');
  await tool(tasks, chat, 'ticket_ask', { questions: [{ question: 'Which?' }] });
  assert.equal(card(tasks, s.id).agents[0].state, 'needs');
  assert.equal(card(tasks, s.id).line, 'Has questions for you');
  await tasks.answer(s.id, 'plan', ['this one']);
  await until(() => card(tasks, s.id).agents[0]?.state === 'working');
  await report(tasks, chat, { notes: 'the plan' });
  await until(() => card(tasks, s.id).steps.plan.state === 'done');
  assert.deepEqual(card(tasks, s.id).agents, []);
});
