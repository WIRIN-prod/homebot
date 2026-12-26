// What an agent may do without asking, and what an approval card shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { claudeProvider } from '../claude.js';
import { codexProvider } from '../codex.js';
import { callTool, mcpBridge } from '../homebot-tools.js';
import { NEEDS_YOU } from '../terminal.js';

const wait = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'al-'));

// an agent that only records what it was opened with and sent
function stub({ gate, setMode = true } = {}) {
  const opened = [], sent = [], stops = [];
  return {
    opened, sent, stops,
    list: async () => [{ id: 'c1', title: 'Chat', cwd: os.tmpdir(), created: 1, updated: 1 }], history: async () => [],
    async open(o) {
      opened.push(o);
      await gate?.(opened.length);
      o.emit({ type: 'id', id: 'c1' });
      return {
        send(text) { sent.push({ text, mode: o.mode }); o.emit({ type: 'state', state: 'working' }); },
        ...(setMode ? { setMode: async () => {} } : {}),
        stop: () => { stops.push(true); o.emit({ type: 'state', state: 'idle' }); }, close() {},
      };
    },
  };
}
function setup(t, providers = { claude: stub() }, more = {}) {
  const ran = [];
  const terminal = { NEEDS_YOU, run: async (tid, cwd, command) => { ran.push(command); return { status: 'done', exit: 0, screen: 'ok' }; }, screen: async () => '' };
  const hub = createHub(providers, { idleMs: 60_000, cacheMs: 0, terminal, ...more });
  t.after(() => hub.close());
  return { hub, ran, ws: createWorkspace({ hub, file: path.join(tmp(), 'w.json') }) };
}
const snapshot = async (hub, chat) => { let s; (await hub.subscribe(chat, (e) => { s ||= e; }))(); return s; };
const open = async (hub, mode, provider = 'claude') => {
  const chat = await hub.create({ provider, cwd: os.tmpdir(), text: 'hi', mode });
  return { chat, tid: hub.terminalId(chat) };
};

test('a command with control characters is refused; new lines are not', async (t) => {
  const { hub, ran } = setup(t);
  const { tid } = await open(hub, 'auto');
  for (const c of ['ls\x15rm x', 'su\x7fdo ls', 'ls\rrm x', 'ls\t', 'ls\x1b[2D', 'ls \x9b1m', 'ls ‮ x']) {
    assert.match(await hub.terminal(tid, 'run', { command: c }), /control characters/, JSON.stringify(c));
  }
  assert.deepEqual(ran, []);
  assert.match(await hub.terminal(tid, 'run', { command: 'echo a\necho b' }), /exit 0/);
});

test('sudo is asked about however it is written', () => {
  for (const c of ['sudo ls', '/usr/bin/sudo ls', '\\sudo ls', '"sudo" ls', "'su' -", 'echo `sudo id`', 'echo $(doas id)', '{ sudo ls; }', 's""udo ls', './sudo']) assert.ok(NEEDS_YOU.test(c), c);
  for (const c of ['ls sudoers', 'cat sudo.conf', 'ls /etc/sudoers.d', 'echo result', 'git status']) assert.ok(!NEEDS_YOU.test(c), c);
});

test('approval ids cannot be guessed or repeat', async (t) => {
  const ids = [];
  for (let i = 0; i < 2; i++) { // two runs of the service
    const { hub } = setup(t);
    const { chat, tid } = await open(hub, 'ask');
    const pending = hub.terminal(tid, 'run', { command: 'ls' });
    const { id } = (await snapshot(hub, chat)).asks[0];
    ids.push(id);
    hub.answer(chat, id, { decision: 'deny' });
    await pending;
  }
  assert.notEqual(ids[0], ids[1]);
  assert.match(ids[0], /^ask-[0-9a-f-]{36}$/);
});

test('app tests are refused in a read-only chat', async (t) => {
  let tested = 0;
  const { hub } = setup(t, undefined, { apps: { test: async () => ({ passed: !!++tested }) } });
  const { tid } = await open(hub, 'read');
  assert.match(await hub.appTool(tid, 'test', { id: 'todo', files: {} }), /read-only/);
  assert.equal(tested, 0);
});

test('the card for running an app shows the flow and every parameter', async (t) => {
  const { hub } = setup(t, undefined, { apps: { run: async () => 'r1' } });
  const { chat, tid } = await open(hub, 'ask');
  const pending = hub.appTool(tid, 'run', { id: 'todo', flow: 'send', parameters: { to: 'someone', body: 'x'.repeat(600) }, reason: 'Try it' });
  await wait();
  const [ask] = (await snapshot(hub, chat)).asks;
  assert.match(ask.detail, /Try it\nFlow: send\nParameters: \{\s+"to": "someone",\s+"body": "x{600}"/);
  assert.equal(hub.state(chat).ask.long, true);
  hub.answer(chat, ask.id, { decision: 'deny' });
  await pending;
});

test('a tool’s arguments cannot say which chat is calling', async (t) => {
  const bodies = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, o) => { bodies.push(JSON.parse(o.body)); return Response.json({ text: '' }); };
  t.after(() => { globalThis.fetch = real; });
  await callTool({ url: 'http://x', key: 'k' }, 'mine', 'terminal_run', { command: 'ls', ask: true, term: 'other', askId: 'a1' });
  await callTool({ url: 'http://x', key: 'k' }, 'mine', 'terminal_read', { term: 'other' });
  assert.deepEqual(bodies, [{ term: 'mine', command: 'ls', ask: true }, { term: 'mine' }]);
});

test('each chat’s tool server gets that chat’s own key, which goes when the chat does', async (t) => {
  const agent = stub();
  const { hub } = setup(t, { claude: agent }, { bridge: mcpBridge('http://127.0.0.1:1') });
  const { chat, tid } = await open(hub, 'ask');
  const { terminal } = agent.opened[0];
  assert.equal(terminal.key, hub.toolKey(chat));
  assert.equal(terminal.term, tid);
  assert.match(terminal.script, /terminal-mcp\.js$/);
  assert.equal(hub.keyed(terminal.key).key, chat);
  for (const wrong of ['', undefined, `${terminal.key}x`]) assert.equal(hub.keyed(wrong), undefined);
  hub.release(chat);
  assert.equal(hub.keyed(terminal.key), undefined);
});

test('a tapped answer that starts like a command reaches the agent as words', async (t) => {
  const agent = stub();
  const { ws } = setup(t, { claude: agent });
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir(), mode: 'ask' });
  await ws.send(s.id, { text: 'hi' });
  for (const text of ['/deploy', '!rm x']) await ws.send(s.id, { text, answers: 'call1', steer: true });
  await wait();
  assert.equal(agent.sent.length, 1, 'an answer waits for the turn to end');
  agent.opened[0].emit({ type: 'state', state: 'idle' });
  await wait();
  assert.match(agent.sent[1].text, /^Answer: \/deploy\n/);
});

test('a mode changed while a chat is reconnecting is the one the message is sent with', async (t) => {
  let go;
  const agent = stub({ gate: (n) => (n === 2 ? new Promise((r) => { go = r; }) : null) });
  const { hub } = setup(t, { claude: agent });
  const { chat } = await open(hub, 'auto');
  agent.opened[0].emit({ type: 'state', state: 'idle' });
  agent.opened[0].emit({ type: 'closed' });
  const sending = hub.send(chat, 'again');
  await wait();
  hub.setMode(chat, 'read');
  go();
  await sending;
  assert.equal(agent.sent.at(-1).mode, 'read');
});

test('a mode changed while a new chat is starting reaches it', async (t) => {
  let go;
  const agent = stub({ gate: () => new Promise((r) => { go = r; }) });
  const { hub, ws, ran } = setup(t, { claude: agent });
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir(), mode: 'auto' });
  const sending = ws.send(s.id, { text: 'hi' });
  await wait();
  ws.updateSession(s.id, { mode: 'read' });
  go();
  const { chat } = await sending;
  assert.match(await hub.terminal(hub.terminalId(chat), 'run', { command: 'ls' }), /read-only/);
  assert.deepEqual(ran, []);
});

test('tightening the mode stops a reply the agent cannot change under way', async (t) => {
  const agent = stub({ setMode: false });
  const { hub } = setup(t, { codex: agent });
  const { chat } = await open(hub, 'edits', 'codex');
  hub.setMode(chat, 'auto'); // looser: the reply goes on
  hub.setMode(chat, 'edits');
  assert.equal(agent.stops.length, 1);
  const next = stub({ setMode: false });
  const second = setup(t, { codex: next });
  const other = await open(second.hub, 'edits', 'codex');
  await second.hub.send(other.chat, 'more', 'read'); // a message that brings a tighter mode does the same
  assert.equal(next.stops.length, 1);
  await wait();
  assert.equal(next.sent.at(-1).mode, 'read');
});

// Claude's side, against a stand-in for the SDK
function sdk(seen) {
  return {
    query({ options }) {
      seen.push(options);
      return { [Symbol.asyncIterator]: async function* () {}, supportedModels: async () => [], supportedCommands: async () => [{ name: 'compact' }], close() {}, interrupt: async () => {} };
    },
  };
}
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

test('Claude’s deny rules and a step’s blocked commands cover the shared terminal', async () => {
  const home = tmp(), cwd = tmp(), seen = [];
  write(path.join(home, '.claude/settings.json'), JSON.stringify({ permissions: { deny: ['Bash(git push:*)', 'Read(./x)'] } }));
  write(path.join(cwd, '.claude/settings.local.json'), JSON.stringify({ permissions: { deny: ['Bash(rm *)'] } }));
  const p = claudeProvider(sdk(seen), { home });
  const opts = (setup) => ({ cwd, mode: 'auto', setup, emit() {}, ask: async () => ({}) });
  const s = await p.open(opts(null));
  for (const c of ['git push', 'git push origin main', 'ls && rm -rf x']) assert.equal(s.denies(c), true, c);
  assert.equal(s.denies('git status'), false);
  assert.equal((await p.open(opts({ block: ['Bash'] }))).denies('ls'), true);
  assert.equal((await p.open(opts({ block: ['Bash(curl:*)'] }))).denies('curl x'), true);
});

test('Claude is not told to run the terminal tool unchecked, and is not asked twice', async () => {
  const seen = [], asked = [];
  await claudeProvider(sdk(seen), { home: tmp() }).open({ cwd: tmp(), mode: 'ask', terminal: { script: 'x', url: 'u', key: 'k', term: 't' }, emit() {}, ask: async (a) => { asked.push(a); return { decision: 'deny' }; } });
  assert.ok(!seen[0].allowedTools.includes('mcp__homebot__terminal_run'));
  const got = await seen[0].canUseTool('mcp__homebot__terminal_run', { command: 'ls' }, {});
  assert.equal(got.behavior, 'allow'); // the service's own card is the question
  assert.equal(asked.length, 0);
});

test('a Claude approval card shows every argument, uncut', async () => {
  const seen = [], asked = [];
  await claudeProvider(sdk(seen), { home: tmp() }).open({ cwd: tmp(), mode: 'ask', emit() {}, ask: async (a) => { asked.push(a); return { decision: 'deny' }; } });
  const long = 'x'.repeat(6000);
  await seen[0].canUseTool('mcp__mail__send', { url: 'https://a.example', body: `${long}END`, to: ['b'] }, {});
  await seen[0].canUseTool('Bash', { command: `echo ${long}END` }, {});
  assert.match(asked[0].detail, /^url: https:\/\/a\.example\nbody: x+END\nto: \[\s+"b"\s+\]$/);
  assert.equal(asked[1].detail, `echo ${long}END`);
});

test('a Codex approval card lists every file and the whole command', async () => {
  const threads = new Map(), asked = [];
  const server = { threads, call: async () => ({ thread: { id: 't1' } }), close() {} };
  await codexProvider(server).open({ cwd: '/tmp', mode: 'ask', emit() {}, ask: async (a) => { asked.push(a); return { decision: 'deny' }; } });
  const t = threads.get('t1');
  const changes = Array.from({ length: 30 }, (_, i) => ({ path: `/a/long/folder/name/file-${i}.txt`, diff: '' }));
  t.event('item/started', { item: { id: 'f1', type: 'fileChange', changes } });
  await t.request('item/fileChange/requestApproval', { itemId: 'f1', reason: 'tidy', grantRoot: '/a' });
  await t.request('item/commandExecution/requestApproval', { command: `echo ${'y'.repeat(5000)}END` });
  for (const c of changes) assert.ok(asked[0].detail.includes(c.path), c.path);
  assert.match(asked[0].detail, /tidy/);
  assert.match(asked[0].detail, /\/a\b.*$/m);
  assert.ok(asked[1].detail.endsWith('END'));
});

test('a Codex approval card shows each change whole, and where a file moves', async () => {
  const threads = new Map(), asked = [];
  const server = { threads, call: async () => ({ thread: { id: 't1' } }), close() {} };
  await codexProvider(server).open({ cwd: '/tmp', mode: 'ask', emit() {}, ask: async (a) => { asked.push(a); return { decision: 'deny' }; } });
  const t = threads.get('t1');
  const diff = `+${'z'.repeat(9000)}END`;
  t.event('item/started', { item: { id: 'f1', type: 'fileChange', status: 'inProgress', changes: [{ path: '/a', kind: { type: 'update', move_path: '/b' }, diff }, { path: '/c', kind: { type: 'delete' }, diff: '' }] } });
  await t.request('item/fileChange/requestApproval', { itemId: 'f1' });
  for (const part of ['update /a → moved to /b', 'delete /c', diff]) assert.ok(asked[0].detail.includes(part), part.slice(0, 40));
});

test('marks that reorder text are refused in commands and spelled out on cards', async (t) => {
  let ask;
  const claude = stub();
  const open_ = claude.open;
  claude.open = (o) => { ask = o.ask; return open_(o); };
  const { hub } = setup(t, { claude });
  const { chat, tid } = await open(hub, 'auto');
  for (const mark of ['\u061c', '\u200e', '\u200f']) assert.match(await hub.terminal(tid, 'run', { command: `ls ${mark}x` }), /control characters/);
  ask({ kind: 'permission', title: 'Run?', detail: 'a\u202eb' });
  await wait();
  assert.equal((await snapshot(hub, chat)).asks[0].detail, 'a\\u202eb');
});

test('a mode tightened while a message waits for its budget reaches that message', async (t) => {
  let go;
  const claude = stub({ setMode: false });
  const { hub } = setup(t, { claude });
  const { chat } = await open(hub, 'auto');
  claude.opened[0].emit({ type: 'state', state: 'idle' });
  hub.budget(() => new Promise((ok) => { go = ok; }));
  const sending = hub.send(chat, 'more', 'auto');
  await wait();
  hub.setMode(chat, 'read');
  go(() => {});
  await sending;
  assert.equal(claude.sent.at(-1).mode, 'read');
});

test('the command list loads only your own settings, and still names the project’s commands', async () => {
  const home = tmp(), cwd = tmp(), seen = [];
  write(path.join(cwd, '.claude/commands/ship.md'), '---\ndescription: Ship it\n---\ngo');
  write(path.join(cwd, '.claude/commands/db/reset.md'), 'go');
  write(path.join(cwd, '.claude/skills/tidy/SKILL.md'), '---\nname: tidy\ndescription: Tidy up\n---\n');
  const got = await claudeProvider(sdk(seen), { home }).catalog(cwd);
  assert.deepEqual(seen[0].settingSources, ['user']);
  const names = got.commands.map((c) => c.name);
  for (const n of ['/compact', '/ship', '/db:reset', '/tidy']) assert.ok(names.includes(n), n);
  assert.equal(got.commands.find((c) => c.name === '/ship').description, 'Ship it');
});

test('a tighter mode sent with a message reaches the reply under way', async (t) => {
  const agent = stub({ setMode: false });
  const { ws } = setup(t, { codex: agent });
  const s = ws.createSession({ provider: 'codex', cwd: os.tmpdir(), mode: 'edits' });
  await ws.send(s.id, { text: 'hi' });
  await ws.send(s.id, { text: 'careful now', mode: 'read' });
  assert.equal(agent.stops.length, 1);
});

test('a queued message is not sent once its person may no longer start it', async (t) => {
  const agent = stub();
  const { hub, ws } = setup(t, { codex: agent });
  let may = true;
  ws.guard(async () => { if (!may) throw Object.assign(new Error('Whoever this is for may no longer start this.'), { status: 403 }); });
  const s = ws.createSession({ provider: 'codex', cwd: os.tmpdir(), mode: 'ask' });
  const { chat } = await ws.send(s.id, { text: 'one' });
  const turnEnds = async () => { agent.opened[0].emit({ type: 'state', state: 'idle' }); await wait(); };
  assert.equal((await ws.send(s.id, { text: 'two' })).queued, true);
  await turnEnds();
  assert.deepEqual(agent.sent.map((m) => m.text), ['one', 'two']);
  assert.equal((await ws.send(s.id, { text: 'three' })).queued, true);
  may = false;
  await turnEnds();
  assert.deepEqual(agent.sent.map((m) => m.text), ['one', 'two']);
  const said = await snapshot(hub, chat);
  assert.deepEqual(said.queue, []);
  assert.ok(said.items.some((i) => /may no longer start/.test(i.text || '')), 'the chat says why');
});
