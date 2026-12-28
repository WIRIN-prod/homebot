// The helpers that used to need Claude, on a server with Claude, OpenCode, both or neither.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAskServer } from '../ask.js';
import { createHelpers } from '../helpers.js';
import { suggestMessage } from '../git.js';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';
import { createTasks, DEFAULT } from '../tasks.js';
import { createTicketDrafts } from '../ticket-drafts.js';
import { createDrafts } from '../workflow-drafts.js';

const SECRET = 'sk-CONFIGSECRET99-abcdefgh';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'helpers-'));
const CASES = [['Claude only', true, false, 'claude'], ['OpenCode only', false, true, 'opencode'], ['both', true, true, 'claude'], ['neither', false, false, '']];
const NEEDS = /Sign in to Claude Code.*Settings → OpenCode providers/;

function opencode({ installed = true, model = { providerID: 'acme', id: 'big' }, small = '', says = async () => 'from OpenCode', apiKey } = {}) {
  const asked = [], open = new Map();
  let n = 0;
  const client = {
    plugin: { list: async () => ({ data: [{ id: 'opencode.config.policy' }] }) },
    config: { get: async () => [{ type: 'document', info: { ...(small ? { agents: { title: { model: small } } } : {}), ...(apiKey ? { providers: { acme: { settings: { apiKey } } } } : {}) } }] },
    credential: { list: async () => [] },
    model: { default: async () => ({ data: model }) },
    session: {
      create: async (input) => { open.set(`ses_${++n}`, input); return { id: `ses_${n}` }; },
      generate: async ({ sessionID, prompt }, options) => { const s = open.get(sessionID); asked.push([{ prompt, system: s.system, model: s.model, permissions: s.permissions }, options]); return { text: await says(prompt) }; },
      remove: async ({ sessionID }) => { open.delete(sessionID); },
    },
    experimental: { session: { instructions: { entry: { put: async ({ sessionID, value }) => { open.get(sessionID).system = value; } } } } },
  };
  return { home: '/h', installed: () => installed, client: async () => client, asked, open };
}
// claude: signed in, with a stand-in `claude` that answers with the arguments it was given
function world(claude, oc, { says = 'process.argv.slice(2)' } = {}) {
  const home = tmp(), bin = path.join(home, 'claude');
  fs.writeFileSync(bin, `#!${process.execPath}\nconsole.log(JSON.stringify(${says}))\n`, { mode: 0o755 });
  const env = { CLAUDE_BIN: bin, PATH: process.env.PATH, ...(claude ? { ANTHROPIC_API_KEY: 'x' } : {}) };
  const open = oc ? opencode() : opencode({ installed: false });
  return { home, env, oc: open, helpers: createHelpers({ env, home, platform: 'linux', opencode: open }) };
}

for (const [name, claude, oc, agent] of CASES) {
  test(`${name}: the one-shot helpers use ${agent || 'nothing, and say what to do'}`, async (t) => {
    const w = world(claude, oc);
    assert.equal(w.helpers.agent(), agent);
    const server = createAskServer({ key: 'k'.repeat(20), run: (p, model, system) => w.helpers.ask(p, { model, system, timeout: 5000 }) });
    await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
    const res = await fetch(`http://127.0.0.1:${server.address().port}/ask`, { method: 'POST', headers: { authorization: `Bearer ${'k'.repeat(20)}` }, body: JSON.stringify({ prompt: 'hi', system: 'be brief', model: 'opus' }) });
    const got = await res.json();

    const dir = tmp();
    execFileSync('git', ['init', '-q', dir]);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
    const message = suggestMessage(dir, w.helpers.ask);

    if (!agent) {
      assert.equal(res.status, 409);
      assert.match(got.error, NEEDS);
      await assert.rejects(message, NEEDS);
      return;
    }
    assert.equal(res.status, 200);
    if (agent === 'claude') {
      assert.deepEqual(JSON.parse(got.text), ['-p', '--output-format', 'json', '--model', 'opus', '--tools', '', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--system-prompt=be brief']);
      await message;
      assert.equal(w.oc.asked.length, 0);
    } else {
      assert.equal(got.text, 'from OpenCode');
      assert.equal(await message, 'from OpenCode');
      const [[input, options]] = w.oc.asked;
      assert.deepEqual(input, { prompt: 'hi', system: 'be brief', model: { providerID: 'acme', id: 'big' }, permissions: [{ action: '*', resource: '*', effect: 'deny' }] });
      assert.equal(w.oc.open.size, 0, 'the session is removed again');
      assert.ok(options.signal instanceof AbortSignal);
    }
  });
}

test('Claude gets the prompt on stdin, only what it needs from the environment, and your sign-in without your settings', async () => {
  const home = tmp(), bin = path.join(home, 'claude');
  fs.writeFileSync(bin, `#!${process.execPath}\nconsole.log(JSON.stringify({ argv: process.argv.slice(2), stdin: require('node:fs').readFileSync(0, 'utf8'), env: process.env }))\n`, { mode: 0o755 });
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ apiKeyHelper: '/bin/key', permissions: { defaultMode: 'bypassPermissions' }, env: { ANTHROPIC_BASE_URL: 'http://proxy', OTHER: '1' } }));
  const env = { CLAUDE_BIN: bin, PATH: process.env.PATH, ANTHROPIC_API_KEY: 'x', AGENTS_KEY: 'a', ASK_KEY: 'b', CLAUDECODE: '1' };
  const helpers = createHelpers({ env, home, platform: 'linux' });
  const got = JSON.parse(await helpers.ask('--version', { system: '--help', timeout: 5000 }));
  assert.equal(got.stdin, '--version');
  assert.ok(!got.argv.includes('--version') && !got.argv.includes('--help'));
  assert.ok(got.argv.includes('--system-prompt=--help'));
  assert.equal(got.argv[got.argv.indexOf('--settings') + 1], JSON.stringify({ apiKeyHelper: '/bin/key' }));
  assert.deepEqual([got.env.ANTHROPIC_API_KEY, got.env.ANTHROPIC_BASE_URL], ['x', 'http://proxy']);
  for (const k of ['AGENTS_KEY', 'ASK_KEY', 'CLAUDECODE', 'OTHER']) assert.equal(got.env[k], undefined, k);
});

test('the small Claude model means OpenCode’s small model, when one is set', async () => {
  const oc = opencode({ small: 'acme/org/tiny' }), env = { PATH: '' };
  const helpers = createHelpers({ env, home: tmp(), platform: 'linux', opencode: oc });
  await helpers.ask('a', { model: 'haiku', timeout: 5000 });
  await helpers.ask('b', { model: 'sonnet', timeout: 5000 });
  assert.deepEqual(oc.asked.map(([i]) => i.model), [{ providerID: 'acme', id: 'org/tiny' }, { providerID: 'acme', id: 'big' }]);
});

test('OpenCode without a model says what to do, and its errors never repeat a key', async () => {
  const none = createHelpers({ env: {}, home: tmp(), platform: 'linux', opencode: opencode({ model: null }) });
  await assert.rejects(none.ask('a', { timeout: 5000 }), NEEDS);
  const bad = createHelpers({ env: {}, home: tmp(), platform: 'linux', opencode: opencode({ apiKey: SECRET, says: async () => { throw new Error(`Incorrect API key: ${SECRET}`); } }) });
  await assert.rejects(bad.ask('a', { timeout: 5000 }), (e) => /Incorrect API key/.test(e.message) && !e.message.includes('CONFIGSECRET'));
});

test('a refusal from Claude does not switch to OpenCode', async () => {
  const w = world(true, true, { says: 'process.exit(1)' });
  await assert.rejects(w.helpers.ask('a', { model: 'haiku', timeout: 5000 }));
  assert.equal(w.helpers.agent(), 'claude');
  assert.equal(w.oc.asked.length, 0);
});

test('whether Claude is set up is remembered for a short time only', () => {
  const env = {};
  let at = 1000;
  const helpers = createHelpers({ env, home: tmp(), platform: 'linux', now: () => at });
  assert.equal(helpers.agent(), '');
  env.ANTHROPIC_API_KEY = 'x';
  at += 5000;
  assert.equal(helpers.agent(), '');
  at += 60_000;
  assert.equal(helpers.agent(), 'claude');
  assert.deepEqual(helpers.ready(), ['claude']);
});

test('on a Mac the sign-in in the keychain counts, and its absence does not', () => {
  const at = (keychain) => createHelpers({ env: {}, home: tmp(), platform: 'darwin', keychain: () => keychain }).agent();
  assert.deepEqual([at(true), at(false)], ['claude', '']);
});

function board(t, helpers) {
  const at = tmp(), repo = path.join(at, 'repo'); fs.mkdirSync(repo);
  const hub = createHub({ claude: fakeProvider('claude'), codex: fakeProvider('codex'), opencode: fakeProvider('opencode') }, { idleMs: 30, cacheMs: 0 });
  t.after(() => hub.close());
  const workspace = createWorkspace({ hub, file: path.join(at, 'workspace.json'), every: 0 });
  workspace.saveProjects([{ id: 'p', label: 'P', cwd: repo }]);
  const tasks = createTasks({ workspace, hub, apps: {}, file: path.join(at, 'tasks.json'), homebot: 'x', key: 'k' });
  const tickets = createTicketDrafts({ workspace, hub, tasks, helpers, file: path.join(at, 'ticket-drafts.json') });
  const flows = createDrafts({ workspace, hub, tasks, helpers, home: at, file: path.join(at, 'drafts.json') });
  return { workspace, tasks, tickets, flows };
}

for (const [name, claude, oc, agent] of CASES) {
  test(`${name}: the ticket and workflow chats`, async (t) => {
    const { workspace, tasks, tickets, flows } = board(t, world(claude, oc).helpers);
    if (!agent) {
      assert.throws(() => tickets.chat('p'), NEEDS);
      assert.throws(() => flows.chat(DEFAULT.id), NEEDS);
      return;
    }
    assert.equal(tickets.chat('p').provider, agent);
    const session = flows.chat(DEFAULT.id);
    assert.equal(session.provider, agent);

    // a step the chat adds runs on an agent that is set up; the steps of the saved workflow are not touched
    const { chat } = await workspace.send(session.id, { text: 'hello' });
    const use = (tool, args) => flows.tool({ key: chat }, tool, args);
    const { rev, workflow } = JSON.parse(await use('workflow_get'));
    await use('workflow_propose', { rev, workflow: { ...workflow, nodes: [...workflow.nodes, { id: 'more', name: 'More', prompt: 'x' }] } });
    const nodes = flows.view(DEFAULT.id).workflow.nodes;
    assert.deepEqual(nodes.map((n) => n.provider), [...DEFAULT.nodes.map(() => 'claude'), agent]);
    assert.deepEqual(tasks.view().workflows, [DEFAULT]);

    const options = await flows.options();
    assert.equal(options.helper, agent);
    assert.equal(options.start, claude ? 'claude' : 'opencode');
    assert.deepEqual(options.agents.filter((a) => a.setUp).map((a) => a.provider), [claude && 'claude', oc && 'opencode'].filter(Boolean));
  });
}
