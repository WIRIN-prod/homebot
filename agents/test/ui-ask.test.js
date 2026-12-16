// The ask_* UI tools: they wait for the user's answer, validated and taken once, and long waits never time out.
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
import { createServer } from '../server.js';
import { createWorkspace } from '../workspace.js';
import { homebotServer } from '../codex.js';

const KEY = 'test-key-0123456789';
const PICK = { question: 'Where should it go?', options: ['GitHub', 'GitLab'] }; // no "Other" box: only these two
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

async function setup(t, options = {}) {
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 60_000, cacheMs: 0, ...options });
  t.after(() => hub.close());
  const chat = await hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'hello', mode: 'ask' });
  await tick();
  const asks = async () => { let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))(); return snap.asks; };
  return { hub, chat, tid: hub.terminalId(chat), asks };
}

test('ask_choice waits, takes a valid answer once, and refuses others', async (t) => {
  const { hub, chat, tid, asks } = await setup(t);
  let done = false;
  const pending = hub.ui(tid, 'ask_choice', PICK).finally(() => { done = true; });
  await tick();
  const [ask] = await asks();
  assert.deepEqual(ask, { id: ask.id, kind: 'ui', tool: 'ask_choice', data: PICK });
  // the reload case: a fresh subscribe still lists it
  assert.equal((await asks())[0].id, ask.id);
  assert.throws(() => hub.answer(chat, ask.id, { choice: ['rm -rf'] }), (e) => e.status === 400);
  assert.throws(() => hub.answer(chat, ask.id, { decision: 'allow' }), (e) => e.status === 400);
  await tick();
  assert.equal(done, false, 'a refused answer does not reach the model');
  hub.answer(chat, ask.id, { choice: ['GitHub'] });
  assert.equal(await pending, '{"choice":["GitHub"]}');
  assert.throws(() => hub.answer(chat, ask.id, { choice: ['GitLab'] }), (e) => e.status === 409);
  assert.deepEqual(await asks(), []);
});

test('typing a message while it waits answers it with the text', async (t) => {
  const { hub, chat, tid, asks } = await setup(t);
  const pending = hub.ui(tid, 'ask_confirm', UI_SAMPLES.ask_confirm);
  await tick();
  assert.deepEqual(await hub.send(chat, 'Only the logs, please'), { queued: false, replied: true });
  const text = await pending;
  assert.match(text, /The user replied instead of using the element/);
  assert.match(text, /\{"replied":"Only the logs, please"\}/);
  assert.deepEqual(await asks(), []);
});

test('a very long typed reply is capped where it becomes the answer, and stays valid JSON', async (t) => {
  const { hub, chat, tid } = await setup(t);
  const pending = hub.ui(tid, 'ask_choice', UI_SAMPLES.ask_choice);
  await tick();
  await hub.send(chat, 'x'.repeat(30_000));
  const { replied } = JSON.parse((await pending).replace('The user replied instead of using the element: ', ''));
  assert.ok(replied.length <= 20_010 && replied.endsWith('… (cut)'), `${replied.length}`);
});

test('stop cancels it: the model hears the user did not answer', async (t) => {
  const { hub, chat, tid } = await setup(t);
  const pending = hub.ui(tid, 'ask_form', UI_SAMPLES.ask_form);
  await tick();
  hub.stop(chat);
  assert.equal(await pending, 'The user did not answer.');
});

test('the phone hears the element’s own question', async (t) => {
  const sent = [];
  const { hub, tid } = await setup(t, { notify: (m) => sent.push(m) });
  hub.ui(tid, 'ask_choice', UI_SAMPLES.ask_choice);
  hub.ui(tid, 'ask_form', UI_SAMPLES.ask_form);
  await tick();
  assert.deepEqual(sent.filter((m) => m.kind === 'needs').map((m) => m.text), ['Where should it go?', 'New project']);
});

async function serve(t, hub, options = {}) {
  const workspace = hub.view ? createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ui-ask-')), 'workspace.json') }) : {};
  const server = createServer({ hub, workspace, key: KEY, ...options });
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

test('POST answer: a crafted option is refused with 400, a good one goes once, again is 409', async (t) => {
  const { hub, chat, tid, asks } = await setup(t);
  const s = await serve(t, hub);
  const pending = s.call('/api/ui/ask_choice', { term: tid, args: PICK });
  await tick(100);
  const [ask] = await asks();
  assert.equal((await s.call(`/api/chats/${chat}/answer`, { askId: ask.id, choice: ['rm -rf'] })).status, 400);
  assert.equal((await s.call(`/api/chats/${chat}/answer`, { askId: ask.id, decision: 'allow' })).status, 400);
  assert.equal((await s.call(`/api/chats/${chat}/answer`, { askId: ask.id, choice: ['GitLab'] })).status, 200);
  assert.deepEqual(await pending, { status: 200, body: { text: '{"choice":["GitLab"]}' } });
  assert.equal((await s.call(`/api/chats/${chat}/answer`, { askId: ask.id, choice: ['GitLab'] })).status, 409);
});

test('fake: "ask all" asks a choice, a confirm and a form, and replies with what it got', async (t) => {
  const { hub } = await setup(t);
  const chat = await hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'ask all', mode: 'ask' });
  const next = async () => { for (let i = 0; i < 50; i++) { let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))(); if (snap.asks.length) return snap.asks[0]; await tick(20); } throw new Error('no ask'); };
  const a = await next(); assert.equal(a.tool, 'ask_choice'); hub.answer(chat, a.id, { choice: ['GitHub'] });
  const b = await next(); assert.equal(b.tool, 'ask_confirm'); hub.answer(chat, b.id, { confirmed: true });
  const c = await next(); assert.equal(c.tool, 'ask_form'); hub.answer(chat, c.id, { fields: { name: 'site' } });
  await tick(100);
  let snap; (await hub.subscribe(chat, (e) => { snap ||= e; }))();
  const last = snap.items.filter((i) => i.kind === 'assistant').at(-1).text;
  assert.match(last, /GitHub/); assert.match(last, /"confirmed":true/); assert.match(last, /"name":"site"/);
  assert.deepEqual(snap.items.filter((i) => i.ui).map((i) => [i.ui.tool, i.status]), [['ask_choice', 'ok'], ['ask_confirm', 'ok'], ['ask_form', 'ok']]);
});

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
  const hub = { ui: (term, tool) => { started.push(tool); return later('{"confirmed":true}'); }, terminal: (term, op, o) => { started.push(o.command); return later('ok\n[exit 0]'); } };
  const s = await serve(t, hub, { poll: 50 });
  const call = await mcp(t, s.base);
  const r = await call('ask_confirm', UI_SAMPLES.ask_confirm);
  assert.deepEqual(r.result.content, [{ type: 'text', text: '{"confirmed":true}' }]);
  assert.ok(s.requests() >= 3, `polled ${s.requests()} times`);
  const run = await call('terminal_run', { command: 'echo hi', ask: true });
  assert.deepEqual(run.result.content, [{ type: 'text', text: 'ok\n[exit 0]' }]);
  assert.deepEqual(started, ['ask_confirm', 'echo hi']);
});

test('long-poll: an unknown wait (the service restarted) is an error, not a hang', async (t) => {
  const s = await serve(t, { ui: () => new Promise(() => {}) }, { poll: 50 });
  const r = await s.call('/api/ui/ask_confirm', { term: 'hb-test', askId: 'w999' });
  assert.equal(r.status, 404);
  assert.match(r.body.error, /no longer waiting/);
});

test('Codex lets homebot tools run for a day', () => {
  const conf = homebotServer({ script: '/x/terminal-mcp.js', url: 'http://127.0.0.1:1', key: KEY, term: 'hb-1' });
  assert.equal(conf.tool_timeout_sec, 86400);
  assert.equal(conf.default_tools_approval_mode, 'approve');
});
