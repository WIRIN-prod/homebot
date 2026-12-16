import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';
import { createTasks, checkWorkflow, checkBoard, order, DEFAULT, BOARD } from '../tasks.js';
import { createAskServer } from '../ask.js';

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-'));

function setup(t, { homebot = 'http://gw', runs = [] } = {}) {
  const at = dir(), repo = dir();
  const hub = createHub({ claude: fakeProvider('claude'), codex: fakeProvider('codex') }, { idleMs: 30, cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(at, 'workspace.json'), every: 0 });
  workspace.saveProjects([{ id: 'p', label: 'P', cwd: repo }]);
  const addWorktree = async (cwd, name) => { const d = path.join(at, `wt-${name.replace(/\W+/g, '-')}`); fs.mkdirSync(d); return d; };
  const apps = { runTask: async (params, key) => { runs.push([params, key]); return { run: 'r1' }; } };
  const tasks = createTasks({ workspace, hub, apps, addWorktree, file: path.join(at, 'tasks.json'), homebot, key: 'k'.repeat(20) });
  t.after(() => hub.close());
  t.hub = hub;
  return { tasks, hub, workspace, at, runs };
}

test('the workflow runs in dependency order and refuses loops and bad steps', () => {
  const two = { ...DEFAULT, nodes: [...DEFAULT.nodes, { ...DEFAULT.nodes[2], id: 'lint', name: 'Lint' }], edges: [...DEFAULT.edges, { from: 'implement', to: 'lint' }, { from: 'lint', to: 'publish' }] };
  assert.deepEqual(order(checkWorkflow(two, ['claude'])).map((s) => s.id), ['plan', 'implement', 'review', 'lint', 'publish']);
  assert.deepEqual(order(two).find((s) => s.id === 'publish').after, ['review', 'lint']);
  assert.throws(() => checkWorkflow({ ...DEFAULT, edges: [...DEFAULT.edges, { from: 'publish', to: 'plan' }] }, ['claude']), /loop/);
  assert.throws(() => checkWorkflow({ ...DEFAULT, edges: [{ from: 'plan', to: 'nope' }] }, ['claude']), /not there/);
  assert.throws(() => checkWorkflow({ ...DEFAULT, nodes: [{ ...DEFAULT.nodes[0], provider: 'codex', mode: 'auto' }] }, ['claude', 'codex']), /permission/);
  assert.throws(() => checkWorkflow({ ...DEFAULT, nodes: [{ ...DEFAULT.nodes[0], skills: ['a b'] }] }, ['claude']), /skills/);
  assert.throws(() => checkWorkflow(DEFAULT, ['codex']), /unknown agent/);
});

const story = (tasks, extra = {}) => tasks.add({ project: 'p', title: 'Add dark mode', text: 'Make it dark.', ...extra });
const tool = (tasks, chat, name, args = {}) => tasks.tool({ key: chat, cwd: '/' }, name, args);

test('a new ticket waits in the backlog; moving it into a working column starts its run in its own worktree', async (t) => {
  const { tasks, workspace, runs } = setup(t);
  const s = await story(tasks, { points: 3 });
  assert.equal(s.column, 'backlog'); assert.equal(s.state, 'idle'); assert.equal(s.n, 1);
  assert.deepEqual(runs, []);
  await tasks.move(s.id, 'todo');
  assert.deepEqual(runs, [], 'To-do holds it');
  const moved = await tasks.move(s.id, 'planning');
  assert.deepEqual(runs, [[{ task: s.id, homebot: 'http://gw' }, 'k'.repeat(20)]]);
  assert.equal(moved.state, 'running');
  assert.equal(fs.readFileSync(path.join(moved.cwd, '.task', '.gitignore'), 'utf8'), '*\n');
  assert.deepEqual(tasks.order(s.id).steps.map((x) => x.id), ['plan', 'implement', 'review', 'publish']);
  assert.equal(moved.column, 'planning', 'before its first step begins it sits where you put it');

  assert.equal((await tasks.start(s.id, 'plan')).state, 'running');
  await tasks.start(s.id, 'plan'); // asked twice: still one chat
  assert.equal(workspace.view().sessions.length, 1);
  assert.equal(workspace.view().sessions[0].cwd, moved.cwd);
  assert.equal(workspace.view().sessions[0].mode, 'read');
  assert.equal(tasks.view().tasks[0].column, 'planning');
  await assert.rejects(tasks.move(s.id, 'done'), /moves by itself/);

  // the plan step makes Task tickets inside its ticket and reports; the report stays on the ticket
  const chat = tasks.view().tasks[0].steps.plan.chat;
  assert.match(await tool(tasks, chat, 'ticket_create', { title: 'Add the toggle' }), /#2 Task · Backlog · Add the toggle · in #1/);
  await tool(tasks, chat, 'ticket_create', { title: 'Save the choice' });
  assert.match(await tool(tasks, chat, 'ticket_report', { notes: '1. toggle\n2. save' }), /Reported/);
  await wait();
  assert.equal((await tasks.status(s.id, 'plan')).state, 'done');
  const d = tasks.detail(s.id);
  assert.equal(d.steps.plan.notes, '1. toggle\n2. save');
  assert.deepEqual(d.inside.map((k) => [k.type, k.author, k.parent]), [['task', 'ai', s.id], ['task', 'ai', s.id]]);
  assert.equal(tasks.view().tasks.find((x) => x.id === s.id).steps.plan.notes, undefined, 'the board list leaves reports out');

  // Implement waits for your OK: the card shows in Needs you until you approve
  assert.equal((await tasks.start(s.id, 'implement')).state, 'waiting');
  assert.equal((await tasks.status(s.id, 'implement')).line, 'Waiting for your OK.');
  assert.equal(tasks.view().tasks.find((x) => x.id === s.id).column, 'needs');
  assert.equal((await tasks.approve(s.id, 'implement')).state, 'running');
  assert.equal(tasks.view().tasks.find((x) => x.id === s.id).column, 'building');
  const build = tasks.view().tasks.find((x) => x.id === s.id).steps.implement.chat;
  assert.match(await tool(tasks, build, 'ticket_update', { id: '2', done: true }), /#2 Task · Done/);
  assert.equal(tasks.view().tasks.find((x) => x.id === s.id).closed, 1);
  let snap; (await t.hub.subscribe(build, (e) => { snap ||= e; }))();
  assert.match(snap.items.find((i) => i.kind === 'user').text, /Report of the "Plan" step:\n1\. toggle/);
});

test('a working column with a limit holds steps until one there finishes', async (t) => {
  const { tasks } = setup(t);
  tasks.saveBoard({ ...BOARD, columns: BOARD.columns.map((c) => (c.id === 'planning' ? { ...c, wip: 1 } : c)) });
  const a = await story(tasks), b = await story(tasks, { title: 'Second' });
  await tasks.move(a.id, 'planning'); await tasks.move(b.id, 'planning');
  // the fake chat finishes its turn fast; hold the first by keeping it running
  assert.equal((await tasks.start(a.id, 'plan')).state, 'running');
  const held = await tasks.start(b.id, 'plan');
  assert.equal(held.state, 'waiting'); assert.equal(held.line, 'Waiting for room in its column.');
  await wait();
  assert.equal((await tasks.status(b.id, 'plan')).state, 'running', 'room again once the first is done');
});

test('a failed step sends the card to Needs you; moving it back resumes from that step', async (t) => {
  const { tasks } = setup(t);
  const s = await story(tasks);
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan'); await wait();
  await tasks.start(s.id, 'implement'); await tasks.approve(s.id, 'implement');
  const cwd = tasks.view().tasks[0].cwd;
  fs.writeFileSync(path.join(cwd, '.task', 'implement.md'), 'Tried.\nSTATUS: failed\n'); // a step without the tools can still say so
  await wait();
  assert.equal((await tasks.status(s.id, 'implement')).state, 'failed');
  assert.equal(tasks.view().tasks[0].column, 'needs');
  await tasks.move(s.id, 'building');
  const again = tasks.detail(s.id);
  assert.equal(again.state, 'running'); assert.equal(again.steps.plan.state, 'done'); assert.equal(again.steps.implement.state, 'waiting');
  assert.equal(again.cwd, cwd, 'same worktree');
});

test('stopping fails the waiting steps, a running ticket cannot be forgotten, and its children move up', async (t) => {
  const { tasks } = setup(t);
  const epic = await tasks.add({ project: 'p', title: 'Accounts', type: 'epic' });
  const s = await story(tasks, { parent: epic.id });
  const task = await tasks.add({ project: 'p', title: 'step', type: 'task', parent: s.id });
  await tasks.move(s.id, 'planning');
  assert.throws(() => tasks.remove(s.id), /Stop the ticket first/);
  tasks.stop(s.id);
  assert.equal((await tasks.status(s.id, 'plan')).state, 'failed');
  assert.equal((await tasks.start(s.id, 'plan')).state, 'failed');
  tasks.remove(s.id);
  assert.equal(tasks.detail(task.id).parent, '', 'a Task cannot sit in an Epic, so it goes to the top');
  assert.equal(tasks.view().tasks.length, 2);
});

test('tickets are checked: types fit their parents, points come from the scale, a run keeps its project', async (t) => {
  const { tasks } = setup(t);
  const epic = await tasks.add({ project: 'p', title: 'Accounts', type: 'epic' });
  await assert.rejects(tasks.add({ project: 'p', title: 'x', type: 'task', parent: epic.id }), /Task cannot go inside a Epic/);
  await assert.rejects(story(tasks, { points: 4 }), /one of 1, 2, 3, 5, 8, 13/);
  await assert.rejects(tasks.add({ project: 'nope', title: 'x' }), /project/);
  await assert.rejects(tasks.add({ project: 'p', title: '' }), /title/);
  const f = await tasks.add({ project: 'p', title: 'Google sign-in', type: 'feature', parent: `#${epic.n}` });
  assert.equal(f.parent, epic.id);
  assert.throws(() => tasks.edit(epic.id, { parent: f.id }), /inside/);
  assert.equal(tasks.edit(f.id, { points: '', priority: 'high', labels: ['auth'] }).priority, 'high');
  const task = await tasks.add({ project: 'p', title: 'loose', type: 'task' });
  assert.equal((await tasks.move(task.id, 'building')).state, 'idle', 'no workflow of its own: you track it by hand');
});

test('the agents\' tools work on the chat\'s project; tickets they make land in the backlog', async (t) => {
  const { tasks, workspace, at } = setup(t);
  const cwd = workspace.view().projects[0].cwd;
  const made = await tasks.tool({ key: 'claude:x', cwd: path.join(cwd, 'sub') }, 'ticket_create', { title: 'From a chat', points: 5 });
  assert.match(made, /#1 Story · Backlog · From a chat · 5 pts/);
  assert.match(await tasks.tool({ key: 'claude:x', cwd }, 'ticket_list'), /From a chat/);
  await assert.rejects(tasks.tool({ key: 'claude:x', cwd: at }, 'ticket_list'), /not in a project/);
  await assert.rejects(tasks.tool({ key: 'claude:x', cwd }, 'ticket_report', { notes: 'x' }), /not a step/);
  await assert.rejects(tasks.tool({ key: 'claude:x', cwd }, 'ticket_update', { id: '1', column: 'done' }), /cannot change “column”/);
  assert.equal(tasks.view().tasks[0].author, 'ai');
});

test('the board is checked when saved and cannot drop a type in use', async (t) => {
  const { tasks } = setup(t);
  assert.throws(() => checkBoard({ ...BOARD, columns: BOARD.columns.filter((c) => c.role !== 'done') }, [DEFAULT]), /Done column/);
  assert.throws(() => checkBoard({ ...BOARD, types: [{ ...BOARD.types[0], workflow: 'nope' }] }, [DEFAULT]), /no such workflow/);
  assert.throws(() => checkBoard({ ...BOARD, columns: [...BOARD.columns, { ...BOARD.columns[0] }] }, [DEFAULT]), /share an id/);
  assert.throws(() => checkBoard({ ...BOARD, types: [{ ...BOARD.types[4], parents: ['nope'] }] }, [DEFAULT]), /parent type/);
  await story(tasks);
  assert.throws(() => tasks.saveBoard({ ...BOARD, types: BOARD.types.filter((x) => x.id !== 'story') }), /exist/);
  assert.throws(() => tasks.removeWorkflow('software-factory'), /ticket type uses/);
});

test('tasks from before the board become numbered stories that have run', (t) => {
  const at = dir();
  const old = { id: 't_00000000aa', project: 'p', title: 'Old', text: '', cwd: at, branch: 'homebot/x', workflow: { ...DEFAULT, nodes: DEFAULT.nodes.map(({ column, gate, ...n }) => n) }, steps: { plan: { state: 'done' }, implement: { state: 'done' }, review: { state: 'done' }, publish: { state: 'done' } }, created: 1 };
  fs.writeFileSync(path.join(at, 'tasks.json'), JSON.stringify({ workflows: [DEFAULT], tasks: [old] }));
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 30, cacheMs: 0 }); t.after(() => hub.close());
  const tasks = createTasks({ workspace: createWorkspace({ hub, file: path.join(at, 'w.json'), every: 0 }), hub, apps: {}, addWorktree: async () => at, file: path.join(at, 'tasks.json'), homebot: 'x', key: 'k' });
  const [t0] = tasks.view().tasks;
  assert.deepEqual([t0.n, t0.type, t0.column, t0.state], [1, 'story', 'done', 'done']);
  assert.ok(tasks.view().workflows.some((w) => w.id === 'break-down'));
});

test('without the ask endpoint, starting a ticket explains what to set up', async (t) => {
  const { tasks } = setup(t, { homebot: '' });
  const s = await story(tasks);
  await assert.rejects(tasks.move(s.id, 'planning'), /ASK_BIND/);
  assert.equal(tasks.view().ready, false);
});

test('workflows are saved checked, and the last one stays', (t) => {
  const { tasks } = setup(t);
  const saved = tasks.saveWorkflow({ ...DEFAULT, id: 'quick', name: 'Quick', nodes: [{ ...DEFAULT.nodes[1], x: 1.4 }], edges: [] });
  assert.equal(saved.nodes[0].x, 1); assert.equal(saved.nodes[0].gate, true); assert.equal(saved.nodes[0].column, 'building');
  tasks.saveBoard({ ...BOARD, types: BOARD.types.map((x) => ({ ...x, workflow: x.workflow && 'quick' })) });
  tasks.removeWorkflow('break-down');
  tasks.removeWorkflow('software-factory');
  assert.throws(() => tasks.removeWorkflow('quick'), /at least one/);
});

test('the gateway passes the flow\'s calls to tasks, only with the key', async (t) => {
  const { tasks } = setup(t);
  const s = await story(tasks);
  await tasks.move(s.id, 'planning');
  const server = createAskServer({ key: 'k'.repeat(20), tasks });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const post = (p, body, key = 'k'.repeat(20)) => fetch(`http://127.0.0.1:${server.address().port}${p}`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  assert.equal((await post('/task/order', { task: s.id }, 'x'.repeat(20))).status, 401);
  assert.equal((await (await post('/task/order', { task: s.id })).json()).steps.length, 4);
  assert.equal((await (await post('/task/status', { task: s.id, step: 'plan' })).json()).state, 'waiting');
  assert.equal((await post('/task/status', { task: 't_0000000000', step: 'plan' })).status, 404);
  assert.equal((await post('/task/remove', { task: s.id })).status, 404);
});

test('a step cannot use the ask tools (nobody answers, and its turn ending moves on); it is told so, and other chats still can', async (t) => {
  const { tasks, hub, workspace } = setup(t);
  const s = await story(tasks, { title: 'Ask' });
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan');
  const chat = tasks.view().tasks[0].steps.plan.chat;
  await assert.rejects(hub.ui(hub.terminalId(chat), 'ask_choice', { question: 'q', options: ['a', 'b'] }), (e) => e.status === 400 && /notes/.test(e.message));
  assert.equal(await hub.ui(hub.terminalId(chat), 'show_card', { title: 'fine' }), 'Shown to the user.');
  assert.equal(hub.chatOf(hub.terminalId(chat)).key, chat);
  let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))();
  assert.match(snap.items.find((i) => i.kind === 'user').text, /do not use the ask_choice/);
  const o = workspace.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const { chat: other } = await workspace.send(o.id, { text: 'hello' });
  assert.match(await hub.ui(hub.terminalId(other), 'ask_choice', { question: 'q', options: ['a', 'b'] }), /End your turn/);
});
