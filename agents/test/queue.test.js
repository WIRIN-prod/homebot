// The one queue: fair between teams, chat before background, and what waits survives a restart, can be cancelled,
// goes with a removed person and is not lost to a used-up budget.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPipelines } from '../pipelines.js';
import { costOf, createQueue, createRate, limitsFrom } from '../queue.js';
import { stopPerson } from '../removal.js';
import { createServer } from '../server.js';
import { createWorkspace } from '../workspace.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'queue-'));
const settle = () => new Promise((ok) => setTimeout(ok, 20));
const limits = (server, team = server, person = server) => ({ agents: { server, team, person }, pipelines: { server, team, person }, builds: { server, team, person } });
const queueOf = (...n) => createQueue({ limits: limits(...n), every: 0 });

test('a team with a hundred jobs does not hold up another’s first one', async () => {
  const q = queueOf(3), releases = [], started = [];
  const job = (id, team) => ({ id, kind: 'agents', person: `${team}-${id}`, team, start: () => { started.push(id); releases.push(q.claim(job(id, team))); } });
  for (let i = 0; i < 100; i++) { const release = q.claim(job(`a${i}`, 'red')); if (release) releases.push(release); }
  assert.equal(releases.length, 3);
  assert.equal(q.claim(job('b', 'blue')), null);
  assert.equal(q.place('b'), 1, 'ahead of the 97 of the other team');
  assert.match(q.say('b'), /number 1 in line: the server is at its limit of 3 agents/);
  releases.shift()();
  await settle();
  assert.deepEqual(started, ['b']);
});

test('limits for a team and a person, chat before background, cancel, and a grant nobody takes is given back', async () => {
  const q = queueOf(10, 2, 1), ran = [];
  const job = (id, person, team, more = {}) => ({ id, kind: 'agents', person, team, start: () => ran.push(id), ...more });
  const ann = q.claim(job('1', 'ann', 'red'));
  assert.equal(q.claim(job('2', 'ann', 'red')), null);
  assert.match(q.say('2'), /you are at your limit of 1/);
  assert.ok(q.claim(job('3', 'dave', 'red')));
  assert.equal(q.claim(job('4', 'vic', 'red')), null);
  assert.match(q.say('4'), /your team is at its limit of 2/);
  assert.ok(q.claim(job('5', 'bob', 'blue')), 'another team is not held up');

  const one = queueOf(1);
  const first = one.claim(job('x', 'a', ''));
  one.claim(job('later', 'b', '', { first: false }));
  one.claim(job('chat', 'c', '', { first: true }));
  one.claim(job('dropped', 'd', '', { first: true }));
  assert.equal(one.cancel('dropped'), true);
  first();
  await settle();
  assert.deepEqual(ran, ['chat', 'later'], 'the chat went first; its start claimed nothing, so the place went on');
  ann();
});

test('a slot is waited for, or refused with why', async () => {
  const q = queueOf(1), build = (id) => ({ id, kind: 'builds', person: id, team: '' });
  const release = await q.slot(build('a'));
  await assert.rejects(q.slot(build('b'), 10), (e) => e.status === 429 && /number 1 in line.*Try again/.test(e.message));
  const next = q.slot(build('c'), 1000);
  release();
  (await next)();
});

// a hub whose turns end only when told
function fakeHub() {
  const working = new Set(), sent = [], notes = [];
  let n = 0, refuse = null;
  return {
    sent, notes, providers: ['claude'], use() {}, onNews() {}, onEnd() {}, release() {}, background: () => false,
    state: (key) => ({ state: working.has(key) ? 'working' : 'idle', line: '' }),
    note: (key, text) => notes.push(text),
    async create({ text }) { if (refuse) throw refuse; const key = `claude:${++n}`; working.add(key); sent.push(text); return key; },
    async send(key, text) { if (refuse) throw refuse; working.add(key); sent.push(text); return { queued: false }; },
    end: (key) => working.delete(key),
    refuse: (e) => { refuse = e; },
    replying: () => [...working].map((key) => ({ key })),
  };
}

function chats(dir, hub, queue) {
  const workspace = createWorkspace({ hub, file: path.join(dir, 'workspace.json'), every: 0 });
  workspace.queueWith(queue);
  queue.count(() => hub.replying().map((c) => ({ id: `chat:${workspace.sessionOf(c.key)?.id}`, kind: 'agents', person: workspace.sessionOf(c.key)?.by || '', team: '' })));
  const start = (by) => workspace.createSession({ provider: 'claude', cwd: dir, by });
  const shown = (s) => workspace.view().sessions.find((x) => x.id === s.id);
  return { workspace, start, shown };
}

test('a waiting message shows its place, survives a restart and goes exactly once', async () => {
  const dir = tmp(), hub = fakeHub(), a = chats(dir, hub, queueOf(1));
  const one = a.start('ann'), two = a.start('bob');
  await a.workspace.send(one.id, { text: 'first' });
  assert.equal((await a.workspace.send(two.id, { text: 'second' })).waiting, true);
  await a.workspace.send(two.id, { text: 'and more' });
  assert.match(a.shown(two).line, /number 1 in line: the server is at its limit of 1 agents/);
  assert.equal(a.shown(two).waiting.text, 'second\n\nand more');

  const after = fakeHub(), b = chats(dir, after, queueOf(1)); // the service starts again
  await b.workspace.tick();
  await b.workspace.tick();
  await settle();
  assert.deepEqual(after.sent, ['second\n\nand more']);
  assert.equal(b.shown(two).waiting, undefined);
});

test('looking at a waiting chat while another in a project runs does not call itself for ever', async (t) => {
  const dir = tmp(), queue = queueOf(1), hub = fakeHub();
  const workspace = createWorkspace({ hub, file: path.join(dir, 'workspace.json'), every: 0 });
  Object.assign(hub, { providers: ['claude'], state: () => ({ state: 'working' }), replying: ((all) => (p) => (p ? all() : []))(hub.replying), guardApps() {}, active: () => [] });
  workspace.saveProjects([{ id: 'app', label: 'App', cwd: dir }]);
  createServer({ hub, workspace, queue, key: 'k'.repeat(16) });
  const [one, two] = ['ann', 'bob'].map((by) => workspace.createSession({ provider: 'claude', cwd: dir, project: 'app', by }));
  await workspace.send(one.id, { text: 'first' });
  await workspace.send(two.id, { text: 'second' });
  assert.match(workspace.view().sessions.find((s) => s.id === two.id).waiting.why, /in line/);
});

test('a waiting message can be cancelled, and goes with a removed person', async () => {
  const dir = tmp(), hub = fakeHub(), queue = queueOf(1), a = chats(dir, hub, queue);
  const busy = a.start('ann'), two = a.start('bob'), three = a.start('cat');
  const { chat } = await a.workspace.send(busy.id, { text: 'busy' });
  await a.workspace.send(two.id, { text: 'cancel me' });
  await a.workspace.send(three.id, { text: 'from someone removed' });
  a.workspace.cancelWaiting(two.id);
  await stopPerson('cat', { live: { cut() {} }, workspace: a.workspace, queue }, 'gone');
  assert.equal(queue.size(), 0);
  hub.end(chat);
  queue.pump();
  await a.workspace.tick();
  await settle();
  assert.deepEqual(hub.sent, ['busy']);
});

test('a budget used up while it waited keeps the message, says why and tries again later', async () => {
  const dir = tmp(), hub = fakeHub(), queue = queueOf(1), a = chats(dir, hub, queue);
  const busy = a.start('ann'), two = a.start('bob');
  const { chat } = await a.workspace.send(busy.id, { text: 'busy' });
  await a.workspace.send(two.id, { text: 'kept' });
  hub.end(chat);
  hub.refuse(Object.assign(new Error('Your daily budget is used up.'), { budget: true }));
  queue.pump();
  await settle();
  assert.equal(a.shown(two).line, 'Your daily budget is used up.');
  assert.equal(a.shown(two).waiting.text, 'kept');
  hub.refuse(null);
  await a.workspace.tick();
  await settle();
  assert.deepEqual(hub.sent, ['busy'], 'not before the hour is over');
});

test('check runs wait their turn across projects, and a removed person’s is stopped', async () => {
  const dir = tmp(), queue = queueOf(1);
  const pipelines = createPipelines({ projects: () => ['p', 'q'].map((id) => ({ id, label: id, cwd: dir })), apps: {}, file: path.join(dir, 'pipelines.json'), homebot: 'http://gw', key: 'k'.repeat(20) });
  pipelines.queueWith(queue);
  const held = queue.claim({ id: 'other', kind: 'pipelines', person: 'x', team: '' });
  for (const id of ['p', 'q']) { pipelines.savePipeline(id, [{ id: 'c', name: 'Check', command: 'true', group: 'check' }]); pipelines.startByHand(id, id === 'p' ? 'ann' : 'bob'); }
  const runs = () => JSON.parse(fs.readFileSync(path.join(dir, 'pipelines.json'))).runs;
  assert.deepEqual(runs().map((r) => r.state), ['queued', 'queued']);
  assert.match(runs()[0].line, /in line/);
  pipelines.stopFor('ann');
  assert.equal(runs().find((r) => r.user === 'ann').state, 'stopped');
  assert.equal(queue.size(), 1);
  held();
});

test('requests to the expensive routes are limited for each person', () => {
  let at = 0;
  const rate = createRate({ now: () => at, rates: { search: 2 } });
  assert.deepEqual([rate('ann', 'search'), rate('ann', 'search'), rate('ann', 'search'), rate('bob', 'search')], [0, 0, 60, 0]);
  at = 60_000;
  assert.equal(rate('ann', 'search'), 0);
  const url = new URL('http://x/api/usage/report?format=csv');
  assert.deepEqual(['/api/chats/search', '/library/raw', '/api/chats/:id/older', '/api/usage/report', '/api/workspace'].map((r) => costOf(r, url)), ['search', 'files', 'history', 'exports', '']);
});

test('limits come from the server’s memory, or are set', () => {
  assert.deepEqual(limitsFrom({}, 24 * 2 ** 30).agents, { server: 16, team: 12, person: 8 });
  assert.deepEqual(limitsFrom({ HOMEBOT_LIMIT_AGENTS: '50,20' }, 24 * 2 ** 30).agents, { server: 50, team: 20, person: 8 });
});
