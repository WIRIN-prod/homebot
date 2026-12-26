import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import plugin from '../opencode-plugin/index.js';
import { toolsFor, writeBridge, writeKey } from '../homebot-tools.js';
import { childEnv } from '../opencode-server.js';
import { denied, messageItems, sessionRules } from '../opencode.js';
import { createHub } from '../hub.js';
import { createServer } from '../server.js';

const KEY = 'test-key-0123456789';
const wild = (pattern, value) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/ \*$/, '( .*)?').replace(/\*/g, '.*')}$`, 's').test(value);
const effect = (rules, action, resource = '*') => rules.findLast((r) => wild(r.action, action) && wild(r.resource, resource))?.effect || 'ask';
const names = (kind) => toolsFor(kind).map((t) => t.name);

test('each kind of chat has its own tools', () => {
  assert.ok(['terminal_run', 'ticket_list', 'app_list', 'show_table', 'ask_form'].every((n) => names('').includes(n)));
  assert.ok(!names('').includes('workflow_get'));
  assert.deepEqual(names('workflow').filter((n) => !/^(show|ask)_/.test(n)), ['workflow_get', 'workflow_options', 'workflow_propose']);
  assert.deepEqual(names('ticket').filter((n) => !/^(show|ask)_/.test(n)), ['ticket_draft', 'ticket_propose']);
});

test('the plugin sends the main chat’s session id, waits for the person, and stops with the chat', async (t) => {
  const seen = [];
  const service = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const b = JSON.parse(body);
    seen.push([req.url, req.headers.authorization, b]);
    if (b.command === 'hang') return;
    res.end(JSON.stringify(seen.length === 1 ? { waiting: true, askId: 'a1' } : { text: 'done' }));
  });
  await new Promise((r) => service.listen(0, '127.0.0.1', r));
  t.after(() => { service.closeAllConnections(); service.close(); });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-'));
  const file = writeBridge(dir, { url: `http://127.0.0.1:${service.address().port}` });
  writeKey(file, 'ses_main', 'main-chat-key');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))), ['url'], 'no key is shared by every chat');
  assert.equal(fs.statSync(path.join(dir, 'chats', 'ses_main')).mode & 0o777, 0o600);

  const tools = new Map(), parents = { ses_child: 'ses_mid', ses_mid: 'ses_main' };
  await plugin.setup({ options: { file }, tool: { hook: async () => {}, transform: async (fn) => fn({ add: (d) => tools.set(d.name, d) }) },
    session: { get: async ({ sessionID }) => ({ id: sessionID, parentID: parents[sessionID] }) } });
  assert.equal(tools.size, new Set(['', 'workflow', 'ticket'].flatMap(names)).size);
  assert.deepEqual(tools.get('terminal_run').options, { namespace: 'homebot', codemode: false });

  const out = await tools.get('terminal_run').execute({ command: 'ls' }, { sessionID: 'ses_child', signal: new AbortController().signal });
  assert.equal(out.content, 'done');
  assert.deepEqual(seen.map(([url, auth, b]) => [url, auth, b]), [
    ['/api/terminal/run', 'Bearer main-chat-key', { term: 'ses_main', command: 'ls' }],
    ['/api/terminal/run', 'Bearer main-chat-key', { term: 'ses_main', askId: 'a1' }]]);

  const stop = new AbortController();
  const hanging = tools.get('terminal_run').execute({ command: 'hang' }, { sessionID: 'ses_main', signal: stop.signal });
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(hanging, /abort/i);
});

test('OpenCode gets the plugin, and never Homebot’s key', () => {
  const env = childEnv({ PATH: '/bin', AGENTS_KEY: KEY, HOMEBOT_KEY: KEY }, 'pw', '/h/opencode-bridge/tools.json');
  assert.ok(!JSON.stringify(env).includes(KEY));
  const [entry] = JSON.parse(env.OPENCODE_CONFIG_CONTENT).plugins;
  assert.ok(fs.existsSync(path.join(entry.package, 'index.js')));
  assert.deepEqual(entry.options, { file: '/h/opencode-bridge/tools.json' });
  assert.equal(childEnv({}, 'pw').OPENCODE_CONFIG_CONTENT, undefined);
});

test('Homebot’s tools are allowed in every mode, the other chats’ tools hidden, and the key file is closed', () => {
  const asks = [{ action: '*', resource: '*', effect: 'ask' }];
  for (const mode of ['ask', 'edits', 'read', 'auto']) {
    const rules = sessionRules(mode, asks);
    for (const tool of ['homebot_terminal_run', 'homebot_ticket_list', 'homebot_show_card']) assert.equal(effect(rules, tool), 'allow', `${mode} ${tool}`);
    for (const tool of ['homebot_workflow_get', 'homebot_ticket_draft', 'homebot_ticket_propose']) assert.equal(effect(rules, tool), 'deny', `${mode} ${tool}`);
    for (const file of ['/h/.config/homebot/opencode-bridge/tools.json', '.config/homebot/opencode-bridge/tools.json']) assert.equal(effect(rules, 'read', file), 'deny', `${mode} ${file}`);
    assert.equal(effect(rules, 'external_directory', '/h/.config/homebot/opencode-bridge/*'), 'deny');
  }
  for (const mode of ['ask', 'edits', 'read', 'auto']) assert.equal(effect(sessionRules(mode, [{ action: 'homebot_terminal_run', resource: '*', effect: 'deny' }]), 'homebot_terminal_run'), 'deny', `your deny holds in ${mode}`);
});

test('the workflow and New ticket chats have only their own tools', () => {
  const workflow = sessionRules('auto', [], [], '/up', 'workflow'), ticket = sessionRules('auto', [], [], '/up', 'ticket');
  for (const tool of ['shell', 'edit', 'read', 'subagent', 'execute', 'homebot_terminal_run', 'homebot_ticket_create', 'homebot_ticket_draft']) assert.equal(effect(workflow, tool, 'x'), 'deny', tool);
  for (const tool of ['homebot_workflow_get', 'homebot_workflow_propose', 'homebot_ask_choice']) assert.equal(effect(workflow, tool), 'allow', tool);
  for (const tool of ['shell', 'edit', 'subagent', 'execute', 'homebot_terminal_run', 'homebot_ticket_create', 'homebot_workflow_get']) assert.equal(effect(ticket, tool, 'x'), 'deny', tool);
  for (const tool of ['read', 'grep', 'glob', 'homebot_ticket_draft', 'homebot_ticket_propose', 'homebot_show_table']) assert.equal(effect(ticket, tool, 'src/a.js'), 'allow', tool);
  assert.equal(effect(ticket, 'read', '.env'), 'deny');
});

test('your denied commands are denied in the shared terminal too', () => {
  const rules = [{ action: 'shell', resource: 'git push *', effect: 'deny' }, { action: 'shell', resource: 'git push --dry-run', effect: 'allow' }];
  assert.ok(denied(rules, 'git push'));
  assert.ok(denied(rules, 'cd x && git push origin main'));
  assert.ok(!denied(rules, 'git push --dry-run'));
  assert.ok(!denied(rules, 'git status'));
});

test('a Homebot tool call reads like Codex’s and draws its element', () => {
  const [item] = messageItems({ id: 'm', type: 'assistant', content: [{ type: 'tool', id: 'c1', name: 'homebot_show_table', state: { status: 'completed', input: { columns: ['a'], rows: [] }, content: [{ type: 'text', text: 'Shown.' }] } }] });
  assert.equal(item.name, 'homebot: show_table');
  assert.deepEqual(item.ui, { tool: 'show_table', data: { columns: ['a'], rows: [] } });
});

test('the hub finds an OpenCode chat by its session id, and uses the chat’s own terminal', async (t) => {
  const ran = [];
  const provider = { async open({ emit }) { emit({ type: 'id', id: 'ses_1' }); return { send() {}, stop() {}, close() {}, denies: (c) => c === 'rm x' }; }, async history() { return []; }, async list() { return []; } };
  const hub = createHub({ opencode: provider }, { terminal: { NEEDS_YOU: /^sudo /, run: async (tid, cwd, command) => { ran.push([tid, command]); return { status: 'done', screen: 's', exit: 0 }; } } });
  t.after(() => hub.close());
  const id = await hub.create({ provider: 'opencode', cwd: os.tmpdir(), text: 'hi', mode: 'auto' });
  assert.equal(hub.chatOf('ses_1').key, id);
  assert.equal(await hub.terminal('ses_1', 'run', { command: 'ls' }), 's\n[exit 0]');
  assert.match(await hub.terminal('ses_1', 'run', { command: 'rm x' }), /settings deny/);
  assert.deepEqual(ran, [[hub.terminalId(id), 'ls']]);
  assert.match(await hub.ui('ses_1', 'show_card', { title: 't' }), /Shown/);
  assert.throws(() => hub.chatOf('ses_2'), /not running/);
});

test('a chat’s key opens the tool routes and nothing else, and Homebot’s key none of them', async (t) => {
  const hub = { ui: async () => 'Shown.', keyed: (k) => (k === 'chat-key-0123456789' ? { tid: 'hb-1', key: 'opencode:ses_1' } : null) };
  const server = createServer({ hub, workspace: {}, key: KEY });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const call = async (url, key) => (await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{}' })).status;
  assert.equal(await call('/api/ui/show_card', 'chat-key-0123456789'), 200);
  assert.equal(await call('/api/ui/show_card', KEY), 401);
  for (const url of ['/api/chats/opencode:ses_1/answer', '/api/sessions', '/api/projects', '/api/config/opencode', '/api/apps/secrets']) assert.equal(await call(url, 'chat-key-0123456789'), 401, url);
  assert.equal(await call('/api/ui/show_card', 'wrong-key-0123456789'), 401);
});
