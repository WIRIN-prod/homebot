import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';

const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
function setup(t, { at = dir(), providers = { claude: fakeProvider('claude'), codex: fakeProvider('codex') }, idleMs = 30, seed } = {}) {
  const hub = createHub(providers, { idleMs, cacheMs: 0 });
  const ws = createWorkspace({ hub, file: path.join(at, 'workspace.json'), seed });
  t.after(() => hub.close());
  return { hub, ws, at, providers };
}

test('projects are taken over from tmuxlab once, then kept', (t) => {
  const at = dir();
  const seed = path.join(at, 'projects.json');
  fs.writeFileSync(seed, JSON.stringify([{ id: 'specx', label: 'SpecX', cwd: '/tmp' }, { id: 'bad id', label: 'x' }]));
  const { ws } = setup(t, { at, seed });
  assert.deepEqual(ws.view().projects, [{ id: 'specx', label: 'SpecX', cwd: '/tmp' }]);
  ws.saveProjects([{ id: 'other', label: 'Other', cwd: os.tmpdir() }]);
  assert.deepEqual(setup(t, { at, seed }).ws.view().projects.map((p) => p.id), ['other']);
});

test('a damaged state file is never overwritten', (t) => {
  const at = dir();
  fs.writeFileSync(path.join(at, 'workspace.json'), '{oops');
  assert.throws(() => setup(t, { at }), /workspace\.json/);
  assert.equal(fs.readFileSync(path.join(at, 'workspace.json'), 'utf8'), '{oops');
});

test('a session exists before its first message, and the message turns it into a chat', async (t) => {
  const { ws } = setup(t);
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  assert.equal(s.chat, '');
  assert.equal(ws.view().sessions[0].state, 'idle');
  const { chat } = await ws.send(s.id, { text: 'hello there' });
  await wait();
  assert.ok(chat.startsWith('claude:'));
  const [row] = ws.view().sessions;
  assert.deepEqual([row.chat, row.name], [chat, 'hello there']);
});

test('an open session keeps its agent running; closing it stops the agent', async (t) => {
  let closed = 0;
  const fake = fakeProvider('claude');
  const providers = { claude: { ...fake, open: async (o) => { const s = await fake.open(o); return { ...s, close: () => { closed++; s.close(); } }; } } };
  const { ws } = setup(t, { providers });
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  await ws.send(s.id, { text: 'hi' });
  await wait(200); // well past the idle limit
  assert.equal(closed, 0);
  ws.closeSession(s.id);
  assert.equal(closed, 1);
  assert.deepEqual(ws.view().sessions, []);
});

test('sessions survive a restart and continue, however old the conversation', async (t) => {
  const at = dir();
  const first = setup(t, { at });
  const s = first.ws.createSession({ provider: 'codex', cwd: os.tmpdir(), name: 'planner' });
  const { chat } = await first.ws.send(s.id, { text: 'hi' });
  await wait();
  first.hub.close();
  const fake = first.providers.codex;
  const again = setup(t, { at, providers: { codex: { ...fake, list: async () => [] } } }); // no longer among the recent ones
  assert.equal(again.ws.view().sessions[0].name, 'planner');
  assert.equal((await again.ws.send(s.id, { text: 'more' })).chat, chat);
  await wait();
  let snap; (await again.hub.subscribe(chat, (e) => { snap ||= e; }))();
  assert.deepEqual(snap.items.filter((i) => i.kind === 'user').map((i) => i.text), ['hi', 'more']);
});

test('a past conversation opens as a session once, in the project that holds its folder', async (t) => {
  const { ws, hub } = setup(t);
  const root = dir(); const inner = path.join(root, 'api'); fs.mkdirSync(inner);
  const chat = await hub.create({ provider: 'claude', cwd: inner, text: 'old work', mode: 'ask' });
  await wait();
  ws.saveProjects([{ id: 'all', label: 'All', cwd: root }, { id: 'api', label: 'API', cwd: inner }]);
  const s = await ws.reopen(chat);
  assert.deepEqual([s.project, s.chat, s.cwd, s.name], ['api', chat, inner, 'old work']);
  assert.equal((await ws.reopen(chat)).id, s.id);
});

test('renaming, moving, and deleting a project keeps its sessions', (t) => {
  const { ws } = setup(t);
  ws.saveProjects([{ id: 'a', label: 'A', cwd: os.tmpdir() }]);
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir(), project: 'a' });
  ws.updateSession(s.id, { name: 'review' });
  assert.equal(ws.view().sessions[0].name, 'review');
  ws.saveProjects([]);
  assert.equal(ws.view().sessions[0].project, '');
});

test('bad input is refused', async (t) => {
  const { ws } = setup(t);
  const status = (fn) => { try { fn(); return 200; } catch (e) { return e.status; } };
  assert.equal(status(() => ws.createSession({ provider: 'gemini', cwd: os.tmpdir() })), 400);
  assert.equal(status(() => ws.createSession({ provider: 'claude', cwd: '/no/such' })), 400);
  assert.equal(status(() => ws.createSession({ provider: 'claude', cwd: os.tmpdir(), project: 'none' })), 400);
  assert.equal(status(() => ws.createSession({ provider: 'claude', cwd: os.tmpdir(), mode: 'bypass' })), 400);
  assert.equal(status(() => ws.saveProjects([{ id: 'a', label: '', cwd: os.tmpdir() }])), 400);
  assert.equal(status(() => ws.saveProjects([{ id: 'a', label: 'A', cwd: '/no/such' }])), 400);
  assert.equal(status(() => ws.saveProjects([{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }])), 400);
  assert.equal(status(() => ws.closeSession('s_nope')), 404);
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const first = ws.send(s.id, { text: 'wait' });
  await assert.rejects(ws.send(s.id, { text: 'again' }), /still/);
  await first;
});

test('a session that needs you says what it is asking, so the list can answer it', async (t) => {
  const { ws, hub } = setup(t);
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const { chat } = await ws.send(s.id, { text: 'please run the tests' });
  await wait();
  const [row] = ws.view().sessions;
  assert.equal(row.state, 'needs');
  assert.deepEqual(row.ask, { id: row.ask.id, kind: 'permission', title: 'Allow Bash?', detail: 'npm test' });
  assert.ok(row.updated > 0);
  hub.answer(chat, row.ask.id, { decision: 'allow' });
  await wait();
  assert.equal(ws.view().sessions[0].ask, undefined);
});

test('a request too long to show in the list cannot be allowed from it', async (t) => {
  const fake = fakeProvider('claude');
  const long = `rm ${'x'.repeat(600)}`;
  const providers = { claude: { ...fake, open: async (o) => fake.open({ ...o, ask: (a, signal) => o.ask({ ...a, detail: long }, signal) }) } };
  const { ws } = setup(t, { providers });
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  await ws.send(s.id, { text: 'please run the tests' });
  await wait();
  const { ask } = ws.view().sessions[0];
  assert.equal(ask.detail, undefined);
  assert.equal(ask.long, true);
});

test('a project can carry its test command: one line, up to 500 characters', (t) => {
  const { ws } = setup(t), p = { id: 'a', label: 'A', cwd: os.tmpdir() };
  ws.saveProjects([{ ...p, test: ' npm test ' }]);
  assert.equal(ws.view().projects[0].test, 'npm test');
  for (const bad of ['a\nb', 'x'.repeat(501), 5]) assert.throws(() => ws.saveProjects([{ ...p, test: bad }]), (e) => e.status === 400);
});

test('a project can carry where its app runs and where its builds land', (t) => {
  const { ws } = setup(t);
  ws.saveProjects([{ id: 'a', label: 'A', cwd: os.tmpdir(), app: 'https://example.invalid:8443/x', build: 'dist' }]);
  assert.deepEqual(ws.view().projects[0], { id: 'a', label: 'A', cwd: os.tmpdir(), app: 'https://example.invalid:8443/x', build: 'dist' });
  ws.saveProjects([{ id: 'a', label: 'A', cwd: os.tmpdir() }]);
  assert.deepEqual(ws.view().projects[0], { id: 'a', label: 'A', cwd: os.tmpdir() }, 'cleared when left out');
  for (const app of ['javascript:alert(1)', 'ftp://x', 'not a url', `https://x/${'a'.repeat(400)}`]) {
    assert.throws(() => ws.saveProjects([{ id: 'a', label: 'A', cwd: os.tmpdir(), app }]), (e) => e.status === 400, app);
  }
});

test('a fork and a side chat of a step keep its blocked tools', async (t) => {
  const { ws } = setup(t);
  ws.saveProjects([{ id: 'p', label: 'P', cwd: os.tmpdir() }]);
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir(), project: 'p', mode: 'auto', setup: { block: ['Bash'] } });
  await ws.send(s.id, { text: 'hi' });
  await wait();
  for (const side of [false, true]) assert.deepEqual((await ws.fork(s.id, { side })).setup, { block: ['Bash'] });
});

test('clearing named chats leaves open sessions that have no owner recorded', (t) => {
  const { ws } = setup(t);
  ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  ws.purge({ projects: new Set(), gone: ['claude:another'] });
  assert.equal(ws.view().sessions.length, 1);
});
