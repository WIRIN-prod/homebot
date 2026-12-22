import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { claudeProvider, claudeLimits } from '../claude.js';
import { codexProvider, codexLimits } from '../codex.js';
import { fakeProvider } from '../fake.js';
import { usageHistory } from '../usage-history.js';

const at = '2026-12-03T04:49:59.940Z';

test('Claude: the 5-hour and weekly limits, with when they reset', () => {
  assert.deepEqual(claudeLimits({ rate_limits_available: true, rate_limits: {
    five_hour: { utilization: 68, resets_at: at }, seven_day: { utilization: 50, resets_at: null }, seven_day_opus: null,
    model_scoped: [{ display_name: 'Fable', utilization: 10, resets_at: at }] } }), [
    { label: '5 hours', used: 68, resets: Date.parse(at) },
    { label: 'Week', used: 50, resets: null },
    { label: 'Week · Fable', used: 10, resets: Date.parse(at) }]);
  assert.deepEqual(claudeLimits({ rate_limits_available: false, rate_limits: null }), []);
});

test('Codex: windows are named by their length; reset times arrive in seconds', () => {
  assert.deepEqual(codexLimits({ rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1796000000 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: null } } }), [
    { label: '5 hours', used: 12, resets: 1796000000000 }, { label: 'Week', used: 40, resets: null }]);
  assert.deepEqual(codexLimits({ rateLimits: { primary: { usedPercent: 1, windowDurationMins: 1440, resetsAt: null }, secondary: null } }), [{ label: '1 day', used: 1, resets: null }]);
});

test('a revoked Codex sign-in says what to do', async () => {
  const codex = codexProvider({ call: async () => { throw new Error('failed to fetch codex rate limits: 401 Unauthorized; token_revoked'); }, threads: new Map() });
  await assert.rejects(codex.usage(), /Sign in to Codex again/);
});

test('Claude usage is asked of a process that is never sent a message, and that process is closed', async () => {
  let closed = 0, asked;
  const sdk = { query: () => ({ usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async (o) => { asked = o; return { rate_limits_available: true, rate_limits: { five_hour: { utilization: 1, resets_at: at } } }; }, close: () => closed++ }) };
  assert.equal((await claudeProvider(sdk).usage()).length, 1);
  assert.deepEqual(asked, { skipBehaviors: true });
  assert.equal(closed, 1);
});

test('the hub asks at most once a minute, and again after a failure', async (t) => {
  let calls = 0, broken = true;
  const claude = { ...fakeProvider('claude'), usage: async () => { calls++; if (broken) throw new Error('offline'); return []; } };
  const hub = createHub({ claude });
  t.after(() => hub.close());
  await assert.rejects(hub.usage('claude'), (e) => e.status === 502);
  broken = false;
  await hub.usage('claude'); await hub.usage('claude');
  assert.equal(calls, 2);
  assert.throws(() => hub.usage('nobody'), (e) => e.status === 400);
});

// OpenCode's stats as the real one answers them: `from` counts, `to` does not, a fork's copies are already left out
function pretendOpencode(steps) {
  const stats = async ({ from = 0, to = Infinity }) => {
    const got = steps.filter((s) => s.at >= from && s.at < to);
    return { activity: [...new Set(got.map((s) => new Date(s.at).toISOString().slice(0, 10)))].map((date) => ({ date, steps: 1 })),
      models: got.map((s) => ({ cost: s.cost, tokens: { input: s.input, output: s.output, reasoning: s.reasoning || 0, cache: { read: 5000, write: s.write || 0 } } })) };
  };
  return { installed: () => true, client: async () => ({ experimental: { session: { stats } } }) };
}
const emptyHome = (t) => { const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-')); t.after(() => fs.rmSync(home, { recursive: true, force: true })); return home; };
const noon = (daysAgo) => Math.floor(Date.now() / 86_400_000 - daysAgo) * 86_400_000 + 43_200_000;
const date = (ms) => new Date(ms).toISOString().slice(0, 10);

test('token history: OpenCode per day, cached reads left out, and cost only where a price is known', async (t) => {
  const got = await usageHistory(7, emptyHome(t), pretendOpencode([
    { at: noon(2), input: 100, output: 10, reasoning: 5, write: 1, cost: 0.5 },
    { at: noon(2), input: 100, output: 10, cost: 0.25 },
    { at: noon(1), input: 200, output: 20, cost: 0 },                       // a model without a price
    { at: noon(1), input: 1, output: 1, cost: 0.1 },
    { at: noon(40), input: 9, output: 9, cost: 9 },                         // before the period
  ]));
  assert.deepEqual(got.days, [
    { day: date(noon(2)), claude: 0, codex: 0, opencode: 226, cost: 0.75, unpriced: false },
    { day: date(noon(1)), claude: 0, codex: 0, opencode: 222, cost: 0.1, unpriced: true }]);
  assert.equal(got.problem, undefined);
});

test('token history: an OpenCode that is not installed is not started and not shown', async (t) => {
  const got = await usageHistory(7, emptyHome(t), { installed: () => false, client: () => assert.fail('it was started') });
  assert.deepEqual(got.days, []);
  assert.doesNotMatch(JSON.stringify(got), /opencode/i);
});

test('token history: an OpenCode that does not answer leaves the rest, says so, and is asked again', async (t) => {
  const home = emptyHome(t);
  const dir = path.join(home, '.claude/projects/p');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 's.jsonl'), JSON.stringify({ timestamp: new Date().toISOString(), message: { id: 'm', usage: { input_tokens: 3, output_tokens: 4 } } }));
  const broken = await usageHistory(7, home, { installed: () => true, client: async () => { throw new Error('secret detail'); } });
  assert.equal(broken.days[0].claude, 7);
  assert.equal(broken.problem, 'OpenCode’s usage could not be read.');
  const again = await usageHistory(7, home, pretendOpencode([{ at: noon(1), input: 1, output: 1, cost: 1 }]));
  assert.equal(again.problem, undefined);
  assert.equal(again.days.length, 2);
});
