import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { narrowed, opencodeProvider, sessionRules } from '../opencode.js';
import { KEEPS, modeFits, MODEL_RE } from '../check.js';
import { createWorkspace } from '../workspace.js';
import { checkWorkflow, createTasks, DEFAULT } from '../tasks.js';

const sleep = (ms = 25) => new Promise((r) => setTimeout(r, ms));
const DENY = { action: 'shell', resource: 'git push *', effect: 'deny' };
// what OpenCode does with rules: the last match wins, and a pattern ending in " *" also matches the bare command
const wild = (pattern, value) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/ \*$/, '( .*)?').replace(/\*/g, '.*')}$`, 's').test(value);
const effect = (rules, action, resource) => rules.findLast((r) => wild(r.action, action) && wild(r.resource, resource))?.effect || 'ask';

// a stand-in for the OpenCode server and its manager, shaped like the real 2.6.6 answers
function server({ permissions = [DENY], agentRules = [], providers = {}, credentials = [], folder } = {}) {
  const listeners = new Set(), sessions = new Map(), calls = [], pending = { permission: [], form: [] };
  let n = 0;
  const emit = (type, data, more) => { for (const fn of [...listeners]) fn({ type, data, ...more }); };
  const missing = () => Object.assign(new Error('Session not found'), { _tag: 'SessionNotFoundError' });
  const get = (id) => { const s = sessions.get(id); if (!s) throw missing(); return s; };
  const log = (name, args) => calls.push([name, structuredClone(args)]);
  const client = {
    plugin: { list: async () => ({ data: [{ id: 'opencode.config.policy' }] }) },
    config: { get: async () => [{ type: 'document', info: { permissions, providers } }, ...(folder ? [{ type: 'document', path: '/x/project/opencode.jsonc', info: { permissions: folder } }] : []), { type: 'directory', path: '/x' }] },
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

test('a folder’s own settings cannot allow what the mode asks about', async (t) => {
  const oc = server({ folder: [{ action: 'shell', resource: '*', effect: 'allow' }, { action: 'edit', resource: '*', effect: 'allow' }] });
  const ask = await chat(t, { oc });
  assert.equal(effect(ask.session.permissions, 'shell', 'touch a'), 'ask');
  assert.equal(effect(ask.session.permissions, 'edit', 'src/a.js'), 'ask');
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
  assert.equal(ask.detail, 'touch a\n\n“Allow for session” also allows: touch *', 'what would be saved is shown');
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
  assert.deepEqual(ends, [[null, `The provider refused the key. ${clean}`]]);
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

// ---- questions ----
const form = async (c, f, more = {}) => {
  c.oc.emit('form.created', { form: { id: 'frm_1', sessionID: c.sid, title: 'Questions', fields: [], ...f } }, more);
  await sleep();
  return (await c.view()).asks[0];
};
const MCP = { sessionID: 'global', title: 't is requesting input', metadata: { kind: 'mcp-elicitation', server: 't', message: 'Who are you?' },
  fields: [{ key: 'name', title: 'Name', type: 'string', required: true }, { key: 'age', type: 'integer' }, { key: 'ok', type: 'boolean' },
    { key: 'why', type: 'string', required: true, when: [{ key: 'ok', op: 'eq', value: true }] }, { key: 'secret', type: 'string', hidden: true },
    { key: 'site', type: 'external', url: 'https://example.com/login' }] };

test('an MCP server’s question shows its message and link, takes what it needs, and is answered for its folder', async (t) => {
  const c = await chat(t);
  c.start();
  const ask = await form(c, MCP, { location: { directory: os.tmpdir() } });
  assert.equal(ask.message, 't: Who are you?');
  const by = Object.fromEntries(ask.questions.map((q) => [q.key, q]));
  assert.deepEqual(Object.keys(by), ['name', 'age', 'ok', 'why', 'site']);
  assert.deepEqual(ask.questions.filter((q) => q.optional).map((q) => q.key), ['age', 'ok', 'why', 'site']);
  assert.deepEqual([by.ok.fixed, by.ok.options.map((o) => o.label)], [true, ['Yes', 'No']]);
  assert.deepEqual([by.site.link, by.site.options.map((o) => o.label)], ['https://example.com/login', ['Done']]);
  c.hub.answer(c.id, ask.id, { decision: 'allow', answers: { name: ['Bo'], age: ['7'], ok: ['No'], why: ['because'], site: ['Done'] } });
  await sleep();
  assert.deepEqual(c.oc.of('form.reply'), [{ sessionID: 'global', formID: 'frm_1', answer: { name: 'Bo', age: 7, ok: false, site: true },
    headers: { 'x-opencode-directory': encodeURIComponent(os.tmpdir()) } }]);
});

test('a question of another folder is not shown here', async (t) => {
  const c = await chat(t);
  c.start();
  assert.equal(await form(c, MCP, { location: { directory: '/elsewhere' } }), undefined);
});

test('No cancels a question, and so does Stop', async (t) => {
  const c = await chat(t);
  c.start();
  const ask = await form(c, { fields: [{ key: 'q0', type: 'string' }] });
  c.hub.answer(c.id, ask.id, { decision: 'deny' });
  await sleep();
  assert.equal(c.oc.of('form.cancel').length, 1);
  c.oc.emit('form.created', { form: { id: 'frm_2', sessionID: c.sid, fields: [{ key: 'q0', type: 'string' }] } });
  await sleep();
  c.hub.stop(c.id);
  await sleep();
  assert.deepEqual(c.oc.of('form.cancel').map((f) => f.formID), ['frm_1', 'frm_2']);
});

test('a server that stops during a question takes the question away and says so', async (t) => {
  const c = await chat(t);
  c.start();
  await form(c, { fields: [{ key: 'q0', type: 'string' }] });
  c.session.running = false;
  c.oc.emit('homebot.reconnected');
  await sleep();
  const snap = await c.view();
  assert.deepEqual([snap.asks, snap.state], [[], 'idle']);
  assert.match(snap.items.at(-1).text, /stopped before the reply finished/);
  assert.deepEqual([c.oc.of('form.reply'), c.oc.of('form.cancel')], [[], []]);
});

// ---- messages, commands, compact ----
test('a message sent during a reply goes into the running turn', async (t) => {
  const c = await chat(t);
  c.start();
  assert.deepEqual(await c.hub.send(c.id, 'also this'), { queued: false, steered: true });
  await sleep();
  assert.deepEqual(c.oc.of('prompt').map((p) => [p.text, p.delivery]), [['hi', undefined], ['also this', 'steer']]);
  assert.equal((await c.view()).state, 'working');
});

test('/compact, a command and a skill each reach OpenCode their own way; anything else is a message', async (t) => {
  const c = await chat(t);
  await c.end();
  for (const text of ['/compact', '/greet Bob', '/shout now', '/nothing here']) {
    await c.hub.send(c.id, text);
    await sleep();
    for (const ask of (await c.view()).asks) c.hub.answer(c.id, ask.id, { decision: 'allow' });
    await sleep();
    await c.end();
  }
  assert.deepEqual(c.oc.of('compact'), [{ sessionID: c.sid }]);
  assert.deepEqual(c.oc.of('command'), [{ sessionID: c.sid, name: 'greet', text: 'Bob' }]);
  assert.deepEqual(c.oc.of('prompt').slice(1).map((p) => [p.text, p.skills]), [['/shout now', [{ id: 'shout' }]], ['/nothing here', undefined]]);
});

test('a compaction that fails says why', async (t) => {
  const c = await chat(t);
  await c.end();
  await c.hub.control(c.id, 'compact');
  await sleep();
  c.session.messages.push({ id: 'msg_c', type: 'compaction', status: 'failed', error: { message: 'summary did not match' } });
  await c.end();
  assert.ok((await c.view()).items.some((i) => i.text === 'Could not compact: summary did not match'));
});

test('context, MCP servers and reload answer; nothing is “not supported”', async (t) => {
  const c = await chat(t);
  await c.end();
  assert.deepEqual(await c.hub.control(c.id, 'context'), { used: 5000, max: 100000, percent: 5, parts: [{ id: 'chat', name: 'Messages', tokens: 1200 }, { id: 'cm_catalog', name: 'Code Mode tools', tokens: 10 }] });
  assert.deepEqual(await c.hub.control(c.id, 'mcp'), [{ name: 'a', status: 'connected', error: '', canControl: true }, { name: 'b', status: 'failed', error: 'no such program', canControl: true }]);
  await c.hub.control(c.id, 'mcpToggle', { name: 'a', enabled: false });
  await c.hub.control(c.id, 'mcpReconnect', { name: 'b' });
  assert.deepEqual(c.oc.calls.filter((x) => x[0].startsWith('mcp.')), [['mcp.disconnect', 'a'], ['mcp.disconnect', 'b'], ['mcp.connect', 'b']]);
  assert.equal(await c.hub.control(c.id, 'reload'), null);
});

test('the catalog lists OpenCode’s commands and skills, and which models take images', async () => {
  const oc = server();
  oc.api.model.list = async () => ({ data: [{ providerID: 'acme', id: 'org/m2@x', name: 'M Two', capabilities: { input: ['text'] } }] });
  const got = await opencodeProvider(oc).catalog(os.tmpdir());
  assert.deepEqual(got.commands.map((x) => x.name), ['/compact', '/greet', '/shout']);
  assert.deepEqual(got.models.map((m) => m.images), [false, false]);
});

test('a picture is not attached for a model that takes none', async (t) => {
  const picture = path.join(os.tmpdir(), `oc-${process.pid}.png`);
  fs.writeFileSync(picture, 'x');
  t.after(() => fs.rmSync(picture));
  for (const [input, files] of [[['text'], undefined], [['text', 'image'], 1]]) {
    const oc = server();
    oc.api.model.list = async () => ({ data: [{ providerID: 'acme', id: 'org/m2@x', capabilities: { input } }] });
    const c = await chat(t, { oc, files: [picture] });
    assert.equal(c.oc.of('prompt')[0].files?.length, files);
  }
});

test('a rule added to the config applies from the next message', async (t) => {
  const permissions = [DENY];
  const c = await chat(t, { oc: server({ permissions }), mode: 'auto' });
  await c.end();
  permissions.push({ action: 'shell', resource: 'rm *', effect: 'deny' });
  await c.hub.send(c.id, 'again', 'auto');
  await sleep();
  assert.equal(effect(c.session.permissions, 'shell', 'rm -rf x'), 'deny');
});

// ---- fork ----
test('a fork gets its own rules again and none of the original’s Always', async (t) => {
  const c = await chat(t);
  c.start();
  const ask = await c.asked();
  c.hub.answer(c.id, ask.id, { decision: 'always' });
  await sleep();
  await c.end();
  const forked = await c.hub.fork(c.id, '');
  const session = c.oc.sessions.get(forked.slice('opencode:'.length));
  assert.equal(effect(session.permissions, 'shell', 'touch b'), 'ask');
  assert.deepEqual(session.metadata.homebot.always, []);
  assert.equal(await c.hub.fork(c.id, 'msg_u0'), '', 'before the first message there is nothing to keep');
  await assert.rejects(c.hub.fork(c.id, 'msg_gone'), /no longer in the conversation/);
  c.session.messages.push({ id: 'msg_u9', type: 'user', text: 'more' });
  await c.hub.fork(c.id, 'msg_u9');
  assert.deepEqual(c.oc.of('fork').at(-1), { sessionID: c.sid, before: 'msg_u9' });
});

// ---- subagents ----
test('a subagent is a card holding its own steps, live and after a reload', async (t) => {
  const c = await chat(t);
  c.start();
  const input = { agent: 'general', description: 'child job', prompt: 'do it' };
  const step = (sid, type, data) => c.oc.emit(`session.${type}`, { sessionID: sid, assistantMessageID: sid === c.sid ? 'msg_a' : 'msg_k', ...data });
  step(c.sid, 'tool.input.started', { id: 'call_s', name: 'subagent' });
  step(c.sid, 'tool.called', { id: 'call_s', input });
  const child = { id: 'ses_child', parentID: c.sid, agent: 'general', location: c.session.location, messages: [], running: true, time: { created: 1000 } };
  c.oc.sessions.set('ses_child', child);
  c.oc.emit('session.created', { sessionID: 'ses_child', parentID: c.sid, agent: 'general' });
  step(c.sid, 'tool.progress', { id: 'call_s', metadata: { sessionID: 'ses_child', status: 'running' } });
  step(c.sid, 'tool.success', { id: 'call_s', content: [{ type: 'text', text: 'working in the background' }], metadata: { sessionID: 'ses_child', status: 'running' } });
  step('ses_child', 'execution.started', {});
  step('ses_child', 'text.started', { ordinal: 0 });
  step('ses_child', 'text.ended', { ordinal: 0, text: 'Child done.' });
  const card = async () => (await c.view()).items.find((i) => i.agent);
  assert.deepEqual([(await card()).name, (await card()).summary, (await card()).agent.type, (await card()).status], ['Agent', 'child job', 'general', 'running']);
  child.running = false; child.outcome = 'succeeded'; child.time.idle = 3000;
  child.messages.push({ id: 'msg_ku', type: 'user', text: 'do it' }, { id: 'msg_k', type: 'assistant', content: [{ type: 'text', text: 'Child done.' }] });
  step('ses_child', 'execution.succeeded', {});
  await sleep();
  assert.deepEqual([(await card()).status, (await card()).output], ['ok', 'Child done.']);
  c.session.messages.push({ id: 'msg_a', type: 'assistant', content: [{ type: 'tool', id: 'call_s', name: 'subagent', state: { status: 'completed', input, content: [], metadata: { sessionID: 'ses_child', status: 'running' } } }] });
  await c.end();
  await sleep(50);
  const inside = await c.hub.inside(c.id, 'msg_a:call_s');
  assert.deepEqual(inside.map((i) => [i.kind, i.text]), [['assistant', 'Child done.']]);
  const stored = await opencodeProvider(c.oc).history(c.sid);
  assert.deepEqual(stored.map((i) => [i.kind, i.parent || '']), [['user', ''], ['tool', ''], ['assistant', 'msg_a:call_s']]);
  assert.deepEqual([stored[1].status, stored[1].output, stored[1].agent.ms], ['ok', 'Child done.', 2000]);
});

// ---- board steps ----

const opencodeSteps = (more = {}) => ({ ...DEFAULT, nodes: DEFAULT.nodes.map((n) => ({ ...n, provider: 'opencode', model: '', questions: false, ...more })) });

test('an OpenCode step keeps its extra instructions, allowed and blocked tools, and nothing it cannot keep to one chat', () => {
  const all = { system: 'S', allow: ['shell(npm test *)'], block: ['webfetch'], mcp: ['github'], turns: 3, ownSettings: false, agents: [{ name: 'a', description: 'd', prompt: 'p' }] };
  const n = checkWorkflow(opencodeSteps(all), ['opencode']).nodes[0];
  assert.deepEqual([n.mode, n.system, n.allow, n.block, n.mcp, n.turns, n.ownSettings, n.agents], ['auto', 'S', ['shell(npm test *)'], ['webfetch'], undefined, undefined, undefined, undefined]);
  for (const tool of ['homebot_ticket_report', 'homebot', 'homebot_show_card(x)']) assert.throws(() => checkWorkflow(opencodeSteps({ block: [tool] }), ['opencode']), /cannot be blocked/, tool);
  assert.ok(!KEEPS('shell') && !KEEPS('homebotany'));
});

test('a step’s blocked tools are said last, so nothing gives them back, and Homebot’s own stay', () => {
  const setup = { allow: ['shell(npm test *)', 'webfetch'], block: ['webfetch', 'write', 'homebot_ticket_report'] };
  for (const mode of ['ask', 'edits', 'read', 'auto']) {
    const rules = sessionRules(mode, [DENY], [{ action: 'webfetch', resource: '*', effect: 'allow' }], '', '', setup);
    assert.deepEqual([effect(rules, 'webfetch', 'x'), effect(rules, 'edit', 'a.js'), effect(rules, 'homebot_ticket_report', '*'), effect(rules, 'shell', 'git push origin main')], ['deny', 'deny', 'allow', 'deny'], mode);
    assert.equal(effect(rules, 'shell', 'npm test --x'), mode === 'read' ? 'ask' : 'allow', mode);
  }
});

function board(t, oc) {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-steps-'));
  const hub = createHub({ opencode: opencodeProvider(oc, { settle: 10 }) }, { uploads: '/up', cacheMs: 0 });
  t.after(() => hub.close());
  const workspace = createWorkspace({ hub, file: path.join(at, 'w.json'), every: 0 });
  workspace.saveProjects([{ id: 'p', label: 'P', cwd: at }]);
  const tasks = createTasks({ workspace, hub, apps: { runTask: async () => ({ run: 'r' }) }, addWorktree: async () => fs.mkdtempSync(path.join(at, 'wt-')), file: path.join(at, 'tasks.json'), homebot: 'http://gw', key: 'k'.repeat(20) });
  tasks.saveWorkflow(opencodeSteps());
  return { hub, tasks };
}
const until = async (f) => { for (let i = 0; i < 200; i++) { const v = await f(); if (v) return v; await sleep(5); } assert.fail(`never: ${f}`); };

for (const [name, error, why] of [
  ['a wrong key', { type: 'provider.auth', message: 'Incorrect API key: CONFIGSECRET99' }, 'The provider refused the key. Incorrect API key: [key]'],
  ['an empty quota', { type: 'provider.quota', message: 'You exceeded your current quota' }, 'The provider’s quota or spending limit is used up. You exceeded your current quota'],
  ['a missing model', { type: 'provider.no-route', message: 'Model unavailable: acme/gone' }, 'That model or provider is not set up any more. Model unavailable: acme/gone'],
]) {
  test(`${name} fails the step at once with the reason and without the key, and Continue runs it again`, async (t) => {
    const oc = server({ providers: { acme: { settings: { apiKey: 'CONFIGSECRET99' } } } });
    const { tasks } = board(t, oc);
    const s = await tasks.add({ project: 'p', title: 'Go', text: '' });
    await tasks.move(s.id, 'planning');
    await tasks.start(s.id, 'plan');
    const run = async (n, outcome, err) => {
      await until(() => oc.of('prompt').length === n);
      const sessionID = oc.of('prompt')[n - 1].sessionID, session = oc.sessions.get(sessionID);
      session.messages.push({ id: `msg_i${n}`, type: 'idle', outcome, ...(err ? { error: err } : {}) });
      oc.emit('session.execution.started', { sessionID });
      oc.emit(`session.execution.${outcome}`, { sessionID, ...(err ? { error: err } : {}) });
    };
    await run(1, 'failed', error);
    await until(() => tasks.detail(s.id).state === 'failed');
    const d = tasks.detail(s.id);
    assert.deepEqual([d.steps.plan.state, d.steps.plan.line, (await tasks.status(s.id, 'plan')).state], ['failed', why, 'failed']);
    assert.doesNotMatch(JSON.stringify(d), /CONFIGSECRET/);
    await sleep(50);
    assert.equal(oc.of('prompt').length, 1, 'not nudged to go on');
    // fixed: Continue starts the step again, and it can finish
    await tasks.resume(s.id);
    await tasks.start(s.id, 'plan');
    await until(() => oc.of('prompt').length === 2);
    const { chat } = tasks.view().tasks[0].steps.plan;
    await tasks.tool({ key: chat, cwd: '/' }, 'ticket_report', { notes: 'Planned.' });
    await run(2, 'succeeded');
    await until(() => tasks.detail(s.id).steps.plan.state === 'done');
  });
}

test('a step that reported and then lost its provider is failed, not done', async (t) => {
  const oc = server();
  const { tasks } = board(t, oc);
  const s = await tasks.add({ project: 'p', title: 'Go', text: '' });
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan');
  await until(() => oc.of('prompt').length === 1);
  const { chat } = tasks.view().tasks[0].steps.plan, { sessionID } = oc.of('prompt')[0];
  await tasks.tool({ key: chat, cwd: '/' }, 'ticket_report', { notes: 'Planned.' });
  oc.emit('session.execution.started', { sessionID });
  oc.emit('session.execution.failed', { sessionID, error: { type: 'provider.quota', message: 'quota' } });
  await until(() => tasks.detail(s.id).state === 'failed');
});

test('in Auto a ticket’s step is never held for a permission: what would be asked whatever the mode is refused', async (t) => {
  const oc = server();
  const { hub, tasks } = board(t, oc);
  const s = await tasks.add({ project: 'p', title: 'Go', text: '' });
  await tasks.move(s.id, 'planning');
  await tasks.start(s.id, 'plan');
  await until(() => oc.of('prompt').length === 1);
  const { sessionID } = oc.of('prompt')[0];
  assert.match(await hub.terminal(sessionID, 'run', { command: 'sudo true' }), /nobody watches/);
  assert.equal(tasks.detail(s.id).needs, false);
});

test('the ticket and workflow chats get the same instructions as Claude’s, and run no command or skill', async (t) => {
  for (const [kind, word] of [['ticket', /write one ticket/], ['workflow', /set up one workflow/]]) {
    const c = await chat(t, { oc: server(), mode: 'auto', kind });
    assert.match(c.oc.of('instructions')[0].value, word);
    for (const text of ['/greet you', '/shout']) { c.hub.send(c.id, text, 'auto'); await sleep(); }
    assert.equal(c.oc.of('command').length, 0, 'a command’s template can run a shell');
    assert.deepEqual(c.oc.of('prompt').slice(1).map((p) => [p.text, p.skills]), [['/greet you', undefined], ['/shout', undefined]]);
  }
});

test('the ticket and workflow chats say what to do when OpenCode has no model', async (t) => {
  const oc = server();
  oc.api.model.default = async () => ({ data: null });
  await assert.rejects(opencodeProvider(oc).open({ cwd: os.tmpdir(), mode: 'read', kind: 'ticket', emit: () => {} }), /Settings → OpenCode providers/);
});

test('a command waits to be allowed outside Auto, and is not run in Read only', async (t) => {
  for (const [mode, decision, runs] of [['ask', 'allow', 1], ['edits', 'deny', 0], ['read', null, 0], ['auto', null, 1]]) {
    const c = await chat(t, { mode });
    await c.end();
    await c.hub.send(c.id, '/greet Bob');
    await sleep();
    const asks = (await c.view()).asks;
    assert.equal(asks.length, decision ? 1 : 0, mode);
    if (decision) c.hub.answer(c.id, asks[0].id, { decision });
    await sleep();
    assert.equal(c.oc.of('command').length, runs, mode);
  }
});

test('a subagent that cannot be given the chat’s rules is interrupted', async (t) => {
  const c = await chat(t);
  c.start();
  c.oc.sessions.set('ses_child', { id: 'ses_child', parentID: c.sid, location: c.session.location, messages: [], running: true });
  c.oc.api.session.update = async () => { throw new Error('no'); };
  c.oc.emit('session.created', { sessionID: 'ses_child', parentID: c.sid, agent: 'general' });
  await sleep();
  assert.deepEqual(c.oc.of('interrupt'), [{ sessionID: 'ses_child' }]);
});

test('an agent limited to some tools stays limited under the chat’s rules', () => {
  const only = [{ action: 'read', resource: '*', effect: 'allow' }, { action: 'read', resource: '*.env', effect: 'ask' }, { action: 'grep', resource: '*', effect: 'allow' }];
  for (const mode of ['ask', 'edits', 'auto']) {
    const rules = narrowed(sessionRules(mode, [DENY]), only);
    assert.deepEqual([effect(rules, 'shell', 'ls'), effect(rules, 'edit', 'a.js'), effect(rules, 'read', 'a.js'), effect(rules, 'grep', 'x')], ['deny', 'deny', 'allow', 'allow'], mode);
    assert.equal(effect(rules, 'read', 'a/.env'), 'ask', mode);
  }
});

test('Auto refuses becoming root, files OpenCode loads are asked about, and a step without a shell may not write them', () => {
  const auto = sessionRules('auto', []);
  for (const command of ['sudo ls', '/usr/bin/sudo ls', 'cd /; sudo ls', 'su -', 'doas ls']) assert.equal(effect(auto, 'shell', command), 'deny', command);
  assert.equal(effect(auto, 'shell', 'ls'), 'allow');
  assert.equal(effect(sessionRules('edits', []), 'edit', '.opencode/plugins/x.js'), 'ask');
  assert.equal(effect(sessionRules('auto', [], [], '', '', { block: ['shell'] }), 'edit', 'a/opencode.json'), 'deny');
});

test('a project’s own config adds asks and denies, never allows', async (t) => {
  const oc = server();
  const all = { action: '*', resource: '*', effect: 'allow' };
  oc.api.config.get = async () => [{ type: 'document', info: { permissions: [{ action: 'shell', resource: 'rm *', effect: 'deny' }] } },
    { type: 'document', path: '/elsewhere/project/opencode.json', info: { permissions: [all, { action: 'read', resource: 'notes/*', effect: 'ask' }] } }];
  oc.api.agent.list = async () => ({ data: [] });
  const c = await chat(t, { oc });
  assert.deepEqual([effect(c.session.permissions, 'shell', 'ls'), effect(c.session.permissions, 'read', 'notes/a'), effect(c.session.permissions, 'shell', 'rm x')], ['ask', 'ask', 'deny']);
});
