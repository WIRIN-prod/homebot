// What each agent turn cost: the counting rules per agent, with recorded examples, and the stored rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeCounts, claudeRows, costOf, createBilling, createSpend, meter, priceFor } from '../spend.js';
import { project, setup, url } from './two-orgs.js';

const MODEL = 'claude-sonnet-5-6';
const counts = (input, output, cacheRead = 0, cacheWrite = 0) => ({ input, output, cacheRead, cacheWrite, cacheWrite1h: 0, reasoning: 0 });
const sdk = (inputTokens, outputTokens, cacheReadInputTokens = 0, cacheCreationInputTokens = 0) => ({ inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens, costUSD: 1 });

test('cache reads and writes have their own price; an unknown model has no cost, not 0', () => {
  const price = priceFor(MODEL);
  assert.equal(costOf(price, counts(1e6, 1e6, 1e6, 1e6)), 2 + 10 + 0.1 + 2.5);
  assert.equal(costOf(price, { ...counts(0, 0, 0, 1e6), cacheWrite1h: 1e6 }), 4);
  assert.equal(priceFor('anthropic/claude-sonnet-5-6'), price);
  assert.equal(priceFor('claude-haiku-4-5-20251001')?.input, 1);
  assert.equal(priceFor('made-up-model'), null);
  assert.equal(costOf(null, counts(5, 5)), null);
});

test('a long request has its long price only where one request is known', () => {
  const price = priceFor('claude-haiku-5-5');
  assert.equal(costOf(price, counts(200_000, 0), true), 0.1);
  assert.equal(costOf(price, counts(200_000, 0), false), 0.02);
});

const report = (cumulative, more = {}) => ({ id: 'r1', cumulative: claudeCounts(cumulative), turn: {}, seen: {}, first: true, resumed: false, ...more });
const told = (r) => r.rows.map((x) => [x.model, x.input, x.output, x.cacheRead, x.cacheWrite]);

test('Claude: the running total is turned into what this turn used, subagents included', () => {
  const one = claudeRows(report({ [MODEL]: sdk(10, 20, 30, 40), 'claude-haiku-5-5': sdk(1, 2) }), undefined);
  assert.deepEqual(told(one), [[MODEL, 10, 20, 30, 40], ['claude-haiku-5-5', 1, 2, 0, 0]]);
  const two = claudeRows(report({ [MODEL]: sdk(15, 26, 30, 40), 'claude-haiku-5-5': sdk(1, 2) }, { id: 'r2', first: false }), one.mark);
  assert.deepEqual(told(two), [[MODEL, 5, 6, 0, 0]]);
});

test('Claude: a resumed chat that carries its totals counts only what is new', () => {
  const mark = { [MODEL]: counts(10, 20) };
  assert.deepEqual(told(claudeRows(report({ [MODEL]: sdk(17, 29) }, { resumed: true }), mark)), [[MODEL, 7, 9, 0, 0]]);
});

test('Claude: a fork, or a resume without totals, counts only its own turn', () => {
  const turn = { [MODEL]: counts(3, 4) };
  assert.deepEqual(told(claudeRows(report({ [MODEL]: sdk(500, 600) }, { resumed: true, turn }), undefined)), [[MODEL, 3, 4, 0, 0]]);
  assert.deepEqual(told(claudeRows(report({ [MODEL]: sdk(3, 4) }, { resumed: true, turn }), { [MODEL]: counts(10, 20) })), [[MODEL, 3, 4, 0, 0]]);
});

test('Claude: a stopped or crashed turn counts what was seen, and it is not counted again later', () => {
  const crashed = claudeRows(report({}, { seen: { [MODEL]: counts(8, 1) } }), { [MODEL]: counts(10, 20) });
  assert.deepEqual(told(crashed), [[MODEL, 8, 1, 0, 0]]);
  assert.deepEqual(crashed.mark, { [MODEL]: counts(18, 21) });
  assert.deepEqual(told(claudeRows(report({ [MODEL]: sdk(20, 25) }, { resumed: true }), crashed.mark)), [[MODEL, 2, 4, 0, 0]]);
});

const stream = async (vendor, chunks, stop = false) => {
  const got = [];
  async function* body() { for (const c of chunks) yield Buffer.from(c); if (stop) throw new Error('aborted'); }
  const passed = [];
  try { for await (const c of meter(vendor, body(), (u) => got.push(u))) passed.push(c); } catch {}
  assert.equal(Buffer.concat(passed).toString(), chunks.join(''), 'the reply is passed on unchanged');
  return got[0];
};

test('the model proxy reads tokens from Anthropic replies, also a stopped one', async () => {
  const start = `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'm1', model: MODEL, usage: { input_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 9, cache_creation: { ephemeral_1h_input_tokens: 4 }, output_tokens: 1 } } })}\n\n`;
  const delta = `data: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 42 } })}\n\n`;
  assert.deepEqual(await stream('anthropic', [start.slice(0, 40), start.slice(40), delta]), { id: 'm1', model: MODEL, input: 5, output: 42, cacheRead: 7, cacheWrite: 9, cacheWrite1h: 4, reasoning: 0 });
  assert.equal((await stream('anthropic', [start], true)).input, 5);
  assert.equal((await stream('anthropic', [JSON.stringify({ id: 'm2', model: MODEL, usage: { input_tokens: 2, output_tokens: 3 } })])).output, 3);
});

test('the model proxy reads tokens from OpenAI replies: cached input apart, reasoning inside output', async () => {
  const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: 60 }, output_tokens: 30, output_tokens_details: { reasoning_tokens: 10 } };
  const done = `data: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp1', model: 'gpt-6-sol', usage } })}\n\n`;
  assert.deepEqual(await stream('openai', [done]), { id: 'resp1', model: 'gpt-6-sol', input: 40, output: 30, cacheRead: 60, cacheWrite: 0, cacheWrite1h: 0, reasoning: 10 });
  const chat = JSON.stringify({ id: 'c1', model: 'gpt-6-sol', usage: { prompt_tokens: 10, completion_tokens: 2 } });
  assert.equal((await stream('openai', [chat])).input, 10);
  assert.equal((await stream('openai', [JSON.stringify(JSON.parse(chat), null, 2)])).output, 2);
  assert.equal(await stream('openai', ['data: {"type":"response.created"}\n\n'], true), undefined);
});

const row = (model, source, more = {}) => ({ model, source, ...counts(1000, 100), ...more });

test('rows are stored once, seen by whom they concern, and every way of totalling adds up to the whole', { skip: !url }, async (t) => {
  const s = await setup(t);
  const spend = createSpend({ db: s.db });
  const ids = async (p) => (await s.sql('select id from users where email = $1', [p.email]))[0].id;
  const [ann, bob, admin, eve] = await Promise.all([s.ann, s.bob, s.admin, s.eve].map(ids));
  const bill = (by, more = {}) => ({ by, team: '', project: '', ticket: '', chat: 'claude:x', agent: 'claude', account: 'server', ...more });

  spend.add(bill(ann, { team: s.red, project: 'red-app', ticket: 't_1' }), [row(MODEL, 'a'), row('made-up-model', 'b')]);
  spend.add(bill(ann, { team: s.red, project: 'red-app' }), [row(MODEL, 'a')]); // replayed
  spend.add(bill(bob, { team: s.blue }), [row(MODEL, 'c')]);
  spend.add(bill(admin), [row(MODEL, 'd')]);
  spend.add(bill(eve), [row(MODEL, 'e')]); // another organisation
  await spend.saved();

  const whole = await spend.totals({ org: (await s.sql('select org_id from users where id = $1', [admin]))[0].org_id, user: admin });
  assert.equal(whole.length, 1);
  assert.equal(whole[0].rows, 4);
  assert.equal(whole[0].unknown, 1);
  const who = { org: (await s.sql('select org_id from users where id = $1', [admin]))[0].org_id };
  for (const by of ['person', 'team', 'project', 'ticket', 'chat', 'agent', 'model']) {
    const parts = await spend.totals({ ...who, user: admin }, { by });
    for (const k of ['rows', 'input', 'output', 'unknown']) assert.equal(parts.reduce((a, p) => a + p[k], 0), whole[0][k], `${k} by ${by}`);
    assert.ok(Math.abs(parts.reduce((a, p) => a + (p.cost || 0), 0) - whole[0].cost) < 1e-9, `cost by ${by}`);
  }
  // an unknown model has no cost, which is not 0
  assert.equal((await spend.totals({ ...who, user: admin }, { by: 'model' })).find((p) => p.key === 'made-up-model').cost, null);
  assert.equal((await spend.totals({ ...who, user: ann }))[0].rows, 2, 'a member sees their own');
  assert.equal((await spend.totals({ ...who, user: bob }))[0].rows, 1);

  // a correction counts from now on; what was made before keeps its price
  await spend.setPrice({ ...who, user: admin }, { model: 'made-up-model', input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1, cacheWrite1h: 1, source: 'our contract' });
  await assert.rejects(spend.setPrice({ ...who, user: ann }, { model: MODEL, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 }), /administrator/);
  await assert.rejects(spend.setPrice({ ...who, user: admin }, { model: MODEL, input: -1, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 }), /price/);
  spend.add(bill(ann, { team: s.red }), [row('made-up-model', 'f')]);
  await spend.saved();
  const rows = await s.sql("select source, cost, sure, price->>'source' as of from usage where model = 'made-up-model' order by source");
  assert.deepEqual(rows.map((r) => [r.source, r.cost === null ? null : Number(r.cost), r.sure, r.of]), [['b', null, 'unknown', null], ['f', 0.0012, 'estimate', 'our contract']]);
  assert.equal((await spend.prices({ ...who, user: ann }))['made-up-model'].corrected, true);
  await spend.setPrice({ ...who, user: admin }, { model: 'made-up-model', remove: true });
  assert.equal((await spend.prices({ ...who, user: ann }))['made-up-model'], undefined);
});

test('earlier daily figures are brought in for the owner once, marked, with no cost guessed', { skip: !url }, async (t) => {
  const s = await setup(t);
  const spend = createSpend({ db: s.db });
  const read = async () => ({ days: [{ day: '2026-12-01', claude: 500, codex: 0, opencode: 40, cost: 0.5, unpriced: false }, { day: '2026-12-02', claude: 0, codex: 7 }] });
  await spend.bringIn(read);
  await spend.bringIn(async () => { throw new Error('not read twice'); });
  const [{ user_id: owner }] = await s.sql('select * from homebot_first_owner()');
  const rows = await s.sql('select agent, unsplit::int, cost::float, sure, imported, user_id from usage order by at, agent');
  assert.deepEqual(rows.map((r) => [r.agent, r.unsplit, r.cost, r.sure, r.imported, r.user_id]),
    [['claude', 500, null, 'unknown', true, owner], ['opencode', 40, 0.5, 'estimate', true, owner], ['codex', 7, null, 'unknown', true, owner]]);
});

test('a turn is put beside its person, project and ticket, and a shared key is counted by the proxy alone', () => {
  const added = [], claude = [];
  const sessions = { 'claude:x': { project: 'red-app', ticket: 't_1' } };
  const billing = createBilling({
    spend: { add: (bill, rows) => added.push([bill, rows]), claude: (bill, session, report, skip) => claude.push([bill, session, skip]) },
    hub: { replying: () => [] }, projectTeam: (p) => (p === 'red-app' ? 'red' : ''),
    workspace: { sessionOf: (k) => sessions[k], chatOwner: (k) => (k === 'claude:x' || k === 'codex:y' ? { by: 'ann' } : {}) },
  });
  const chat = { key: 'claude:x', provider: 'claude', paid: { kind: 'team-key', proxied: ['anthropic'] } };
  billing.turn(chat, { session: 'x', claude: {} });
  delete sessions['claude:x']; // closed: what was noted before stays
  billing.turn(chat, { session: 'x', claude: {} });
  assert.deepEqual(claude.map(([b, s, skip]) => [b.by, b.team, b.project, b.ticket, b.account, s, skip]),
    [['ann', 'red', 'red-app', 't_1', 'team-key', 'x', true], ['ann', 'red', 'red-app', 't_1', 'team-key', 'x', true]]);
  billing.turn({ key: 'opencode:z', provider: 'opencode', owner: { by: 'ann' }, paid: { kind: 'org-key', proxied: ['anthropic'] } }, { rows: [{ model: 'anthropic/a' }, { model: 'acme/b' }] });
  assert.deepEqual(added.pop()[1].map((r) => r.model), ['acme/b']);
  billing.request({ agent: 'codex', kind: 'org-key', owner: { by: 'ann' } }, { session: 'y', id: 'resp1', model: 'gpt-6-sol' });
  assert.deepEqual([added[0][0].chat, added[0][0].by, added[0][1][0].source, added[0][1][0].request], ['codex:y', 'ann', 'proxy:resp1', true]);
  billing.request({ agent: 'codex', kind: 'org-key', owner: { by: 'bob' } }, { session: 'y', model: 'gpt-6-sol' });
  assert.deepEqual([added[1][0].chat, added[1][0].by], ['', 'bob'], 'another person’s chat is not believed');
});

test('through the service: a chat’s turn is stored as its person’s and its project’s', { skip: !url }, async (t) => {
  const s = await setup(t);
  const cwd = s.folder('ann');
  await s.status(s.ann, '/api/projects', { projects: [project('mine', cwd)] });
  const chat = await s.chat(s.ann, 'mine', cwd, 'hi');
  // what the agent reports, as claude.js would when the turn ends
  s.server.billing.turn({ key: chat.id, provider: 'claude' }, { rows: [{ model: MODEL, source: 'turn-1', ...counts(1000, 100) }] });
  await s.server.spend.saved();
  const [row] = await s.sql('select u.email, x.project, x.chat, x.agent, x.account, x.cost::float as cost, x.sure from usage x join users u on u.id = x.user_id');
  assert.deepEqual(row, { email: s.ann.email, project: 'mine', chat: chat.id, agent: 'claude', account: 'server', cost: 0.003, sure: 'estimate' });
});
