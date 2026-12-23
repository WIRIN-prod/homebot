import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { createServer } from '../server.js';
import { fakeProvider } from '../fake.js';
import { claudeReader, claudeProvider } from '../claude.js';
import { codexItem, codexProvider } from '../codex.js';

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const temp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), name));

function setup(t, claude = fakeProvider('claude')) {
  const hub = createHub({ claude, codex: fakeProvider('codex') }, { idleMs: 60_000, cacheMs: 0 });
  const ws = createWorkspace({ hub, file: path.join(temp('ctl-'), 'workspace.json') });
  t.after(() => hub.close());
  const view = async (key) => { let first; (await hub.subscribe(key, (e) => { first ||= e; }))(); return first; };
  const texts = async (key, kind = 'user') => (await view(key)).items.filter((i) => i.kind === kind).map((i) => i.text);
  return { hub, ws, claude, view, texts };
}
// records what each agent process was started with
function counting(fake) {
  const opened = [], closed = [];
  return { ...fake, opened, closed, async open(o) { opened.push(o); const s = await fake.open(o); return { ...s, close() { closed.push(o); s.close(); } }; } };
}

test('a new model, effort or permission applies from the next message, on the same conversation', async (t) => {
  const claude = counting(fakeProvider('claude'));
  const { ws, texts } = setup(t, claude);
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const { chat } = await ws.send(s.id, { text: 'one' });
  await wait();
  ws.updateSession(s.id, { model: 'fake-small', effort: 'high', mode: 'auto' });
  assert.equal(claude.opened.length, 1);
  await ws.send(s.id, { text: 'two' });
  await wait();
  assert.deepEqual([claude.opened.length, claude.closed.length], [2, 1]);
  const last = claude.opened.at(-1);
  assert.deepEqual([last.model, last.effort, last.mode, `claude:${last.id}`], ['fake-small', 'high', 'auto', chat]);
  await ws.send(s.id, { text: 'three' });
  await wait();
  assert.equal(claude.opened.length, 2, 'unchanged settings keep the process');
  assert.deepEqual(await texts(chat), ['one', 'two', 'three']);
});

test('settings are checked, and automatic permissions are Claude only', (t) => {
  const { ws } = setup(t);
  const s = ws.createSession({ provider: 'codex', cwd: os.tmpdir() });
  assert.throws(() => ws.updateSession(s.id, { mode: 'auto' }), /permission/);
  assert.throws(() => ws.updateSession(s.id, { mode: 'bypassPermissions' }), /permission/);
  assert.throws(() => ws.updateSession(s.id, { effort: 'a b' }), /effort/i);
  assert.equal(ws.updateSession(s.id, { effort: 'low' }).effort, 'low');
});

test('messages written while it replies wait their turn; Stop hands them back', async (t) => {
  const { hub, ws, texts, view } = setup(t);
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const { chat } = await ws.send(s.id, { text: 'run it' });
  await wait();
  assert.deepEqual((await ws.send(s.id, { text: 'after that' })).queued, true);
  await ws.send(s.id, { text: 'and then' });
  let now = await view(chat);
  assert.deepEqual(now.queue.map((q) => q.text), ['after that', 'and then']);
  hub.unqueue(chat, now.queue[1].id);
  hub.answer(chat, now.asks[0].id, { decision: 'allow' });
  await wait(400);
  now = await view(chat);
  assert.deepEqual(now.queue, []);
  assert.deepEqual(await texts(chat), ['run it', 'after that']);
  // with no question waiting, Claude takes a new message into the running turn, as Claude Code does
  await ws.send(s.id, { text: 'wait here' });
  await wait();
  assert.equal((await ws.send(s.id, { text: 'and this' })).steered, true);
  await wait();
  // an act element's answer waits for the turn to end instead: a steered message is not kept as a user message in Claude's transcript
  assert.equal((await ws.send(s.id, { text: 'GitHub', answers: 't9' })).queued, true);
  assert.deepEqual((await view(chat)).queue.map((q) => q.text), ['GitHub\n\n<answer-to>t9</answer-to>']);
  assert.deepEqual(await texts(chat), ['run it', 'after that', 'wait here', 'and this']);
  // Codex has no such door: it waits, and Stop hands it back
  const c = ws.createSession({ provider: 'codex', cwd: os.tmpdir() });
  const { chat: cx } = await ws.send(c.id, { text: 'wait here' });
  await wait();
  assert.equal((await ws.send(c.id, { text: 'do not run me' })).queued, true);
  assert.deepEqual(hub.stop(cx).queued.map((q) => q.text), ['do not run me']);
});

test('a new permission setting reaches the running agent at once; Auto answers what waits, except what must always ask', async (t) => {
  const modes = [], opened = [];
  const fake = fakeProvider('claude');
  const claude = { ...fake, async open(o) { opened.push(o.mode); const s = await fake.open(o); return { ...s, setMode: async (m) => { modes.push(m); } }; } };
  const { hub, ws, view, texts } = setup(t, claude);
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const { chat } = await ws.send(s.id, { text: 'run it' });
  await wait();
  assert.equal((await view(chat)).asks.length, 1);
  ws.updateSession(s.id, { mode: 'auto' });
  await wait(300);
  assert.deepEqual(modes, ['auto']);
  assert.equal((await view(chat)).asks.length, 0);
  assert.match((await texts(chat, 'assistant')).at(-1), /All done/);
  // the process is not reopened for the next message: it already has the setting
  await ws.send(s.id, { text: 'hello' }); await wait();
  assert.deepEqual(opened, ['ask']);
  ws.updateSession(s.id, { mode: 'ask' });
  const kept = hub.terminalId(chat);
  const waiting = hub.terminal(kept, 'run', { command: 'echo hi', ask: true }); // asked to confirm: stays
  await wait();
  ws.updateSession(s.id, { mode: 'auto' }); await wait();
  assert.equal((await view(chat)).asks.length, 1, 'a confirm-first command still asks in Auto');
  hub.answer(chat, (await view(chat)).asks[0].id, { decision: 'deny' });
  assert.match(await waiting, /said no/);
});

test('restart stops the agent and starts a fresh one on the same conversation', async (t) => {
  const claude = counting(fakeProvider('claude'));
  const { hub, ws, view } = setup(t, claude);
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const { chat } = await ws.send(s.id, { text: 'wait here' });
  await wait();
  await hub.restart(chat);
  assert.deepEqual([claude.opened.length, claude.closed.length], [2, 1]);
  const now = await view(chat);
  assert.equal(now.state, 'idle');
  assert.match(now.items.at(-1).text, /restarted/i);
});

test('context, MCP servers and compact come from the running agent', async (t) => {
  const { hub, ws } = setup(t);
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const { chat } = await ws.send(s.id, { text: 'hello' });
  await wait();
  assert.ok((await hub.control(chat, 'context')).max > 0);
  const [server] = await hub.control(chat, 'mcp');
  await hub.control(chat, 'mcpToggle', { name: server.name, enabled: false });
  assert.equal((await hub.control(chat, 'mcp'))[0].status, 'disabled');
  await assert.rejects(hub.control(chat, 'selfDestruct'), /not supported/i);
});

test('a fork is a new session; editing a message forks just before it and leaves the original alone', async (t) => {
  const { ws, view, texts } = setup(t);
  const s = ws.createSession({ provider: 'claude', cwd: os.tmpdir(), name: 'Work' });
  const { chat } = await ws.send(s.id, { text: 'first' });
  await wait();
  await ws.send(s.id, { text: 'second' });
  await wait();
  const second = (await view(chat)).items.find((i) => i.text === 'second');
  const whole = await ws.fork(s.id, {});
  assert.deepEqual(await texts(whole.chat), ['first', 'second']);
  const before = await ws.fork(s.id, { before: second.id });
  assert.deepEqual(await texts(before.chat), ['first']);
  assert.equal(before.name, 'Work (fork)');
  const start = await ws.fork(s.id, { before: (await view(chat)).items[0].id });
  assert.equal(start.chat, '', 'nothing before the first message: an empty session');
  assert.equal((await ws.fork(s.id, { side: true })).side, s.id);
  await ws.fork(s.id, { side: true });
  assert.equal(ws.view().sessions.filter((x) => x.side === s.id).length, 1, 'one side chat at a time');
  assert.deepEqual(await texts(chat), ['first', 'second']);
});

test('attachments reach the agent only from the upload folder', async (t) => {
  const uploads = temp('up-');
  const claude = fakeProvider('claude');
  const hub = createHub({ claude, codex: fakeProvider('codex') });
  const workspace = createWorkspace({ hub, file: path.join(temp('ws-'), 'workspace.json') });
  const server = createServer({ hub, workspace, key: 'test-key-0123456789', uploads });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); hub.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: 'Bearer test-key-0123456789' };
  const post = async (url, body) => { const r = await fetch(base + url, { method: 'POST', headers, body }); return { status: r.status, body: await r.json() }; };

  const up = await post(`/api/uploads?name=${encodeURIComponent('../../.bashrc')}`, 'hello');
  assert.equal(up.status, 200);
  assert.equal(path.dirname(up.body.path), uploads);
  assert.equal(path.basename(up.body.path).includes('..'), false);
  assert.equal(fs.readFileSync(up.body.path, 'utf8'), 'hello');
  assert.equal(fs.statSync(up.body.path).mode & 0o777, 0o600);

  const s = workspace.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const send = (files) => post(`/api/sessions/${s.id}/send`, JSON.stringify({ text: 'look', files }));
  assert.equal((await send(['/etc/passwd'])).status, 400);
  assert.equal((await send([`${uploads}/../x`])).status, 400);
  fs.symlinkSync('/etc/passwd', path.join(uploads, 'link'));
  assert.equal((await send([path.join(uploads, 'link')])).status, 400);
  const sent = await send([up.body.path]);
  assert.equal(sent.status, 200);
  await wait();
  const items = await claude.history(sent.body.chat.split(':')[1]);
  assert.ok(items[0].text.endsWith(`look\n\nAttached files:\n${up.body.path}`));
});

test('files for @ and the working-tree changes of a folder', async (t) => {
  const cwd = temp('repo-');
  const git = (...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
  git('init', '-q');
  fs.mkdirSync(path.join(cwd, 'src'));
  fs.writeFileSync(path.join(cwd, 'src/app.js'), 'one\n');
  git('add', '.'); git('commit', '-qm', 'first');
  fs.writeFileSync(path.join(cwd, 'src/app.js'), 'two\n');
  fs.writeFileSync(path.join(cwd, 'notes.md'), 'new\n');
  const { findFiles, changes } = await import('../folder.js');
  assert.deepEqual(await findFiles(cwd, 'app'), ['src/app.js']);
  const c = await changes(cwd);
  assert.match(c.diff, /\+two/);
  assert.match(c.status, /notes\.md/);
  const plain = temp('plain-');
  fs.writeFileSync(path.join(plain, 'a.txt'), '');
  assert.deepEqual(await findFiles(plain, ''), ['a.txt']);
  assert.equal((await changes(plain)).repo, false);
});

test('Claude messages: thinking, background tasks, command output, compaction and edit diffs', () => {
  const items = new Map();
  const read = claudeReader((e) => { if (e.type === 'item') items.set(e.item.id, e.item); });
  read({ type: 'assistant', uuid: 'a1', message: { id: 'm1', content: [{ type: 'thinking', thinking: 'Let me see.' }, { type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/x', old_string: 'a\nb', new_string: 'a\nc' } }] } });
  read({ type: 'system', subtype: 'task_started', task_id: 'k1', description: 'Watch the build', uuid: 's1' });
  read({ type: 'system', subtype: 'task_notification', task_id: 'k1', status: 'completed', summary: 'Build passed', uuid: 's2' });
  read({ type: 'system', subtype: 'compact_boundary', uuid: 's3' });
  read({ type: 'user', uuid: 'u1', message: { content: '<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>' } });
  read({ type: 'user', uuid: 'u2', message: { content: '<local-command-stdout>Context: 2%</local-command-stdout>' } });
  read({ type: 'user', uuid: 'u3', message: { content: 'This session is being continued from a previous conversation that ran out of context. Summary…' } });
  const all = [...items.values()];
  assert.equal(all.find((i) => i.kind === 'thinking').text, 'Let me see.');
  assert.equal(all.find((i) => i.kind === 'tool').diff, '- a\n- b\n+ a\n+ c');
  assert.deepEqual([all.find((i) => i.kind === 'task').status, all.find((i) => i.kind === 'task').output], ['ok', 'Build passed']);
  assert.deepEqual(all.filter((i) => i.kind === 'user').map((i) => i.text), ['/context']);
  assert.deepEqual(all.filter((i) => i.kind === 'note').map((i) => i.text), ['Conversation compacted', 'Context: 2%'], 'one compaction, one note');
  // history keeps only the summary message, which still has to show
  const stored = [];
  claudeReader((e) => stored.push(e.item.text))({ type: 'user', uuid: 'u9', message: { content: 'This session is being continued from a previous conversation that ran out of context.' } });
  assert.deepEqual(stored, ['Conversation compacted']);
});

test('Claude: options, attachments, controls and fork use the SDK as it expects', async (t) => {
  const calls = [];
  const note = (name) => async (...a) => { calls.push([name, ...a]); return name === 'getContextUsage' ? { totalTokens: 10, maxTokens: 100, percentage: 10, categories: [{ name: 'Messages', tokens: 10, kind: 'used' }, { name: 'Free space', tokens: 90, kind: 'free' }] } : name === 'mcpServerStatus' ? [{ name: 'x', status: 'connected', tools: [{}, {}] }] : name === 'rewindFiles' ? { canRewind: true, filesChanged: ['/x'] } : undefined; };
  let options, input;
  const sdk = {
    query(q) {
      options = q.options; input = q.prompt;
      const handle = { async *[Symbol.asyncIterator]() { await new Promise(() => {}); }, close() {} };
      for (const n of ['getContextUsage', 'mcpServerStatus', 'reconnectMcpServer', 'toggleMcpServer', 'rewindFiles', 'stopTask', 'interrupt']) handle[n] = note(n);
      return handle;
    },
    async getSessionMessages() { return [{ type: 'user', uuid: 'u1' }, { type: 'assistant', uuid: 'a1' }, { type: 'user', uuid: 'u2' }]; },
    async forkSession(id, o) { calls.push(['fork', id, o]); return { sessionId: 'new-id' }; },
  };
  const claude = claudeProvider(sdk);
  const sent = [];
  const session = await claude.open({ id: 'old', cwd: '/tmp', mode: 'auto', model: 'opus', effort: 'high', uploads: '/up', emit: (e) => sent.push(e), ask: async () => ({}) });
  assert.deepEqual([options.permissionMode, options.model, options.effort, options.resume, options.enableFileCheckpointing, options.additionalDirectories], ['auto', 'opus', 'high', 'old', true, ['/up']]);

  const dir = temp('img-');
  fs.writeFileSync(path.join(dir, 'a.png'), Buffer.from([1, 2, 3]));
  session.send('see', [path.join(dir, 'a.png')]);
  const message = (await input.next()).value;
  assert.deepEqual(message.message.content.map((c) => c.type), ['text', 'image']);
  assert.equal(message.message.content[1].source.data, 'AQID');
  assert.equal(sent.find((e) => e.type === 'item').item.id, `u:${message.uuid}:0`, 'the id history will have, so it can be edited later');

  assert.deepEqual(await session.control('context'), { used: 10, max: 100, percent: 10, parts: [{ id: 'Messages', name: 'Messages', tokens: 10 }] });
  assert.deepEqual(await session.control('mcp'), [{ name: 'x', status: 'connected', tools: 2, error: '', canControl: true }]);
  await session.control('mcpToggle', { name: 'x', enabled: false });
  assert.deepEqual(calls.at(-1), ['toggleMcpServer', 'x', false]);
  await session.control('rewind', { item: 'u:u2:0', dryRun: true });
  assert.deepEqual(calls.at(-1), ['rewindFiles', 'u2', { dryRun: true }]);

  assert.equal(await claude.fork('old', 'u:u2:0', '/tmp'), 'new-id');
  assert.deepEqual(calls.at(-1), ['fork', 'old', { dir: '/tmp', upToMessageId: 'a1' }]);
  assert.equal(await claude.fork('old', 'u:u1:0', '/tmp'), '', 'nothing before the first message');
});

test('Codex: effort and images go with the turn; context, MCP, compact and fork use app-server', async () => {
  const calls = [];
  const threads = new Map();
  const turns = [{ id: 'turn1', items: [{ type: 'userMessage', id: 'i1', content: [{ type: 'text', text: 'a' }] }] }, { id: 'turn2', items: [{ type: 'userMessage', id: 'i2', content: [{ type: 'text', text: 'b' }] }] }];
  const server = { threads, async call(method, params) {
    calls.push([method, params]);
    if (method === 'thread/start' || method === 'thread/resume') return { thread: { id: 't1' } };
    if (method === 'thread/read') return { thread: { turns } };
    if (method === 'thread/fork') return { thread: { id: 't2' } };
    if (method === 'mcpServerStatus/list') return { data: [{ name: 'x', runtimeStatus: 'ready', authStatus: 'unsupported', tools: { a: {} }, toolsError: null }] };
    return {};
  } };
  const codex = codexProvider(server);
  const session = await codex.open({ cwd: '/tmp', mode: 'ask', model: 'm', effort: 'high', emit: () => {}, ask: async () => ({}) });
  session.send('see', ['/up/a.png', '/up/b.pdf']);
  await wait(20);
  const turn = calls.find(([m]) => m === 'turn/start')[1];
  assert.deepEqual([turn.effort, turn.model], ['high', 'm']);
  assert.deepEqual(turn.input.map((i) => i.type), ['text', 'localImage']);
  assert.equal(await session.control('context'), null);
  threads.get('t1').event('thread/tokenUsage/updated', { tokenUsage: { last: { totalTokens: 50 }, modelContextWindow: 200 } });
  assert.deepEqual(await session.control('context'), { used: 50, max: 200, percent: 25, parts: [] });
  assert.deepEqual(await session.control('mcp'), [{ name: 'x', status: 'ready', tools: 1, error: '', canControl: false }]);
  await session.control('compact');
  assert.equal(calls.at(-1)[0], 'thread/compact/start');
  await assert.rejects(async () => session.control('rewind', {}), /not supported/i);
  assert.equal(await codex.fork('t1', 'i2'), 't2');
  assert.equal(calls.at(-1)[1].lastTurnId, 'turn1');
  assert.equal(await codex.fork('t1', 'i1'), '');
  assert.deepEqual(codexItem({ type: 'reasoning', id: 'r', summary: ['Thinking it through'], content: [] }), { id: 'r', kind: 'thinking', text: 'Thinking it through' });
});

test('the service knows which chats a restart would stop', async (t) => {
  const { hub } = setup(t);
  assert.deepEqual(hub.active(), []);
  await hub.create({ provider: 'claude', cwd: '/', text: 'please wait', mode: 'ask' }); // the stand-in never answers this
  const [busy] = hub.active();
  assert.deepEqual([hub.state(busy.chat).state, busy.title], ['working', 'please wait']);
  hub.release(busy.chat);
  assert.deepEqual(hub.active(), []);
});
