// What a shared key passes on and counts, how far a workspace's own figures are believed, and who pays.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createAccounts, createBack } from '../agent-accounts.js';
import { createBudgets } from '../budgets.js';
import { createHub } from '../hub.js';
import { fakeProvider } from '../fake.js';
import { claudeUntrusted } from '../opencode-trust.js';
import { costOf, createBilling, createSpend, modelName, priceFor } from '../spend.js';
import { project, setup, url } from './two-orgs.js';

async function provider(t, reply) {
  const got = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => { got.push({ url: req.url, method: req.method, headers: req.headers, body }); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(reply)); });
  }).listen(0, '127.0.0.1');
  await new Promise((ok) => server.once('listening', ok));
  t.after(() => server.close());
  return { got, at: `http://127.0.0.1:${server.address().port}` };
}
const asked = (back, at, body, method = 'POST') => back({ method, url: at, headers: { authorization: 'Bearer tok' }, body: Buffer.from(body === undefined ? '' : JSON.stringify(body)), signal: new AbortController().signal });
const drain = async (r) => { for await (const part of r.body) void part; return r.status; };

test('a shared key passes on only what is counted, and a reply that says nothing of its use is estimated', async (t) => {
  const p = await provider(t, { id: 'x', model: 'gpt-6-sol' }), used = [];
  const back = createBack({ token: 'tok', keys: { openai: 'real', anthropic: 'real' }, mine: async () => true, self: () => '', upstream: { openai: p.at, anthropic: p.at }, spent: (u) => used.push(u) });
  for (const [method, at] of [['GET', '/model/openai/v1/chat/completions'], ['GET', '/model/openai/v1/responses'], ['POST', '/model/openai/v1/models'], ['POST', '/model/anthropic/v1/chat/completions'], ['POST', '/model/openai/v1/messages']]) {
    assert.equal((await asked(back, at, {}, method)).status, 404, `${method} ${at}`);
  }
  assert.equal((await asked(back, '/model/openai/v1/responses', { background: true })).status, 400);
  assert.equal((await asked(back, '/model/openai/v1/responses', [1])).status, 400);
  assert.equal(p.got.length, 0);

  await drain(await asked(back, '/model/openai/v1/chat/completions', { model: 'gpt-6-sol', stream: true, store: true, max_completion_tokens: 700 }));
  const sent = JSON.parse(p.got[0].body);
  assert.deepEqual([sent.stream_options, sent.store], [{ include_usage: true }, false]);
  assert.equal(used.length, 1);
  assert.equal(used[0].output, 700);
  assert.ok(used[0].input > 0);
});

test('a shared key is asked for again at each request', async (t) => {
  const p = await provider(t, { usage: { input_tokens: 1, output_tokens: 1 } });
  let key = 'first';
  const back = createBack({ token: 'tok', keys: { anthropic: 'first' }, current: async () => key, mine: async () => true, self: () => '', upstream: { anthropic: p.at } });
  await drain(await asked(back, '/model/anthropic/v1/messages', {}));
  key = 'second';
  await drain(await asked(back, '/model/anthropic/v1/messages', {}));
  key = '';
  assert.equal((await asked(back, '/model/anthropic/v1/messages', {})).status, 403);
  assert.deepEqual(p.got.map((g) => g.headers['x-api-key']), ['first', 'second']);
});

test('dated names are priced, and no model name breaks a cost', () => {
  assert.equal(modelName('openai/gpt-6-sol-2026-08-07'), 'gpt-6-sol');
  for (const name of ['__proto__', 'constructor', 'toString']) assert.equal(priceFor(name, {}), null);
});

test('a request is billed to the team and project its key was picked for, and to whoever sent the message', () => {
  const chats = { 'claude:a': { by: 'ann', project: 'red' }, 'claude:mine': { by: 'ann' }, 'claude:other': { by: 'bob', project: 'red' } };
  const senders = {};
  const hub = { replying: () => [], senderOf: (key) => senders[key] };
  const billing = createBilling({ spend: {}, hub, workspace: { chatOwner: (k) => chats[k], sessionOf: () => null }, projectTeam: (id) => (id === 'red' ? 'team-red' : '') });
  const use = { agent: 'claude', kind: 'team-key', owner: { by: 'ann', team: 'team-red', project: 'red' } };
  const of = (session) => { const { by, team, project: p, chat } = billing.proxied(use, session); return [by, team, p, chat]; };
  assert.deepEqual(of('a'), ['ann', 'team-red', 'red', 'claude:a']);
  for (const session of ['mine', 'other', 'nonesuch']) assert.deepEqual(of(session), ['ann', 'team-red', 'red', '']);
  senders['claude:a'] = 'cat';
  assert.deepEqual(of('a'), ['cat', 'team-red', 'red', 'claude:a']);
});

test('the sender of each message is who its turn is checked for', async (t) => {
  const hub = createHub({ claude: fakeProvider('claude') });
  t.after(() => hub.close());
  const checked = [];
  hub.budget((chat) => { checked.push(chat.sender); });
  const ended = () => new Promise((ok) => hub.onEnd(ok));
  let over = ended();
  const chat = await hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'hello', mode: 'ask', owner: { by: 'ann' } });
  await over;
  over = ended();
  await hub.send(chat, 'hello again', 'ask', [], { by: 'bob' });
  assert.equal(hub.senderOf(chat), 'bob');
  assert.equal(checked.at(-1), 'bob');
  await over;
});

test('a folder that brings Claude settings, hooks or servers is trusted first', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, 'code'), own = path.join(dir, '.claude');
  fs.mkdirSync(own, { recursive: true });
  // only this folder: what is above the temporary one is this machine's, and is rightly found too
  const found = () => claudeUntrusted(dir, home).includes(fs.realpathSync(dir));
  const write = (name, value) => fs.writeFileSync(path.join(own, name), JSON.stringify(value));
  write('CLAUDE.md', 'notes');
  write('settings.json', { permissions: { deny: ['Bash(rm *)'] } });
  assert.equal(found(), false);
  for (const value of [{ hooks: {} }, { env: { A: 'b' } }, { permissions: { allow: ['Bash'] } }]) {
    write('settings.json', value);
    assert.equal(found(), true, JSON.stringify(value));
  }
  write('settings.json', {});
  fs.writeFileSync(path.join(dir, '.mcp.json'), '{}');
  assert.equal(found(), true);
});

test('a workspace’s own figures are bounded and stay off shared budgets; a project’s budget follows it', { skip: !url }, async (t) => {
  const s = await setup(t);
  const spend = createSpend({ db: s.db });
  const budgets = createBudgets({ db: s.db, spend, projects: () => s.workspace.view().projects });
  const bill = { by: s.ann.id, team: s.red, project: '', ticket: '', chat: '', agent: 'opencode', account: 'own-key' };
  spend.add(bill, [{ model: 'own/made-up', source: 'a', output: 9_000_000_000, cost: 1e12 }, { model: '__proto__', source: 'b', output: 5 }]);
  await spend.saved();
  const rows = await s.sql("select output::float, cost::float from usage where source in ('a', 'b') order by source");
  assert.equal(rows[0].output, 50_000_000);
  assert.ok(rows[0].cost <= costOf({ input: 100, output: 1000, cacheRead: 100, cacheWrite: 100, cacheWrite1h: 100 }, { input: 0, output: 50_000_000, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 }));
  assert.equal(rows[1].cost, null);

  await budgets.set(s.admin.who, { scope: 'org', period: 'month', money: 1 });
  await budgets.check({ by: s.dave.id, team: s.red });
  await budgets.set(s.admin.who, { scope: 'person', person: s.ann.id, period: 'month', money: 1 });
  await assert.rejects(budgets.check({ by: s.ann.id }), { status: 402 });
  // shared-key requests for a model with no price are counted at the dearest
  spend.add({ ...bill, account: 'org-key' }, [{ model: 'brand-new', source: 'proxy:c', output: 100_000, request: true }]);
  await spend.saved();
  await assert.rejects(budgets.check({ by: s.dave.id, team: s.red }), { status: 402 });

  await s.workspace.saveProjects([...s.workspace.view().projects, project('moved', os.tmpdir(), s.red)]);
  await s.workspace.saved();
  await budgets.set(s.admin.who, { scope: 'project', project: 'moved', period: 'month', money: 5 });
  const teams = () => s.sql("select team_id from budgets where project = 'moved'");
  assert.deepEqual(await teams(), [{ team_id: s.red }]);
  s.workspace.saveProjects(s.workspace.view().projects.map((p) => (p.id === 'moved' ? { ...p, team: s.blue } : p)));
  await s.workspace.saved();
  assert.deepEqual(await teams(), [{ team_id: s.blue }]);
  s.workspace.saveProjects(s.workspace.view().projects.filter((p) => p.id !== 'moved'));
  await s.workspace.saved();
  assert.deepEqual(await teams(), []);
});

test('leaving a team, or removing its key, ends the use of that key at once', { skip: !url }, async (t) => {
  const s = await setup(t);
  await s.server.secrets.set(s.admin.who, { kind: 'team', owner: s.red, name: 'ANTHROPIC_API_KEY', value: 'one' });
  const account = await createAccounts({ db: s.db, secrets: s.server.secrets }).pick({ who: s.ann.who, team: s.red, agent: 'claude' });
  assert.equal(await account.current('anthropic'), 'one');
  await s.server.secrets.set(s.admin.who, { kind: 'team', owner: s.red, name: 'ANTHROPIC_API_KEY', value: 'two' });
  assert.equal(await account.current('anthropic'), 'two');
  await s.teams.removeMember(s.admin.who, { team: s.red, person: s.ann.id });
  assert.equal(await account.current('anthropic'), '');
});
