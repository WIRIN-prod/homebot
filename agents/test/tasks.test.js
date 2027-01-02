import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';
import { createQueue } from '../queue.js';
import { createTasks, checkWorkflow, checkBoard, order, DEFAULT, BOARD, NO_WORKFLOW } from '../tasks.js';
import { createAskServer, runKey } from '../ask.js';
import { createNotices } from '../notices.js';

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 400; i++) { const v = f(); if (v) return v; await wait(5); } throw new Error(`never: ${f}`); };
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-'));

function setup(t, { homebot = 'http://gw', runs = [], at = dir(), told = [], pr = null, ask = async () => pr, now } = {}) {
  const repo = dir();
  const hub = createHub({ claude: fakeProvider('claude'), codex: fakeProvider('codex') }, { idleMs: 30, cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(at, 'workspace.json'), every: 0 });
  workspace.saveProjects([{ id: 'p', label: 'P', cwd: repo }]);
  const addWorktree = async (cwd, name) => { const d = path.join(at, `wt-${name.replace(/\W+/g, '-')}`); fs.mkdirSync(d); return d; };
  const apps = { runTask: async (params, key) => { runs.push([params, key]); return { run: 'r1' }; } };
  const notices = createNotices();
  const tasks = createTasks({ workspace, hub, apps, addWorktree, notices, pullRequest: ask, notify: (n) => told.push(n), ...(now ? { now } : {}), file: path.join(at, 'tasks.json'), homebot, key: 'k'.repeat(20) });
  t.after(() => hub.close());
  t.hub = hub;
  return { tasks, hub, workspace, at, runs, told, done: () => notices.list().map((n) => n.title), notices };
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
const card = (tasks, id) => tasks.view().tasks.find((x) => x.id === id);
const said = async (hub, chat) => { let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))(); return snap.items.filter((i) => i.kind === 'user').map((i) => i.text); };
const tool = (tasks, chat, name, args = {}) => tasks.tool({ key: chat, cwd: '/' }, name, args);
// does a step's part: Prefect starts it, its agent reports, its turn ends
async function work(tasks, id, step, notes = `${step} done`, more = {}) {
  await tasks.start(id, step);
  const { chat } = card(tasks, id).steps[step];
  await tool(tasks, chat, 'ticket_report', { notes, ...more });
  await until(() => { const s = card(tasks, id).steps[step]; return s.state !== 'running' || (s.chat && s.chat !== chat); });
}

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
  assert.equal(workspace.view().sessions[0].mode, 'auto');
  assert.equal(workspace.view().sessions[0].ticket, s.id, 'its chat belongs to the ticket');
  assert.equal(tasks.view().tasks[0].column, 'planning');
  await assert.rejects(tasks.move(s.id, 'done'), /moves by itself/);
});

test('a ticket can run a workflow its type has not, or none; added to a working column it starts at once', async (t) => {
  const { tasks, runs } = setup(t);
  const a = await tasks.add({ project: 'p', title: 'alone', type: 'task', workflow: 'software-factory', column: 'planning' });
  assert.equal(a.state, 'running'); assert.equal(runs.length, 1);
  const b = await tasks.add({ project: 'p', title: 'inside', type: 'story', workflow: NO_WORKFLOW, column: 'planning' });
  assert.equal(b.state, 'idle'); assert.equal(b.workflowId, ''); assert.equal(runs.length, 1, 'none chosen: not started');
  assert.equal(tasks.edit(b.id, { workflow: '' }).workflowId, 'software-factory', 'back to the type\'s');
  assert.throws(() => tasks.edit(b.id, { workflow: 'nope' }), /No such workflow/);
  await assert.rejects(tasks.add({ project: 'p', title: 'x', workflow: '_other' }), /No such workflow/);
});

test('fire and forget: plan asks once, every sub-ticket gets its own session, and you hear of the pull request', async (t) => {
  const { tasks, workspace, hub, told } = setup(t, { pr: { url: 'https://github.com/o/r/pull/7' } });
  tasks.saveBoard({ ...BOARD, sessions: 1 }); // one after another, in the shared folder
  const s = await story(tasks);
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan');
  const plan = card(tasks, s.id).steps.plan.chat;
  await assert.rejects(tool(tasks, plan, 'ticket_ask', { questions: [] }), /1 to 12 questions/);
  assert.match(await tool(tasks, plan, 'ticket_ask', { questions: [{ question: 'Which shade?', options: ['Black', 'Navy'] }, { question: 'Where is the toggle?' }] }), /End your turn/);
  await assert.rejects(tool(tasks, plan, 'ticket_report', { notes: 'early' }), /just asked/);
  await wait(100);
  assert.equal((await tasks.status(s.id, 'plan')).state, 'waiting', 'the turn that asked ending does not finish the step');
  assert.deepEqual([card(tasks, s.id).column, card(tasks, s.id).needs, card(tasks, s.id).line], ['needs', true, 'Has questions for you']);
  assert.match(told[0].text, /2 questions/);
  assert.deepEqual([tasks.nameOf(plan), tasks.nameOf('claude:someone-else')], ['#1 Add dark mode · Plan', ''], 'what the deploy dialog calls this chat');
  await assert.rejects(tasks.answer(s.id, 'plan', ['Black']), /every question/);
  await tasks.answer(s.id, 'plan', ['Black', 'In the header']);
  assert.equal(card(tasks, s.id).column, 'planning');
  await assert.rejects(tasks.answer(s.id, 'plan', ['x', 'y']), /not asking/);

  // it splits the work into tickets inside its own, and nowhere else
  const other = await story(tasks, { title: 'Other' });
  assert.match(await tool(tasks, plan, 'ticket_create', { title: 'Add the toggle' }), /#3 Task · Backlog · Add the toggle · in #1/);
  await tool(tasks, plan, 'ticket_create', { title: 'Save the choice' });
  await assert.rejects(tool(tasks, plan, 'ticket_create', { title: 'x', parent: String(other.n) }), /only inside its own ticket, #1/);
  await assert.rejects(tool(tasks, plan, 'ticket_create', { title: 'x', type: 'epic' }), /Inside a Story you can add: task/);
  await tool(tasks, plan, 'ticket_report', { notes: '1. toggle' });
  await wait(100);
  assert.equal((await tasks.status(s.id, 'plan')).state, 'done');
  assert.ok(card(tasks, card(tasks, s.id).id).children === 2 && tasks.view().tasks.filter((x) => x.nested).length === 2, 'they stay inside the ticket');

  // one session each, in order, each told the plan and the decisions
  await tasks.start(s.id, 'implement');
  const first = card(tasks, s.id).steps.implement.chat;
  assert.equal(card(tasks, s.id).line, 'Implement: #3 Add the toggle');
  const [text] = await said(hub, first);
  assert.match(text, /Report of the "Plan" step:\n1\. toggle/); assert.match(text, /Which shade\?\n  Black/); assert.match(text, /build only this one of them.*\nTask #3/s);
  await assert.rejects(tool(tasks, first, 'ticket_ask', { questions: [{ question: 'q' }] }), /Nobody answers/);
  await tool(tasks, first, 'ticket_report', { notes: 'toggle built' });
  const second = await until(() => { const { chat } = card(tasks, s.id).steps.implement; return chat !== first && chat; }); assert.equal(card(tasks, s.id).closed, 1);
  assert.equal((await tasks.status(s.id, 'implement')).state, 'running', 'Prefect sees one step');
  await tool(tasks, second, 'ticket_report', { notes: 'choice saved' });
  await until(() => card(tasks, s.id).steps.implement.state === 'done');
  assert.match(tasks.detail(s.id).steps.implement.notes, /### #3 Add the toggle\n\ntoggle built\n\n### #4 Save the choice\n\nchoice saved/);
  assert.equal(card(tasks, s.id).steps.plan.notes, undefined, 'the board list leaves reports out');

  await work(tasks, s.id, 'review');
  await work(tasks, s.id, 'publish');
  await until(() => told.length === 2);
  assert.deepEqual([card(tasks, s.id).state, card(tasks, s.id).column, card(tasks, s.id).pr], ['done', 'done', 'https://github.com/o/r/pull/7']);
  assert.deepEqual(told.map((n) => n.kind), ['needs', 'done'], 'you hear from it twice: the questions and the pull request');
  assert.match(told[1].text, /pull\/7/);
  assert.ok(workspace.view().sessions.every((x) => x.ticket === s.id) && [plan, first, second].every(tasks.owns));
});

test('answering in the step\'s own chat works too', async (t) => {
  const { tasks, workspace } = setup(t);
  const s = await story(tasks);
  await tasks.move(s.id, 'planning'); await tasks.start(s.id, 'plan');
  const { chat, session } = card(tasks, s.id).steps.plan;
  await tool(tasks, chat, 'ticket_ask', { questions: [{ question: 'Which shade?' }] });
  await wait(100);
  await workspace.send(session, { text: 'Black' });
  await tool(tasks, chat, 'ticket_report', { notes: 'black it is' });
  await wait(100);
  assert.equal((await tasks.status(s.id, 'plan')).state, 'done');
});

test('a step that stops without a report is sent back once, then fails', async (t) => {
  const { tasks, hub, told } = setup(t);
  const s = await story(tasks);
  await tasks.move(s.id, 'planning'); await tasks.start(s.id, 'plan');
  const { chat } = card(tasks, s.id).steps.plan;
  await wait(300);
  assert.equal((await said(hub, chat)).length, 2);
  assert.equal((await tasks.status(s.id, 'plan')).state, 'failed');
  assert.match(card(tasks, s.id).steps.plan.line, /twice without a report/);
  assert.equal(told.length, 1);
});

test('a step the service restarted under carries on, and one whose chat went silent is noticed', async (t) => {
  const at = dir();
  const one = setup(t, { at });
  const s = await story(one.tasks);
  await one.tasks.move(s.id, 'planning'); await one.tasks.start(s.id, 'plan');
  one.hub.close(); // the process goes before its turn ends
  const saved = JSON.parse(fs.readFileSync(path.join(at, 'tasks.json'), 'utf8'));
  assert.equal(saved.tasks[0].steps.plan.state, 'running');
  const two = setup(t, { at });
  const session = two.workspace.view().sessions.find((x) => x.ticket === s.id);
  assert.ok(session);
  let sent = ''; two.workspace.send = async (id, { text }) => { sent = `${id} ${text}`; return { chat: session.chat }; };
  assert.equal((await two.tasks.status(s.id, 'plan')).state, 'running');
  await wait(20);
  assert.match(sent, new RegExp(`^${session.id} .*Carry on where you left off`));
  two.workspace.closeSession(session.id);
  assert.equal((await two.tasks.status(s.id, 'plan')).line, 'Its chat was closed.');
});

test('a working column with a limit holds steps until one there finishes', async (t) => {
  const { tasks } = setup(t);
  tasks.saveBoard({ ...BOARD, columns: BOARD.columns.map((c) => (c.id === 'planning' ? { ...c, wip: 1 } : c)) });
  const a = await story(tasks), b = await story(tasks, { title: 'Second' });
  await tasks.move(a.id, 'planning'); await tasks.move(b.id, 'planning');
  assert.equal((await tasks.start(a.id, 'plan')).state, 'running');
  const held = await tasks.start(b.id, 'plan');
  assert.equal(held.state, 'waiting'); assert.equal(held.line, 'Waiting for room in its column.');
  await work(tasks, a.id, 'plan');
  assert.equal((await tasks.status(b.id, 'plan')).state, 'running', 'room again once the first is done');
});

test('a step can still wait for your OK', async (t) => {
  const { tasks } = setup(t);
  tasks.saveWorkflow({ ...DEFAULT, nodes: DEFAULT.nodes.map((n) => ({ ...n, gate: n.id === 'implement' })) });
  const s = await story(tasks);
  await tasks.move(s.id, 'planning');
  await work(tasks, s.id, 'plan');
  assert.equal((await tasks.start(s.id, 'implement')).state, 'waiting');
  assert.equal(card(tasks, s.id).column, 'needs');
  assert.equal((await tasks.approve(s.id, 'implement')).state, 'running');
  assert.equal(card(tasks, s.id).column, 'building');
});

test('a ticket whose folder was removed says so instead of continuing into a git error', async (t) => {
  const { tasks } = setup(t);
  const s = await story(tasks);
  await tasks.move(s.id, 'planning');
  tasks.stop(s.id);
  const { cwd } = card(tasks, s.id);
  tasks.folderRemoved(cwd, 'another-project');
  assert.equal(card(tasks, s.id).removed, undefined);
  tasks.folderRemoved(cwd, 'p');
  await assert.rejects(tasks.resume(s.id), /folder was removed. Its branch homebot\/.* is kept/);
});

test('a failed step sends the card to Needs you; Continue resumes there with your note, in the same worktree', async (t) => {
  const { tasks, hub } = setup(t);
  tasks.saveBoard({ ...BOARD, sessions: 1 }); // one after another, in the shared folder
  const s = await story(tasks);
  await assert.rejects(tasks.resume(s.id), /not waiting to continue/);
  await tasks.move(s.id, 'planning');
  await work(tasks, s.id, 'plan');
  const a = await tasks.add({ project: 'p', title: 'one', type: 'task', parent: s.id }), b = await tasks.add({ project: 'p', title: 'two', type: 'task', parent: s.id });
  await assert.rejects(tasks.move(a.id, 'building').then(() => { tasks.edit(a.id, { workflow: 'software-factory' }); return tasks.move(a.id, 'building'); }), /#1 is running and works through this ticket/);
  tasks.edit(a.id, { workflow: '' }); await tasks.move(a.id, 'backlog');
  await work(tasks, s.id, 'implement', 'one done');
  const second = await until(() => { const { chat, sub } = card(tasks, s.id).steps.implement; return sub === b.id && chat; });
  await tool(tasks, second, 'ticket_report', { notes: 'no key', failed: true });
  await until(() => card(tasks, s.id).steps.implement.state !== 'running');
  assert.equal((await tasks.status(s.id, 'implement')).state, 'failed');
  assert.equal(card(tasks, s.id).column, 'needs');
  const { cwd } = card(tasks, s.id);
  await tasks.resume(s.id, 'The key is in .env');
  const again = tasks.detail(s.id);
  assert.deepEqual([again.state, again.steps.plan.state, again.steps.implement.state, again.cwd], ['running', 'done', 'waiting', cwd]);
  await tasks.start(s.id, 'implement');
  assert.equal(card(tasks, s.id).steps.implement.sub, b.id, 'what was built stays built');
  const [text] = await said(hub, card(tasks, s.id).steps.implement.chat);
  assert.match(text, /earlier try at this step ended like this:[\s\S]*no key/); assert.match(text, /The key is in \.env/);
});

test('a step without the tools can report in its notes file', async (t) => {
  const { tasks } = setup(t);
  const s = await story(tasks);
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan');
  fs.writeFileSync(path.join(card(tasks, s.id).cwd, '.task', 'plan.md'), 'Tried.\nSTATUS: failed\n');
  await wait();
  assert.equal((await tasks.status(s.id, 'plan')).state, 'failed');
});

test('stopping fails the waiting steps, a running ticket cannot be forgotten, and what is inside goes with it', async (t) => {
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
  assert.throws(() => tasks.detail(task.id), /No such ticket/);
  assert.deepEqual(tasks.view().tasks.map((x) => x.id), [epic.id]);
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
  const made = await tasks.tool({ key: 'claude:x', cwd: path.join(cwd, 'sub'), mode: 'auto' }, 'ticket_create', { title: 'From a chat', points: 5 });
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
  tasks.saveWorkflow({ ...DEFAULT, id: 'other' });
  assert.throws(() => tasks.removeWorkflow('software-factory'), /ticket type uses/);
});

test('upgrading leaves a Break down workflow you edited, and its tickets, alone', async (t) => {
  const at = dir();
  const down = { id: 'break-down', name: 'Mine', worktree: false, nodes: [{ ...DEFAULT.nodes[0], id: 'split' }], edges: [] }; // edited: not the hash of the first one
  const epic = { id: 't_00000000aa', n: 1, type: 'epic', parent: '', project: 'p', title: 'Old', text: '', labels: [], cwd: at, column: 'todo', workflow: down, steps: { split: { state: 'done', chat: 'claude:x', session: 's', notes: 'the plan' } }, created: 1, finished: 5, moved: 9 };
  fs.writeFileSync(path.join(at, 'tasks.json'), JSON.stringify({ board: { ...BOARD, types: BOARD.types.map((x) => (x.id === 'epic' ? { ...x, workflow: 'break-down' } : x)) }, workflows: [DEFAULT, down], tasks: [epic], next: 2 }));
  const { tasks } = setup(t, { at });
  assert.ok(tasks.view().workflows.some((w) => w.name === 'Mine'));
  assert.equal(card(tasks, epic.id).state, 'done');
});

test('tasks from before the board become numbered stories that have run', (t) => {
  const at = dir();
  const old = { id: 't_00000000aa', project: 'p', title: 'Old', text: '', cwd: at, branch: 'homebot/x', workflow: { ...DEFAULT, nodes: DEFAULT.nodes.map(({ column, gate, ...n }) => n) }, steps: { plan: { state: 'done' }, implement: { state: 'done' }, review: { state: 'done' }, publish: { state: 'done' } }, created: 1 };
  fs.writeFileSync(path.join(at, 'tasks.json'), JSON.stringify({ workflows: [DEFAULT], tasks: [old] }));
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 30, cacheMs: 0 }); t.after(() => hub.close());
  const tasks = createTasks({ workspace: createWorkspace({ hub, file: path.join(at, 'w.json'), every: 0 }), hub, apps: {}, addWorktree: async () => at, file: path.join(at, 'tasks.json'), homebot: 'x', key: 'k' });
  const [t0] = tasks.view().tasks;
  assert.deepEqual([t0.n, t0.type, t0.column, t0.state], [1, 'story', 'done', 'done']);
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
  assert.equal(saved.nodes[0].x, 1); assert.equal(saved.nodes[0].each, true); assert.equal(saved.nodes[0].column, 'building');
  tasks.saveBoard({ ...BOARD, types: BOARD.types.map((x) => ({ ...x, workflow: x.workflow && 'quick' })) });
  tasks.removeWorkflow('software-factory');
  assert.throws(() => tasks.removeWorkflow('quick'), /at least one/);
});

test('the gateway passes the flow\'s calls to tasks, only with the key', async (t) => {
  const { tasks } = setup(t);
  const s = await story(tasks);
  await tasks.move(s.id, 'planning');
  const server = createAskServer({ key: 'k'.repeat(20), tasks });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const own = runKey('k'.repeat(20), s.id, tasks.runId(s.id));
  const post = (p, body, key = body.task === s.id ? own : 'k'.repeat(20)) => fetch(`http://127.0.0.1:${server.address().port}${p}`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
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
  await assert.rejects(hub.ui(hub.terminalId(chat), 'ask_choice', { question: 'q', options: ['a', 'b'] }), (e) => e.status === 400 && /ticket_ask/.test(e.message));
  assert.equal(await hub.ui(hub.terminalId(chat), 'show_card', { title: 'fine' }), 'Shown to the user.');
  assert.equal(hub.chatOf(hub.terminalId(chat)).key, chat);
  let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))();
  assert.match(snap.items.find((i) => i.kind === 'user').text, /Do not use AskUserQuestion/);
  const o = workspace.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const { chat: other } = await workspace.send(o.id, { text: 'hello' });
  assert.match(await hub.ui(hub.terminalId(other), 'ask_choice', { question: 'q', options: ['a', 'b'] }), /End your turn/);
});

test('a finished run says its ticket is done, once; the tickets it worked through stay quiet', async (t) => {
  const { tasks, notices, done } = setup(t, { pr: { url: 'https://github.com/o/r/pull/7' } });
  tasks.saveBoard({ ...BOARD, sessions: 1 }); // one after another, in the shared folder
  const epic = await tasks.add({ project: 'p', title: 'Accounts', type: 'epic' });
  const s = await story(tasks, { parent: epic.id });
  const [a, b] = [await tasks.add({ project: 'p', title: 'one', type: 'task', parent: s.id }), await tasks.add({ project: 'p', title: 'two', type: 'task', parent: s.id })];
  await tasks.move(s.id, 'planning');
  await work(tasks, s.id, 'plan');
  await work(tasks, s.id, 'implement'); // one by its report
  const chat = await until(() => { const { chat, sub } = card(tasks, s.id).steps.implement; return sub === b.id && chat; });
  await tool(tasks, chat, 'ticket_update', { id: b.id, done: true }); // two by the agent itself
  await tool(tasks, chat, 'ticket_report', { notes: 'two done' });
  await until(() => card(tasks, s.id).steps.implement.state === 'done');
  assert.deepEqual([a, b].map((k) => card(tasks, k.id).column), ['done', 'done']);
  await work(tasks, s.id, 'review');
  assert.deepEqual(done(), []);
  await work(tasks, s.id, 'publish');
  await until(() => done().length);
  assert.deepEqual(done(), ['Ticket done: #2 Add dark mode', 'Ticket done: #1 Accounts'], 'the epic had nothing else open');
  assert.deepEqual([notices.list()[0].kind, notices.list()[0].text, notices.list()[0].url], ['board', 'Pull request ready', `/?s=${s.id}`]);
  assert.ok(tasks.news().every((x) => x.state !== 'needs'), 'the page does not announce it a second time');
  assert.ok(tasks.news().find((x) => x.id === s.id).finished, 'a finished run says when');
  assert.equal(tasks.news().find((x) => x.id === s.id).state, 'finished');
  await tasks.move(s.id, 'done');
  assert.equal(done().length, 2, 'it was already there');
});

test('a ticket that starts needing you is told once each time, with its link', async (t) => {
  const { tasks, notices } = setup(t);
  const s = await story(tasks);
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan');
  const asked = () => { tasks.news(); return notices.list().filter((n) => n.kind === 'blocked'); };
  assert.deepEqual(asked(), []);
  const { chat } = card(tasks, s.id).steps.plan;
  await tool(tasks, chat, 'ticket_ask', { questions: [{ question: 'Red or blue?', options: ['Red', 'Blue'] }] });
  await until(() => card(tasks, s.id).steps.plan.state === 'asking');
  assert.deepEqual(asked().map((n) => [n.title, n.url, n.session]), [[`Needs you: #1 ${s.title}`, `/?s=${s.id}`, s.id]]);
  assert.equal(asked().length, 1);
});

test('a card you drag to Done is told once each time it gets there, also inside a parent that is not running', async (t) => {
  const { tasks, done } = setup(t);
  const s = await story(tasks);
  const task = await tasks.add({ project: 'p', title: 'one', type: 'task', parent: s.id });
  await tasks.add({ project: 'p', title: 'two', type: 'task', parent: s.id });
  await tasks.move(task.id, 'todo');
  assert.deepEqual(done(), []);
  await tasks.move(task.id, 'done'); await tasks.move(task.id, 'done');
  assert.deepEqual(done(), ['Ticket done: #2 one']);
  await tasks.move(task.id, 'todo'); await tasks.move(task.id, 'done');
  assert.equal(done().length, 2);
});

test('an agent that marks a ticket done is told once', async (t) => {
  const { tasks, workspace, done } = setup(t);
  await story(tasks);
  const chat = { key: 'claude:x', cwd: workspace.view().projects[0].cwd, mode: 'auto' };
  await tasks.tool(chat, 'ticket_update', { id: '1', title: 'Fix the login' });
  assert.deepEqual(done(), []);
  await tasks.tool(chat, 'ticket_update', { id: '1', done: true }); await tasks.tool(chat, 'ticket_update', { id: '1', done: true });
  assert.deepEqual(done(), ['Ticket done: #1 Fix the login']);
});

test('a ticket that fails or is stopped is not told as done', async (t) => {
  const { tasks, done } = setup(t);
  const [a, b] = [await story(tasks), await story(tasks)];
  await tasks.move(a.id, 'planning'); await tasks.move(b.id, 'planning');
  await work(tasks, a.id, 'plan', 'no key', { failed: true });
  tasks.stop(b.id);
  await wait(50);
  assert.deepEqual([card(tasks, a.id).state, card(tasks, b.id).state], ['failed', 'stopped']);
  assert.deepEqual(done(), []);
  const news = () => tasks.news().map((x) => [x.state, x.failed]).sort(); // both changed in the same moment, so their order is not fixed
  assert.deepEqual(news(), [['idle', undefined], ['needs', true]], 'one you stopped yourself does not need you');
  assert.deepEqual(news(), [['idle', undefined], ['needs', true]], 'and stays so on the next look');
});

test('a ticket whose pull request was merged, here or on GitHub, is marked merged and goes to Done', async (t) => {
  let ahead = 0; // the engine also stamps some times with the real clock, so this one runs ahead of it
  const pr = { url: 'https://github.com/o/r/pull/7', state: 'OPEN' };
  const { tasks, done } = setup(t, { pr, now: () => Date.now() + ahead });
  const s = await story(tasks);
  await tasks.move(s.id, 'planning');
  for (const step of ['plan', 'implement', 'review', 'publish']) await work(tasks, s.id, step);
  await until(() => card(tasks, s.id).pr);
  assert.deepEqual([card(tasks, s.id).column, card(tasks, s.id).line, card(tasks, s.id).merged], ['done', 'Pull request ready', undefined]);
  await tasks.move(s.id, 'review'); // you put it back for another look

  // open on GitHub: nothing changes, and it is not asked again for a while
  ahead += 10 * 60_000; tasks.sweep(); await wait(20);
  assert.equal(card(tasks, s.id).column, 'review');
  const at = card(tasks, s.id).asked;
  tasks.sweep(); tasks.detail(s.id); await wait(20);
  assert.equal(card(tasks, s.id).asked, at, 'at most one question per ticket every few minutes');

  // merged on GitHub: seen when the ticket is viewed
  pr.state = 'MERGED';
  ahead += 60_000; tasks.detail(s.id);
  await until(() => card(tasks, s.id).merged);
  assert.deepEqual([card(tasks, s.id).column, card(tasks, s.id).line], ['done', 'Merged']);
  assert.ok(done().includes(`Ticket done: #${s.n} Add dark mode`));
  const after = card(tasks, s.id).asked;
  ahead += 60 * 60_000; tasks.sweep(); await wait(20);
  assert.equal(card(tasks, s.id).asked, after, 'a merged one is not asked about again');
});

test('merging from Homebot marks the ticket at once; a failing gh changes nothing', async (t) => {
  let fails = false;
  const { tasks } = setup(t, { ask: async () => { if (fails) throw new Error('gh: not signed in'); return { url: 'https://github.com/o/r/pull/7', state: 'OPEN' }; } });
  const s = await story(tasks);
  await tasks.move(s.id, 'planning');
  for (const step of ['plan', 'implement', 'review', 'publish']) await work(tasks, s.id, step);
  await until(() => card(tasks, s.id).pr);
  fails = true; tasks.detail(s.id); await wait(20);
  assert.deepEqual([card(tasks, s.id).column, card(tasks, s.id).merged], ['done', undefined]);
  tasks.merged('https://github.com/o/r/pull/8');
  assert.equal(card(tasks, s.id).merged, undefined, 'another pull request');
  tasks.merged('https://github.com/o/r/pull/7', 'main', (project) => project !== 'p');
  assert.equal(card(tasks, s.id).merged, undefined, 'not a ticket of theirs');
  tasks.merged('https://github.com/o/r/pull/7');
  assert.deepEqual([card(tasks, s.id).column, card(tasks, s.id).line, !!card(tasks, s.id).merged], ['done', 'Merged', true]);
});

test('progress counts story points done of the total, and tickets while any is unsized', async (t) => {
  const { tasks } = setup(t);
  const add = (type, parent, points) => tasks.add({ project: 'p', title: type, type, parent: parent?.id || '', points });
  const of = (x) => card(tasks, x.id).progress;
  const epic = await add('epic');
  assert.deepEqual(of(epic), { done: 0, total: 0, unit: 'points' }, 'nothing inside');

  const feature = await add('feature', epic);
  const story3 = await add('story', feature, 3);
  const story5 = await add('story', feature, 5);
  assert.deepEqual(of(epic), { done: 0, total: 8, unit: 'points' }, 'all sized, through a nested Feature');
  await tasks.move(story3.id, 'done');
  assert.deepEqual(of(epic), { done: 3, total: 8, unit: 'points' }, 'moves when an inside ticket is finished');

  await add('task', story5);
  await add('task', story5);
  assert.deepEqual(of(epic), { done: 3, total: 8, unit: 'points' }, 'a sized Story counts once, its unsized Tasks not at all');
  assert.deepEqual(of(story5), { done: 0, total: 2, unit: 'tickets' });

  const own = await tasks.add({ project: 'p', title: 'own run', type: 'story', parent: feature.id, points: 2, workflow: 'software-factory', column: 'planning' });
  assert.equal(own.state, 'running');
  assert.deepEqual(of(epic), { done: 3, total: 10, unit: 'points' }, 'one with its own run counts like any other');

  const unsized = await add('story', feature);
  assert.deepEqual(of(epic), { done: 1, total: 4, unit: 'tickets' });
  await tasks.move(unsized.id, 'done');
  assert.deepEqual(of(epic), { done: 2, total: 4, unit: 'tickets' });
});

test('a ticket says what it waits for: only its own tree, never in a circle, inherited, and dropped when forgotten', async (t) => {
  const { tasks } = setup(t);
  const add = (type, parent, after) => tasks.add({ project: 'p', title: type, type, parent: parent?.id || '', after });
  const after = (x, list) => tasks.edit(x.id, { after: list });
  const epic = await add('epic'), f1 = await add('feature', epic), f2 = await add('feature', epic);
  const a = await add('story', f1), b = await add('story', f2), c = await add('story', f2), other = await add('epic');
  const far = await add('feature', other);

  assert.deepEqual(after(b, [a.n, `#${a.n}`, a.id, c.n]).after, [a.id, c.id], 'numbers or ids, stored once as ids');
  assert.deepEqual(after(b, []).after, []);
  assert.throws(() => after(b, 'x'), /list of up to/);
  assert.throws(() => after(b, [999]), /No such ticket/);
  assert.throws(() => after(b, [b.n]), /cannot wait for itself/);
  assert.throws(() => after(b, [epic.n]), /which it is inside/);
  assert.throws(() => after(f2, [b.n]), /which is inside it/);
  assert.throws(() => after(b, [far.n]), /same outermost ticket/);
  assert.throws(() => after(other, [a.n]), /same outermost ticket/);

  after(b, [c.n]);
  assert.throws(() => after(c, [b.n]), { message: `#${c.n} waits for #${b.n}, which waits for #${c.n}.` });
  after(c, [a.n]);
  assert.throws(() => after(a, [b.n]), { message: `#${a.n} waits for #${b.n}, which waits for #${c.n}, which waits for #${a.n}.` });
  after(b, []); after(c, []);

  after(f2, [f1.n]); // waiting for a Feature is waiting for all in it, and all in f2 wait too
  assert.throws(() => after(a, [b.n]), { message: `#${a.n} waits for #${b.n}, which waits for #${f1.n}, which holds #${a.n}.` });
  assert.throws(() => after(a, [f2.n]), /waits for .* which waits for/);
  await assert.rejects(add('story', f1, [b.n]), /waits for/);
  assert.equal(tasks.view().tasks.length, 8, 'a refused ticket is not added');

  after(a, []);
  assert.throws(() => tasks.edit(f2.id, { parent: other.id }), /same outermost ticket/, 'checked again on a move');
  await assert.rejects(tasks.tool({ key: 'claude:x', cwd: '/' }, 'ticket_update', { id: c.n, after: [c.n] }), /./);

  await assert.rejects(tasks.move(tasks.edit(b.id, { workflow: 'software-factory' }).id, 'planning'), new RegExp(`waits for #${f1.n}\\. Start it`), 'inherited from its Feature');
  assert.equal(card(tasks, b.id).column, 'backlog');
  await tasks.move(a.id, 'done'); // the one Story in f1
  assert.equal((await tasks.move(b.id, 'planning')).state, 'running');
  assert.equal(card(tasks, b.id).started, true);
  assert.throws(() => after(b, [c.n]), /already started/);

  tasks.remove(f1.id);
  assert.deepEqual(card(tasks, f2.id).after, []);
});

test('outside Auto a ticket is changed only after a yes, and a step changes only its own', async (t) => {
  const { tasks, workspace } = setup(t);
  const a = await story(tasks), other = await story(tasks);
  const cards = [];
  let decision = 'deny';
  const chat = { key: 'claude:x', cwd: workspace.view().projects[0].cwd, mode: 'ask', ask: async (c) => { cards.push(c); return { decision }; } };
  assert.match(await tasks.tool(chat, 'ticket_update', { id: a.n, text: 'Something else' }), /said no/);
  assert.equal(card(tasks, a.id).text, 'Make it dark.');
  assert.match(cards[0].detail, /#1 Add dark mode[\s\S]*Something else/);
  decision = 'allow';
  await tasks.tool(chat, 'ticket_update', { id: a.n, text: 'Something else' });
  assert.equal(card(tasks, a.id).text, 'Something else');

  await tasks.move(a.id, 'planning'); await tasks.start(a.id, 'plan');
  const step = card(tasks, a.id).steps.plan.chat;
  await assert.rejects(tool(tasks, step, 'ticket_update', { id: other.n, done: true }), /only inside its own ticket/);
});

test('a ticket under a running one counts as running, and the card for a new one there says the run takes it', async (t) => {
  const { tasks, workspace } = setup(t);
  const s = await story(tasks);
  const k = await tasks.add({ project: 'p', title: 'Toggle', type: 'task', parent: s.id });
  await tasks.move(s.id, 'planning');
  const cards = [];
  const chat = { key: 'claude:x', cwd: workspace.view().projects[0].cwd, mode: 'ask', ask: async (c) => { cards.push(c); return { decision: 'deny' }; } };
  await assert.rejects(tasks.tool(chat, 'ticket_update', { id: k.n, text: 'x' }), /running/);
  await tasks.tool(chat, 'ticket_create', { title: 'More', type: 'task', parent: s.n });
  assert.match(cards[0].detail, /#1 is running: its run may build and publish this at once/);
  assert.doesNotMatch(cards[0].detail, /Waits in the Backlog/);
});

test('a link in a report is the pull request only if it is this repository\'s, from the ticket\'s branch', async (t) => {
  const url = 'https://github.com/o/r/pull/9';
  let head = 'someone-else', branch = '';
  const { tasks } = setup(t, { ask: async (cwd, pr) => (pr ? { url, headRefName: head || branch, state: 'OPEN' } : null) });
  const finish = async () => {
    const s = await story(tasks);
    await tasks.move(s.id, 'planning');
    branch = card(tasks, s.id).branch;
    for (const step of ['plan', 'implement', 'review', 'publish']) await work(tasks, s.id, step, `see ${url}`);
    await wait(30);
    return card(tasks, s.id).pr;
  };
  assert.ok(!(await finish()));
  head = '';
  assert.equal(await finish(), url);
});

test('a step asked for early does not begin before the ones it waits for', async (t) => {
  const { tasks, workspace } = setup(t);
  const s = await story(tasks);
  await tasks.move(s.id, 'planning');
  const r = await tasks.start(s.id, 'publish');
  assert.deepEqual([r.state, r.line], ['waiting', 'Waiting for the steps before it.']);
  assert.equal(workspace.view().sessions.length, 0);
});

test('a removed person’s runs stop, and their tickets are handed over or deleted', async (t) => {
  const { tasks } = setup(t);
  const theirs = await tasks.add({ project: 'p', title: 'theirs' }, 'you', 'sam');
  const ours = await tasks.add({ project: 'p', title: 'ours' }, 'you', 'kim');
  await tasks.move(theirs.id, 'planning');
  await tasks.move(ours.id, 'planning');
  tasks.startedBy(ours.id, 'sam'); // somebody else's ticket that they set going
  tasks.stopFor('sam');
  assert.deepEqual([card(tasks, theirs.id).state, card(tasks, ours.id).state], ['stopped', 'stopped']);
  assert.equal(tasks.owned('sam'), 1);
  tasks.handOver('sam', 'kim');
  assert.deepEqual([tasks.owned('sam'), tasks.owned('kim')], [0, 2]);
  tasks.purge({ projects: new Set(['p']), scope: 'kim' });
  assert.deepEqual(tasks.view().tasks, []);
});

test('an edit is refused when the same field or the board changed since it was opened', async (t) => {
  const { tasks } = setup(t);
  const made = await tasks.add({ project: 'p', title: 'first', text: 'a' });
  tasks.edit(made.id, { title: 'second' }, { title: 'first' });
  assert.throws(() => tasks.edit(made.id, { title: 'mine' }, { title: 'first' }), (e) => e.status === 409 && /^Changed since/.test(e.message));
  tasks.edit(made.id, { priority: 'high' }, { priority: 'medium' }); // another field: both changes stay
  assert.equal(card(tasks, made.id).title, 'second');
  const was = structuredClone(tasks.boardView('').board);
  tasks.saveBoard({ ...was, sessions: 2 }, '', was);
  assert.throws(() => tasks.saveBoard({ ...was, sessions: 3 }, '', was), /^Error: Changed since/);
});

test('a refused ticket action leaves who started the run unchanged', async (t) => {
  const { tasks } = setup(t);
  const made = await tasks.add({ project: 'p', title: 'theirs' }, 'you', 'sam');
  const stopped = (user) => { tasks.stopFor(user); return card(tasks, made.id).state; };
  await tasks.move(made.id, 'planning');
  await assert.rejects(tasks.driving(made.id, 'kim', async () => tasks.approve(made.id, 'plan')), (e) => e.status === 409);
  assert.equal(stopped('kim'), 'running');
  assert.equal(tasks.running('sam'), 1);
  await tasks.driving(made.id, 'kim', async () => ({}));
  assert.equal(tasks.running('kim'), 1, 'an action that goes through makes it theirs');
});

test('a step waits in the one queue for a free agent, says where it is in line, and Stop takes it out', async (t) => {
  const { tasks, hub } = setup(t);
  const queue = createQueue({ limits: { agents: { server: 1, team: 1, person: 1 } }, every: 0 });
  tasks.queueWith(queue);
  const held = queue.claim({ id: 'someone', kind: 'agents', person: 'x', team: '' });
  const s = await story(tasks);
  await tasks.move(s.id, 'planning');
  const got = await tasks.start(s.id, 'plan');
  assert.equal(got.state, 'waiting');
  assert.match(got.line, /number 1 in line: the server is at its limit of 1 agents/);
  assert.match(card(tasks, s.id).line, /in line/);
  held();
  await until(() => card(tasks, s.id).steps.plan.state === 'running');
  assert.equal(queue.size(), 0);

  const other = await story(tasks);
  const again = queue.claim({ id: 'someone', kind: 'agents', person: '', team: '' }); // the stand-in chat is not counted here
  await tasks.move(other.id, 'planning');
  await tasks.start(other.id, 'plan');
  assert.equal(queue.size(), 1);
  tasks.stop(other.id);
  assert.equal(queue.size(), 0);
  again();
});
