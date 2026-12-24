// The ask_* UI tools return at once (the answer comes as the user's next message); terminal_run with ask: true still waits without timing out.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { createHub } from '../hub.js';
import { fakeProvider, UI_SAMPLES } from '../fake.js';
import { ASKED, TOOLS_UI } from '../ui-tools.js';
import { createServer } from '../server.js';
import { createWorkspace } from '../workspace.js';
import { homebotServer } from '../codex.js';

const KEY = 'test-key-0123456789';
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

async function setup(t, options = {}) {
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 60_000, cacheMs: 0, ...options });
  t.after(() => hub.close());
  const chat = await hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'hello', mode: 'ask' });
  await tick();
  const asks = async () => { let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))(); return snap.asks; };
  return { hub, chat, tid: hub.terminalId(chat), asks };
}

test('ask_* tools are checked, return at once with "end your turn", and leave nothing waiting', async (t) => {
  const sent = [];
  const { hub, tid, asks } = await setup(t, { notify: (m) => sent.push(m) });
  for (const tool of ['ask_choice', 'ask_confirm', 'ask_form']) assert.equal(await hub.ui(tid, tool, UI_SAMPLES[tool]), ASKED);
  assert.match(ASKED, /next message/); assert.match(ASKED, /End your turn/);
  await assert.rejects(hub.ui(tid, 'ask_choice', { question: 'q', options: ['only one'] }), (e) => e.status === 400);
  await assert.rejects(hub.ui(tid, 'ask_form', { fields: [{ name: 'k', label: 'K', type: 'select' }] }), (e) => e.status === 400 && /needs options/.test(e.message));
  assert.deepEqual(await asks(), []);
  assert.deepEqual(sent.filter((m) => m.kind === 'needs'), []);
});

test('the tool descriptions tell the model to stop after an act tool', () => {
  for (const name of ['ask_choice', 'ask_confirm', 'ask_form']) assert.match(TOOLS_UI.find((x) => x.name === name).description, /end your turn/i);
});

async function serve(t, hub, options = {}) {
  const server = createServer({ hub, workspace: {}, key: KEY, ...options });
  let requests = 0;
  server.on('request', () => { requests++; });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { base, call, requests: () => requests };
}

test('send: a message from an act element carries its mark last; a bad mark is refused; an answer without a decision is refused', async (t) => {
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 60_000, cacheMs: 0 });
  t.after(() => hub.close());
  const s = await serve(t, hub, { workspace: createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ui-ask-')), 'workspace.json') }) });
  const { session } = (await s.call('/api/sessions', { provider: 'claude', cwd: os.tmpdir() })).body;
  assert.equal((await s.call(`/api/sessions/${session.id}/send`, { text: 'ask choice' })).status, 200);
  await tick(100);
  const { chat } = (await s.call(`/api/sessions/${session.id}/send`, { text: 'GitHub', answers: 't2' })).body;
  assert.equal((await s.call(`/api/sessions/${session.id}/send`, { text: 'x', answers: 'a b</answer-to>' })).status, 400);
  assert.equal((await s.call(`/api/chats/${chat}/answer`, { askId: 'ask1', choice: ['GitHub'] })).status, 400);
  await tick(100);
  let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))();
  assert.deepEqual(snap.items.filter((i) => i.kind === 'user').map((i) => i.text), ['ask choice', 'GitHub\n\n<answer-to>t2</answer-to>']);
  assert.equal(snap.items.findLast((i) => i.kind === 'assistant').text, 'You said: GitHub');
});

test('fake: "ask all" shows a choice, a confirm and a form at once and ends its turn', async (t) => {
  const { hub } = await setup(t);
  const chat = await hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'ask all', mode: 'ask' });
  await tick(150);
  let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))();
  assert.deepEqual(snap.items.filter((i) => i.ui).map((i) => [i.ui.tool, i.status, i.output]), [['ask_choice', 'ok', ASKED], ['ask_confirm', 'ok', ASKED], ['ask_form', 'ok', ASKED]]);
  assert.deepEqual(snap.asks, []);
  assert.equal(snap.state, 'idle');
});

const keyed = (given) => (given === KEY ? { tid: 'hb-test', key: 'claude:c' } : null); // one running chat, whose key this is

// the tool server against a service that answers "still waiting" every 50 ms
async function mcp(t, base) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../terminal-mcp.js', import.meta.url))], { env: { ...process.env, HOMEBOT_AGENTS: base, HOMEBOT_KEY: KEY, HOMEBOT_TERM: 'hb-test' }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => { const m = JSON.parse(line); waiting.get(m.id)?.(m); });
  let n = 0;
  return (name, args) => new Promise((resolve) => { const id = ++n; waiting.set(id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })}\n`); });
}

test('long-poll: a call answered after 200 ms returns the answer, not "waiting", and starts once', async (t) => {
  const started = [];
  const later = (text) => new Promise((r) => setTimeout(() => r(text), 200));
  const hub = { keyed, terminal: (term, op, o) => { started.push(o.command); return later('ok\n[exit 0]'); } };
  const s = await serve(t, hub, { poll: 50 });
  const call = await mcp(t, s.base);
  const run = await call('terminal_run', { command: 'echo hi', ask: true });
  assert.deepEqual(run.result.content, [{ type: 'text', text: 'ok\n[exit 0]' }]);
  assert.ok(s.requests() >= 3, `polled ${s.requests()} times`);
  assert.deepEqual(started, ['echo hi']);
});

test('long-poll: an unknown wait (the service restarted) is an error, not a hang', async (t) => {
  const s = await serve(t, { keyed, terminal: () => new Promise(() => {}) }, { poll: 50 });
  const r = await s.call('/api/terminal/run', { term: 'hb-test', askId: 'w999' });
  assert.equal(r.status, 404);
  assert.match(r.body.error, /no longer waiting/);
});

test('Codex lets homebot tools run for a day', () => {
  const conf = homebotServer({ script: '/x/terminal-mcp.js', url: 'http://127.0.0.1:1', key: KEY, term: 'hb-1' });
  assert.equal(conf.tool_timeout_sec, 86400);
  assert.equal(conf.default_tools_approval_mode, 'approve');
});
