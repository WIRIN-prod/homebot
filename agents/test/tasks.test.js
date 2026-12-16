import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';
import { createTasks, checkWorkflow, order, DEFAULT } from '../tasks.js';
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

test('a task gets its own worktree, starts the flow, and each step is a chat that hands notes on', async (t) => {
  const { tasks, workspace, runs } = setup(t);
  const task = await tasks.create({ project: 'p', title: 'Add dark mode', text: 'Make it dark.', workflow: 'software-factory' });
  assert.deepEqual(runs, [[{ task: task.id, homebot: 'http://gw' }, 'k'.repeat(20)]]);
  assert.equal(fs.readFileSync(path.join(task.cwd, '.task', '.gitignore'), 'utf8'), '*\n');
  assert.deepEqual(tasks.order(task.id).steps.map((s) => s.id), ['plan', 'implement', 'review', 'publish']);

  assert.equal((await tasks.start(task.id, 'plan')).state, 'running');
  await tasks.start(task.id, 'plan'); // asked twice: still one chat
  const sessions = workspace.view().sessions;
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].cwd, task.cwd);
  assert.equal(sessions[0].mode, 'read');
  assert.equal(sessions[0].project, 'p');
  await wait();
  assert.equal(tasks.status(task.id, 'plan').state, 'done');
  assert.equal(tasks.status(task.id, 'plan').line, 'Finished without writing notes.');

  // the implement step is told where the plan's notes are; notes saying it failed fail the step
  fs.writeFileSync(path.join(task.cwd, '.task', 'implement.md'), 'Tried.\nSTATUS: failed\n');
  await tasks.start(task.id, 'implement');
  await wait();
  assert.equal(tasks.status(task.id, 'implement').state, 'failed');
  assert.equal(tasks.view().tasks[0].state, 'failed');
  assert.throws(() => tasks.status(task.id, 'nope'), /No such step/);
});

test('stopping fails the waiting steps, and a running task cannot be forgotten', async (t) => {
  const { tasks } = setup(t);
  const task = await tasks.create({ project: 'p', title: 'x', text: '', workflow: 'software-factory' });
  assert.throws(() => tasks.remove(task.id), /Stop the task first/);
  tasks.stop(task.id);
  assert.equal(tasks.status(task.id, 'plan').state, 'failed');
  assert.equal((await tasks.start(task.id, 'plan')).state, 'failed');
  tasks.remove(task.id);
  assert.equal(tasks.view().tasks.length, 0);
});

test('without the ask endpoint, tasks explain what to set up', async (t) => {
  const { tasks } = setup(t, { homebot: '' });
  await assert.rejects(tasks.create({ project: 'p', title: 'x', text: '', workflow: 'software-factory' }), /ASK_BIND/);
  assert.equal(tasks.view().ready, false);
});

test('workflows are saved checked, and the last one stays', (t) => {
  const { tasks } = setup(t);
  const saved = tasks.saveWorkflow({ ...DEFAULT, id: 'quick', name: 'Quick', nodes: [{ ...DEFAULT.nodes[1], x: 1.4 }], edges: [] });
  assert.equal(saved.nodes[0].x, 1);
  assert.equal(tasks.view().workflows.length, 2);
  tasks.removeWorkflow('software-factory');
  assert.throws(() => tasks.removeWorkflow('quick'), /at least one/);
});

test('the gateway passes the flow\'s calls to tasks, only with the key', async (t) => {
  const { tasks } = setup(t);
  const task = await tasks.create({ project: 'p', title: 'x', text: '', workflow: 'software-factory' });
  const server = createAskServer({ key: 'k'.repeat(20), tasks });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const post = (p, body, key = 'k'.repeat(20)) => fetch(`http://127.0.0.1:${server.address().port}${p}`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  assert.equal((await post('/task/order', { task: task.id }, 'x'.repeat(20))).status, 401);
  assert.equal((await (await post('/task/order', { task: task.id })).json()).steps.length, 4);
  assert.equal((await (await post('/task/status', { task: task.id, step: 'plan' })).json()).state, 'waiting');
  assert.equal((await post('/task/status', { task: 't_0000000000', step: 'plan' })).status, 404);
  assert.equal((await post('/task/remove', { task: task.id })).status, 404);
});

test('a step cannot use the ask tools (nobody answers, and its turn ending moves on); it is told so, and other chats still can', async (t) => {
  const { tasks, hub, workspace } = setup(t);
  const task = await tasks.create({ project: 'p', title: 'Ask', text: 'Pick one.', workflow: 'software-factory' });
  await tasks.start(task.id, 'plan');
  const chat = tasks.view().tasks[0].steps.plan.chat;
  await assert.rejects(hub.ui(hub.terminalId(chat), 'ask_choice', { question: 'q', options: ['a', 'b'] }), (e) => e.status === 400 && /notes/.test(e.message));
  assert.equal(await hub.ui(hub.terminalId(chat), 'show_card', { title: 'fine' }), 'Shown to the user.');
  let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))();
  assert.match(snap.items.find((i) => i.kind === 'user').text, /do not use the ask_choice/);
  const s = workspace.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const { chat: other } = await workspace.send(s.id, { text: 'hello' });
  assert.match(await hub.ui(hub.terminalId(other), 'ask_choice', { question: 'q', options: ['a', 'b'] }), /End your turn/);
});
