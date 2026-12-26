// Each agent reports what a turn used: recorded examples of what Claude, Codex and OpenCode send.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import { claudeProvider } from '../claude.js';
import { codexProvider, rpc } from '../codex.js';
import { createHub } from '../hub.js';
import { opencodeProvider } from '../opencode.js';

const sleep = (ms = 20) => new Promise((ok) => setTimeout(ok, ms));
const DENY = { action: 'shell', resource: 'rm *', effect: 'deny' };
// a stand-in for the OpenCode server and its manager, shaped like the real 2.6.6 answers
function server({ permissions = [DENY], agentRules = [], providers = {}, credentials = [] } = {}) {
  const listeners = new Set(), sessions = new Map(), calls = [], pending = { permission: [], form: [] };
  let n = 0;
  const emit = (type, data, more) => { for (const fn of [...listeners]) fn({ type, data, ...more }); };
  const missing = () => Object.assign(new Error('Session not found'), { _tag: 'SessionNotFoundError' });
  const get = (id) => { const s = sessions.get(id); if (!s) throw missing(); return s; };
  const log = (name, args) => calls.push([name, structuredClone(args)]);
  const client = {
    plugin: { list: async () => ({ data: [{ id: 'opencode.config.policy' }] }) },
    config: { get: async () => [{ type: 'document', info: { permissions, providers } }, { type: 'directory', path: '/x' }] },
    agent: { list: async () => ({ data: [{ id: 'build', permissions: [{ action: '*', resource: '*', effect: 'allow' }, ...permissions, ...agentRules] }] }) },
    credential: { list: async () => credentials },
    model: {
      list: async () => ({ data: [{ providerID: 'acme', id: 'org/m2@x', name: 'M Two', enabled: true, variants: [{ id: 'high' }] }] }),
      default: async () => ({ data: { providerID: 'acme', id: 'org/m2@x', name: 'M Two', variants: [] } }),
    },
    permission: { list: async ({ sessionID }) => pending.permission.filter((p) => p.sessionID === sessionID), reply: async (a) => log('reply', a) },
    message: {
      async list({ sessionID, order = 'asc', limit = 50, cursor }) {
        const all = order === 'desc' || cursor?.startsWith('d') ? [...get(sessionID).messages].reverse() : get(sessionID).messages;
        const at = cursor ? Number(cursor.slice(1)) : 0;
        return { data: structuredClone(all.slice(at, at + Math.min(limit, 2))), cursor: at + Math.min(limit, 2) < all.length ? { next: `${order[0]}${at + Math.min(limit, 2)}` } : {} };
      },
    },
    session: {
      async create(a) { log('create', a); const s = { id: `ses_${++n}`, location: a.location, permissions: a.permissions, time: { created: n, updated: n }, tokens: { output: 0 }, messages: [] }; sessions.set(s.id, s); return s; },
      get: async ({ sessionID }) => get(sessionID),
      async list(a) { log('list', a); const data = [...sessions.values()].filter((s) => (a.parentID === null ? !s.parentID : a.parentID ? s.parentID === a.parentID : true)); return { data: a.cursor ? [] : data, cursor: {} }; },
      async update({ sessionID, ...more }) { log('update', { sessionID, ...more }); Object.assign(get(sessionID), more); },
      prompt: async (a) => log('prompt', a),
      command: async (a) => log('command', a),
      compact: async (a) => log('compact', a),
      async fork(a) { log('fork', a); const from = get(a.sessionID); const s = { ...structuredClone(from), id: `ses_${++n}`, running: false }; sessions.set(s.id, s); return s; },
      interrupt: async (a) => log('interrupt', a),
      active: async () => Object.fromEntries([...sessions.values()].filter((s) => s.running).map((s) => [s.id, { type: 'running' }])),
      switchModel: async (a) => log('switchModel', a),
      form: { list: async ({ sessionID }) => pending.form.filter((f) => f.sessionID === sessionID), reply: async (a, o) => log('form.reply', o ? { ...a, ...o } : a), cancel: async (a) => log('form.cancel', a) },
    },
    experimental: {
      session: { instructions: { entry: { put: async (a) => log('instructions', a) } },
        contextUsage: async () => ({ window: { measured: 5000, limit: 100000 }, buckets: [{ id: 'chat', tokens: 1200 }, { id: 'cm_catalog', tokens: 10 }] }) },
      mcp: { connect: async (a) => log('mcp.connect', a.server), disconnect: async (a) => log('mcp.disconnect', a.server) },
    },
    command: { list: async () => ({ data: [{ name: 'greet', description: 'Say hello' }] }) },
    skill: { list: async () => ({ data: [{ id: 'shout', name: 'shout', description: 'Loud', path: '/s/SKILL.md' }, { id: 'browser', name: 'Browser', path: 'skill://browser/SKILL.md' }] }) },
    mcp: { list: async () => ({ data: [{ name: 'a', status: { status: 'connected' } }, { name: 'b', status: { status: 'failed', error: 'no such program' } }] }) },
    form: { list: async () => ({ data: [] }) },
  };
  return {
    client: async () => client, installed: () => true, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    api: client, emit, sessions, calls, pending,
    of: (name) => calls.filter((c) => c[0] === name).map((c) => c[1]),
  };
}


const usageOf = (events) => events.filter((e) => e.type === 'usage');

// ---- Claude ----

const sdk = () => {
  const out = [], waiting = [];
  let over = false;
  const give = (m) => { out.push(m); waiting.shift()?.(); };
  const query = () => ({
    async *[Symbol.asyncIterator]() { for (;;) { while (out.length) yield out.shift(); if (over) return; await new Promise((r) => waiting.push(r)); } },
    close() { over = true; waiting.shift()?.(); }, interrupt: async () => {},
  });
  return { query, give, end() { over = true; waiting.shift()?.(); } };
};
const MODEL = 'claude-sonnet-5-6';
const total = (i, o) => ({ inputTokens: i, outputTokens: o, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 1 });
const reply = (id, i, o, parent = null) => ({ type: 'assistant', uuid: `u-${id}`, parent_tool_use_id: parent, message: { id, model: MODEL, usage: { input_tokens: i, output_tokens: o }, content: [] } });
const result = (uuid, modelUsage) => ({ type: 'result', subtype: 'success', uuid, usage: { input_tokens: 1, output_tokens: 2 }, modelUsage });

async function claude(t, id) {
  const fake = sdk(), events = [];
  const session = await claudeProvider(fake, { home: os.tmpdir() }).open({ id, cwd: os.tmpdir(), mode: 'ask', emit: (e) => events.push(e), ask: async () => ({}) });
  t.after(() => session.close());
  return { ...fake, session, events };
}

test('Claude reports each result with the running totals, subagents and all', async (t) => {
  const c = await claude(t);
  c.give({ type: 'system', subtype: 'init', session_id: 's1' });
  c.give(reply('m1', 10, 1));
  c.give(reply('m2', 3, 1, 'toolu_1')); // a subagent's
  c.give(result('r1', { [MODEL]: total(13, 9) }));
  c.give(result('r2', { [MODEL]: total(20, 12) }));
  await sleep();
  const [one, two] = usageOf(c.events);
  assert.deepEqual([one.session, one.claude.id, one.claude.first, one.claude.resumed, one.claude.cumulative[MODEL].input], ['s1', 'r1', true, false, 13]);
  assert.equal(one.claude.seen[MODEL].input, 13);
  assert.deepEqual([two.claude.first, two.claude.cumulative[MODEL].input, two.claude.seen], [false, 20, {}]);
});

test('Claude: a resumed chat says so, and a turn cut off before its result reports what was seen, once', async (t) => {
  const c = await claude(t, 's9');
  c.give(reply('m1', 10, 4));
  c.give(reply('m1', 10, 6)); // the same reply again, further on
  await sleep();
  c.session.close();
  await sleep();
  const [cut, more] = usageOf(c.events);
  assert.equal(more, undefined);
  assert.deepEqual([cut.session, cut.claude.resumed, cut.claude.cumulative, cut.claude.seen[MODEL].output], ['s9', true, {}, 6]);
});

// ---- Codex ----

async function codex(t) {
  const events = [], calls = [];
  const threads = new Map();
  const server = { threads, call: async (method, params) => { calls.push([method, params]); return { thread: { id: 'th' }, model: 'gpt-6-sol' }; } };
  const session = await codexProvider(server).open({ cwd: '/', mode: 'ask', emit: (e) => events.push(e), ask: async () => ({}) });
  const thread = threads.get('th');
  const used = (totalTokens, input, output, cached = 0, threadId = 'th') => thread.event('thread/tokenUsage/updated', { threadId, tokenUsage: {
    total: { totalTokens }, last: { totalTokens: input + output, inputTokens: input, cachedInputTokens: cached, cacheWriteInputTokens: 0, outputTokens: output, reasoningOutputTokens: 1 }, modelContextWindow: 1000 } });
  return { session, thread, used, events, calls };
}

test('Codex: the requests of one turn and of its subagents make one row, cached input apart', async (t) => {
  const c = await codex(t);
  c.used(500, 400, 100); // said again on resume, before any turn: history, not this turn
  c.thread.event('turn/started', { turn: { id: 'T1' } });
  c.used(500, 400, 100);
  c.used(620, 100, 20, 60);
  c.used(620, 100, 20, 60); // repeated
  c.used(50, 40, 10, 0, 'child');
  c.thread.event('turn/completed', { turn: { id: 'T1', status: 'interrupted' } });
  assert.deepEqual(usageOf(c.events).map((e) => e.rows.map((r) => [r.model, r.input, r.output, r.cacheRead, r.reasoning])), [[['gpt-6-sol', 80, 30, 60, 2]]]);
});

test('Codex: a turn cut off by closing still counts', async (t) => {
  const c = await codex(t);
  c.thread.event('turn/started', { turn: { id: 'T1' } });
  c.used(100, 90, 10);
  c.session.close();
  assert.equal(usageOf(c.events)[0].rows[0].input, 90);
  c.session.close();
  assert.equal(usageOf(c.events).length, 1);
});

// ---- OpenCode ----

test('OpenCode: each model step of the chat and its subagents is one row, also of a stopped turn; a fork brings none', async (t) => {
  const oc = server(), events = [];
  const session = await opencodeProvider(oc, { settle: 10 }).open({ cwd: os.tmpdir(), mode: 'ask', emit: (e) => events.push(e), ask: async () => ({}) });
  t.after(() => session.close());
  const sid = [...oc.sessions.keys()][0];
  const tokens = { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 4 } };
  oc.sessions.get(sid).messages.push({ id: 'old', type: 'assistant', content: [], model: { providerID: 'acme', id: 'm' }, tokens, time: { created: 1 } });
  oc.emit('session.execution.started', { sessionID: sid });
  oc.emit('session.step.started', { sessionID: sid, assistantMessageID: 'a1', model: { providerID: 'anthropic', id: MODEL } });
  oc.emit('session.step.ended', { sessionID: sid, assistantMessageID: 'a1', tokens, cost: 0.25 });
  oc.emit('session.created', { sessionID: 'kid', parentID: sid, agent: '' });
  oc.sessions.set('kid', { id: 'kid', messages: [] });
  oc.emit('session.step.started', { sessionID: 'kid', assistantMessageID: 'k1', model: { providerID: 'acme', id: 'org/m2@x' } });
  oc.emit('session.step.failed', { sessionID: 'kid', assistantMessageID: 'k1', tokens, cost: 0 });
  oc.emit('session.execution.interrupted', { sessionID: sid });
  await sleep();
  const rows = usageOf(events).flatMap((e) => e.rows);
  assert.deepEqual(rows.map((r) => [r.model, r.source, r.input, r.output, r.reasoning, r.cacheRead, r.cacheWrite, r.cost]), [
    [`anthropic/${MODEL}`, 'opencode:a1', 10, 7, 2, 3, 4, 0.25], ['acme/org/m2@x', 'opencode:k1', 10, 7, 2, 3, 4, 0]]);
});

test('usage reaches the listener even from a process that was dropped, with the account that paid', async (t) => {
  let emit;
  const hub = createHub({ claude: { list: async () => [], open: async (o) => { emit = o.emit; o.emit({ type: 'id', id: 'x' }); return { send() {}, close() { o.emit({ type: 'usage', rows: [{ model: MODEL }] }); } }; } } });
  const got = [];
  hub.onUsage((chat, e) => got.push([chat.key, chat.provider, chat.paid?.kind, e.rows[0].model]));
  await hub.create({ provider: 'claude', cwd: '/', text: 'hi' });
  emit({ type: 'account', label: 'The team’s API key', kind: 'team-key', proxied: ['anthropic'] });
  hub.release('claude:x');
  assert.deepEqual(got, [['claude:x', 'claude', 'team-key', MODEL]]);
});

test('Codex: a subagent’s use reaches the chat that started it, and nothing else of it does', async (t) => {
  const stdin = new PassThrough(), stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin, stdout, kill() {} });
  readline.createInterface({ input: stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id) stdout.write(`${JSON.stringify({ id: m.id, result: {} })}\n`); });
  const server = rpc(async () => child), got = [];
  t.after(() => server.close());
  await server.start();
  server.threads.set('th', { event: (method, p) => got.push([method, p.threadId]), closed() {} });
  for (const m of [{ method: 'thread/started', params: { thread: { id: 'kid', parentThreadId: 'th' } } },
    { method: 'turn/completed', params: { threadId: 'kid' } }, { method: 'thread/tokenUsage/updated', params: { threadId: 'kid' } }]) stdout.write(`${JSON.stringify(m)}\n`);
  await sleep();
  assert.deepEqual(got, [['thread/tokenUsage/updated', 'kid']]);
});
