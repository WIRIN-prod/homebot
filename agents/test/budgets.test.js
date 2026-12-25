// Budgets: every way a turn can start is refused at the limit, also for several at once and across periods.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { createBack } from '../agent-accounts.js';
import { createBudgets, since } from '../budgets.js';
import { createHelpers } from '../helpers.js';
import { createHub } from '../hub.js';
import { createSpend } from '../spend.js';
import { project, setup, url } from './two-orgs.js';

const MODEL = 'claude-sonnet-5-6';
const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
// `dollars` of Sonnet output, which is 10 dollars for a million tokens
const spentRow = (dollars, source, more = {}) => ({ model: MODEL, source, output: dollars * 100_000, ...more });

async function world(t, options) {
  const s = await setup(t, options);
  const clock = { now: Date.now() }, told = [];
  const projects = () => s.workspace.view().projects;
  const spend = createSpend({ db: s.db });
  const budgets = createBudgets({ db: s.db, spend, projects, notices: { add: (n) => told.push(n) }, now: () => clock.now });
  spend.onRecorded(budgets.recorded);
  const use = async (who, dollars, more = {}) => {
    spend.add({ by: who.id, team: '', project: '', ticket: '', chat: '', agent: 'claude', account: 'server', ...more }, [spentRow(dollars, `${Math.random()}`, more.row)]);
    await spend.saved();
  };
  const set = (body, who = s.admin) => budgets.set(who.who, { period: 'month', ...body });
  return { ...s, clock, told, budgets, spend, use, set };
}
const refused = (promise, message = /budget/) => assert.rejects(promise, (e) => e.status === 402 && e.budget === true && message.test(e.message));

test('a period starts at midnight UTC, or on the first of the month', () => {
  const at = Date.UTC(2026, 11, 24, 17, 30);
  assert.equal(since('day', at).toISOString(), '2026-12-24T00:00:00.000Z');
  assert.equal(since('month', at).toISOString(), '2026-12-01T00:00:00.000Z');
});

test('the strictest budget that applies counts; a raised one or a new period lets work go on', { skip: !url }, async (t) => {
  const s = await world(t);
  await s.set({ scope: 'org', money: 100 });
  await s.set({ scope: 'team', team: s.red, tokens: 1_000_000 });
  await s.set({ scope: 'person', person: s.ann.id, period: 'day', money: 2 });
  const ann = { by: s.ann.id, team: s.red };
  await s.budgets.check(ann);
  await s.use(s.ann, 2, { team: s.red });
  await refused(s.budgets.check(ann), /Your daily budget of \$2\.00 is used up/);
  await s.budgets.check({ by: s.dave.id, team: s.red }); // the team has room
  await s.set({ scope: 'person', person: s.ann.id, period: 'day', money: 3 });
  await s.budgets.check(ann);
  await s.use(s.ann, 1, { team: s.red });
  await refused(s.budgets.check(ann));
  s.clock.now += 86_400_000;
  // the next day, unless that is the next month, which starts everything again anyway
  await s.budgets.check(ann);
  s.clock.now -= 86_400_000;

  await s.use(s.dave, 7, { team: s.red }); // 700k tokens: the team has its million
  await refused(s.budgets.check({ by: s.dave.id, team: s.red }), /team’s monthly budget of 1,000,000 tokens/);
  await s.budgets.check({ by: s.bob.id, team: s.blue });
  await s.budgets.check({ by: s.eve.id }); // another organisation
  s.clock.now += 32 * 86_400_000;
  await s.budgets.check({ by: s.dave.id, team: s.red });
});

test('starts at the same moment cannot all take the last of a budget, and give it back when recorded', { skip: !url }, async (t) => {
  const s = await world(t);
  await s.set({ scope: 'org', money: 1 });
  const ten = await Promise.allSettled(Array.from({ length: 10 }, () => s.budgets.start({ by: s.ann.id })));
  const let_ = ten.filter((r) => r.status === 'fulfilled');
  assert.equal(let_.length, 4, 'a dollar holds four estimates of a quarter');
  assert.match(ten.find((r) => r.status === 'rejected').reason.message, /counting what is running now/);
  await Promise.all(let_.map((r) => r.value()));
  await (await s.budgets.start({ by: s.ann.id }))();
});

test('unknown cost counts in tokens, or refuses, as set', { skip: !url }, async (t) => {
  const s = await world(t);
  await s.set({ scope: 'org', money: 5, tokens: 1000 });
  await s.use(s.ann, 0.001, { row: { model: 'made-up-model' } });
  await s.budgets.check({ by: s.ann.id });
  await s.set({ scope: 'org', money: 5, unknown: 'refuse' });
  await refused(s.budgets.check({ by: s.ann.id }), /not known/);
  await s.set({ scope: 'org', tokens: 100 });
  await refused(s.budgets.check({ by: s.ann.id }), /100 tokens/);
});

test('one warning a period, to the person and the administrators; again after the budget is raised', { skip: !url }, async (t) => {
  const s = await world(t);
  await s.set({ scope: 'team', team: s.red, money: 10, warnAt: 80 });
  await s.use(s.ann, 7, { team: s.red });
  assert.equal(s.told.length, 0);
  await s.use(s.ann, 1.5, { team: s.red });
  assert.deepEqual(s.told.map((n) => n.to).sort(), [s.admin.id, s.ann.id].sort());
  assert.match(s.told[0].text, /The team’s monthly budget is 85% used/);
  await s.use(s.ann, 0.5, { team: s.red });
  assert.equal(s.told.length, 2);
  await s.set({ scope: 'team', team: s.red, money: 11 });
  await s.use(s.ann, 0.1, { team: s.red });
  assert.equal(s.told.length, 4);
});

test('who may set and see a budget', { skip: !url }, async (t) => {
  const s = await setup(t);
  assert.equal((await s.ask(s.admin, '/api/teams/members', { team: s.red, person: s.dave.id, role: 'admin' })).status, 200);
  const cwd = s.folder('red');
  await s.status(s.ann, '/api/projects', { projects: [project('redp', cwd, s.red)] });
  await s.status(s.bob, '/api/projects', { projects: [project('bobp', s.folder('bob'))] });
  const post = (who, body) => s.status(who, '/api/budgets', { period: 'month', money: 5, ...body });
  assert.equal(await post(s.admin, { scope: 'org' }), 200);
  assert.equal(await post(s.admin, { scope: 'team', team: s.red }), 200);
  assert.equal(await post(s.dave, { scope: 'person', person: s.ann.id, team: s.red }), 200);
  assert.equal(await post(s.dave, { scope: 'project', project: 'redp' }), 200);
  for (const body of [{ scope: 'org' }, { scope: 'team', team: s.red }, { scope: 'person', person: s.ann.id }, { scope: 'person', person: s.bob.id, team: s.blue }, { scope: 'project', project: 'bobp' }]) {
    assert.ok([400, 403].includes(await post(s.dave, body)), `a team administrator sets ${JSON.stringify(body)}`);
  }
  assert.equal(await post(s.dave, { scope: 'person', person: s.bob.id, team: s.red }), 400, 'not in that team');
  assert.equal(await post(s.admin, { scope: 'team', team: s.eve.id }), 400);
  assert.equal(await post(s.eve, { scope: 'team', team: s.red }), 400, 'another organisation');
  for (const who of [s.ann, s.vic]) assert.equal(await post(who, { scope: 'org' }), 403);
  for (const bad of [{ money: -1 }, { money: null }, { tokens: 1.5 }, { warnAt: 0 }, { period: 'year' }, { unknown: 'x' }]) assert.equal(await post(s.admin, { scope: 'org', ...bad }), 400, JSON.stringify(bad));

  const seen = async (who) => (await s.json(who, '/api/budgets')).budgets.map((b) => b.scope).sort();
  assert.deepEqual(await seen(s.admin), ['org', 'person', 'project', 'team']);
  assert.deepEqual(await seen(s.dave), ['person', 'project', 'team']);
  assert.deepEqual(await seen(s.ann), ['person']);
  assert.deepEqual(await seen(s.eve), []);
  const org = (await s.json(s.admin, '/api/budgets')).budgets.find((b) => b.scope === 'org');
  assert.equal(await s.status(s.dave, '/api/budgets', { remove: org.id }), 404);
  assert.equal(await s.status(s.eve, '/api/budgets', { remove: org.id }), 404);
  assert.equal(await s.status(s.admin, '/api/budgets', { remove: org.id }), 200);

  const logged = await s.sql("select action, result, target from audit where action like 'budget.%' order by id");
  assert.ok(logged.some((r) => r.action === 'budget.set' && r.result === 'allowed' && /money=5/.test(r.target)));
  assert.ok(logged.some((r) => r.action === 'budget.remove' && r.result === 'allowed'));
  assert.ok((await s.sql("select 1 from audit where result = 'refused'")).length, 'refusals too');
});

test('through the service: a chat, a schedule and a board step stop at the limit, and go on once it is raised', { skip: !url }, async (t) => {
  const s = await setup(t, { board: true });
  const cwd = s.folder('red');
  await s.status(s.ann, '/api/projects', { projects: [project('redp', cwd, s.red)] });
  const chat = await s.chat(s.ann, 'redp', cwd, 'hi');
  const limit = (money) => s.status(s.admin, '/api/budgets', { scope: 'project', project: 'redp', period: 'month', money });
  assert.equal(await limit(1), 200);
  s.server.billing.turn({ key: chat.id, provider: 'claude' }, { rows: [spentRow(1, 'turn-1')] });
  await s.server.spend.saved();

  const send = await s.ask(s.ann, `/api/sessions/${chat.sid}/send`, { text: 'more' });
  assert.equal(send.status, 402);
  assert.match((await send.json()).error, /project redp’s monthly budget of \$1\.00 is used up/);
  const fresh = await s.json(s.ann, '/api/sessions', { provider: 'claude', cwd, project: 'redp' });
  assert.equal(await s.status(s.ann, `/api/sessions/${fresh.session.id}/send`, { text: 'new chat' }), 402);

  await s.workspace.addSchedule({ project: 'redp', provider: 'claude', text: 'later', at: Date.now() + 5, repeat: 'once', mode: 'ask' });
  const [sc] = s.workspace.view().schedules;
  s.workspace.ownSchedule(sc.id, s.ann.id);
  const open = s.workspace.view().sessions.length;
  await wait(20); await s.workspace.tick();
  const [waiting] = s.workspace.view().schedules;
  assert.match(waiting.error, /used up/);
  assert.ok(!waiting.failed && waiting.at > Date.now(), 'it waits rather than fails');
  assert.equal(s.workspace.view().sessions.length, open, 'nothing was opened for it');

  const made = await s.json(s.ann, '/api/tasks', { title: 'build it', project: 'redp' });
  const id = made.task.id;
  assert.equal(await s.status(s.ann, `/api/tasks/${id}/move`, { column: 'planning' }), 200);
  await s.tasks.start(id, 'plan');
  assert.equal(s.tasks.detail(id).state, 'stopped');
  assert.match(s.tasks.detail(id).line, /budget of \$1\.00 is used up/);

  assert.equal(await limit(50), 200);
  assert.equal(await s.status(s.ann, `/api/tasks/${id}/continue`, {}), 200);
  await s.tasks.start(id, 'plan');
  assert.notEqual(s.tasks.detail(id).state, 'stopped');
  assert.equal(await s.status(s.ann, `/api/sessions/${chat.sid}/send`, { text: 'more' }), 200);
});

// an agent whose turns end only when told to
function slow() {
  const chats = [];
  return {
    chats,
    async list() { return chats.map((_, i) => ({ id: `c${i + 1}`, title: 't', cwd: '/', created: 0, updated: 0 })); },
    async history() { return []; },
    async open({ emit }) {
      const at = { sent: [], stopped: 0, emit, finish: () => emit({ type: 'state', state: 'idle' }) };
      chats.push(at);
      emit({ type: 'id', id: `c${chats.length}` });
      return { send: (text) => { at.sent.push(text); emit({ type: 'state', state: 'working' }); }, stop: () => { at.stopped++; at.finish(); }, close() {}, control: async () => 'done' };
    },
  };
}

test('the chats: queued, steered and compacting messages, turns an agent starts itself, and stopping one', async (t) => {
  const agent = slow();
  let room = true, held = 0;
  const hub = createHub({ claude: agent });
  t.after(() => hub.close());
  hub.budget(async (chat, reserve) => {
    if (!room) throw Object.assign(new Error('The budget is used up.'), { status: 402, budget: true });
    if (!reserve) return () => {};
    held++;
    return () => { held--; };
  });
  const key = await hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'one', mode: 'ask' });
  const [at] = agent.chats;
  assert.equal(held, 1);
  assert.deepEqual(await hub.send(key, 'two'), { queued: false, steered: true });
  room = false;
  await assert.rejects(hub.send(key, 'three'), /used up/); // steered into the running turn
  room = true;
  hub.send(key, 'queued', undefined, undefined, { answer: true }).catch(() => {});
  at.finish();
  await wait();
  assert.equal(held, 1, 'the turn that follows holds its own');
  await hub.send(key, 'waits', undefined, undefined, { answer: true });
  at.sent.length = 0;
  room = false;
  at.finish();
  await wait();
  assert.equal(held, 0);
  assert.deepEqual(at.sent, [], 'nothing queued goes while there is no room');
  await assert.rejects(hub.send(key, 'four'), /used up/);
  await assert.rejects(hub.control(key, 'compact'), /used up/);
  await assert.rejects(hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'new', mode: 'ask' }), /used up/);
  const stops = at.stopped;
  at.emit({ type: 'state', state: 'working' }); // by itself, when something in the background ends
  await wait();
  assert.equal(at.stopped, stops + 1);
  room = true;
  await hub.send(key, 'five');
  hub.halt(key, 'Stopped for the budget.');
  assert.equal(at.stopped, stops + 2);
  assert.equal(held, 0);
});

test('a queued message the budget refuses is kept', async (t) => {
  const agent = slow();
  let room = true;
  const hub = createHub({ claude: agent });
  t.after(() => hub.close());
  hub.budget(async () => { if (!room) throw Object.assign(new Error('The budget is used up.'), { budget: true }); return () => {}; });
  const key = await hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'one', mode: 'ask' });
  assert.deepEqual(await hub.send(key, 'queued', undefined, undefined, {}), { queued: false, steered: true });
  agent.chats[0].emit({ type: 'limit' }); // the steered one goes back to the queue
  room = false;
  agent.chats[0].finish();
  await wait();
  agent.chats[0].emit({ type: 'state', state: 'working' });
  agent.chats[0].finish();
  await wait();
  let first;
  (await hub.subscribe(key, (e) => { first ||= e; }))();
  assert.deepEqual(first.queue.map((q) => q.text), ['queued']);
  assert.deepEqual(agent.chats[0].sent, ['one', 'queued']);
});

test('one question (commit messages, apps that ask) is asked only with room, and gives its hold back', async () => {
  const asked = [], done = [];
  const helpers = createHelpers({ spaced: { askClaude: async (prompt) => { asked.push(prompt); if (prompt === 'breaks') throw new Error('no'); return 'yes'; } } });
  helpers.onBudget(async (owner) => { if (owner.app === 'poor') throw new Error('The budget is used up.'); return () => done.push(owner.app); });
  assert.equal(await helpers.ask('hi', { for: { app: 'rich' } }), 'yes');
  await assert.rejects(helpers.ask('breaks', { for: { app: 'rich' } }), /no/);
  await assert.rejects(helpers.ask('hi', { for: { app: 'poor' } }), /used up/);
  assert.deepEqual([asked, done], [['hi', 'breaks'], ['rich', 'rich']]);
});

test('a shared key: the proxy passes nothing on past 110%, or past 100% where running work is to stop', { skip: !url }, async (t) => {
  const s = await world(t);
  await s.set({ scope: 'org', money: 10 });
  await s.use(s.ann, 10.5);
  assert.equal(await s.budgets.over({ by: s.ann.id }), '');
  await s.use(s.ann, 0.5);
  const why = await s.budgets.over({ by: s.ann.id });
  assert.match(why, /used up/);
  await s.set({ scope: 'org', money: 11, stopRunning: true });
  assert.match(await s.budgets.over({ by: s.ann.id }), /used up/);

  const back = createBack({ token: 'tok', keys: { anthropic: 'real' }, mine: async () => true, self: () => '', upstream: { anthropic: 'http://127.0.0.1:1' }, full: async () => why });
  const r = await back({ method: 'POST', url: '/model/anthropic/v1/messages', headers: { 'x-api-key': 'tok' }, body: Buffer.from('{}') });
  assert.equal(r.status, 403);
  assert.match(String(r.body), /used up/);
});

test('running work is stopped only where the budget says so', { skip: !url }, async (t) => {
  const s = await setup(t);
  const stopped = [];
  const spend = createSpend({ db: s.db });
  const budgets = createBudgets({ db: s.db, spend, running: () => [{ key: 'claude:ann', who: { by: s.ann.id } }, { key: 'claude:bob', who: { by: s.bob.id } }], halt: (key) => stopped.push(key) });
  spend.onRecorded(budgets.recorded);
  const use = async () => { spend.add({ by: s.ann.id, agent: 'claude' }, [spentRow(2, `${Math.random()}`)]); await spend.saved(); };
  const set = (stopRunning) => budgets.set(s.admin.who, { scope: 'person', person: s.ann.id, period: 'day', money: 1, stopRunning });
  await set(false);
  await use();
  assert.deepEqual(stopped, []);
  await set(true);
  await use();
  assert.deepEqual(stopped, ['claude:ann']);
});

test('a message stopped while its budget is still being checked never reaches the agent, and goes back to the box', async (t) => {
  const agent = slow();
  let check = null;
  const hub = createHub({ claude: agent });
  t.after(() => hub.close());
  hub.budget(async () => { await check; return () => {}; });
  const key = await hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'one', mode: 'ask' });
  const [at] = agent.chats;
  at.finish();
  let answer;
  check = new Promise((ok) => { answer = ok; });
  const sending = hub.send(key, 'stop me');
  await wait();
  assert.deepEqual(hub.stop(key).queued.map((q) => q.text), ['stop me']);
  answer();
  await sending;
  assert.deepEqual(at.sent, ['one']);
  assert.notEqual(hub.state(key).state, 'working');
  check = null;
  await hub.send(key, 'and on'); // the chat still works
  assert.deepEqual(at.sent, ['one', 'and on']);
});
