import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { createHub } from '../hub.js';
import { opencodeProvider } from '../opencode.js';
import { modeFits, MODEL_RE } from '../check.js';

const sleep = (ms = 25) => new Promise((r) => setTimeout(r, ms));
const DENY = { action: 'shell', resource: 'git push *', effect: 'deny' };
// what OpenCode does with rules: the last match wins, and a pattern ending in " *" also matches the bare command
const wild = (pattern, value) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/ \*$/, '( .*)?').replace(/\*/g, '.*')}$`, 's').test(value);
const effect = (rules, action, resource) => rules.findLast((r) => wild(r.action, action) && wild(r.resource, resource))?.effect || 'ask';

// a stand-in for the OpenCode server and its manager, shaped like the real 2.6.6 answers
function server({ permissions = [DENY], agentRules = [], providers = {}, credentials = [] } = {}) {
  const listeners = new Set(), sessions = new Map(), calls = [], pending = { permission: [], form: [] };
  let n = 0;
  const emit = (type, data) => { for (const fn of [...listeners]) fn({ type, data }); };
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
      interrupt: async (a) => log('interrupt', a),
      active: async () => Object.fromEntries([...sessions.values()].filter((s) => s.running).map((s) => [s.id, { type: 'running' }])),
      switchModel: async (a) => log('switchModel', a),
      form: { list: async ({ sessionID }) => pending.form.filter((f) => f.sessionID === sessionID), reply: async (a) => log('form.reply', a), cancel: async (a) => log('form.cancel', a) },
    },
    experimental: { session: { instructions: { entry: { put: async (a) => log('instructions', a) } } } },
  };
  return {
    client: async () => client, installed: () => true, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    api: client, emit, sessions, calls, pending,
    of: (name) => calls.filter((c) => c[0] === name).map((c) => c[1]),
  };
}

// a hub with one chat that is in the middle of a reply
async function chat(t, { oc = server(), mode = 'ask', ...more } = {}) {
  const hub = createHub({ opencode: opencodeProvider(oc, { settle: 10 }) }, { uploads: '/up', cacheMs: 0 });
  t.after(() => hub.close());
  const id = await hub.create({ provider: 'opencode', cwd: os.tmpdir(), text: 'hi', mode, ...more });
  await sleep();
  const sid = id.slice('opencode:'.length), session = oc.sessions.get(sid);
  const view = async () => { let snap; (await hub.subscribe(id, (e) => { snap ||= e; }))(); return snap; };
  const start = (text = 'hi') => {
    session.messages.push({ id: `msg_u${session.messages.length}`, type: 'user', text });
    session.running = true;
    oc.emit('session.inbox.enqueued', { sessionID: sid, inboxID: session.messages.at(-1).id, item: { type: 'user', payload: { text } } });
    oc.emit('session.execution.started', { sessionID: sid });
  };
  const end = async (outcome = 'succeeded', error) => {
    session.messages.push({ id: `msg_i${session.messages.length}`, type: 'idle', outcome, ...(error ? { error } : {}) });
    session.running = false;
    oc.emit(`session.execution.${outcome}`, { sessionID: sid, ...(error ? { error } : {}) });
    await sleep();
  };
  const asked = async (request = { action: 'shell', resources: ['touch a'], save: ['touch *'] }, from = sid) => {
    oc.emit('permission.asked', { id: `per_${oc.calls.length}`, sessionID: from, ...request });
    await sleep();
    return (await view()).asks.at(-1);
  };
  return { oc, hub, id, sid, session, view, start, end, asked };
}

test('OpenCode may use Auto, and its model names keep their slashes and @', () => {
  assert.ok(modeFits('opencode', 'auto'));
  assert.ok(!modeFits('codex', 'auto'));
  assert.ok(MODEL_RE.test('acme/org/m2@x'));
});

// action, resource, then what each mode does with it: ask, edits, read, auto
const TABLE = [
  ['shell', 'touch a', 'ask', 'ask', 'ask', 'allow'],
  ['shell', 'git push origin main', 'deny', 'deny', 'deny', 'deny'],
  ['shell', 'git push', 'deny', 'deny', 'deny', 'deny'],
  ['edit', 'src/a.js', 'ask', 'allow', 'deny', 'allow'],
  ['read', 'src/a.js', 'allow', 'allow', 'allow', 'allow'],
  ['read', 'app/.env', 'ask', 'ask', 'ask', 'allow'],
  ['read', '.env.example', 'allow', 'allow', 'allow', 'allow'],
  ['external_directory', '/etc/*', 'ask', 'ask', 'ask', 'allow'],
  ['external_directory', '/up/*', 'allow', 'allow', 'allow', 'allow'],
  ['question', '*', 'allow', 'allow', 'allow', 'allow'],
  ['homebot_show_card', '*', 'allow', 'allow', 'allow', 'allow'],
  ['subagent', 'general', 'ask', 'ask', 'ask', 'allow'],
];
for (const [at, mode] of ['ask', 'edits', 'read', 'auto'].entries()) {
  test(`${mode} mode becomes session rules, with a configured git push deny still holding`, async (t) => {
    const c = await chat(t, { mode });
    for (const [action, resource, ...expected] of TABLE) assert.equal(effect(c.session.permissions, action, resource), expected[at], `${action} ${resource}`);
  });
}

test('configured rules come again after the mode: asks and allows, ~ paths, and denies from a markdown agent', async (t) => {
  const oc = server({
    permissions: [DENY, { action: 'shell', resource: 'ls *', effect: 'allow' }, { action: 'read', resource: '~/private/*', effect: 'deny' }],
    agentRules: [{ action: 'shell', resource: 'rm *', effect: 'deny' }],
  });
  const ask = await chat(t, { oc });
  assert.equal(effect(ask.session.permissions, 'shell', 'ls -a'), 'allow');
  assert.equal(effect(ask.session.permissions, 'read', `${os.homedir()}/private/x`), 'deny');
  assert.equal(effect(ask.session.permissions, 'shell', 'rm -rf x'), 'deny');
});

test('setMode changes the rules of a running chat', async (t) => {
  const c = await chat(t);
  c.hub.setMode(c.id, 'auto');
  await sleep();
  assert.equal(effect(c.session.permissions, 'shell', 'touch a'), 'allow');
  assert.equal(effect(c.session.permissions, 'shell', 'git push'), 'deny');
});

test('Allow answers once', async (t) => {
  const c = await chat(t);
  c.start();
  const ask = await c.asked();
  assert.equal(ask.title, 'Allow Bash?');
  assert.equal(ask.detail, 'touch a');
  c.hub.answer(c.id, ask.id, { decision: 'allow' });
  await sleep();
  assert.deepEqual(c.oc.of('reply').map((r) => r.decision), ['once']);
  assert.equal(effect(c.session.permissions, 'shell', 'touch b'), 'ask');
});

test('Always is kept for this chat only, and never beats a configured deny', async (t) => {
  const c = await chat(t, { oc: server({ permissions: [{ action: 'shell', resource: '*', effect: 'ask' }, DENY] }) });
  c.start();
  const ask = await c.asked({ action: 'shell', resources: ['git commit'], save: ['git *'] });
  c.hub.answer(c.id, ask.id, { decision: 'always' });
  await sleep();
  assert.deepEqual(c.oc.of('reply').map((r) => r.decision), ['once'], 'OpenCode’s own always would cover every chat of the project');
  assert.equal(effect(c.session.permissions, 'shell', 'git log'), 'allow');
  assert.equal(effect(c.session.permissions, 'shell', 'git push'), 'deny');
  assert.deepEqual(c.session.metadata.homebot.always, [{ action: 'shell', resource: 'git *', effect: 'allow' }]);
});

test('an edit allowed for always does not undo Read only', async (t) => {
  const c = await chat(t);
  c.start();
  const ask = await c.asked({ action: 'edit', resources: ['a.js'], save: ['*'] });
  c.hub.answer(c.id, ask.id, { decision: 'always' });
  await sleep();
  assert.equal(effect(c.session.permissions, 'edit', 'b.js'), 'allow');
  c.hub.setMode(c.id, 'read');
  await sleep();
  assert.equal(effect(c.session.permissions, 'edit', 'b.js'), 'deny');
});

test('No is a reject with a message, so the turn goes on', async (t) => {
  const c = await chat(t);
  c.start();
  const ask = await c.asked();
  c.hub.answer(c.id, ask.id, { decision: 'deny' });
  await sleep();
  assert.deepEqual(c.oc.of('reply'), [{ sessionID: c.sid, requestID: c.oc.of('reply')[0].requestID, decision: 'reject', message: 'The user said no.' }]);
});

test('Stop interrupts, sends no reply to what was waiting, and notes Stopped', async (t) => {
  const c = await chat(t);
  c.start();
  await c.asked();
  c.hub.stop(c.id);
  await sleep();
  assert.deepEqual(c.oc.of('interrupt'), [{ sessionID: c.sid }]);
  assert.deepEqual(c.oc.of('reply'), []);
  await c.end('interrupted');
  const snap = await c.view();
  assert.equal(snap.state, 'idle');
  assert.equal(snap.items.at(-1).text, 'Stopped');
});

test('live and stored messages read the same', async (t) => {
  const c = await chat(t);
  c.start();
  const on = (type, data) => c.oc.emit(`session.${type}`, { sessionID: c.sid, assistantMessageID: 'msg_a', ...data });
  on('step.started', {});
  on('reasoning.started', { ordinal: 0 });
  on('reasoning.ended', { ordinal: 0, text: 'Hm.' });
  on('tool.input.started', { id: 'call_1', name: 'edit' });
  on('tool.called', { id: 'call_1', input: { path: 'e.txt', oldString: 'old', newString: 'new' } });
  const patch = 'Index: e.txt\n===\n--- e.txt\n+++ e.txt\n@@ -1 +1 @@\n-old\n+new\n';
  on('tool.success', { id: 'call_1', content: [{ type: 'text', text: 'Edited' }], metadata: { files: [{ file: 'e.txt', patch }] } });
  on('text.started', { ordinal: 0 });
  on('text.delta', { ordinal: 0, delta: 'All ' });
  on('text.delta', { ordinal: 0, delta: 'done.' });
  assert.equal((await c.view()).items.at(-1).text, 'All done.');
  on('text.ended', { ordinal: 0, text: 'All done.' });
  c.session.messages.push({ id: 'msg_a', type: 'assistant', content: [{ type: 'reasoning', text: 'Hm.' },
    { type: 'tool', id: 'call_1', name: 'edit', state: { status: 'completed', input: { path: 'e.txt', oldString: 'old', newString: 'new' }, content: [{ type: 'text', text: 'Edited' }], metadata: { files: [{ file: 'e.txt', patch }] } } },
    { type: 'text', text: 'All done.' }] });
  const live = (await c.view()).items;
  await c.end();
  const stored = await opencodeProvider(c.oc).history(c.sid);
  assert.deepEqual((await c.view()).items, stored);
  assert.deepEqual(live, stored);
  assert.deepEqual(stored.map((i) => i.kind), ['user', 'thinking', 'tool', 'assistant']);
  assert.deepEqual([stored[2].name, stored[2].files, stored[2].diff, stored[2].status], ['Edit', [`${os.tmpdir()}/e.txt`], '@@ -1 +1 @@\n-old\n+new', 'ok']);
});

test('a lost event stream is made up for from the stored messages', async (t) => {
  const c = await chat(t);
  c.start();
  // all of this happens while nobody listens
  c.session.messages.push({ id: 'msg_a', type: 'assistant', content: [{ type: 'text', text: 'Missed but found.' }] }, { id: 'msg_i', type: 'idle', outcome: 'succeeded' });
  c.session.running = false;
  c.oc.emit('homebot.reconnected');
  await sleep();
  const snap = await c.view();
  assert.equal(snap.state, 'idle');
  assert.equal(snap.items.at(-1).text, 'Missed but found.');
});

test('a server that died in the middle of a reply says so', async (t) => {
  const c = await chat(t);
  c.start();
  c.session.running = false;
  c.oc.emit('homebot.reconnected');
  await sleep();
  const snap = await c.view();
  assert.equal(snap.state, 'idle');
  assert.match(snap.items.at(-1).text, /stopped before the reply finished/);
});

test('reopening after a restart shows the history and carries on, with the chat’s Always kept', async (t) => {
  const first = await chat(t);
  first.start();
  const ask = await first.asked();
  first.hub.answer(first.id, ask.id, { decision: 'always' });
  await sleep();
  await first.end();
  first.hub.close();
  const hub = createHub({ opencode: opencodeProvider(first.oc) }, { cacheMs: 0 });
  t.after(() => hub.close());
  first.oc.calls.length = 0;
  assert.equal((await hub.list()).chats[0].id, first.id);
  await hub.send(first.id, 'again', 'ask');
  await sleep();
  assert.equal(first.oc.of('create').length, 0);
  assert.equal(first.oc.of('prompt')[0].sessionID, first.sid);
  assert.equal(effect(first.session.permissions, 'shell', 'touch b'), 'allow');
  let snap; (await hub.subscribe(first.id, (e) => { snap ||= e; }))();
  assert.equal(snap.items[0].text, 'hi');
});

test('a failed turn shows the provider’s message without the keys, and the hub is told', async (t) => {
  const oc = server({ providers: { acme: { settings: { apiKey: 'CONFIGSECRET99' } } }, credentials: [{ value: { type: 'key', key: 'STOREDSECRET42' } }] });
  const c = await chat(t, { oc });
  const ends = [];
  c.hub.onEnd((key, limit, failed) => ends.push([limit || null, failed]));
  c.start();
  await c.end('failed', { type: 'provider.auth', message: 'Incorrect API key: CONFIGSECRET99 / STOREDSECRET42 / sk-proj-abcdef1234567890', status: 401 });
  const clean = 'Incorrect API key: [key] / [key] / [key]';
  const snap = await c.view();
  assert.equal(snap.items.at(-1).text, clean);
  assert.deepEqual(ends, [[null, clean]]);
  assert.doesNotMatch(JSON.stringify([snap, await opencodeProvider(oc).history(c.sid)]), /SECRET|sk-proj/);
});

test('a prompt OpenCode refuses is a failed turn too', async (t) => {
  const oc = server();
  oc.api.session.prompt = async () => { throw new Error('No model with sk-abcdefgh12345678'); };
  const c = await chat(t, { oc });
  const snap = await c.view();
  assert.equal(snap.state, 'idle');
  assert.equal(snap.items.at(-1).text, 'No model with [key]');
});

test('a question is asked and its answer sent back', async (t) => {
  const c = await chat(t);
  c.start();
  c.oc.emit('form.created', { form: { id: 'frm_1', sessionID: c.sid, title: 'Questions', fields: [{ key: 'q0', title: 'Colour', description: 'Red or blue?', type: 'string', options: [{ value: 'r', label: 'Red' }, { value: 'b', label: 'Blue' }] }] } });
  await sleep();
  const [ask] = (await c.view()).asks;
  assert.deepEqual([ask.questions[0].question, ask.questions[0].options.map((o) => o.label)], ['Red or blue?', ['Red', 'Blue']]);
  c.hub.answer(c.id, ask.id, { decision: 'allow', answers: { q0: ['Blue'] } });
  await sleep();
  assert.deepEqual(c.oc.of('form.reply'), [{ sessionID: c.sid, formID: 'frm_1', answer: { q0: 'b' } }]);
});

test('a subagent asks in its parent’s chat, keeps the denies, and holds the reply open', async (t) => {
  const c = await chat(t);
  c.start();
  c.oc.sessions.set('ses_child', { id: 'ses_child', parentID: c.sid, agent: 'general', permissions: c.session.permissions, location: c.session.location, messages: [], running: true });
  c.oc.emit('session.created', { sessionID: 'ses_child', parentID: c.sid, agent: 'general' });
  c.oc.emit('session.execution.started', { sessionID: 'ses_child' });
  await c.end();
  assert.equal((await c.view()).state, 'working');
  const ask = await c.asked(undefined, 'ses_child');
  c.hub.answer(c.id, ask.id, { decision: 'allow' });
  await sleep();
  assert.equal(c.oc.of('reply')[0].sessionID, 'ses_child');
  assert.equal(effect(c.oc.sessions.get('ses_child').permissions, 'shell', 'git push'), 'deny');
  c.oc.sessions.get('ses_child').running = false;
  c.oc.emit('session.execution.succeeded', { sessionID: 'ses_child' });
  await sleep(50);
  assert.equal((await c.view()).state, 'idle');
  assert.deepEqual((await c.hub.list()).chats.map((x) => x.id), [c.id], 'subagent sessions are not chats');
});

test('model, effort, images and a step’s instructions reach OpenCode', async (t) => {
  const c = await chat(t, { model: 'acme/org/m2@x', effort: 'high', setup: { system: 'Answer in French.' } });
  assert.deepEqual(c.oc.of('create')[0].model, { providerID: 'acme', id: 'org/m2@x', variant: 'high' });
  assert.equal(c.oc.of('instructions')[0].value, 'Answer in French.');
  await c.end();
  await c.hub.send(c.id, 'look', 'ask', [import.meta.filename, '/nowhere/x.png']);
  await sleep();
  assert.equal(c.oc.of('prompt').at(-1).files, undefined, 'only pictures that exist go along');
});

test('the catalog names models as provider/model', async () => {
  const got = await opencodeProvider(server()).catalog(os.tmpdir());
  assert.deepEqual(got.models.map((m) => [m.value, m.label]), [['', 'M Two (default)'], ['acme/org/m2@x', 'M Two']]);
  assert.deepEqual(got.models[1].efforts, ['high']);
});

test('without OpenCode installed there are no chats, no error, and nothing is started', async () => {
  const provider = opencodeProvider({ installed: () => false, client: async () => { throw new Error('started'); }, subscribe: () => () => {} });
  assert.deepEqual([await provider.list(), await provider.all(), await provider.version('ses_1')], [[], [], '']);
});

test('a deleted session has no version', async () => {
  assert.equal(await opencodeProvider(server()).version('ses_gone'), null);
});

test('the catalog groups models under their provider’s name', async () => {
  const oc = server();
  const client = await oc.client();
  client.provider = { list: async () => ({ data: [{ id: 'acme', name: 'Acme AI' }] }) };
  const got = await opencodeProvider(oc).catalog(os.tmpdir());
  assert.deepEqual(got.models.map((m) => m.group), [undefined, 'Acme AI']);
});
