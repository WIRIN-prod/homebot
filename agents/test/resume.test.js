// A chat stopped by a usage limit carries on by itself once the limit resets.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace, CONTINUE } from '../workspace.js';
import { fakeProvider } from '../fake.js';
import { claudeProvider } from '../claude.js';
import { codexProvider } from '../codex.js';
import { agentsOf } from '../../lib/chat.js';
import { agentNews } from '../../lib/terminal/agents.js';

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const HOUR = 3_600_000;

// what Claude's process says when a turn ends, and what Homebot makes of it
async function claudeSays(messages) {
  const events = [];
  const sdk = { query: () => ({ async *[Symbol.asyncIterator]() { yield* messages; }, close() {} }) };
  await claudeProvider(sdk).open({ cwd: '/tmp', mode: 'ask', emit: (e) => events.push(e), ask: async () => ({}) });
  await wait(20);
  return events.filter((e) => e.type === 'limit' || e.type === 'state').map((e) => (e.type === 'limit' ? ['limit', e.resets] : e.state));
}
const failed = (text) => ({ type: 'result', subtype: 'success', is_error: true, result: text, uuid: 'r' });

test('Claude: a turn refused for the limit is told apart from other failures', async () => {
  assert.deepEqual(await claudeSays([{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1796000000 } }, failed('API Error')]), [['limit', 1796000000000], 'idle']);
  assert.deepEqual(await claudeSays([failed("You've hit your session limit · resets 3pm")]), [['limit', null], 'idle']);
  assert.deepEqual(await claudeSays([{ type: 'assistant', error: 'rate_limit', uuid: 'a', message: { id: 'm', content: [] } }, failed('API Error')]), [['limit', null], 'idle']);
  assert.deepEqual(await claudeSays([{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', resetsAt: 1 } }, failed('Something broke')]), ['idle']);
  assert.deepEqual(await claudeSays([{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1 } }, { type: 'result', subtype: 'success', is_error: false, result: 'ok', uuid: 'r' }]), ['idle']);
});

test('Codex: a failed turn over the limit says so', async () => {
  let thread;
  const events = [];
  const codex = codexProvider({ call: async () => ({ thread: { id: 't' } }), threads: { set: (_, t) => { thread = t; }, delete() {} } });
  await codex.open({ cwd: '/tmp', mode: 'ask', emit: (e) => events.push(e), ask: async () => ({}) });
  thread.event('turn/completed', { turn: { id: '1', status: 'failed', error: { message: 'Out of usage', codexErrorInfo: 'usageLimitExceeded' } } });
  thread.event('turn/completed', { turn: { id: '2', status: 'failed', error: { message: 'Broken', codexErrorInfo: 'other' } } });
  assert.equal(events.filter((e) => e.type === 'limit').length, 1);
});

function setup(t, { file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'resume-')), 'workspace.json'), claude = fakeProvider('claude'), clock = { now: Date.now() } } = {}) {
  const hub = createHub({ claude }, { idleMs: 60_000, cacheMs: 0 });
  const ws = createWorkspace({ hub, file, now: () => clock.now, every: 0 });
  t.after(() => hub.close());
  const sent = async (key) => { let first; (await hub.subscribe(key, (e) => { first ||= e; }))(); return first.items.filter((i) => i.kind === 'user').map((i) => i.text); };
  const session = () => ws.view().sessions[0];
  return { hub, ws, claude, clock, file, sent, session };
}
async function limited(t, options) {
  const s = setup(t, options);
  const { id } = s.ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const { chat } = await s.ws.send(id, { text: 'exhaust' });
  await wait();
  return { ...s, id, chat };
}

test('waits for the reset, then continues; messages written meanwhile follow', async (t) => {
  const { ws, hub, clock, chat, sent, session } = await limited(t);
  const { at } = session().resume;
  assert.ok(Math.abs(at - (clock.now + HOUR + 60_000)) < 5000, 'a minute after the reset');
  assert.match(session().line, /usage limit/i);
  clock.now = at - 1000; await ws.tick();
  assert.deepEqual(await sent(chat), ['exhaust']);
  clock.now = at; await ws.tick(); await wait();
  assert.deepEqual(await sent(chat), ['exhaust', CONTINUE]);
  assert.equal(session().resume, undefined);
  assert.equal(session().tries, 0, 'a reply that worked starts the count again');
  assert.equal(hub.state(chat).state !== 'working', true);
});

test('a message written into a turn the limit refuses is sent again when the chat continues', async (t) => {
  const claude = fakeProvider('claude');
  const s = setup(t, { claude });
  const { id } = s.ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const first = s.ws.send(id, { text: 'exhaust slowly' });
  const { chat } = await first;
  await s.ws.send(id, { text: 'and then this' });
  await wait(400);
  assert.deepEqual(await s.sent(chat), ['exhaust slowly', 'and then this'], 'it went into the running turn');
  assert.ok(s.session().resume, 'writing while it works does not cancel what comes after');
  s.clock.now = s.session().resume.at; await s.ws.tick(); await wait(400);
  assert.deepEqual((await s.sent(chat)).slice(2), [CONTINUE, 'and then this'], 'and once more after the limit, since nothing answered it');
});

test('still full at the due time: waits for the new reset instead of sending', async (t) => {
  const claude = fakeProvider('claude');
  const { ws, clock, chat, sent, session } = await limited(t, { claude });
  const later = clock.now + 5 * HOUR;
  claude.usage = async () => [{ label: '5 hours', used: 10, resets: clock.now + HOUR }, { label: 'Week', used: 100, resets: later }];
  clock.now = session().resume.at; await ws.tick();
  assert.deepEqual(await sent(chat), ['exhaust']);
  assert.equal(session().resume.at, later + 60_000);
});

test('survives a restart of the service', async (t) => {
  const claude = fakeProvider('claude');
  const before = await limited(t, { claude });
  const after = setup(t, { file: before.file, claude, clock: { now: before.session().resume.at } });
  await after.ws.tick(); await wait();
  assert.deepEqual(await after.sent(before.chat), ['exhaust', CONTINUE]);
});

test('you stay in charge: continue now, cancel, or write something else', async (t) => {
  const a = await limited(t);
  await a.ws.resume(a.id, 'now'); await wait();
  assert.deepEqual(await a.sent(a.chat), ['exhaust', CONTINUE]);
  const b = await limited(t);
  await b.ws.resume(b.id, 'cancel');
  assert.equal(b.session().resume, undefined);
  b.clock.now += 9 * HOUR; await b.ws.tick();
  assert.deepEqual(await b.sent(b.chat), ['exhaust']);
  const c = await limited(t);
  await c.ws.send(c.id, { text: 'never mind' }); await wait();
  assert.equal(c.session().resume, undefined);
  await assert.rejects(c.ws.resume(c.id, 'now'), (e) => e.status === 409);
});

test('gives up after ten tries in a row', async (t) => {
  const claude = fakeProvider('claude');
  const open = claude.open;
  claude.open = async (o) => { const s = await open(o); return { ...s, send: () => s.send('exhaust') }; };
  const { ws, clock, session } = await limited(t, { claude });
  for (let n = 0; n < 12 && session().resume; n++) { clock.now = session().resume.at; await ws.tick(); await wait(40); }
  assert.equal(session().resume, undefined);
  assert.equal(session().tries, 10);
});

test('a turn Claude starts by itself (a background task finished) that the limit refuses still waits for the reset', async (t) => {
  const fake = fakeProvider('claude');
  let emitNow;
  const claude = { ...fake, open: async (o) => { emitNow = o.emit; return fake.open(o); } };
  const s = setup(t, { claude });
  const { id } = s.ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  await s.ws.send(id, { text: 'hello' });
  await wait();
  assert.equal(s.session().resume, undefined);
  // refused before any reply streamed, so it never said "working"
  emitNow({ type: 'limit', resets: Date.now() + HOUR });
  emitNow({ type: 'state', state: 'idle' });
  await wait();
  assert.ok(s.session().resume, 'the chat waits for the limit, so the popup shows now');
  // and the next message you write is not answered with that old limit
  await s.ws.send(id, { text: 'hello again' });
  await wait();
  assert.equal(s.session().resume, undefined);
});

// what the page would announce: every state the list goes through, read the way the page reads it
function listener(ws) {
  let seen = null;
  return () => { const step = agentNews(seen, agentsOf(ws.view().sessions)); seen = step.seen; return step.news.map((n) => n.kind); };
}

for (const watched of [false, true]) test(`stopping at the limit is not announced as done; the reply after it is, once (${watched ? 'open on a device' : 'not open'})`, async (t) => {
  const { ws, hub, clock, session } = setup(t);
  const { id } = ws.createSession({ provider: 'claude', cwd: os.tmpdir() });
  const news = listener(ws);
  const { chat } = await ws.send(id, { text: 'hello' });
  await wait();
  if (watched) t.after(await hub.subscribe(chat, () => {}));
  news();
  await ws.send(id, { text: 'exhaust' });
  assert.deepEqual(news(), []);
  assert.equal(session().state, 'working');
  await wait();
  assert.deepEqual(news(), [], 'it only waits');
  assert.equal(session().state, 'limited');
  assert.equal(session().line, 'Waiting for the usage limit to reset');
  (await hub.subscribe(chat, () => {}))(); // opened and closed again: still waiting
  assert.equal(session().state, 'limited');
  clock.now = session().resume.at; await ws.tick();
  assert.deepEqual(news(), []);
  await wait();
  assert.deepEqual(news(), ['done']);
  assert.deepEqual(news(), []);
});

test('giving up on the limit is not announced as done either', async (t) => {
  const claude = fakeProvider('claude');
  const open = claude.open;
  claude.open = async (o) => { const s = await open(o); return { ...s, send: () => s.send('exhaust') }; };
  const { ws, clock, session } = await limited(t, { claude });
  const news = listener(ws);
  while (session().resume) { clock.now = session().resume.at; await ws.tick(); news(); await wait(60); assert.deepEqual(news(), []); }
  assert.equal(session().tries, 10);
});

test('a scheduled message still goes to a chat that stopped at the limit', async (t) => {
  const { ws, clock, chat, sent } = await limited(t);
  await ws.addSchedule({ chat, text: 'good morning', at: clock.now + 1000, repeat: 'once' });
  clock.now += 1000; await ws.tick(); await wait();
  assert.deepEqual(await sent(chat), ['exhaust', 'good morning']);
});
