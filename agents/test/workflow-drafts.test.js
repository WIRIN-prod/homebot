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
import { createTasks, DEFAULT } from '../tasks.js';
import { createDrafts, changed } from '../workflow-drafts.js';

const ID = DEFAULT.id, KEY = 'test-key-0123456789';
function setup(t, at = fs.mkdtempSync(path.join(os.tmpdir(), 'drafts-'))) {
  const hub = createHub({ claude: fakeProvider('claude'), codex: fakeProvider('codex') }, { idleMs: 30, cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(at, 'workspace.json'), every: 0 });
  const tasks = createTasks({ workspace, hub, apps: {}, file: path.join(at, 'tasks.json'), homebot: 'x', key: 'k' });
  const drafts = createDrafts({ workspace, hub, tasks, home: at, file: path.join(at, 'drafts.json') });
  t.after(() => hub.close());
  return { at, hub, workspace, tasks, drafts };
}
async function talking({ drafts, workspace }) {
  const s = drafts.chat(ID);
  const { chat } = await workspace.send(s.id, { text: 'hello' });
  const use = (name, args) => drafts.tool({ key: chat, cwd: '/' }, name, args);
  return { s, chat, use, get: async () => JSON.parse(await use('workflow_get')) };
}
const withStep = (wf, more) => ({ ...wf, nodes: [...wf.nodes, { id: 'security', name: 'Security check', prompt: 'Look for holes.', ...more }], edges: [...wf.edges.filter((e) => e.to !== 'publish'), { from: 'review', to: 'security' }, { from: 'security', to: 'publish' }] });

test('the chat proposes a change: a draft you can undo, and nothing is saved until you save it', async (t) => {
  const all = setup(t), { drafts, tasks } = all, { use, get } = await talking(all);
  const { rev, workflow } = await get();
  assert.match(await use('workflow_propose', { rev, workflow: withStep(workflow, { model: 'fake-small', back: 'implement' }) }), /added Security check, changed the order.*only once they press Save/);
  const d = drafts.view(ID);
  assert.deepEqual([d.note, d.canUndo, d.workflow.nodes.length], ['added Security check, changed the order', true, 5]);
  assert.deepEqual(d.workflow.nodes.map((n) => n.x), [0, 260, 520, 1040, 780], 'laid out again in running order');
  assert.equal(d.workflow.nodes[4].mode, 'auto');
  assert.deepEqual(tasks.view().workflows, [DEFAULT]);
  assert.deepEqual(drafts.undo(ID).workflow, DEFAULT);
  assert.throws(() => drafts.undo(ID), /nothing to undo/);
  // a field it leaves out stays, and no step has to move for that
  const now = await get();
  await use('workflow_propose', { rev: now.rev, workflow: { nodes: DEFAULT.nodes.map(({ id, name, prompt }) => ({ id, name: id === 'plan' ? 'Think' : name, prompt })), edges: DEFAULT.edges } });
  assert.deepEqual(drafts.view(ID).workflow, { ...DEFAULT, nodes: DEFAULT.nodes.map((n) => (n.id === 'plan' ? { ...n, name: 'Think' } : n)) });
  assert.equal(drafts.view(ID).note, 'changed Think');
});

test('a proposal made on an older draft is refused, and so is an older edit of yours', async (t) => {
  const all = setup(t), { drafts } = all, { use, get } = await talking(all);
  const { rev, workflow } = await get();
  drafts.edit(ID, { rev, workflow: { ...workflow, name: 'Mine' } });
  await assert.rejects(use('workflow_propose', { rev, workflow: withStep(workflow) }), /changed the draft.*workflow_get/s);
  assert.equal((await get()).workflow.name, 'Mine', 'it sees what you changed by hand');
  // you edit while its proposal is being checked
  const late = use('workflow_propose', { rev: rev + 1, workflow: withStep(workflow) });
  drafts.edit(ID, { rev: rev + 1, workflow: { ...workflow, name: 'Mine too' } });
  await assert.rejects(late, /changed the draft/);
  assert.throws(() => drafts.edit(ID, { rev, workflow }), (e) => e.status === 409);
  assert.throws(() => drafts.edit(ID, { rev: rev + 2, workflow: { ...workflow, id: 'other' } }), /Bad workflow/);
  assert.equal(drafts.drop(ID).workflow, null);
  assert.equal((await get()).unsavedChanges, false);
});

test('what does not exist here is refused with the choices; a value that was there already may stay', async (t) => {
  const all = setup(t), { use, get } = await talking(all);
  const { rev, workflow } = await get(); // its opus, sonnet and haiku are not offered by the stand-in
  const propose = (more) => use('workflow_propose', { rev, workflow: withStep(workflow, more) });
  await assert.rejects(propose({ model: 'gpt-9' }), /Security check: model “gpt-9” is not offered here\. Choose from: fake-small/);
  await assert.rejects(propose({ model: 'fake-small', effort: 'high' }), /effort “high” is not offered/);
  await assert.rejects(propose({ skills: ['nope'] }), /skill “nope” is not offered/);
  await assert.rejects(propose({ column: 'done' }), /no such working column.*planning, building, review/);
  await assert.rejects(propose({ back: 'publish' }), /before it/);
  await assert.rejects(use('workflow_propose', { rev, workflow: { name: 'x' } }), /whole workflow/);
  assert.match(await propose({ effort: 'high', skills: ['review'], column: 'review' }), /added Security check/);
  const o = JSON.parse(await use('workflow_options'));
  assert.deepEqual(o.agents[0].skills.map((s) => s.name), ['shout', 'review']);
  assert.ok(!o.agents[1].modes.includes('auto'));
});

test('the chat knows a step’s advanced settings: what it names must exist here, and Homebot’s own tools stay', async (t) => {
  const all = setup(t);
  fs.writeFileSync(path.join(all.at, '.claude.json'), JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } }, projects: { '/w': { mcpServers: { db: { command: 'db' } } } } }));
  const { use, get, } = await talking(all);
  const o = JSON.parse(await use('workflow_options'));
  assert.deepEqual([o.mcp, o.agents.find((a) => a.provider === 'claude').tools.includes('Bash'), o.subagentModels.slice(0, 4), o.subagentModels.includes('fake-small'), !!o.advanced.mcp], [['db', 'github'], true, ['inherit', 'opus', 'sonnet', 'haiku'], true, true]);
  const { rev, workflow } = await get();
  const propose = (more) => use('workflow_propose', { rev, workflow: withStep(workflow, more) });
  const agent = { name: 'tester', description: 'Runs tests', prompt: 'Run them.', tools: ['Bash'], model: 'haiku' };
  await assert.rejects(propose({ mcp: ['slack'] }), /MCP server “slack” is not configured here\. Choose from: db, github/);
  await assert.rejects(propose({ allow: ['Teleport'] }), /tool “Teleport” is not offered/);
  await assert.rejects(propose({ block: ['mcp__homebot__ticket_report'] }), /cannot be blocked/);
  await assert.rejects(propose({ agents: [{ ...agent, model: 'gpt-9' }] }), /subagent tester: model “gpt-9” is not offered/);
  await assert.rejects(propose({ agents: [{ ...agent, tools: ['mcp__slack__post'] }] }), /subagent tester: tool “mcp__slack__post”/);
  assert.match(await propose({ system: 'Be careful.', allow: ['Bash(npm test:*)', 'mcp__github__get_issue'], block: ['WebSearch'], mcp: ['github'], agents: [agent], turns: 30, ownSettings: false }), /added Security check/);
  const step = all.drafts.view(ID).workflow.nodes.find((n) => n.id === 'security');
  assert.deepEqual([step.system, step.mcp, step.agents, step.turns, step.ownSettings], ['Be careful.', ['github'], [agent], 30, false]);
  // what is there already may stay when it is gone from here; leaving a field out keeps it, an empty one clears it
  fs.writeFileSync(path.join(all.at, '.claude.json'), '{}');
  const now = await get();
  assert.match(await use('workflow_propose', { rev: now.rev, workflow: { ...now.workflow, nodes: now.workflow.nodes.map((n) => (n.id === 'security' ? (({ mcp, ...rest }) => ({ ...rest, name: 'Security', system: '' }))(n) : n)) } }), /changed Security/);
  const kept = all.drafts.view(ID).workflow.nodes.find((n) => n.id === 'security');
  assert.deepEqual([kept.mcp, kept.system, kept.turns], [['github'], undefined, 30]);
});

test('its tools work only there; a draft and its chat survive a restart; a new chat replaces the old', async (t) => {
  const all = setup(t), { drafts, workspace, at } = all, { s, chat, use, get } = await talking(all);
  await assert.rejects(drafts.tool({ key: 'claude:other', cwd: '/' }, 'workflow_get'), /only in the chat beside/);
  await assert.rejects(use('workflow_save', {}), /Unknown/);
  assert.throws(() => drafts.chat('no-such'), /No such workflow/); assert.throws(() => drafts.view('__proto__'), /No such/); assert.equal(drafts.view('constructor').rev, 0);
  const { rev, workflow } = await get();
  drafts.edit(ID, { rev, workflow: { ...workflow, name: 'Kept' } });
  const again = setup(t, at).drafts.view(ID);
  assert.deepEqual([again.workflow.name, again.session], ['Kept', s.id]);
  assert.equal(drafts.chat(ID).id, s.id);
  const next = drafts.chat(ID, { again: true });
  assert.notEqual(next.id, s.id);
  assert.ok(!workspace.view().sessions.some((x) => x.id === s.id));
  assert.ok(drafts.owns(chat), 'the old one still stays out of the history');
  drafts.forget(ID);
  assert.ok(drafts.owns(chat) && !workspace.view().sessions.length && drafts.view(ID).workflow === null);
});

test('over HTTP: drafts, options and the chat; the chat is kept out of the lists, saving clears the draft, and nobody can mark a chat as one', async (t) => {
  const { hub, workspace, tasks, drafts } = setup(t);
  const server = createServer({ hub, workspace, tasks, drafts, key: KEY });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const call = async (p, body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${KEY}` }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const d = await call(`workflows/${ID}/draft`);
  assert.deepEqual([d.rev, d.workflow], [0, null]);
  assert.equal((await call(`workflows/${ID}/draft`, { rev: 0, workflow: { ...DEFAULT, name: 'New name' } })).rev, 1);
  assert.equal((await call(`workflows/${ID}/draft`, { rev: 0, workflow: DEFAULT })).status, 409);
  assert.equal((await call('workflows/options')).agents.length, 2);
  const { session } = await call(`workflows/${ID}/chat`, {});
  const { chat } = await call(`sessions/${session.id}/send`, { text: 'hi' });
  const w = await call('workspace');
  assert.deepEqual([w.sessions.length, w.steps.map((s) => s.workflow)], [0, [ID]]);
  assert.ok(!(await call('chats')).chats.some((c) => c.id === chat));
  assert.equal((await call('tasks/workflows', { workflow: { ...DEFAULT, name: 'New name' } })).workflows[0].name, 'New name');
  assert.equal((await call(`workflows/${ID}/draft`)).workflow, null);
  const s = await call('sessions', { provider: 'claude', cwd: os.tmpdir(), workflow: ID, ticket: 't_x' });
  assert.deepEqual([s.session.workflow, s.session.ticket], [undefined, undefined]);
});

test('the chat’s process has the workflow’s tools and no others, also when it is resumed', async () => {
  const opened = [];
  const sdk = { query: ({ options }) => { opened.push(options); return (async function* () {})(); } };
  const p = claudeProvider(sdk, { home: os.tmpdir() });
  const terminal = { script: '/x.js', url: 'u', key: 'k', term: 't' };
  for (const more of [{ kind: 'workflow' }, { kind: 'workflow', id: 'abc' }, {}]) await p.open({ cwd: '/', mode: 'ask', terminal, emit() {}, ask() {}, ...more });
  for (const o of opened.slice(0, 2)) {
    assert.deepEqual([o.tools, o.settingSources, o.strictMcpConfig, o.mcpServers.homebot.env.HOMEBOT_KIND], [[], [], true, 'workflow']);
    assert.ok(o.allowedTools.includes('mcp__homebot__workflow_propose') && !o.allowedTools.some((n) => /terminal|app_|ticket/.test(n)));
  }
  assert.equal(opened[2].tools, undefined); assert.equal(opened[2].mcpServers.homebot.env.HOMEBOT_KIND, undefined);
  const list = (env) => new Promise((resolve) => {
    const c = spawn(process.execPath, [fileURLToPath(new URL('../terminal-mcp.js', import.meta.url))], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    c.stdout.once('data', (d) => { c.kill(); resolve(JSON.parse(d).result.tools.map((x) => x.name)); });
    c.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`);
  });
  const inside = await list({ HOMEBOT_KIND: 'workflow' }), other = await list({});
  assert.ok(inside.includes('workflow_get') && !inside.some((n) => /terminal|app_|ticket|secret/.test(n)));
  assert.ok(other.includes('terminal_run') && !other.some((n) => n.startsWith('workflow_')));
});

test('a step the chat moves to OpenCode gets Auto and OpenCode’s own tool names; a read-only one stays read-only', async (t) => {
  const s = setup(t);
  const hub = createHub({ claude: fakeProvider('claude'), opencode: fakeProvider('opencode') }, { idleMs: 30, cacheMs: 0 });
  t.after(() => hub.close());
  const workspace = createWorkspace({ hub, file: path.join(s.at, 'w2.json'), every: 0 });
  const drafts = createDrafts({ workspace, hub, tasks: s.tasks, home: s.at, file: path.join(s.at, 'd2.json') });
  const { use, get } = await talking({ drafts, workspace });
  const { rev, workflow } = await get();
  drafts.edit(ID, { rev, workflow: { ...workflow, nodes: workflow.nodes.map((n, i) => (i === 0 ? { ...n, mode: 'edits', system: 'Be brief.', block: ['WebSearch'], turns: 5 } : i === 1 ? { ...n, mode: 'read' } : n)) } });
  const now = await get();
  const move = (n) => ({ id: n.id, name: n.name, prompt: n.prompt, provider: 'opencode', model: '', effort: '', skills: [] });
  const nodes = now.workflow.nodes.map((n, i) => (i < 2 ? move(n) : n));
  await use('workflow_propose', { rev: now.rev, workflow: { ...now.workflow, nodes } });
  const [first, second] = drafts.view(ID).workflow.nodes;
  assert.deepEqual([first.mode, first.system, first.block, first.turns, second.mode], ['auto', 'Be brief.', undefined, undefined, 'read']);
  const o = JSON.parse(await use('workflow_options')).agents.find((a) => a.provider === 'opencode');
  assert.deepEqual([o.setup, o.tools.includes('shell'), o.tools.includes('Bash')], [['system', 'allow', 'block'], true, false]);
  const next = await get();
  const block = (tool) => use('workflow_propose', { rev: next.rev, workflow: { ...next.workflow, nodes: next.workflow.nodes.map((n, i) => (i ? n : { ...n, block: [tool] })) } });
  await assert.rejects(block('Bash'), /tool “Bash” is not offered/);
  await assert.rejects(block('homebot_ticket_report'), /cannot be blocked/);
  assert.match(await block('shell(git push *)'), /changed/);
});

test('a change to a subagent\'s tools or description is named', () => {
  const step = (tools, description) => ({ id: 'a', name: 'A', agents: [{ name: 'x', prompt: 'p', tools, description }] });
  const wf = (...s) => ({ name: 'w', worktree: true, nodes: [step(...s)], edges: [] });
  assert.equal(changed(wf(['Read'], 'd'), wf([], 'd')), 'changed A');
  assert.equal(changed(wf(['Read'], 'd'), wf(['Read'], 'e')), 'changed A');
});
