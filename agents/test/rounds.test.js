// Review sends work back to the builder: rounds of fixes inside one step, which Prefect sees as still waiting.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';
import { createTasks, checkWorkflow, DEFAULT, BOARD } from '../tasks.js';

const wait = (ms = 100) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 400; i++) { const v = await f(); if (v) return v; await wait(5); } throw new Error(`never: ${f}`); };
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rounds-'));

function setup(t, { at = dir(), told = [], checkBranch, reach } = {}) {
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 30, cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(at, 'workspace.json'), every: 0 });
  if (!workspace.view().projects.length) workspace.saveProjects([{ id: 'p', label: 'P', cwd: dir() }]);
  const addWorktree = async (cwd, name) => { const d = path.join(at, `wt-${name.replace(/\W+/g, '-')}`); fs.mkdirSync(d); return d; };
  const tasks = createTasks({ workspace, hub, apps: { runTask: async () => ({ run: 'r' }) }, addWorktree, checkBranch, reach, notify: (n) => told.push(n), file: path.join(at, 'tasks.json'), homebot: 'http://gw', key: 'k'.repeat(20) });
  t.after(() => hub.close());
  return { tasks, hub, workspace, at, told };
}
const card = (tasks, id) => tasks.view().tasks.find((x) => x.id === id);
const step = (tasks, id, s = 'review') => card(tasks, id).steps[s];
const tool = (tasks, chat, name, args) => tasks.tool({ key: chat, cwd: '/' }, name, args);
const said = async (hub, chat) => { let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))(); return snap.items.filter((i) => i.kind === 'user').map((i) => i.text); };
// the chat at work on a step reports; resolves once that chat is done with
async function report(tasks, id, s, args) {
  const { chat } = await until(() => { const x = step(tasks, id, s); return x.state === 'running' && x.chat && x; });
  await tool(tasks, chat, 'ticket_report', args);
  await until(() => { const x = step(tasks, id, s); return x.chat !== chat || !['running', 'waiting'].includes(x.state); });
  return chat;
}
async function toReview(tasks, extra = {}, by = '') {
  const t = await tasks.add({ project: 'p', title: 'Add dark mode', text: 'Make it dark.', ...extra }, 'you', by);
  await tasks.move(t.id, 'planning');
  for (const s of ['plan', 'implement']) { await tasks.start(t.id, s); await report(tasks, t.id, s, { notes: `${s} report` }); }
  await tasks.start(t.id, 'review');
  return t.id;
}

test('what review finds goes back to the builder, then review checks again', async (t) => {
  const { tasks, hub, workspace } = setup(t);
  const id = await toReview(tasks);
  const first = await report(tasks, id, 'review', { changes: true, notes: 'The toggle forgets.\nSTATUS: failed' }); // quoting a failure is not one
  const fixing = await until(() => { const s = step(tasks, id); return s.state === 'running' && s.fix && s.chat && s; });
  assert.notEqual(fixing.chat, first);
  const session = workspace.view().sessions.find((s) => s.id === fixing.session);
  assert.equal(session.model, 'sonnet'); assert.equal(session.ticket, id);
  assert.equal(card(tasks, id).column, 'building');
  assert.match(card(tasks, id).line, /^Implement: fixing, round 1 of 3 · Review waits( · |$)/);
  assert.equal((await tasks.status(id, 'review')).state, 'running', 'Prefect sees one step');
  const [text] = await said(hub, fixing.chat);
  assert.match(text, /The toggle forgets\./); assert.match(text, /Report of the "Plan" step:\nplan report/); assert.match(text, /Report of the "Implement" step:\nimplement report/);
  await assert.rejects(tool(tasks, fixing.chat, 'ticket_report', { changes: true, notes: 'x' }), /sends work nowhere/);
  await report(tasks, id, 'review', { notes: 'It remembers now.' });

  const again = await until(() => { const s = step(tasks, id); return s.state === 'running' && !s.fix && s.chat && s; });
  assert.equal(workspace.view().sessions.find((s) => s.id === again.session).model, 'haiku');
  assert.deepEqual([card(tasks, id).column, card(tasks, id).line], ['review', 'Review: checking again, round 1 of 3']);
  const [check] = await said(hub, again.chat);
  assert.match(check, /The toggle forgets\./); assert.match(check, /It remembers now\./);
  await report(tasks, id, 'review', { notes: 'Ready.' });
  assert.equal((await tasks.status(id, 'review')).state, 'done');
  const { rounds, notes } = tasks.detail(id).steps.review;
  assert.equal(notes, 'Ready.');
  assert.deepEqual(rounds.map((r) => [r.found.split('\n')[0], r.fixed, !!r.checked, !!r.fixedBy]), [['The toggle forgets.', 'It remembers now.', true, true]]);
  assert.equal(card(tasks, id).steps.review.rounds[0].found, undefined, 'the board list leaves the texts out');
  assert.ok([first, fixing.chat, again.chat].every(tasks.owns));
});

test('after three rounds it needs you, and Continue gives three more', async (t) => {
  const { tasks, told } = setup(t);
  const id = await toReview(tasks);
  const round = async (n) => { await report(tasks, id, 'review', { changes: true, notes: `wrong ${n}` }); await report(tasks, id, 'review', { notes: `fixed ${n}` }); };
  for (const n of [1, 2, 3]) await round(n);
  await report(tasks, id, 'review', { changes: true, notes: 'wrong 4' });
  assert.deepEqual([step(tasks, id).state, card(tasks, id).column, card(tasks, id).state], ['failed', 'needs', 'failed']);
  assert.match(step(tasks, id).line, /after 3 rounds/);
  assert.equal(tasks.detail(id).steps.review.notes, 'wrong 4');
  assert.equal(told.length, 1);
  await tasks.resume(id, 'Look at the header'); await tasks.start(id, 'review');
  await round(5);
  assert.equal(tasks.detail(id).steps.review.rounds.length, 4, 'what happened before stays to read');
  await report(tasks, id, 'review', { notes: 'Ready.' });
  assert.equal(step(tasks, id).state, 'done');
});

test('a builder with one chat per sub-ticket gets one chat for the fixes', async (t) => {
  const { tasks, workspace } = setup(t);
  tasks.saveBoard({ ...BOARD, sessions: 1 }); // one after another, in the shared folder
  const s = await tasks.add({ project: 'p', title: 'Two parts' });
  for (const title of ['a', 'b']) await tasks.add({ project: 'p', type: 'task', parent: s.id, title });
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan'); await report(tasks, s.id, 'plan', { notes: 'p' });
  await tasks.start(s.id, 'implement'); await report(tasks, s.id, 'implement', { notes: 'a' }); await report(tasks, s.id, 'implement', { notes: 'b' });
  await tasks.start(s.id, 'review');
  await report(tasks, s.id, 'review', { changes: true, notes: 'both wrong' });
  const before = workspace.view().sessions.length;
  await report(tasks, s.id, 'review', { notes: 'both fixed' });
  await until(() => step(tasks, s.id).state === 'running' && step(tasks, s.id).chat);
  assert.ok(workspace.view().sessions.length - before <= 2);
  assert.equal(step(tasks, s.id).fix, false);
});

test('a fix can be stopped, and Continue checks the branch again first', async (t) => {
  const { tasks, hub } = setup(t);
  const id = await toReview(tasks);
  await report(tasks, id, 'review', { changes: true, notes: 'wrong' });
  await until(() => step(tasks, id).fix && step(tasks, id).chat);
  tasks.stop(id);
  assert.equal(card(tasks, id).state, 'stopped');
  await tasks.resume(id); await tasks.start(id, 'review');
  const s = await until(() => step(tasks, id).state === 'running' && step(tasks, id));
  assert.equal(s.fix, false);
  assert.match((await said(hub, s.chat))[0], /wrong[\s\S]*interrupted/);
});

test('a restart during a fix carries the fix on', async (t) => {
  const at = dir(), one = setup(t, { at });
  const id = await toReview(one.tasks);
  await report(one.tasks, id, 'review', { changes: true, notes: 'wrong' });
  await until(() => step(one.tasks, id).fix && step(one.tasks, id).chat);
  one.hub.close();
  const two = setup(t, { at });
  const { session, chat } = step(two.tasks, id);
  let sent = ''; two.workspace.send = async (to, { text }) => { sent = `${to} ${text}`; return { chat }; };
  assert.equal((await two.tasks.status(id, 'review')).state, 'running');
  await wait(20);
  assert.match(sent, new RegExp(`^${session} .*Carry on where you left off`));
});

test('a fix waits for room in the builder’s column', async (t) => {
  const { tasks } = setup(t);
  tasks.saveBoard({ ...BOARD, columns: BOARD.columns.map((c) => (c.id === 'building' ? { ...c, wip: 1 } : c)) });
  const id = await toReview(tasks);
  const other = await tasks.add({ project: 'p', title: 'Other' });
  await tasks.move(other.id, 'planning'); await tasks.start(other.id, 'plan'); await report(tasks, other.id, 'plan', { notes: 'p' });
  const { chat } = await until(() => step(tasks, id).chat && step(tasks, id));
  await tasks.start(other.id, 'implement'); // takes the only place; its chat never reports here
  await tool(tasks, chat, 'ticket_report', { changes: true, notes: 'wrong' });
  await until(() => step(tasks, id).fix);
  assert.deepEqual(await tasks.status(id, 'review'), { state: 'waiting', line: 'Waiting for room in its column.', name: 'Review · fixes by Implement, round 1' });
  await report(tasks, other.id, 'implement', { notes: 'done' });
  assert.equal((await tasks.status(id, 'review')).state, 'running');
});

test('only a step that sends work back can ask for changes, and where it goes is checked', async (t) => {
  const { tasks } = setup(t);
  const s = await tasks.add({ project: 'p', title: 'X' });
  await tasks.move(s.id, 'planning'); await tasks.start(s.id, 'plan');
  const { chat } = step(tasks, s.id, 'plan');
  await assert.rejects(tool(tasks, chat, 'ticket_report', { changes: true, notes: 'x' }), /sends work nowhere/);
  const id = await toReview(tasks);
  const r = await until(() => step(tasks, id).chat);
  await assert.rejects(tool(tasks, r, 'ticket_report', { changes: true, failed: true, notes: 'x' }), /not both/);
  const review = (more, wf = {}) => checkWorkflow({ ...DEFAULT, ...wf, nodes: DEFAULT.nodes.map((n) => (n.id === 'review' ? { ...n, ...more } : n)) }, ['claude']);
  assert.equal(review({}).nodes[2].back, 'implement');
  assert.equal(review({ back: undefined }).nodes[2].back, '');
  assert.throws(() => review({ back: 'publish' }), /before it/); assert.throws(() => review({ back: 'gone' }), /before it/); assert.throws(() => review({ back: 'review' }), /before it/);
  assert.throws(() => review({ each: true }), /fresh chat for each/);
  assert.throws(() => review({}, { worktree: false }), /worktree/);
});

test('a fix that cannot be done fails the step, and you hear why', async (t) => {
  const { tasks, told } = setup(t);
  const id = await toReview(tasks);
  await report(tasks, id, 'review', { changes: true, notes: 'wrong' });
  await until(() => step(tasks, id).fix && step(tasks, id).chat);
  await report(tasks, id, 'review', { failed: true, notes: 'needs a key' });
  assert.deepEqual([step(tasks, id).state, card(tasks, id).column], ['failed', 'needs']);
  assert.equal(tasks.detail(id).steps.review.notes, 'needs a key');
  assert.match(told[0].text, /^Implement could not finish/);
});

test('the second version\'s own workflow is replaced when you never edited it; a ticket that started keeps its copy', async (t) => {
  const old = structuredClone(DEFAULT);
  const texts = { plan: {}, implement: {}, review: { prompt: 'Review everything on this branch against the plan: read the diff, run the tests, try the feature. Fix what you find yourself and commit. Report the step failed only if it cannot be made ready without the user.' }, publish: {} };
  for (const n of old.nodes) { Object.assign(n, { model: '' }, texts[n.id]); delete n.back; }
  const started = { id: 't_0123456789', n: 1, title: 'Old', text: '', type: 'story', project: 'p', parent: '', points: null, priority: 'medium', labels: [], author: 'you', column: 'todo', created: 1, workflow: old, steps: { plan: { state: 'done' }, implement: { state: 'failed' }, review: { state: 'waiting' }, publish: { state: 'waiting' } } };
  const load = (wf) => { const at = dir(); fs.writeFileSync(path.join(at, 'tasks.json'), JSON.stringify({ v: 2, next: 2, workflows: [wf], tasks: [started], board: BOARD })); return setup(t, { at }).tasks; };
  const tasks = load(old);
  assert.deepEqual(tasks.view().workflows[0].nodes.map((n) => [n.model, n.back]), [['opus', ''], ['sonnet', ''], ['haiku', 'implement'], ['haiku', '']]);
  assert.equal(tasks.detail(started.id).workflow.nodes[0].model, '');
  const edited = structuredClone(old); edited.nodes[0].model = 'fable';
  assert.deepEqual(load(edited).view().workflows[0], edited);
});

test('Homebot checks the branch itself: what it finds goes back to the builder, though the checking step said ready', async (t) => {
  const asked = [], answers = [{ ok: false, text: 'npm test failed: 3 not ok' }, { ok: true, text: 'npm test passed', tested: 'abc' }, { ok: true, text: 'fine', tested: 'abc' }];
  const { tasks, hub, workspace } = setup(t, { checkBranch: async (cwd, command, { tested }) => { asked.push([command, tested]); await wait(20); return answers.shift(); } });
  workspace.saveProjects([{ ...workspace.view().projects[0], test: 'npm test' }]);
  const id = await toReview(tasks);
  const { chat } = await until(() => { const s = step(tasks, id); return s.chat && s; });
  await tool(tasks, chat, 'ticket_report', { notes: 'Ready.' });
  await until(() => card(tasks, id).line === 'Homebot is checking the branch');
  assert.equal((await tasks.status(id, 'review')).state, 'running');
  const fixing = await until(() => { const s = step(tasks, id); return s.state === 'running' && s.fix && s.chat && s; });
  assert.match((await said(hub, fixing.chat))[0], /3 not ok/);
  await report(tasks, id, 'review', { notes: 'Fixed.' });
  await report(tasks, id, 'review', { notes: 'Ready now.' });
  await until(() => step(tasks, id).state === 'done');
  assert.equal(tasks.detail(id).steps.review.notes, 'Ready now.\n\nnpm test passed');
  // and once more right before anything is pushed
  assert.equal((await tasks.start(id, 'publish')).line, 'Homebot is checking the branch.');
  await until(async () => (await tasks.status(id, 'publish')).state === 'running');
  await until(() => step(tasks, id, 'publish').chat);
  assert.deepEqual(asked, [['npm test', ''], ['npm test', ''], ['npm test', 'abc']]);
});

test('nothing is published when the last look finds something, or cannot be done; Continue looks again', async (t) => {
  const answers = [{ ok: true, text: 'fine' }, { ok: false, text: 'a GitHub token in a.js' }, new Error('git is gone'), { ok: true, text: 'fine' }];
  const { tasks, told } = setup(t, { checkBranch: async () => { const a = answers.shift(); if (a instanceof Error) throw a; return a; } });
  const id = await toReview(tasks);
  await report(tasks, id, 'review', { notes: 'Ready.' });
  await until(() => step(tasks, id).state === 'done');
  for (const why of [/GitHub token/, /could not check the branch: git is gone/]) {
    await tasks.start(id, 'publish');
    await until(() => step(tasks, id, 'publish').state === 'failed');
    assert.equal(step(tasks, id, 'publish').chat, undefined, 'its agent never started');
    assert.match(tasks.detail(id).steps.publish.notes, why);
    assert.equal(told.at(-1).kind, 'needs');
    await tasks.resume(id);
  }
  await tasks.start(id, 'publish');
  await until(async () => (await tasks.status(id, 'publish')).state === 'running');
});

test('the publish step still starts when the run is also asked whether its starter may go on', async (t) => {
  const { tasks } = setup(t, { checkBranch: async () => ({ ok: true, text: 'fine' }), reach: async () => true });
  const id = await toReview(tasks, {}, 'someone');
  await report(tasks, id, 'review', { notes: 'Ready.' });
  await tasks.start(id, 'publish');
  await until(async () => (await tasks.status(id, 'publish')).state === 'running');
  await until(() => step(tasks, id, 'publish').chat);
});

test('stopping a ticket stops the check, and its answer no longer counts', async (t) => {
  let aborted = false;
  const { tasks } = setup(t, { checkBranch: (cwd, command, { signal }) => new Promise((ok) => signal.addEventListener('abort', () => { aborted = true; ok({ ok: true, text: 'fine' }); })) });
  const id = await toReview(tasks);
  const { chat } = await until(() => { const s = step(tasks, id); return s.chat && s; });
  await tool(tasks, chat, 'ticket_report', { notes: 'Ready.' });
  await until(() => card(tasks, id).line === 'Homebot is checking the branch');
  tasks.stop(id); await wait(50);
  assert.ok(aborted); assert.equal(step(tasks, id).state, 'failed'); assert.equal(card(tasks, id).state, 'stopped');
});
