import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeProvider } from '../claude.js';
import { createHub } from '../hub.js';
import { createServer } from '../server.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';
import { createTasks } from '../tasks.js';
import { createTicketDrafts } from '../ticket-drafts.js';

const KEY = 'test-key-0123456789';
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 400; i++) { const v = f(); if (v) return v; await wait(); } throw new Error(`never: ${f}`); };

function setup(t, at = fs.mkdtempSync(path.join(os.tmpdir(), 'ticket-chat-'))) {
  const repo = path.join(at, 'repo'); fs.mkdirSync(repo, { recursive: true });
  const hub = createHub({ claude: fakeProvider('claude'), codex: fakeProvider('codex') }, { idleMs: 30, cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(at, 'workspace.json'), every: 0 });
  workspace.saveProjects([{ id: 'p', label: 'P', cwd: repo }]);
  const runs = [];
  const apps = { runTask: async (params) => { runs.push(params); return { run: 'r1' }; } };
  const addWorktree = async (cwd, name) => { const d = path.join(at, `wt-${name.replace(/\W+/g, '-')}`); fs.mkdirSync(d); return d; };
  const tasks = createTasks({ workspace, hub, apps, addWorktree, file: path.join(at, 'tasks.json'), homebot: 'http://gw', key: 'k'.repeat(20) });
  const drafts = createTicketDrafts({ workspace, hub, tasks, file: path.join(at, 'ticket-drafts.json') });
  t.after(() => hub.close());
  return { at, repo, hub, workspace, tasks, drafts, runs };
}
// a chat of yours in the project, running, as its ticket tools see it
async function yours({ hub, workspace, repo }, mode = 'ask') {
  const s = workspace.createSession({ provider: 'claude', cwd: repo, project: 'p', mode });
  const { chat } = await workspace.send(s.id, { text: 'hello' });
  await until(() => hub.state(chat).state !== 'working');
  return { s, chat, me: () => hub.chatOf(hub.terminalId(chat)) };
}
const asked = (hub, chat) => until(() => hub.state(chat).ask);

test('in your own chat ticket_create shows the whole ticket first; Create makes it, No does not', async (t) => {
  const all = setup(t), { hub, tasks } = all, { chat, me } = await yours(all);
  const epic = await tasks.add({ project: 'p', title: 'Look and feel', type: 'epic' });
  const making = tasks.tool(me(), 'ticket_create', { title: 'Dark mode', text: 'Make it dark.', type: 'feature', points: 5, priority: 'high', labels: ['ui'], parent: String(epic.n) });
  const ask = await asked(hub, chat);
  assert.deepEqual([ask.kind, ask.title, ask.yes, ask.no], ['permission', 'Create this ticket?', 'Create', 'No']);
  for (const part of ['Feature: Dark mode', 'Priority: high', 'Points: 5', 'Labels: ui', `Inside: #${epic.n} Look and feel`, 'Workflow: Software factory (its type’s)', 'Make it dark.']) assert.ok(ask.detail.includes(part), part);
  assert.equal(tasks.view().tasks.length, 1, 'nothing yet');
  hub.answer(chat, ask.id, { decision: 'allow' });
  assert.match(await making, /Created #2 Feature · Backlog · Dark mode · 5 pts · in #1/);
  const no = tasks.tool(me(), 'ticket_create', { title: 'Light mode' });
  hub.answer(chat, (await asked(hub, chat)).id, { decision: 'deny' });
  assert.equal(await no, 'The user said no.');
  assert.equal(tasks.view().tasks.length, 2);
  // a bad ticket is refused before anyone is asked
  await assert.rejects(tasks.tool(me(), 'ticket_create', { title: 'x', workflow: 'nope' }), /No such workflow/);
  assert.equal(hub.state(chat).ask, undefined);
  await assert.rejects(tasks.tool({ key: 'claude:x', cwd: all.repo }, 'ticket_create', { title: 'x' }), /Nobody can say yes/);
});

test('in Auto mode it is created without asking; start: true starts it once you said yes', async (t) => {
  const all = setup(t), { hub, tasks, runs } = all;
  const auto = await yours(all, 'auto');
  assert.match(await tasks.tool(auto.me(), 'ticket_create', { title: 'By itself', workflow: 'software-factory' }), /Created #1 Story · Backlog · By itself/);
  assert.equal(tasks.view().tasks[0].chosen, 'software-factory');
  assert.equal(hub.state(auto.chat).ask, undefined);
  const mine = await yours(all);
  const going = tasks.tool(mine.me(), 'ticket_create', { title: 'Go now', start: true });
  const ask = await asked(hub, mine.chat);
  assert.equal(ask.title, 'Create and start this ticket?');
  assert.match(ask.detail, /Workflow: Software factory \(its type’s\)\nStarts at once\./);
  hub.answer(mine.chat, ask.id, { decision: 'allow' });
  assert.match(await going, /Created and started #2/);
  assert.equal(tasks.view().tasks.find((x) => x.n === 2).state, 'running');
  assert.equal(runs.length, 1);
  // Auto answers a ticket that is already waiting, as it does for the app tools
  const later = tasks.tool(mine.me(), 'ticket_create', { title: 'Later' });
  await asked(hub, mine.chat);
  hub.setMode(mine.chat, 'auto');
  assert.match(await later, /Created #3/);
});

async function talking({ drafts, workspace }) {
  const s = drafts.chat('p');
  const { chat } = await workspace.send(s.id, { text: 'I want dark mode' });
  return { s, chat, use: (name, args) => drafts.tool({ key: chat, cwd: '/' }, name, args) };
}

test('the ticket chat proposes into the draft and never creates; its tools work only there', async (t) => {
  const all = setup(t), { drafts, tasks, workspace } = all, { s, chat, use } = await talking(all);
  assert.deepEqual([s.newTicket, s.mode, s.cwd], ['p', 'read', all.repo]);
  const o = JSON.parse(await use('ticket_draft'));
  assert.equal(o.draft, null); assert.ok(o.types.some((x) => x.id === 'story') && o.workflows.length);
  assert.match(await use('ticket_propose', { title: 'Dark mode', text: 'Make it dark.', points: 3, labels: ['ui', 'theme'] }), /New ticket form.*cannot do that/s);
  assert.deepEqual(drafts.view().ticket, { project: 'p', type: 'story', title: 'Dark mode', text: 'Make it dark.', points: 3, priority: 'medium', labels: 'ui, theme', parent: '', workflow: '' });
  assert.equal(drafts.view().note, 'filled in the form');
  assert.equal(tasks.view().tasks.length, 0, 'nothing is created');
  // what you typed stays; what it leaves out stays
  drafts.edit({ rev: drafts.view().rev, ticket: { ...drafts.view().ticket, text: 'Mine.' } });
  await use('ticket_propose', { priority: 'high' });
  assert.deepEqual([drafts.view().ticket.text, drafts.view().ticket.priority, drafts.view().note], ['Mine.', 'high', 'changed priority']);
  drafts.edit({ rev: drafts.view().rev, ticket: drafts.view().ticket });
  assert.equal(drafts.view().note, 'changed priority', 'your edit keeps what the chat did last');
  assert.match(await use('ticket_propose', { priority: 'high' }), /nothing changed/);
  await assert.rejects(use('ticket_propose', { points: 4 }), /Story points are one of/);
  await assert.rejects(use('ticket_propose', { workflow: 'nope' }), /No such workflow/);
  await assert.rejects(use('ticket_create', { title: 'x' }), /Unknown ticket tool/);
  await assert.rejects(drafts.tool({ key: 'claude:other', cwd: '/' }, 'ticket_propose', { title: 'x' }), /only in the chat beside the New ticket form/);
  assert.throws(() => drafts.edit({ rev: 0, ticket: {} }), (e) => e.status === 409);
  // kept across a restart; another project or a new chat replaces it, and the old one stays out of the lists
  const again = setup(t, all.at).drafts.view();
  assert.deepEqual([again.ticket.text, again.session, again.project], ['Mine.', s.id, 'p']);
  assert.equal(drafts.chat('p').id, s.id);
  const next = drafts.chat('p', { again: true });
  assert.notEqual(next.id, s.id);
  assert.ok(drafts.owns(chat) && !workspace.view().sessions.some((x) => x.id === s.id));
  await assert.rejects(use('ticket_draft'), /only in the chat beside/);
  assert.throws(() => drafts.chat('nope'), /project that has a folder/);
  // Add clears it
  assert.deepEqual([drafts.drop().ticket, drafts.view().session], [null, '']);
  assert.ok(!workspace.view().sessions.length);
});

test('over HTTP: the draft and its chat; the chat is kept out of the lists, and nobody can mark a chat as one', async (t) => {
  const all = setup(t), { hub, workspace, tasks, drafts } = all;
  const server = createServer({ hub, workspace, tasks, ticketDrafts: drafts, key: KEY });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const call = async (p, body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${KEY}` }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  assert.equal((await call('ticket-draft')).ticket, null);
  const { session } = await call('ticket-draft/chat', { project: 'p' });
  assert.equal((await call('ticket-draft')).session, session.id);
  const { chat } = await call(`sessions/${session.id}/send`, { text: 'hi' });
  assert.equal((await call('ticket-draft', { rev: 0, ticket: { title: 'Typed' } })).ticket.title, 'Typed');
  assert.equal((await call('ticket-draft', { rev: 0, ticket: { title: 'Old' } })).status, 409);
  const w = await call('workspace');
  assert.deepEqual([w.sessions.length, w.steps.map((s) => s.newTicket)], [0, ['p']]);
  await until(() => hub.state(chat).state !== 'working');
  assert.ok(!(await call('chats')).chats.some((c) => c.id === chat));
  const s = await call('sessions', { provider: 'claude', cwd: os.tmpdir(), newTicket: 'p' });
  assert.equal(s.session.newTicket, undefined);
  assert.equal((await call('ticket-draft', { drop: true })).session, '');
});

test('the ticket chat’s process has read tools and its own, nothing that changes things, also when resumed and when the mode changes', async () => {
  const opened = [], modes = [];
  const sdk = { query: ({ options }) => { opened.push(options); return Object.assign((async function* () {})(), { setPermissionMode: async (m) => modes.push(m) }); } };
  const p = claudeProvider(sdk, { home: os.tmpdir() });
  const terminal = { script: '/x.js', url: 'u', key: 'k', term: 't' };
  const sessions = [];
  for (const more of [{ kind: 'ticket' }, { kind: 'ticket', id: 'abc' }]) sessions.push(await p.open({ cwd: '/', mode: 'auto', terminal, emit() {}, ask() {}, ...more }));
  for (const o of opened) {
    assert.deepEqual([o.tools, o.settingSources, o.strictMcpConfig, o.permissionMode, o.mcpServers.homebot.env.HOMEBOT_KIND], [['Read', 'Grep', 'Glob'], [], true, 'dontAsk', 'ticket']);
    assert.ok(o.allowedTools.includes('mcp__homebot__ticket_propose') && !o.allowedTools.some((n) => /terminal|app_|ticket_create|Bash|Edit|Write/.test(n)));
  }
  await sessions[0].setMode('auto');
  assert.deepEqual(modes, [], 'stays read-only');
  const list = (env) => new Promise((resolve) => {
    const c = spawn(process.execPath, [fileURLToPath(new URL('../terminal-mcp.js', import.meta.url))], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    c.stdout.once('data', (d) => { c.kill(); resolve(JSON.parse(d).result.tools); });
    c.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`);
  });
  const inside = (await list({ HOMEBOT_KIND: 'ticket' })).map((x) => x.name), other = await list({});
  assert.ok(inside.includes('ticket_propose') && inside.includes('ask_choice') && !inside.some((n) => /terminal|app_|ticket_create|workflow_|secret/.test(n)));
  const create = other.find((x) => x.name === 'ticket_create');
  assert.ok(create.inputSchema.properties.workflow && create.inputSchema.properties.start && /Create or No/.test(create.description));
  assert.ok(!other.some((x) => x.name === 'ticket_propose'));
});
