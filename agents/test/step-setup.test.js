// A board step set up like a whole Claude chat: the checks, and the setup reaching its session (also after its process is resumed).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeProvider, stepOptions } from '../claude.js';
import { codexProvider } from '../codex.js';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';
import { checkWorkflow, createTasks, DEFAULT, setupOf } from '../tasks.js';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'setup-'));
const until = async (f) => { for (let i = 0; i < 400; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); } throw new Error(`never: ${f}`); };
const SETUP = { system: 'Answer in French.', allow: ['Bash(npm test:*)', 'mcp__github__get_issue'], block: ['WebSearch'], mcp: ['github'], turns: 40, ownSettings: false,
  agents: [{ name: 'tester', description: 'Runs the tests', prompt: 'Run npm test and say what failed.', tools: ['Bash', 'Read'], model: 'haiku' }] };
const withSetup = (more, at = 1) => ({ ...DEFAULT, nodes: DEFAULT.nodes.map((n, i) => (i === at ? { ...n, ...more } : n)) });
const check = (more, providers = ['claude', 'codex']) => checkWorkflow(withSetup(more), providers).nodes[1];

test('a step keeps its advanced settings, cleaned; a workflow without them stays exactly as it was', () => {
  assert.deepEqual(checkWorkflow(DEFAULT, ['claude']), DEFAULT);
  const n = check({ ...SETUP, system: '  Answer in French.  ', allow: ['Read', 'Read'], agents: [{ ...SETUP.agents[0], tools: undefined, model: '' }] });
  assert.deepEqual(setupOf(n), { ...SETUP, allow: ['Read'], agents: [{ ...SETUP.agents[0], tools: [], model: '' }] });
  // empty means not set, and is not kept
  assert.equal(setupOf(check({ system: ' ', allow: [], block: null, mcp: null, agents: [], turns: 0, ownSettings: true })), null);
  assert.deepEqual(setupOf(check({ mcp: [] })), { mcp: [] }, 'an empty list is none besides Homebot’s');
  // Codex gets what Codex supports
  assert.deepEqual(setupOf(check({ ...SETUP, provider: 'codex', mode: 'edits' })), { system: 'Answer in French.' });
});

test('what could escape or break a step is refused', () => {
  for (const [more, why] of [
    [{ block: ['mcp__homebot__ticket_report'] }, /cannot be blocked/], [{ block: ['mcp__homebot'] }, /cannot be blocked/], [{ block: ['ToolSearch'] }, /cannot be blocked/],
    [{ block: ['mcp__*'] }, /tool names/], [{ allow: ['Bash\nrm'] }, /tool names/], [{ allow: Array.from({ length: 31 }, (_, i) => `T${i}`) }, /up to 30/],
    [{ system: 'x'.repeat(4001) }, /4,000/], [{ turns: 501 }, /1 to 500/], [{ turns: 2.5 }, /1 to 500/], [{ turns: '9' }, /1 to 500/],
    [{ mcp: ['homebot'] }, /MCP servers/], [{ mcp: ['../x'] }, /MCP servers/], [{ mcp: 'github' }, /list of names/],
    [{ agents: [{ ...SETUP.agents[0], name: 'Bad Name' }] }, /lowercase/], [{ agents: [SETUP.agents[0], SETUP.agents[0]] }, /share a name/],
    [{ agents: [{ ...SETUP.agents[0], prompt: '' }] }, /instructions/], [{ agents: [{ ...SETUP.agents[0], model: 'a b' }] }, /model names/],
    [{ agents: Array.from({ length: 9 }, (_, i) => ({ ...SETUP.agents[0], name: `a${i}` })) }, /up to 8/],
  ]) assert.throws(() => check(more), why, JSON.stringify(more).slice(0, 80));
});

function setup(t, at = dir()) {
  const opened = [];
  const spy = (name) => { const p = fakeProvider(name), open = p.open; p.open = (a) => { opened.push({ provider: name, ...a }); return open(a); }; return p; };
  const hub = createHub({ claude: spy('claude'), codex: spy('codex') }, { idleMs: 30, cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(at, 'workspace.json'), every: 0 });
  t.after(() => hub.close());
  return { hub, workspace, opened, at };
}

test('a step’s setup reaches its session and its agent, also when the process is opened again', async (t) => {
  const { hub, workspace, opened, at } = setup(t), repo = dir();
  workspace.saveProjects([{ id: 'p', label: 'P', cwd: repo }]);
  const addWorktree = async (cwd, name) => { const d = path.join(at, `wt-${name.replace(/\W+/g, '-')}`); fs.mkdirSync(d); return d; };
  const tasks = createTasks({ workspace, hub, apps: { runTask: async () => ({ run: 'r' }) }, addWorktree, file: path.join(at, 'tasks.json'), homebot: 'http://gw', key: 'k'.repeat(20) });
  const wf = tasks.saveWorkflow({ ...withSetup(SETUP, 0), nodes: withSetup(SETUP, 0).nodes.map((n) => ({ ...n, questions: false })) });
  const s = await tasks.add({ project: 'p', title: 'Go', text: '' });
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan');
  const session = workspace.view().sessions[0];
  assert.deepEqual(session.setup, setupOf(wf.nodes[0]));
  await until(() => opened.length === 1);
  assert.deepEqual(opened[0].setup, session.setup);
  const status = await tasks.status(s.id, 'plan');
  assert.equal(status.name, 'Plan');
  // its process goes and comes back (a restart, or opening it from the ticket): the setup comes with it
  await until(() => session.chat || workspace.view().sessions[0].chat);
  const chat = workspace.view().sessions[0].chat;
  await until(() => hub.state(chat).state !== 'working');
  hub.release(chat);
  await workspace.send(session.id, { text: 'carry on' });
  await until(() => opened.length === 2);
  assert.deepEqual(opened[1].setup, session.setup);
  // a chat you start yourself never has one, whatever the request says
  const own = workspace.createSession({ provider: 'claude', cwd: repo, setup: null });
  assert.equal(own.setup, undefined);
});

test('Prefect gets the report of a step that is over', async (t) => {
  const { hub, workspace, at } = setup(t), repo = dir();
  workspace.saveProjects([{ id: 'p', label: 'P', cwd: repo }]);
  const tasks = createTasks({ workspace, hub, apps: { runTask: async () => ({ run: 'r' }) }, addWorktree: async () => { const d = dir(); return d; }, file: path.join(at, 'tasks.json'), homebot: 'http://gw', key: 'k'.repeat(20) });
  const s = await tasks.add({ project: 'p', title: 'Go', text: '' });
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan');
  const { chat } = tasks.view().tasks[0].steps.plan;
  await tasks.tool({ key: chat, cwd: '/' }, 'ticket_report', { notes: 'The plan: do it.' });
  await until(async () => (await tasks.status(s.id, 'plan')).state === 'done');
  assert.deepEqual(await tasks.status(s.id, 'plan'), { state: 'done', line: '', name: 'Plan', report: 'The plan: do it.' });
});

test('Claude gets the step’s setup as SDK options; Homebot’s own tools and server stay', async () => {
  const home = dir();
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { github: { type: 'http', url: 'https://x' }, other: { command: 'o' } } }));
  const opened = [];
  const sdk = { query: ({ options }) => { opened.push(options); return (async function* () {})(); } };
  const p = claudeProvider(sdk, { home });
  const terminal = { script: '/x.js', url: 'u', key: 'k', term: 't' };
  const setup = { ...SETUP, mcp: ['github', 'gone'], block: ['WebSearch', 'mcp__homebot__ticket_report'] }; // a blocked Homebot tool that got past the checks is still dropped
  for (const more of [{ setup }, { setup, id: 'abc' }, {}]) await p.open({ cwd: home, mode: 'auto', terminal, emit() {}, ask() {}, ...more });
  for (const o of opened.slice(0, 2)) {
    assert.deepEqual(o.systemPrompt, { type: 'preset', preset: 'claude_code', append: 'Answer in French.' });
    assert.ok(o.allowedTools.includes('Bash(npm test:*)') && o.allowedTools.includes('mcp__homebot__ticket_report'));
    assert.deepEqual(o.disallowedTools, ['WebSearch']);
    assert.equal(o.strictMcpConfig, true);
    assert.deepEqual(Object.keys(o.mcpServers).sort(), ['github', 'homebot']);
    assert.deepEqual(o.agents, { tester: { description: 'Runs the tests', prompt: 'Run npm test and say what failed.', tools: ['Bash', 'Read'], model: 'haiku' } });
    assert.equal(o.maxTurns, 40);
    assert.deepEqual(o.settingSources, ['project', 'local']);
  }
  const plain = opened[2];
  for (const k of ['disallowedTools', 'strictMcpConfig', 'agents', 'maxTurns']) assert.equal(plain[k], undefined, k);
  assert.deepEqual([plain.settingSources, plain.systemPrompt, Object.keys(plain.mcpServers)], [['user', 'project', 'local'], { type: 'preset', preset: 'claude_code' }, ['homebot']]);
  assert.deepEqual(stepOptions({ mcp: [] }), { strictMcpConfig: true, mcpServers: {} });
});

test('Codex gets the extra instructions, on a new thread and a resumed one', async () => {
  const calls = [];
  const server = { threads: new Map(), call: async (method, params) => { calls.push([method, params]); return { thread: { id: 'th' } }; } };
  const p = codexProvider(server);
  for (const id of ['', 'th']) (await p.open({ id, cwd: '/', mode: 'edits', setup: { system: 'Be brief.' }, emit() {}, ask() {} })).close();
  await p.open({ cwd: '/', mode: 'edits', emit() {}, ask() {} });
  assert.deepEqual(calls.filter(([m]) => /thread\/(start|resume)/.test(m)).map(([m, x]) => [m, x.developerInstructions]), [['thread/start', 'Be brief.'], ['thread/resume', 'Be brief.'], ['thread/start', undefined]]);
});
