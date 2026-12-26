import test from 'node:test';
import assert from 'node:assert/strict';
import { judge, peaks } from '../test/bench/report.mjs';

test('each container’s peak memory is read from docker stats', () => {
  const used = peaks('homebot-bench-app-1 10.00% 500MiB / 2GiB\nhomebot-bench-app-1 90.00% 1.5GiB / 2GiB\nhomebot-bench-db-1 5.00% 512KiB / 2GiB\n');
  assert.deepEqual(used, { app: { memory: 1536, cpu: [10, 90] }, db: { memory: 0.5, cpu: [5] } });
});

test('a target that was not measured, or not reached, is not met', () => {
  const m = (p95) => ({ n: 1, p50: 1, p95, p99: p95 });
  const rows = judge({ steady: { requests: 1000, serverErrors: 1, mostAgents: 50 }, fairness: { asked: 75, queued: 25, startedAtOnce: 50, saidToTheWaiting: 'Waiting', allRan: true, otherTeamAfterSlotSeconds: null },
    measures: { 'sign-in': m(100) }, reads: m(301), writes: m(500) }, { p95: 20 }, { app: { memory: 100 } });
  const met = Object.fromEntries(rows.map((r) => [r.what, r.met]));
  assert.equal(met['Read requests, p95'], false);
  assert.equal(met['Write requests, p95'], true);
  assert.equal(met['Live event, agent to browser, p95'], false);
  assert.equal(met['Server errors'], false, '0.1% is not under 0.1%');
  assert.equal(met['One team asks for 75, another for 1'], false);
  assert.equal(met['Postgres memory, peak'], false);
});
